package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
)

const persistentModel = "gpt-6.3-astra"
const persistentEffort = "disabled"

func persistentRunResponse(body []byte) managementResponse {
	var req struct {
		runRequest
		Effort string `json:"effort"`
	}
	if json.Unmarshal(body, &req) != nil {
		return jsonError(http.StatusBadRequest, "请求格式错误")
	}
	if (req.Model != "" && req.Model != persistentModel) || (req.Effort != "" && req.Effort != persistentEffort) {
		return jsonError(http.StatusBadRequest, "Persistent 检测仅支持 "+persistentModel+" 和 disabled")
	}
	req.Model = persistentModel
	return startCodexProbe("persistent", req.runRequest, evaluatePersistent, &records.Persistent)
}

// A bare stream ID or HTTP 200 can still be followed by an error event.
func persistentAccepted(out responseBody) bool {
	return out.Status == "in_progress" && out.Model == persistentModel &&
		out.Reasoning.Effort == persistentEffort && (len(out.Error) == 0 || string(out.Error) == "null")
}

func evaluatePersistent(ctx context.Context, auth credential, model string) probeRecord {
	started := time.Now()
	r := probeRecord{record: newRecord(model, started)}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	// Use the original Codex route even for accounts with SIWC enabled.
	body := map[string]any{
		"model": model, "stream": true, "store": false,
		"reasoning":    map[string]string{"effort": persistentEffort},
		"instructions": "Reply with OK.",
		"input":        []map[string]string{{"role": "user", "content": "Hi"}},
	}
	out, err := executeResponseUntil(ctx, auth, model, body, http.Header{
		"Content-Type": {"application/json"}, "Accept": {"text/event-stream"},
		"User-Agent": {codexUserAgent}, "Originator": {"codex-tui"},
	}, persistentAccepted)
	r.DurationMS, r.usage = time.Since(started).Milliseconds(), out.tokenUsage()
	r.Status = "inconclusive"
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		r.Error = "Persistent 检测超时，请稍后重试"
		return r
	}
	if err == nil && (persistentAccepted(out) || out.completed()) {
		if (out.Model != "" && out.Model != model) || (out.Reasoning.Effort != "" && out.Reasoning.Effort != persistentEffort) {
			r.Error = "上游返回的模型或推理强度与检测参数不一致"
		} else {
			r.Status = "accepted"
		}
		return r
	}
	r.setProbeError(out, err)
	switch {
	case r.HTTPStatus == 401 || r.HTTPStatus == 403 || r.Code == "invalid_api_key" || r.Code == "invalid_token":
		r.Status = "auth_error"
	case r.HTTPStatus == 429 || r.Code == "rate_limit_exceeded" || r.Code == "insufficient_quota" || r.Code == "usage_limit_reached":
		r.Status = "limited"
	case persistentRejection(r):
		r.Status = "suspected"
	}
	if r.Error == "" {
		r.Error = "上游未确认是否支持 Persistent"
	}
	return r
}

// Match only the model-specific upstream rejection, never a generic validation error.
func persistentRejection(r probeRecord) bool {
	if r.HTTPStatus != 0 && r.HTTPStatus != http.StatusBadRequest {
		return false
	}
	if r.Param != "" && r.Param != "reasoning.effort" {
		return false
	}
	if r.Code != "" && r.Code != "unsupported_value" && r.Code != "invalid_request_error" {
		return false
	}
	text := strings.NewReplacer("‘", "'", "’", "'", "“", "'", "”", "'", "\"", "'").Replace(strings.ToLower(r.Error))
	text = strings.Join(strings.Fields(text), " ")
	const rejection = "unsupported value: '" + persistentEffort + "' is not supported with the '" + persistentModel + "' model"
	return strings.Contains(text, rejection+".") || strings.HasSuffix(text, rejection)
}
