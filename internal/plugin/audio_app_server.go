package plugin

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"strings"
)

var errClientOmittedAudio = errors.New("Codex 客户端未发送音频")

// A missing or altered clip must never be forwarded as a hearing test.
func checkNativeAudio(parts []codexContent) error {
	if len(parts) != 2 || parts[0].Type != "input_text" || parts[0].Text != audioPrompt {
		return errCLIIncomplete
	}
	if parts[1].Type == "input_text" && parts[1].Text == "audio content omitted because you do not support audio input" {
		return errClientOmittedAudio
	}
	if parts[1] != audioContent("codex") {
		return errCLIIncomplete
	}
	return nil
}

// Use one ephemeral thread over stdio. The CLI handles the audio input;
// only the local bridge can forward a single, validated turn to CPA.
func runAudioAppServer(ctx context.Context, cmd *exec.Cmd, model string) error {
	// Match codex exec's clientInfo so app-server generates the same User-Agent
	// and Originator, including the installed CLI version in the UA suffix.
	versionCmd := exec.CommandContext(ctx, cmd.Path, "--version")
	versionCmd.Dir, versionCmd.Env, versionCmd.WaitDelay = cmd.Dir, cmd.Env, cmd.WaitDelay
	isolateCLIProcess(versionCmd)
	output, err := versionCmd.Output()
	version, ok := strings.CutPrefix(strings.TrimSpace(string(output)), "codex-cli ")
	if err != nil || !ok || version == "" || strings.ContainsAny(version, " \t\r\n") {
		return errCLIIncomplete
	}

	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	defer out.Close()
	if err = cmd.Start(); err != nil {
		return err
	}
	defer func() {
		// No persistent daemon or following turn. Reap the worker even on a
		// malformed notification, cancellation or unexpected server request.
		_ = cmd.Cancel()
		_ = cmd.Wait()
	}()
	stop := context.AfterFunc(ctx, func() { _ = in.Close(); _ = out.Close() })
	defer stop()
	encoder := json.NewEncoder(in)
	lines := bufio.NewScanner(out)
	lines.Buffer(make([]byte, 64<<10), 4<<20)
	type event struct {
		ID     int             `json:"id"`
		Method string          `json:"method"`
		Error  json.RawMessage `json:"error"`
		Result struct {
			Thread struct {
				ID string `json:"id"`
			} `json:"thread"`
			Turn struct {
				ID string `json:"id"`
			} `json:"turn"`
		} `json:"result"`
		Params struct {
			ThreadID string `json:"threadId"`
			Turn     struct {
				ID     string `json:"id"`
				Status string `json:"status"`
			} `json:"turn"`
		} `json:"params"`
	}
	call := func(id int, method string, params any) (event, error) {
		if err := encoder.Encode(map[string]any{"id": id, "method": method, "params": params}); err != nil {
			return event{}, err
		}
		for lines.Scan() {
			var msg event
			if json.Unmarshal(lines.Bytes(), &msg) != nil || len(msg.Error) > 0 {
				return event{}, errCLIIncomplete
			}
			if msg.ID == id && msg.Method == "" {
				return msg, nil
			}
			if msg.ID != 0 {
				return event{}, errCLIIncomplete
			}
		}
		return event{}, errCLIIncomplete
	}
	_, err = call(1, "initialize", map[string]any{
		"clientInfo":   map[string]string{"name": cliClientName, "version": version},
		"capabilities": map[string]bool{"experimentalApi": true},
	})
	if err != nil {
		return err
	}
	if err = encoder.Encode(map[string]string{"method": "initialized"}); err != nil {
		return err
	}
	thread, err := call(2, "thread/start", map[string]any{
		"ephemeral": true, "cwd": cmd.Dir, "model": model, "modelProvider": "cpa_eval",
		"sandbox": "read-only", "approvalPolicy": "never",
	})
	threadID := thread.Result.Thread.ID
	if err != nil || threadID == "" {
		return errCLIIncomplete
	}
	turn, err := call(3, "turn/start", map[string]any{
		"threadId": threadID,
		"input": []map[string]string{
			{"type": "text", "text": audioPrompt},
			{"type": "audio", "url": audioContent("codex").AudioURL},
		},
	})
	turnID := turn.Result.Turn.ID
	if err != nil || turnID == "" {
		return errCLIIncomplete
	}
	for lines.Scan() {
		var msg event
		if json.Unmarshal(lines.Bytes(), &msg) != nil || msg.ID != 0 {
			return errCLIIncomplete
		}
		if msg.Method == "turn/completed" && msg.Params.ThreadID == threadID && msg.Params.Turn.ID == turnID {
			if msg.Params.Turn.Status == "completed" {
				return nil
			}
			return errCLIIncomplete
		}
	}
	return errCLIIncomplete
}
