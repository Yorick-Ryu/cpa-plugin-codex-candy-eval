package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"cpa-codex-candy-eval/internal/fingerprint"
)

func checkCLIAnalytics(t *testing.T, headers http.Header, body map[string]any) {
	t.Helper()
	client, _ := body["client_metadata"].(map[string]any)
	turn, _ := client["x-codex-turn-metadata"].(string)
	checkAnalyticsDisabled(t, turn)
	checkAnalyticsDisabled(t, headers.Get("X-Codex-Turn-Metadata"))
}

func TestCLIBridgeSingleUse(t *testing.T) {
	setupTest(t)
	auth := credential{ID: "account-a", Provider: "codex", Source: credentialSourceFile}
	b := &cliBridge{auth: auth, key: "private", model: "m", prompt: "ciallo", result: make(chan cliResult, 1)}
	calls := 0
	hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
		calls++
		req := payload.(map[string]any)
		if method != "host.model.execute_stream" || req["auth_id"] != "account-a" || req["forced_provider"] != "codex" {
			t.Fatal("wrong target")
		}
		headers := req["headers"].(http.Header)
		if len(headers) != 1 || headers.Get("User-Agent") != "codex_exec/test" {
			t.Fatal("unexpected private header or client change")
		}
		return mockModelResponse("Ciallo"), nil
	})
	const body = `{"model":"m","stream":true,"input":[{"role":"user","content":[{"text":"ciallo"}]}]}`
	check := func(key, raw string, code int) {
		r := httptest.NewRequest(http.MethodPost, "/v1/responses", strings.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+key)
		r.Header.Set("User-Agent", "codex_exec/test")
		r.Header.Set("Cookie", "private")
		r.Header.Set("Chatgpt-Account-Id", "unrelated")
		r.Header.Set("X-Forwarded-For", "private")
		w := httptest.NewRecorder()
		b.ServeHTTP(w, r)
		if w.Code != code || strings.Contains(w.Body.String(), "private") {
			t.Fatalf("status=%d want=%d", w.Code, code)
		}
	}
	wrongClient := httptest.NewRequest("POST", "/v1/responses", strings.NewReader(body))
	wrongClient.Header.Set("Authorization", "Bearer private")
	refused := httptest.NewRecorder()
	b.ServeHTTP(refused, wrongClient)
	if refused.Code != 400 {
		t.Fatal("unexpected client accepted")
	}
	check("wrong", body, 404)
	check("private", strings.Replace(body, "ciallo", "another", 1), 400)
	check("private", strings.Replace(body, `"m"`, `"other"`, 1), 400)
	check("private", body, 200)
	check("private", body, 409)
	if got := <-b.result; got.response.Answer != "Ciallo" || got.response.InputTokens != 12 || calls != 1 {
		t.Fatal("expected one graded answer")
	}
}

func TestCLIFailClosed(t *testing.T) {
	setupTest(t)
	t.Setenv("CPA_CANDY_CODEX_BIN", filepath.Join(t.TempDir(), "missing"))
	t.Setenv("CPA_CANDY_RUNNER", cliRunner)
	hostCall = func(string, any) (json.RawMessage, error) { t.Fatal("must not use the built-in path"); return nil, nil }
	for raw, want := range map[string]int{
		`{"model":"m","runner":"unknown"}`:                      400,
		`{"model":"m","runner":"codex_cli","effort":"invalid"}`: 400,
		`{"model":"--config","runner":"codex_cli"}`:             400,
		`{"model":"m","runner":"codex_cli"}`:                    503,
		`{"model":"m"}`:                                         503,
	} {
		if got := candyRunResponse([]byte(raw)); got.StatusCode != want {
			t.Fatalf("got %d expected %d", got.StatusCode, want)
		}
	}
	for _, run := range []func([]byte) managementResponse{fingerprintRunResponse, pelicanRunResponse} {
		for raw, want := range map[string]int{
			`{"model":"m","variant":"original","runner":"unknown"}`:          400,
			`{"model":"--config","variant":"original","runner":"codex_cli"}`: 400,
			`{"model":"m","variant":"original","runner":"codex_cli"}`:        503,
		} {
			if got := run([]byte(raw)); got.StatusCode != want {
				t.Fatalf("got %d expected %d", got.StatusCode, want)
			}
		}
	}
}

