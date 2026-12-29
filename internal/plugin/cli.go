package plugin

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

const (
	cliRunner     = "codex_cli"
	cliClientName = "codex_exec"
)

// Each turn owns a CLI process, a private working directory and a single-use
// loopback listener. Limit the number of processes even for "test all".
const (
	defaultCLIConcurrency = 4
	maxCLIConcurrency     = 8
	cliQueueTimeout       = 180 * time.Second
	cliTurnTimeout        = 60 * time.Second
)

var (
	errCLIIncomplete   = errors.New("已跳过：CLI 未完成单轮检测，请检查版本、模型与运行环境")
	errCLICleanup      = errors.New("已跳过：CLI 临时目录清理失败")
	errCLIQueueTimeout = errors.New("已跳过：CLI 排队超时")
	errCLITurnTimeout  = errors.New("已跳过：CLI 单轮检测超时")
	cliPool            = newCLIPool(os.Getenv("CPA_CANDY_CLI_CONCURRENCY"))
)

type cliLimiter struct {
	slots                     chan struct{}
	queueTimeout, turnTimeout time.Duration
}

func newCLIPool(setting string) *cliLimiter {
	n, err := strconv.Atoi(strings.TrimSpace(setting))
	if err != nil || n < 1 || n > maxCLIConcurrency {
		n = defaultCLIConcurrency
	}
	return &cliLimiter{slots: make(chan struct{}, n), queueTimeout: cliQueueTimeout, turnTimeout: cliTurnTimeout}
}

func (pool *cliLimiter) acquire(parent context.Context, p *progress) error {
	// Fast path avoids timer allocation and queue status changes when idle.
	select {
	case pool.slots <- struct{}{}:
		return nil
	default:
	}
	queue, stop := context.WithTimeoutCause(parent, pool.queueTimeout, errCLIQueueTimeout)
	defer stop()
	if p != nil {
		mu.Lock()
		p.waiting++
		p.Queued = true
		mu.Unlock()
		defer func() {
			mu.Lock()
			p.waiting--
			p.Queued = p.waiting > 0
			mu.Unlock()
		}()
	}
	select {
	case pool.slots <- struct{}{}:
		if err := context.Cause(queue); err != nil {
			<-pool.slots
			return err
		}
		return nil
	case <-queue.Done():
		return context.Cause(queue)
	}
}

// A queued turn holds no process, port or temporary directory. Manual runs
// and scheduled checks share the same slots, including across batches.
func (pool *cliLimiter) run(parent context.Context, p *progress, limit time.Duration, turn func(context.Context) (modelResponse, int, error)) (modelResponse, int, error) {
	if err := parent.Err(); err != nil {
		return modelResponse{}, 0, err
	}
	if err := pool.acquire(parent, p); err != nil {
		return modelResponse{}, 0, err
	}
	// A host callback opening a stream has no stream ID to cancel yet.
	// Publish the timeout on time, but retain the slot until cleanup finishes
	// so hung callbacks cannot accumulate or outlive plugin quiescence.
	ctx, cancel := context.WithTimeoutCause(parent, limit, errCLITurnTimeout)
	defer cancel()
	type finishedTurn struct {
		response modelResponse
		attempts int
		err      error
	}
	done := make(chan finishedTurn, 1)
	tasks.Add(1)
	go func() {
		defer tasks.Done()
		out, attempts, err := turn(ctx)
		<-pool.slots
		done <- finishedTurn{out, attempts, err}
	}()
	var result finishedTurn
	select {
	case result = <-done:
	case <-ctx.Done():
		select {
		case result = <-done:
		case <-time.After(time.Second):
		}
	}
	if cause := context.Cause(ctx); cause != nil {
		return modelResponse{usage: result.response.usage}, result.attempts, cause
	}
	return result.response, result.attempts, result.err
}

var cliModel = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,199}$`)

func validCLIOptions(model, effort string) bool {
	if !cliModel.MatchString(model) {
		return false
	}
	switch effort {
	case "", "none", "minimal", "low", "medium", "high", "xhigh", "max":
		return true
	}
	return false
}

func codexExecutable() string {
	name := strings.TrimSpace(os.Getenv("CPA_CANDY_CODEX_BIN"))
	if name == "" {
		name = "codex"
	} else if !filepath.IsAbs(name) {
		return ""
	}
	path, err := exec.LookPath(name)
	if err != nil || !filepath.IsAbs(path) {
		return ""
	}
	return path
}

// exec and app-server share this per-turn config. The model URL only routes
// inference. Statsig initialization and plugin sync have separate switches.
const cliConfig = `model_provider = "cpa_eval"
model = %q
web_search = "disabled"
check_for_update_on_startup = false
analytics.enabled = false
feedback.enabled = false
history.persistence = "none"

[features]
statsig_gates = false
plugins = false
remote_plugin = false

