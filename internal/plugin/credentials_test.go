package plugin

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"testing"
	"time"
)

func TestCredentialInventory(t *testing.T) {
	setupTest(t)
	hostCall = func(method string, _ any) (json.RawMessage, error) {
		if method != "host.auth.list" {
			t.Fatalf("unexpected call %s", method)
		}
		return json.RawMessage(`{"files":[
			{"id":"old.json","provider":"codex","source":"file","priority":99},
			{"id":"cooling.json","provider":"codex","source":"file","status":"error","status_message":"quota exhausted","unavailable":true,"next_retry_after":"2999-01-01T00:00:00Z"},
			{"id":"recovered.json","provider":"codex","source":"file","unavailable":true,"next_retry_after":"2000-01-01T00:00:00Z"},
			{"id":"claude.json","type":"claude","source":"file","disabled":true},
			{"id":"runtime","provider":"gemini","source":"memory","label":"secret-key","email":"secret-key","account_type":"api_key","account":"synthetic-secret-key","priority":-3},
			{"id":"configured","provider":"codex","source":"config","runtime_only":true,"account_id":"team-codex","base_url":" https://example.test/v1 ","disabled":true,"unavailable":true,"priority":7},
			{"id":"compat","provider":"openai-compatible-demo","source":"config","runtime_only":true,"label":" Demo ","base_url":"https://compat.test","priority":9},
			{"provider":"codex","name":"missing-id"}]}`), nil
	}
	all, err := credentials()
	if err != nil || len(all) != 7 {
		t.Fatalf("credentials = %+v, %v", all, err)
	}
	for _, auth := range all {
		if want := map[string]int{"old.json": 99, "runtime": -3, "configured": 7, "compat": 9}[auth.ID]; auth.Priority != want {
			t.Fatalf("priority for %s = %d, want %d", auth.ID, auth.Priority, want)
		}
		if auth.ID == "configured" && (!auth.Disabled || auth.Unavailable || auth.Source != "ai_providers" || auth.Name != "team-codex" || auth.Email != "" || auth.BaseURL != "https://example.test/v1" || auth.ProviderName != "") {
			t.Fatalf("config credential: %+v", auth)
		}
		if auth.ID == "compat" && (auth.Source != "ai_providers" || auth.ProviderName != "Demo" || auth.BaseURL != "https://compat.test") {
			t.Fatalf("compat credential: %+v", auth)
		}
		if auth.ID == "runtime" && (auth.Name != "synthe…-key" || auth.Email != "" || auth.ProviderName != "") {
			t.Fatalf("unsafe runtime display: %+v", auth)
		}
		if auth.ID == "cooling.json" && (!auth.Unavailable || auth.StatusMessage != "quota exhausted" || auth.NextRetryAfter.IsZero()) || auth.ID == "recovered.json" && auth.Unavailable {
			t.Fatalf("unavailable state: %+v", auth)
		}
	}
	selected, err := selectedCredentials(nil, true)
	if err != nil || len(selected) != 5 {
		t.Fatalf("selected = %+v, %v", selected, err)
	}
	selected, _ = selectedCredentials([]string{"compat", "configured", "cooling.json"}, false)
	if len(selected) != 2 || selected[0].Provider != "openai-compatible-demo" {
		t.Fatalf("selection = %+v", selected)
	}
}

