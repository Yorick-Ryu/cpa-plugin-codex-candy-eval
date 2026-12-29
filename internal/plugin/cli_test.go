package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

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
	setupTest(t)
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	ready := make(chan struct{}, 1)
	closed := make(chan struct{}, 1)
	stream := streamHost(func(method string, payload any) (json.RawMessage, error) {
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
		_, _, err := askCLI(ctx, codexExecutable(), credential{ID: "stalled", Provider: "codex", Source: credentialSourceFile}, "gpt-5.5", "low", "ciallo", nil)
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
