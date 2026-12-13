package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
)

type probeRecord struct {
	record
	Code       string `json:"code,omitempty"`
	Param      string `json:"param,omitempty"`
	HTTPStatus int    `json:"http_status,omitempty"`
}

// Dereference the destination under mu so clearing history during a run cannot detach it.
func startCodexProbe(test string, req runRequest, evaluate func(context.Context, credential, string) probeRecord, dest *history[probeRecord]) managementResponse {
	auths, err := selectedCredentials(req.CredentialIDs, req.All)
	if err != nil {
		return jsonError(http.StatusBadGateway, err.Error())
	}
	auths = slices.DeleteFunc(auths, func(auth credential) bool {
		return auth.Source != credentialSourceFile || auth.Provider != "codex"
	})
	return startCredentialRuns(test, req, auths, 1, func(id string) {
		dest.add(id, probeRecord{record: skippedRecord(req.Model)})
	}, func(ctx context.Context, auth credential, p *progress) {
		if ctx.Err() != nil {
			return
		}
		r := evaluate(ctx, auth, req.Model)
		mu.Lock()
		defer mu.Unlock()
		if ctx.Err() != nil {
			return
		}
		dest.add(auth.ID, r)
		p.Done++
		_ = saveStateLocked()
	})
}

func (r *probeRecord) setProbeError(out responseBody, err error) {
	message := string(out.Error)
	if err != nil {
		message = err.Error()
		var envelope *EnvelopeError
		if errors.As(err, &envelope) {
			message, r.HTTPStatus = envelope.Message, envelope.HTTPStatus
		}
	}
	r.Code, r.Error, r.Param = probeErrorDetails(message)
}

// CPA may return a flat error, an error envelope or an SSE error with a transport prefix.
func probeErrorDetails(message string) (code, detail, param string) {
	var data struct {
		Param   string          `json:"param"`
		Code    string          `json:"code"`
		Message string          `json:"message"`
		Detail  string          `json:"detail"`
		Error   json.RawMessage `json:"error"`
	}
	if i := strings.IndexByte(message, '{'); i >= 0 && json.Unmarshal([]byte(message[i:]), &data) == nil {
		if len(data.Error) > 0 && string(data.Error) != "null" {
			return probeErrorDetails(string(data.Error))
		}
		if data.Message == "" {
			data.Message = data.Detail
		}
		return truncate(data.Code, 120), truncate(data.Message, 500), truncate(data.Param, 120)
	}
	if strings.TrimSpace(message) == "null" {
		return "", "", ""
	}
	return "", truncate(message, 500), ""
}