func TestCredentialListAndModelCatalog(t *testing.T) {
	setupTest(t)
	for _, body := range []string{`null`, `{}`, `{"files":null}`, `{"files":{}}`, `{"files":[]}`} {
		hostCall = func(method string, _ any) (json.RawMessage, error) {
			if method == "host.model.catalog" {
				return json.RawMessage(`{"models":[{"id":"gpt-6.3-astra"},{"id":"gpt-image-1"},{"id":"gpt-6.3-astra"}]}`), nil
			}
			return json.RawMessage(body), nil
		}
		response := stateResponse()
		want := http.StatusBadGateway
		if body == `{"files":[]}` {
			want = http.StatusOK
		}
		if response.StatusCode != want {
			t.Fatalf("body=%s status=%d, want %d", body, response.StatusCode, want)
		}
		if want == http.StatusOK {
			var state struct {
				Models       []string `json:"models"`
				CatalogError string   `json:"catalog_error"`
			}
			if err := json.Unmarshal(response.Body, &state); err != nil || !slices.Equal(state.Models, []string{"gpt-6.3-astra"}) || state.CatalogError != "" {
				t.Fatalf("state = %s", response.Body)
			}
		}
	}

	// Older CPA without host.model.catalog falls back to enabled credentials' host.auth.models.
	hostCall = func(method string, _ any) (json.RawMessage, error) {
		switch method {
		case "host.model.catalog":
			return nil, fmt.Errorf("unsupported host callback")
		case "host.auth.models":
			return json.RawMessage(`{"credentials":[{"id":"on","models":["claude-opus-5.6","vendor/image-gen"]},{"id":"off","models":["disabled-only"]}]}`), nil
		default:
			return nil, fmt.Errorf("unexpected %s", method)
		}
	}
	models, catalogErr := publishedModels([]credential{{ID: "on"}, {ID: "off", Disabled: true}})
	if catalogErr != "" || !slices.Equal(models, []string{"claude-opus-5.6"}) {
		t.Fatalf("fallback models = %v, err = %q", models, catalogErr)
	}

	for _, tc := range []struct {
		model            string
		catalog          []string
		known, supported bool
	}{
		{"alias", nil, false, false},
		{"alias", []string{}, true, false},
		{"alias", []string{"upstream"}, true, false},
		{"prefix/alias", []string{"alias"}, true, false},
		{"prefix/alias", []string{"prefix/alias"}, true, true},
		{"alias(high)", []string{"alias"}, true, true},
		{"alias(high)", []string{"alias(high)"}, true, true},
	} {
		known, supported := credentialSupportsModel(map[string][]string{"a": tc.catalog}, "a", tc.model)
		if known != tc.known || supported != tc.supported {
			t.Errorf("%+v: %v %v", tc, known, supported)
		}
	}
}

func TestCandyPreflightPinnedProvidersAndNone(t *testing.T) {
	setupTest(t)
	hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
		if method == "host.auth.list" {
			return json.RawMessage(`{"files":[{"id":"config","provider":"openai-compatible-demo","source":"config"},{"id":"skip","provider":"claude"},{"id":"unknown","provider":"gemini"},{"id":"off","provider":"codex","disabled":true}]}`), nil
		}
		if method == "host.auth.models" {
			return json.RawMessage(`{"credentials":[{"id":"skip","models":[]},{"id":"config","models":["alias"]}]}`), nil
		}
		if method != "host.model.execute_stream" {
			return nil, fmt.Errorf("unexpected %s", method)
		}
		var req struct {
			ID       string `json:"auth_id"`
			Provider string `json:"forced_provider"`
		}
		raw, _ := json.Marshal(payload)
		_ = json.Unmarshal(raw, &req)
		if (req.ID != "config" || req.Provider != "openai-compatible-demo") && (req.ID != "unknown" || req.Provider != "gemini") {
			t.Errorf("unpinned or skipped request: %+v", req)
		}
		if body, _ := sentTurn(payload); body["reasoning"].(map[string]any)["effort"] != nil {
			t.Error("none sent a reasoning effort")
		}
		return mockModelResponse("21"), nil
	})
	response := candyRunResponse([]byte(`{"all":true,"model":"alias","effort":"none","runs":2}`))
	if string(response.Body) != `{"started":2,"skipped":1,"unchecked":1}` {
		t.Fatalf("run: %s", response.Body)
	}
	tasks.Wait()
	if len(records.Candies["skip"]) != 1 || records.Candies["skip"][0].Status != "skipped" || records.Candies["skip"][0].DurationMS != 0 {
		t.Fatal("skip was executed or not recorded")
	}
	if len(records.Candies["config"]) != 2 || len(records.Candies["unknown"]) != 2 || len(records.Candies["off"]) != 0 {
		t.Fatal("incorrect run scope")
	}
	records.Candies = history[candyRecord]{}
	loadState()
	if records.Candies["skip"][0].Status != "skipped" || records.Candies["config"][0].Status != "correct" {
		t.Fatal("new credential history was not restored")
	}
}

