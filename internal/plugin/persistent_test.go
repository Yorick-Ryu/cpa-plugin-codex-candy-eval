package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

const rejectedEffort = "Unsupported value: 'disabled' is not supported with the 'gpt-6.3-astra' model. Supported values are: 'none', 'low', 'medium', 'high', 'xhigh', and 'max'."

func TestPersistentProbe(t *testing.T) {
	rejection := `{"code":"unsupported_value","param":"reasoning.effort","message":"` + rejectedEffort + `"}`
	for _, tc := range []struct {
		name       string
		httpStatus int
		raw, want  string
	}{
		{"completed", 0, `{"status":"completed","usage":{"input_tokens":12,"output_tokens":1}}`, "accepted"},
		{"rejected", 400, `{"error":` + rejection + `}`, "suspected"},
		{"typographic quotes", 400, "Unsupported value: ‘disabled’ is not supported with the ‘gpt-6.3-astra’ model.", "suspected"},
		{"failed event", 0, `{"type":"response.failed","response":{"error":` + rejection + `}}`, "suspected"},
		{"error event", 0, `{"type":"error","error":` + rejection + `}`, "suspected"},
		{"auth", 401, rejection, "auth_error"},
		{"quota", 429, rejection, "limited"},
		{"rate limit event", 0, `{"type":"error","code":"rate_limit_exceeded","message":"Too many requests"}`, "limited"},
		{"overload", 503, rejection, "inconclusive"},
		{"other parameter", 400, strings.Replace(rejection, "reasoning.effort", "verbosity", 1), "inconclusive"},
		{"other model", 400, strings.Replace(rejection, "6.3-astra", "6.1-sol", 1), "inconclusive"},
		{"other effort", 400, strings.Replace(rejection, "disabled", "max", 1), "inconclusive"},
		{"unsupported model", 400, `{"error":{"code":"model_not_found","message":"Model not found"}}`, "inconclusive"},
		{"local validation", 400, `{"error":{"message":"unsupported reasoning effort: disabled"}}`, "inconclusive"},
		{"rewritten effort", 0, `{"status":"completed","reasoning":{"effort":"low"}}`, "inconclusive"},
		{"different model", 0, `{"status":"completed","model":"other"}`, "inconclusive"},
		{"created alone", 0, `{"type":"response.created","response":{"status":"in_progress"}}`, "inconclusive"},
		{"incomplete", 0, `{"status":"incomplete"}`, "inconclusive"},
		{"assistant text", 0, `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"` + rejectedEffort + `"}]}]}`, "accepted"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			setupTest(t)
			calls := 0
			hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
				if method != "host.model.execute_stream" {
					t.Fatalf("unexpected call %s", method)
				}
				calls++
				req := payload.(map[string]any)
				body := mustDecode[map[string]any](req["body"].([]byte))
				if req["auth_id"] != "chosen" || req["forced_provider"] != "codex" || req["model"] != "gpt-6.3-astra" || body["model"] != req["model"] ||
					req["headers"].(http.Header).Get("User-Agent") != codexUserAgent || body["reasoning"].(map[string]any)["effort"] != "disabled" ||
					body["store"] != false || body["stream"] != true || len(body["input"].([]any)) != 1 || body["tools"] != nil {
					t.Fatal("expected a short pinned Codex request with disabled effort")
				}
				if tc.httpStatus != 0 {
					return nil, &EnvelopeError{HTTPStatus: tc.httpStatus, Message: tc.raw}
				}
				return json.RawMessage(tc.raw), nil
			})
			r := evaluatePersistent(context.Background(), credential{ID: "chosen", Provider: "codex", UseSIWC: true}, persistentModel)
			if calls != 1 || r.Status != tc.want || r.HTTPStatus != tc.httpStatus {
				t.Fatalf("calls=%d record=%+v", calls, r)
			}
			if tc.name == "completed" && (r.InputTokens != 12 || r.OutputTokens != 1) {
				t.Fatal("lost usage")
			}
			if tc.name == "rejected" && (r.Code != "unsupported_value" || r.Param != "reasoning.effort" || r.Error != rejectedEffort) {
				t.Fatal("lost rejection details")
			}
		})
	}
}