// Analytics opt-out alone does not stop Statsig initialization or marketplace
// sync. Check the effective switches with the installed CLI's config parser.
func TestCLIBackgroundFeatures(t *testing.T) {
	if os.Getenv("CPA_CANDY_TEST_CLI") != "1" {
		t.Skip("requires installed CLI")
	}
	dir := t.TempDir()
	config := fmt.Sprintf(cliConfig, "gpt-5.5", "127.0.0.1:1", 60000)
	if err := os.WriteFile(filepath.Join(dir, "config.toml"), []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, codexExecutable(), "features", "list")
	cmd.Dir = dir
	cmd.Env = []string{"HOME=" + dir, "CODEX_HOME=" + dir, "TMPDIR=" + dir, "PATH=" + os.Getenv("PATH"), "CPA_EVAL_LOCAL_KEY=fixture"}
	output, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	flags := make(map[string]string)
	for line := range strings.SplitSeq(string(output), "\n") {
		if fields := strings.Fields(line); len(fields) >= 2 {
			flags[fields[0]] = fields[len(fields)-1]
		}
	}
	for _, key := range []string{"statsig_gates", "plugins", "remote_plugin"} {
		if flags[key] != "false" {
			t.Errorf("expected %s disabled, got %q", key, flags[key])
		}
	}
}

// Explicit opt-in. Only the installed CLI runs. Every host call, including
// the model stream, is a local fixture with no real accounts or upstream.
func TestCLIExecutable(t *testing.T) {
	if os.Getenv("CPA_CANDY_TEST_CLI") != "1" {
		t.Skip("set CPA_CANDY_TEST_CLI=1 to exercise the installed CLI")
	}
	setupTest(t)
	bin := codexExecutable()
	if bin == "" {
		t.Fatal("Codex CLI missing")
	}
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	t.Setenv("CPA_CANDY_RUNNER", "")
	var lock sync.Mutex
	calls := map[string]int{}
	hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
		if method == "host.auth.models" {
			return json.RawMessage(`{"credentials":[]}`), nil
		}
		if method == "host.auth.list" {
			return json.RawMessage(`{"files":[{"id":"a","provider":"codex"},{"id":"b","provider":"codex"},{"id":"c","provider":"other"},{"id":"d","provider":"codex","disabled":true}]}`), nil
		}
		if method != "host.model.execute_stream" {
			return nil, errors.New("unexpected host call")
		}
		req := payload.(map[string]any)
		id := req["auth_id"].(string)
		body, prompt := sentTurn(payload)
		headers := req["headers"].(http.Header)
		checkCLIAnalytics(t, headers, body)
		if !strings.HasPrefix(headers.Get("User-Agent"), "codex_exec/") || headers.Get("Authorization") != "" || req["forced_provider"] != "codex" || body["model"] != "gpt-5.5" {
			t.Error("invalid CLI envelope")
		}
		lock.Lock()
		calls[id]++
		lock.Unlock()
		switch id {
		case "a", "b":
			if prompt != "ciallo" {
				t.Error("wrong prompt")
			}
			if id == "a" {
				return mockModelResponse("Ciallo"), nil
			}
			return mockModelResponse("ciao"), nil
		case "failed":
			if strings.TrimSpace(prompt) != strings.TrimSpace(candyPrompt) {
				t.Error("wrong candy prompt")
			}
			return nil, errors.New("private upstream failure")
		default:
			return nil, errors.New("wrong credential")
		}
	})
	resp := candyRunResponse([]byte(`{"runner":"codex_cli","method":"ciallo","all":true,"model":"gpt-5.5","effort":"low","runs":1}`))
	if resp.StatusCode != 200 {
		t.Fatalf("start: %s", resp.Body)
	}
	tasks.Wait()
	for id, want := range map[string]string{"a": "pass", "b": "fail"} {
		rows := records.Candies[id]
		if len(rows) != 1 || rows[0].Runner != cliRunner || rows[0].Verdict != want || rows[0].InputTokens != 12 || rows[0].Attempts != 1 {
			t.Fatalf("unexpected result %s: %+v", id, rows)
		}
	}
	auth := credential{ID: "failed", Provider: "codex", Source: credentialSourceFile}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	r := evaluateReply(ctx, auth, "gpt-5.5", "low", "candy", bin, nil)
	if r.Status != "failed" || strings.Contains(r.Error, "private") || r.Attempts != 1 {
		t.Fatalf("failure: %+v", r)
	}
	if len(calls) != 3 || calls["a"] != 1 || calls["b"] != 1 || calls["failed"] != 1 {
		t.Fatalf("crossed credentials or retried: %v", calls)
	}
	if files, err := os.ReadDir(dir); err != nil || len(files) != 0 {
		t.Fatalf("temporary directories remain: %v %v", files, err)
	}
}

func TestCLICancellation(t *testing.T) {
	if os.Getenv("CPA_CANDY_TEST_CLI") != "1" {
		t.Skip("requires installed CLI")
	}
	t.Run("exec", func(t *testing.T) { testCancelCLI(t, "gpt-5.5", cliTurn{prompt: "ciallo"}) })
	t.Run("app-server", func(t *testing.T) {
		testCancelCLI(t, "gpt-6.3-astra", cliTurn{nativeAudio: true, prompt: audioPrompt})
	})
}

