package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"

	"cpa-codex-candy-eval/internal/fingerprint"
)

func TestCooldownErrorClassification(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want bool
	}{
		{nil, false},
		{&EnvelopeError{Code: "model_cooldown"}, true},
		{fmt.Errorf("wrapped: %w", &EnvelopeError{Code: "host_call_failed", Message: `{"error":{"code":"model_cooldown"}}`, HTTPStatus: 429}), true},
		{&EnvelopeError{Code: "host_call_failed", Message: `{"error":{"code":"rate_limit_exceeded","message":"model_cooldown mentioned"}}`, HTTPStatus: 429}, false},
		{errors.New("model_cooldown"), false},
		{errors.New(`host_call_failed: {"error":{"code":"model_cooldown"`), false},
	} {
		if got := isModelCooldown(tc.err); got != tc.want {
			t.Fatalf("%v: got %t", tc.err, got)
		}
	}
}

func TestHostCooldownResultsAcrossTests(t *testing.T) {
	setupTest(t)
	calls := 0
	hostCall = func(method string, _ any) (json.RawMessage, error) {
		if method == "host.auth.models" {
			return json.RawMessage(`{"credentials":[]}`), nil
		}
		if method == "host.auth.list" {
			return json.RawMessage(`{"files":[{"id":"a","provider":"codex"}]}`), nil
		}
		if method != "host.model.execute_stream" {
			t.Fatalf("unexpected %s", method)
		}
		calls++
		return nil, &EnvelopeError{Code: "host_call_failed", Message: `{"error":{"code":"model_cooldown","reset_seconds":3600}}`, HTTPStatus: 429}
	}
	auth := credential{ID: "a", Provider: "codex"}
	if r := evaluatePelican(context.Background(), auth, pelicanRunRequest{runRequest: runRequest{Model: "m"}}, pelicanVariants[0], nil); r.Status != "skipped" || r.Error != modelCooldownMessage {
		t.Fatalf("pelican: %+v", r)
	}
	response := fingerprintRunResponse([]byte(`{"all":true,"model":"m","concurrency":1}`))
	if response.StatusCode != 200 {
		t.Fatal(string(response.Body))
	}
	tasks.Wait()
	r := records.Fingerprints["a"][0]
	if r.Status != "skipped" || r.Error != modelCooldownMessage || r.Attribution != nil {
		t.Fatalf("detection: %+v", r)
	}
	if calls != 1+fingerprint.ChallengeCount {
		t.Fatalf("cooldown retried: %d calls", calls)
	}
	for _, sample := range r.Samples {
		if sample.Attempts != 1 {
			t.Fatal("cooldown probe retried")
		}
	}
}