// Older callbacks omit model cooldowns. Even a persisted, future retry deadline
// must not overrule recovery: the host validates the pinned request's live state.
func TestCandyPreflightUsesHostStateInsteadOfCooldownHistory(t *testing.T) {
	for _, liveCooldown := range []bool{false, true} {
		t.Run(fmt.Sprintf("host_cooling_%t", liveCooldown), func(t *testing.T) {
			setupTest(t)
			now := time.Now().UTC()
			old := candyRecord{record: record{Time: now, Model: "gpt-6.1-sol", Status: "failed", Error: `host_call_failed: {"error":{"code":"model_cooldown","reset_seconds":604800}}`}}
			records.Candies["recovered"] = []candyRecord{old, {record: record{Time: now.Add(time.Second), Model: old.Model, Status: "skipped", Error: old.Error}}}
			if err := saveStateLocked(); err != nil {
				t.Fatal(err)
			}
			records.Candies = history[candyRecord]{}
			loadState()
			calls := 0
			hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
				if method == "host.auth.list" {
					return json.RawMessage(`{"files":[{"id":"recovered","provider":"codex","status":"active","unavailable":true,"next_retry_after":"2999-01-01T00:00:00Z","cooldowns":[{"scope":"model","model_key":"gpt-6.1-sol","retry_at":"2999-01-01T00:00:00Z"}]}]}`), nil
				}
				if method == "host.auth.models" {
					return json.RawMessage(`{"credentials":[{"id":"recovered","models":["gpt-6.1-sol"]}]}`), nil
				}
				if method != "host.model.execute_stream" {
					return nil, fmt.Errorf("unexpected host call %s", method)
				}
				var req struct {
					ID string `json:"auth_id"`
				}
				raw, _ := json.Marshal(payload)
				_ = json.Unmarshal(raw, &req)
				if req.ID != "recovered" {
					t.Errorf("unpinned request: %s", req.ID)
				}
				calls++
				if liveCooldown {
					return nil, &EnvelopeError{Code: "host_call_failed", Message: `{"error":{"code":"model_cooldown","reset_seconds":3600}}`, HTTPStatus: 429}
				}
				return mockModelResponse("21"), nil
			})
			response := candyRunResponse([]byte(`{"credential_ids":["recovered"],"model":"gpt-6.1-sol","effort":"low","runs":3}`))
			tasks.Wait()
			if string(response.Body) != `{"started":1}` || calls != map[bool]int{true: 1, false: 3}[liveCooldown] {
				t.Fatalf("run=%s host calls=%d", response.Body, calls)
			}
			results := records.Candies["recovered"]
			if len(results) != 2+calls || results[0].Error != old.Error || results[1].Status != "skipped" {
				t.Fatalf("history changed: %+v", results)
			}
			last := results[len(results)-1]
			if liveCooldown && (last.Error != modelCooldownMessage || last.Status != "skipped" || (last.Status == "correct")) || !liveCooldown && (!(last.Status == "correct") || (last.Status == "skipped") || last.Error != "") {
				t.Fatalf("host result ignored: %+v", last)
			}
		})
	}
}

func TestDetectionPreflightSkipsWithoutRequests(t *testing.T) {
	setupTest(t)
	hostCall = func(method string, _ any) (json.RawMessage, error) {
		if method == "host.auth.models" {
			return json.RawMessage(`{"credentials":[{"id":"a","models":["claude-model"]}]}`), nil
		}
		if method != "host.auth.list" {
			t.Fatalf("skipped detection executed: %s", method)
		}
		return json.RawMessage(`{"files":[{"id":"a","provider":"claude"}]}`), nil
	}
	// A caller-provided catalog cannot override the host eligibility check.
	response := fingerprintRunResponse([]byte(`{"all":true,"model":"gpt-5.6-sol","model_catalog":{"a":["gpt-5.6-sol"]}}`))
	if string(response.Body) != `{"started":0,"skipped":1}` {
		t.Fatalf("response = %s", response.Body)
	}
	if r := records.Fingerprints["a"][0]; r.Status != "skipped" || r.Attribution != nil || r.Samples != nil {
		t.Fatalf("result = %+v", r)
	}
	records.Fingerprints = history[fingerprintRecord]{}
	loadState()
	if records.Fingerprints["a"][0].Status != "skipped" {
		t.Fatal("skip history not persisted")
	}
}