func testCancelCLI(t *testing.T, model string, turn cliTurn) {
	setupTest(t)
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	ready := make(chan struct{}, 1)
	closed := make(chan struct{}, 1)
	stream := streamHost(func(method string, payload any) (json.RawMessage, error) {
		if method == "host.auth.get" {
			return json.RawMessage(`{"json":{}}`), nil
		}
		if method != "host.model.execute_stream" {
			t.Error("unexpected call")
		}
		return nil, nil
	})
	hostCall = func(method string, payload any) (json.RawMessage, error) {
		if method == "host.model.stream_read" {
			ready <- struct{}{}
		}
		raw, err := stream(method, payload)
		if method == "host.model.stream_close" {
			closed <- struct{}{}
		}
		return raw, err
	}
	finished := make(chan error, 1)
	go func() {
		_, _, err := askCLI(ctx, codexExecutable(), credential{ID: "stalled", AuthIndex: "idx", Provider: "codex", Source: credentialSourceFile}, model, "low", turn, nil)
		finished <- err
	}()
	select {
	case <-ready:
		cancel()
	case err := <-finished:
		t.Fatalf("early exit: %v", err)
	case <-ctx.Done():
		t.Fatal("CLI did not reach the fixture")
	}
	select {
	case err := <-finished:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected cancellation: %v", err)
		}
	case <-time.After(6 * time.Second):
		t.Fatal("cancel did not stop CLI")
	}
	if len(closed) != 1 {
		t.Fatal("host stream was not closed")
	}
	if files, err := os.ReadDir(dir); err != nil || len(files) != 0 {
		t.Fatal("incomplete temporary directory cleanup")
	}
}

func TestCLIExtendedEvaluations(t *testing.T) {
	if os.Getenv("CPA_CANDY_TEST_CLI") != "1" {
		t.Skip("requires installed CLI")
	}
	setupTest(t)
	t.Setenv("TMPDIR", t.TempDir())
	const instruction = "Return only numbers.\nDo not use tools."
	var calls atomic.Int32
	hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
		if method == "host.auth.models" {
			return json.RawMessage(`{"credentials":[]}`), nil
		}
		if method == "host.auth.list" {
			return json.RawMessage(`{"files":[{"id":"a","provider":"codex"},{"id":"b","provider":"other"}]}`), nil
		}
		req := payload.(map[string]any)
		if req["auth_id"] != "a" || !strings.HasPrefix(req["headers"].(http.Header).Get("User-Agent"), "codex_exec/") {
			t.Error("wrong credential or client")
		}
		calls.Add(1)
		body, prompt := sentTurn(payload)
		input := body["input"].([]any)
		last := input[len(input)-1].(map[string]any)
		content := last["content"].([]any)
		if len(content) != 1 {
			t.Error("audio leaked to a text request")
		}
		switch prompt {
		case pelicanVariants[0].Prompt:
			return mockModelResponse("<html>test</html>"), nil
		case "test challenge":
			for _, part := range input {
				msg := part.(map[string]any)
				raw, _ := json.Marshal(msg["content"])
				if msg["role"] == "developer" && strings.Contains(string(raw), "Return only numbers.") {
					return mockModelResponse("invalid"), nil
				}
			}
			t.Error("developer instruction missing")
		default:
			if !strings.Contains(prompt, "355") {
				t.Error("wrong fingerprint prompt")
			}
		}
		return mockModelResponse(strings.Repeat("10,340,", 160)), nil
	})
	for _, run := range []func([]byte) managementResponse{pelicanRunResponse, fingerprintRunResponse} {
		resp := run([]byte(`{"model":"gpt-5.5","all":true,"runner":"codex_cli","variant":"original","effort":"low"}`))
		if resp.StatusCode != 200 {
			t.Fatalf("start: %s", resp.Body)
		}
		tasks.Wait()
	}
	records, loaded = emptyState(), false
	loadState()
	if p := records.Pelicans["a"]; len(p) != 1 || p[0].Runner != cliRunner || p[0].HTML != "<html>test</html>" || p[0].Attempts != 1 {
		t.Fatalf("pelican: %+v", p)
	}
	if f := records.Fingerprints["a"]; len(f) != 1 || f[0].Runner != cliRunner || f[0].Status != "completed" || len(f[0].Samples) != 3 || f[0].InputTokens != 36 {
		t.Fatalf("fingerprint: %+v", f)
	}
	result := collectFingerprintSample(t.Context(), credential{ID: "a", Source: credentialSourceFile, Provider: "codex"}, runRequest{Model: "gpt-5.5", Runner: cliRunner, binary: codexExecutable()}, fingerprint.Challenge{Prompt: "test challenge", Instructions: instruction, ExpectedCount: 355}, nil)
	if result.sample.Error != "有效数字不足" || calls.Load() != 5 {
		t.Fatalf("sample: %+v calls: %d", result.sample, calls.Load())
	}
}
