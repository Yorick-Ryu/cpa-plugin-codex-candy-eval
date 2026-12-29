package plugin

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
)

func TestCLIAppServerAudio(t *testing.T) {
	if os.Getenv("CPA_CANDY_TEST_CLI") != "1" {
		t.Skip("requires installed CLI")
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
		{"gpt-6.3-astra", "skipped", true, 0},
	} {
		t.Run(tc.status, func(t *testing.T) {
			setupTest(t)
			dir := t.TempDir()
			t.Setenv("TMPDIR", dir)
			var calls atomic.Int32
			hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
				switch method {
				case "host.auth.list":
					return json.RawMessage(`{"files":[{"id":"a","auth_index":"idx","provider":"codex"},{"id":"o","provider":"other"}]}`), nil
				case "host.auth.get":
					if tc.useSIWC {
						return json.RawMessage(`{"json":{"use_siwc":true}}`), nil
					}
					return json.RawMessage(`{"json":{}}`), nil
				case "host.model.execute_stream":
					calls.Add(1)
					req := payload.(map[string]any)
					headers := req["headers"].(http.Header)
					if req["auth_id"] != "a" || !strings.HasPrefix(headers.Get("User-Agent"), pluginID+"/") || headers.Get("Authorization") != "" {
						t.Error("unexpected client or credential")
					}
					body, prompt := sentTurn(payload)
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
