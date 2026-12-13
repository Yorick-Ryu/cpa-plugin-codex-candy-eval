package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
)

const siwcTimeout = time.Minute
const siwcOffMessage = "请先开启「使用 SIWC」；关闭时 CPA 会使用原始 Codex 通道，无法进行 SIWC 检测"

func siwcRunResponse(body []byte) managementResponse {
	var req runRequest
	if json.Unmarshal(body, &req) != nil {
		return jsonError(http.StatusBadRequest, "请求格式错误")
	}
	req.Model = strings.TrimSpace(req.Model)
	if !validModelName(req.Model, false) {
		return jsonError(http.StatusBadRequest, "请选择模型")
	}
	return startCodexProbe("siwc", req, evaluateSIWC, &records.SIWC)
}

func evaluateSIWC(ctx context.Context, auth credential, model string) probeRecord {
	started := time.Now()
	r := probeRecord{record: newRecord(model, started)}
	// Check persisted credentials immediately before selecting the upstream route.
	metadata, err := readCodexMetadata(auth)
	if err != nil {
		r.Status, r.Error = "failed", err.Error()
		return r
	}
	bound, enabled := metadata.siwcState()
	if !bound {
		r.Status, r.Error = "skipped", "凭证尚未绑定 SIWC"
		return r
	}
	if !enabled {
		r.Status, r.Error = "skipped", siwcOffMessage
		return r
	}
	ctx, cancel := context.WithTimeout(ctx, siwcTimeout)
	defer cancel()
	// No Codex client markers or Responses Lite context: those select the outer OAuth partition.
	body := map[string]any{
		"model": model, "store": false, "stream": true,
		"input": []map[string]string{{"role": "user", "content": "Reply with OK."}},
	}
	out, err := executeResponse(ctx, auth, model, body, http.Header{
		"Content-Type": {"application/json"}, "Accept": {"text/event-stream"},
		"User-Agent": {"cpa-siwc-check/" + pluginVersion},
	})
	r.DurationMS = time.Since(started).Milliseconds()
	r.usage = out.tokenUsage()
	if err == nil && out.completed() {
		r.Status = "available"
		return r
	}
	r.setProbeError(out, err)
	r.Status = "failed"
	switch r.Code {
	case "subscription_sharing_user_not_eligible":
		r.Status = "restricted"
	case "subscription_sharing_usage_limit_exceeded":
		r.Status = "limited"
	case "subscription_sharing_invalid_user":
		r.Status = "auth_error"
	}
	if r.Status == "failed" {
		switch r.HTTPStatus {
		case 401:
			r.Status = "auth_error"
		case 429:
			r.Status = "limited"
		}
	}
	if r.Error == "" {
		r.Error = "请求未完成，无法判断 SIWC 是否可用"
	}
	if errors.Is(err, context.DeadlineExceeded) {
		r.Error = "SIWC 检测超时，请稍后重试"
	}
	return r
}