func TestUpdateCredential(t *testing.T) {
	setupTest(t)
	var savedName string
	var savedJSON map[string]json.RawMessage
	rawFile := `{"type":"codex","access_token":"secret","expires_in":9007199254740993,"use_siwc":false,"siwc":{"access_token":"a","refresh_token":"r","client_id":"c"}}`
	hostCall = func(method string, payload any) (json.RawMessage, error) {
		switch method {
		case "host.auth.list":
			return json.RawMessage(`{"files":[
				{"id":"codex.json","name":"codex.json","auth_index":"idx-1","provider":"codex","source":"file"},
				{"id":"unbound.json","name":"unbound.json","auth_index":"idx-2","provider":"codex","source":"file"},
				{"id":"sub/nested.json","name":"nested.json","auth_index":"idx-3","provider":"codex","source":"file"},
				{"id":"claude.json","name":"claude.json","auth_index":"idx-4","provider":"claude","source":"file"},
				{"id":"cfg","provider":"codex","source":"config","runtime_only":true}]}`), nil
		case "host.auth.get":
			switch payload.(map[string]string)["auth_index"] {
			case "idx-1":
				return json.RawMessage(`{"name":"codex.json","json":` + rawFile + `}`), nil
			case "idx-2":
				return json.RawMessage(`{"name":"unbound.json","json":{"type":"codex"}}`), nil
			case "idx-3":
				return json.RawMessage(`{"name":"nested.json","json":{"type":"codex"}}`), nil
			}
		case "host.auth.save":
			req := payload.(map[string]any)
			savedName = req["name"].(string)
			encoded, _ := json.Marshal(req["json"])
			_ = json.Unmarshal(encoded, &savedJSON)
			return json.RawMessage(`{"name":"codex.json","path":"/auths/codex.json"}`), nil
		}
		return nil, fmt.Errorf("unexpected %s", method)
	}
	res := updateCredentialResponse([]byte(`{"id":"codex.json","disabled":true,"use_siwc":true}`))
	if res.StatusCode != http.StatusOK || savedName != "codex.json" ||
		string(savedJSON["disabled"]) != "true" || string(savedJSON["use_siwc"]) != "true" ||
		string(savedJSON["expires_in"]) != "9007199254740993" || string(savedJSON["access_token"]) != `"secret"` {
		t.Fatalf("update = %d %s, saved = %s %v", res.StatusCode, res.Body, savedName, savedJSON)
	}
	for _, tc := range []struct {
		body string
		want int
	}{
		{`{}`, http.StatusBadRequest},
		{`{"id":"missing","disabled":true}`, http.StatusNotFound},
		{`{"id":"cfg","disabled":true}`, http.StatusBadRequest},
		{`{"id":"claude.json","use_siwc":true}`, http.StatusBadRequest},
		{`{"id":"sub/nested.json","disabled":true}`, http.StatusBadRequest},
		{`{"id":"unbound.json","use_siwc":true}`, http.StatusBadRequest},
	} {
		if got := updateCredentialResponse([]byte(tc.body)).StatusCode; got != tc.want {
			t.Errorf("%s: status = %d, want %d", tc.body, got, tc.want)
		}
	}
	updating["codex.json"] = true
	if got := updateCredentialResponse([]byte(`{"id":"codex.json","disabled":true}`)).StatusCode; got != http.StatusConflict {
		t.Fatalf("concurrent credential update = %d, want 409", got)
	}
	delete(updating, "codex.json")
	running["codex.json"] = &progress{Test: "candy"}
	if got := updateCredentialResponse([]byte(`{"id":"codex.json","disabled":true}`)).StatusCode; got != http.StatusConflict {
		t.Fatalf("busy credential update = %d, want 409", got)
	}
}
