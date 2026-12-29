package plugin

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
)

func TestCLIAudioBridge(t *testing.T) {
	setupTest(t)
	const ua = "codex_exec/test (fixture) (codex_exec; test)"
	b := &cliBridge{
		auth:        credential{ID: "a", Provider: "codex", Source: credentialSourceFile, UseSIWC: true},
		nativeAudio: true, key: "local", model: "m", prompt: audioPrompt, result: make(chan cliResult, 1),
	}
	calls := 0
	hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
		if method != "host.model.execute_stream" {
			t.Fatalf("unexpected audio host call %s", method)
		}
		calls++
		req := payload.(map[string]any)
		if req["auth_id"] != "a" || req["headers"].(http.Header).Get("User-Agent") != ua {
			t.Fatal("audio changed the selected credential or CLI User-Agent")
		}
		return mockModelResponse(audioTones), nil
	})
	body, err := json.Marshal(map[string]any{
		"model": "m", "stream": true,
		"input": []any{map[string]any{"role": "user", "content": []codexContent{
			{Type: "input_text", Text: audioPrompt}, audioContent("codex"),
		}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	send := func(client string) int {
		r := httptest.NewRequest(http.MethodPost, "/v1/responses", bytes.NewReader(body))
		r.Header.Set("Authorization", "Bearer local")
		r.Header.Set("User-Agent", client)
		w := httptest.NewRecorder()
		b.ServeHTTP(w, r)
		return w.Code
	}
	if send(pluginID+"/test") != http.StatusBadRequest || send(ua) != http.StatusOK || calls != 1 {
		t.Fatal("only the CLI request should reach the model")
	}
}

func TestCLIAppServerAudio(t *testing.T) {
	if os.Getenv("CPA_CANDY_TEST_CLI") != "1" {
		t.Skip("requires installed CLI")
	}
	setupTest(t)
	// Use the installed exec client as the reference, including its UA suffix.
	var execUA string
	hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
		if method != "host.model.execute_stream" {
			return nil, errors.New("unexpected method")
		}
		execUA = payload.(map[string]any)["headers"].(http.Header).Get("User-Agent")
		return mockModelResponse("ok"), nil
	})
	auth := credential{ID: "a", Provider: "codex", Source: credentialSourceFile}
	_, _, err := askCLI(t.Context(), codexExecutable(), auth, "gpt-6.3-astra", "", cliTurn{prompt: "hello"}, nil)
	if err != nil || !strings.HasPrefix(execUA, "codex_exec/") {
		t.Fatalf("could not capture the exec User-Agent: %v", err)
	}
	for _, tc := range []struct {
		model, status string
		useSIWC       bool
		calls         int32
	}{
		{"gpt-6.3-astra", "heard", false, 1},
		{"gpt-5.5", "client_omitted", false, 0},
		{"gpt-6.3-astra", "unsupported", false, 1},
		{"gpt-6.3-astra", "unheard", false, 1},
		{"gpt-6.3-astra", "heard", true, 1},
	} {
		name := tc.status
		if tc.useSIWC {
			name += "_with_siwc"
		}
		t.Run(name, func(t *testing.T) {
			setupTest(t)
			dir := t.TempDir()
			t.Setenv("TMPDIR", dir)
			var calls atomic.Int32
			hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
				switch method {
				case "host.auth.list":
					return json.RawMessage(`{"files":[{"id":"a","auth_index":"idx","provider":"codex"},{"id":"o","provider":"other"}]}`), nil
				case "host.auth.get":
					return siwcMetadata(tc.useSIWC), nil
				case "host.model.execute_stream":
					calls.Add(1)
					req := payload.(map[string]any)
					headers := req["headers"].(http.Header)
					if req["auth_id"] != "a" || headers.Get("User-Agent") != execUA || headers.Get("Originator") != "codex_exec" || headers.Get("Authorization") != "" {
						t.Error("unexpected client or credential")
					}
					body, prompt := sentTurn(payload)
					checkCLIAnalytics(t, headers, body)
					input := body["input"].([]any)
					content := input[len(input)-1].(map[string]any)["content"].([]any)
					if prompt != audioPrompt || len(content) != 2 || content[1].(map[string]any)["audio_url"] != audioContent("codex").AudioURL {
						t.Error("missing or altered audio")
					}
					if tc.status == "unsupported" {
						return nil, errors.New("private: " + audioUnsupported)
					}
					if tc.status == "unheard" {
						return mockModelResponse("NO_AUDIO"), nil
					}
					return mockModelResponse(audioTones), nil
				}
				return nil, errors.New("unexpected method")
			})
			var state struct {
				Credentials []credential `json:"credentials"`
			}
			if err := json.Unmarshal(stateResponse().Body, &state); err != nil || len(state.Credentials) == 0 || state.Credentials[0].UseSIWC != tc.useSIWC {
				t.Fatal("unexpected credential state before testing audio")
			}
			resp := audioRunResponse([]byte(`{"all":true,"model":"` + tc.model + `"}`))
			if resp.StatusCode != 200 {
				t.Fatalf("start: %s", resp.Body)
			}
			tasks.Wait()
			records, loaded = emptyState(), false
			loadState()
			rows := records.Audios["a"]
			if len(records.Audios) != 1 || len(rows) != 1 || rows[0].Runner != cliRunner || rows[0].Status != tc.status || calls.Load() != tc.calls || strings.Contains(rows[0].Error, "private") {
				t.Fatalf("rows=%+v calls=%d", rows, calls.Load())
			}
			if files, err := os.ReadDir(dir); err != nil || len(files) != 0 {
				t.Fatal("incomplete app-server cleanup")
			}
		})
	}
}

func TestNativeAudioInput(t *testing.T) {
	valid := []codexContent{{Type: "input_text", Text: audioPrompt}, audioContent("codex")}
	if err := checkNativeAudio(valid); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range [][]codexContent{
		nil, valid[:1], append(valid, valid[1]), {valid[0], {Type: "input_audio", AudioURL: "data:audio/wav;base64,AAAA"}},
		{valid[0], {Type: "input_text", Text: "unexpected"}}, {valid[1], valid[0]},
	} {
		if err := checkNativeAudio(invalid); !errors.Is(err, errCLIIncomplete) {
			t.Fatalf("invalid clip accepted: %v", err)
		}
	}
	if err := checkNativeAudio([]codexContent{valid[0], {Type: "input_text", Text: "audio content omitted because you do not support audio input"}}); !errors.Is(err, errClientOmittedAudio) {
		t.Fatal(err)
	}
}

func TestCLIAudioRunner(t *testing.T) {
	setupTest(t)
	t.Setenv("CPA_CANDY_CODEX_BIN", t.TempDir()+"/missing")
	for _, body := range []string{
		`{"model":"gpt-6.3-astra"}`,
		`{"model":"gpt-6.3-astra","runner":"codex_cli"}`,
	} {
		if audioRunResponse([]byte(body)).StatusCode != http.StatusServiceUnavailable {
			t.Fatal("audio runner did not require the CLI")
		}
	}
	if audioRunResponse([]byte(`{"model":"gpt-6.3-astra","runner":"unknown"}`)).StatusCode != http.StatusBadRequest {
		t.Fatal("accepted unknown runner")
	}
}