[otel]
exporter = "none"
trace_exporter = "none"
metrics_exporter = "none"
log_user_prompt = false
log_agent_responses = false
log_sse_deltas = false
log_guardian_assessments = false

[model_providers.cpa_eval]
name = "CPA evaluation"
wire_api = "responses"
base_url = "http://%s/v1"
env_key = "CPA_EVAL_LOCAL_KEY"
request_max_retries = 0
stream_max_retries = 0
stream_idle_timeout_ms = %d
`

type cliResult struct {
	response modelResponse
	err      error
}

type cliTurn struct {
	prompt, instructions string
	nativeAudio          bool
	limit                time.Duration
}

func cliSkipped(binary string, attempts int, err error) bool {
	return binary != "" && err != nil && (attempts == 0 || errors.Is(err, errCLIQueueTimeout) ||
		errors.Is(err, errCLITurnTimeout) || errors.Is(err, errCLICleanup) || errors.Is(err, errCLIIncomplete))
}

type cliBridge struct {
	nativeAudio        bool
	auth               credential
	key, model, prompt string
	used               atomic.Bool
	forwarded          atomic.Bool
	result             chan cliResult
}

func (b *cliBridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" || r.RequestURI != "/v1/responses" ||
		subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+b.key)) != 1 {
		http.NotFound(w, r)
		return
	}
	if !strings.HasPrefix(r.UserAgent(), cliClientName+"/") {
		http.Error(w, "unexpected Codex client", http.StatusBadRequest)
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 2<<20))
	var request struct {
		Model  string `json:"model"`
		Stream bool   `json:"stream"`
		Store  bool   `json:"store"`
		Input  []struct {
			Role    string         `json:"role"`
			Content []codexContent `json:"content"`
		} `json:"input"`
	}
	if err != nil || json.Unmarshal(raw, &request) != nil || request.Model != b.model ||
		!request.Stream || request.Store || len(request.Input) == 0 {
		http.Error(w, "invalid evaluation request", 400)
		return
	}
	last := request.Input[len(request.Input)-1]
	if last.Role != "user" || len(last.Content) == 0 || strings.TrimSpace(last.Content[0].Text) != strings.TrimSpace(b.prompt) {
		http.Error(w, "unexpected evaluation input", 400)
		return
	}
	if !b.nativeAudio && len(last.Content) != 1 {
		http.Error(w, "unexpected evaluation content", http.StatusBadRequest)
		return
	}
	if !b.used.CompareAndSwap(false, true) {
		http.Error(w, "turn already used", 409)
		return
	}

	if b.nativeAudio {
		if err := checkNativeAudio(last.Content); err != nil {
			b.result <- cliResult{err: err}
			http.Error(w, "native audio unavailable", http.StatusBadRequest)
			return
		}
	}
	// Preserve client-supplied protocol fields only. The loopback bearer,
	// cookies, routing parameters and account headers never reach the host.
	headers := http.Header{}
	for name, values := range r.Header {
		switch strings.ToLower(name) {
		case "accept", "content-type", "user-agent", "originator", "version", "openai-beta", "session-id", "thread-id", "x-client-request-id", "x-codex-turn-metadata", "x-codex-window-id", "x-codex-beta-features", "x-openai-internal-codex-responses-lite":
			headers[name] = values
		}
	}
	if r.Context().Err() != nil {
		return
	}
	b.forwarded.Store(true)
	out, err := executeResponse(r.Context(), b.auth, b.model, json.RawMessage(raw), headers)
	answer := modelResponse{usage: out.tokenUsage()}
	if err == nil {
		answer, err = answerOf(out)
	}
	if err != nil {
		// Never include raw upstream responses, process output or local keys in history.
		if b.nativeAudio && strings.Contains(err.Error(), audioUnsupported) {
			err = errors.New(audioUnsupported)
		} else if !isModelCooldown(err) {
			err = errors.New("指定凭证的请求失败或未返回完整文本")
		}
		b.result <- cliResult{answer, err}
		http.Error(w, "evaluation failed", http.StatusBadGateway)
		return
	}
	b.result <- cliResult{answer, nil}
	writeCLIAnswer(w, answer.Answer)
}

// Deliver only the completed text. In particular, never dispatch model tool
// calls to the process, even when they accompany an otherwise valid answer.
func writeCLIAnswer(w http.ResponseWriter, text string) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	event := func(kind string, data map[string]any) {
		data["type"] = kind
		raw, _ := json.Marshal(data)
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", kind, raw)
	}
	item := map[string]any{"id": "msg_eval", "type": "message", "role": "assistant", "status": "in_progress", "content": []any{}}
	event("response.created", map[string]any{"response": map[string]any{"id": "resp_eval", "status": "in_progress"}})
	event("response.output_item.added", map[string]any{"output_index": 0, "item": item})
	event("response.output_text.delta", map[string]any{"item_id": "msg_eval", "output_index": 0, "content_index": 0, "delta": text})
	item["status"] = "completed"
	item["content"] = []any{map[string]any{"type": "output_text", "text": text, "annotations": []any{}}}
	event("response.output_item.done", map[string]any{"output_index": 0, "item": item})
	event("response.completed", map[string]any{"response": map[string]any{"id": "resp_eval", "status": "completed", "output": []any{item}}})
}

func askCLI(parent context.Context, binary string, auth credential, model, effort string, turn cliTurn, p *progress) (modelResponse, int, error) {
	if !validCLIOptions(model, effort) || auth.Source != credentialSourceFile || auth.Provider != "codex" || auth.Disabled || auth.Unavailable || auth.ID == "" {
		return modelResponse{}, 0, errors.New("CLI 仅支持已启用的 Codex 认证文件及独立模型名")
	}
	if turn.limit == 0 {
		turn.limit = cliPool.turnTimeout
	}
	return cliPool.run(parent, p, turn.limit, func(ctx context.Context) (modelResponse, int, error) {
		return runCLI(ctx, binary, auth, model, effort, turn)
	})
}

// A CLI helper may still be closing files as the executable exits. Keep the
// slot until the private directory has been removed and verify the outcome.
func cleanupCLI(root string) error {
	for _, delay := range []time.Duration{0, 25 * time.Millisecond, 100 * time.Millisecond, 250 * time.Millisecond} {
		time.Sleep(delay)
		if err := os.RemoveAll(root); err != nil {
			continue
		}
		if _, err := os.Lstat(root); errors.Is(err, os.ErrNotExist) {
			return nil
		}
	}
	return errCLICleanup
}

func runCLI(parent context.Context, binary string, auth credential, model, effort string, turn cliTurn) (out modelResponse, count int, runErr error) {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	root, err := os.MkdirTemp("", "cpa-eval-")
	if err != nil {
		return modelResponse{}, 0, errors.New("无法创建 CLI 临时目录")
	}
	defer func() {
		if err := cleanupCLI(root); err != nil {
			runErr = err
		}
	}()
	home, work := filepath.Join(root, "codex"), filepath.Join(root, "work")
	if os.Mkdir(home, 0700) != nil || os.Mkdir(work, 0700) != nil {
		return modelResponse{}, 0, errors.New("无法初始化 CLI 工作目录")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return modelResponse{}, 0, errors.New("无法启动 CLI 本地检测接口")
	}
	defer listener.Close()
	config := fmt.Sprintf(cliConfig, model, listener.Addr().String(), turn.limit.Milliseconds())
	if turn.instructions != "" {
		config = fmt.Sprintf("developer_instructions = %q\n", turn.instructions) + config
	}
	if effort != "" && effort != "none" {
		config = fmt.Sprintf("model_reasoning_effort = %q\n", effort) + config
	}
	if os.WriteFile(filepath.Join(home, "config.toml"), []byte(config), 0600) != nil {
		return modelResponse{}, 0, errors.New("无法初始化 CLI 配置")
	}

	bridge := &cliBridge{auth: auth, key: rand.Text(), model: model, prompt: turn.prompt, nativeAudio: turn.nativeAudio, result: make(chan cliResult, 1)}
	server := &http.Server{Handler: bridge, BaseContext: func(net.Listener) context.Context { return ctx }, ReadTimeout: 10 * time.Second, IdleTimeout: 5 * time.Second, MaxHeaderBytes: 64 << 10}
	server.SetKeepAlivesEnabled(false)
	done := make(chan struct{})
	go func() { defer close(done); _ = server.Serve(listener) }()
	args := []string{"exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--web-search", "disabled", "--no-subagents", turn.prompt}
	if turn.nativeAudio {
		args = []string{"app-server"}
	}
	cmd := exec.CommandContext(ctx, binary, args...)
	isolateCLIProcess(cmd)
	cmd.Dir = work
	cmd.Env = []string{"HOME=" + root, "CODEX_HOME=" + home, "TMPDIR=" + root, "PATH=" + os.Getenv("PATH"), "LANG=en_US.UTF-8", "CPA_EVAL_LOCAL_KEY=" + bridge.key}
	cmd.WaitDelay = 2 * time.Second
	if turn.nativeAudio {
		err = runAudioAppServer(ctx, cmd, model)
	} else {
		err = cmd.Run()
	}
	cause := ctx.Err()
	cancel()
	// Wait for in-flight host callbacks before the plugin can be unloaded.
	_ = server.Shutdown(context.Background())
	<-done
	var result cliResult
	attempts := 0
	if bridge.forwarded.Load() {
		attempts = 1
	}
	select {
	case result = <-bridge.result:
	default:
	}
	switch {
	case cause != nil:
		return modelResponse{usage: result.response.usage}, attempts, cause
	case result.err != nil:
		return result.response, attempts, result.err
	case err != nil || result.response.Answer == "":
		return modelResponse{usage: result.response.usage}, attempts, errCLIIncomplete
	default:
		return result.response, attempts, nil
	}
}