func TestPersistentClosesConfirmedStream(t *testing.T) {
	setupTest(t)
	reads, closes := 0, 0
	hostCall = func(method string, _ any) (json.RawMessage, error) {
		switch method {
		case "host.model.execute_stream":
			return json.RawMessage(`{"stream_id":"probe"}`), nil
		case "host.model.stream_read":
			reads++
			if reads > 2 {
				return nil, fmt.Errorf("unexpected read after confirmed effort")
			}
			part := []string{`data: {"type":"response.created","response":{"status":"in_progress","model":"gpt-6.3-astra",`, `"reasoning":{"effort":"disabled"}}}`}[reads-1]
			return json.Marshal(map[string]any{"payload": []byte(part)})
		case "host.model.stream_close":
			closes++
			return nil, nil
		}
		return nil, fmt.Errorf("unexpected %s", method)
	}
	r := evaluatePersistent(context.Background(), credential{ID: "chosen", Provider: "codex"}, persistentModel)
	if reads != 2 || closes != 1 || r.Status != "accepted" {
		t.Fatalf("reads=%d closes=%d record=%+v", reads, closes, r)
	}
}

func TestPersistentRoutesAndHistory(t *testing.T) {
	setupTest(t)
	for _, body := range []string{`{`, `{"model":"other"}`, `{"effort":"persistent"}`} {
		if persistentRunResponse([]byte(body)).StatusCode != 400 {
			t.Fatalf("accepted invalid request %s", body)
		}
	}
	hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
		switch method {
		case "host.auth.list":
			return json.RawMessage(`{"files":[{"id":"a","provider":"codex"},{"id":"b","provider":"codex"},{"id":"off","provider":"codex","disabled":true},{"id":"other","provider":"claude"},{"id":"supplier","source":"config","provider":"codex"}]}`), nil
		case "host.model.execute_stream":
			if id := payload.(map[string]any)["auth_id"]; id != "a" {
				t.Errorf("unexpected credential %v", id)
			}
			return nil, &EnvelopeError{HTTPStatus: 400, Message: rejectedEffort}
		default:
			return nil, fmt.Errorf("unexpected %s", method)
		}
	})
	records.SIWC.add("a", probeRecord{record: record{Status: "available"}})
	run := handleManagement(managementRequest{Method: "POST", Path: managementBase + "/persistent/run", Body: []byte(`{"all":true,"model_catalog":{"a":["gpt-6.3-astra"],"b":["other"]}}`)})
	tasks.Wait()
	if run.StatusCode != 200 || mustDecode[runSummary](run.Body) != (runSummary{Started: 1, Skipped: 1}) {
		t.Fatalf("run %s", run.Body)
	}
	records = emptyState()
	loadState()
	if len(records.Persistent) != 2 || records.Persistent["a"][0].Status != "suspected" || records.Persistent["b"][0].Status != "skipped" {
		t.Fatalf("history: %+v", records.Persistent)
	}
	if state := stateResponse(); !strings.Contains(string(state.Body), `"persistent":[{"id":`) {
		t.Fatal("missing history in state")
	}
	cleared := handleManagement(managementRequest{Method: "DELETE", Path: managementBase + "/persistent/records"})
	if cleared.StatusCode != 200 || len(records.Persistent) != 0 || len(records.SIWC["a"]) != 1 {
		t.Fatal("history not isolated")
	}
	old, _, err := readState([]byte(`{"schema_version":3,"siwc":{"a":[{"status":"available"}]}}`))
	if err != nil || old.Persistent == nil || len(old.SIWC["a"]) != 1 {
		t.Fatal("failed to load old schema 3 history")
	}
}

func TestPersistentCancel(t *testing.T) {
	setupTest(t)
	started := make(chan struct{})
	hostCall = streamHost(func(method string, _ any) (json.RawMessage, error) {
		switch method {
		case "host.auth.list":
			return json.RawMessage(`{"files":[{"id":"a","provider":"codex"}]}`), nil
		case "host.model.execute_stream":
			close(started)
			return nil, nil
		}
		return nil, fmt.Errorf("unexpected %s", method)
	})
	body := []byte(`{"credential_ids":["a"]}`)
	if run := persistentRunResponse(body); run.StatusCode != 200 {
		t.Fatal(string(run.Body))
	}
	<-started
	if busy := persistentRunResponse(body); mustDecode[runSummary](busy.Body).Busy != 1 {
		t.Error("concurrent probe was not blocked")
	}
	cancelResponse(body)
	tasks.Wait()
	if len(records.Persistent) != 0 || len(running) != 0 {
		t.Fatal("cancelled probe persisted a result or remained busy")
	}
}
