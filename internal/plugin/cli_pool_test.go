package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestCLILimits(t *testing.T) {
	for raw, want := range map[string]int{"": 4, "0": 4, "9": 4, "bad": 4, "-1": 4, " 2 ": 2, "1": 1, "8": 8} {
		pool := newCLIPool(raw)
		if cap(pool.slots) != want || pool.queueTimeout != 180*time.Second || pool.turnTimeout != 60*time.Second {
			t.Fatalf("bad limits for %q", raw)
		}
	}
}

func TestCLIBatchSharesSlots(t *testing.T) {
	pool := newCLIPool("")
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	var active, peak, completed atomic.Int32
	var all sync.WaitGroup
	start := make(chan struct{})
	reached := make(chan struct{}, 1)
	for range 26 {
		all.Add(1)
		go func() {
			defer all.Done()
			_, _, err := pool.run(ctx, nil, pool.turnTimeout, func(ctx context.Context) (modelResponse, int, error) {
				n := active.Add(1)
				defer active.Add(-1)
				for v := peak.Load(); v < n && !peak.CompareAndSwap(v, n); v = peak.Load() {
				}
				if n == 4 {
					select {
					case reached <- struct{}{}:
					default:
					}
				}
				select {
				case <-start:
				case <-ctx.Done():
					return modelResponse{}, 0, ctx.Err()
				}
				completed.Add(1)
				return modelResponse{}, 1, nil
			})
			if err != nil {
				t.Error(err)
			}
		}()
	}
	select {
	case <-reached:
	case <-ctx.Done():
		t.Error("did not reach concurrency 4")
	}
	close(start)
	all.Wait()
	if peak.Load() != 4 || completed.Load() != 26 || len(pool.slots) != 0 {
		t.Fatalf("peak=%d finished=%d remaining=%d", peak.Load(), completed.Load(), len(pool.slots))
	}
}

func TestCLIQueueCancellation(t *testing.T) {
	pool := newCLIPool("1")
	pool.slots <- struct{}{}
	p := &progress{}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, _, err := pool.run(ctx, p, pool.turnTimeout, func(context.Context) (modelResponse, int, error) {
			t.Error("cancelled turn started")
			return modelResponse{}, 0, nil
		})
		done <- err
	}()
	for {
		mu.Lock()
		queued := p.Queued
		mu.Unlock()
		if queued || ctx.Err() != nil {
			break
		}
		time.Sleep(time.Millisecond)
	}
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) || p.Queued || len(pool.slots) != 1 {
		t.Fatalf("queue cancellation: %v", err)
	}
}

func TestCLIQueueExpirySkipsBatch(t *testing.T) {
	setupTest(t)
	old := cliPool
	cliPool = newCLIPool("1")
	t.Cleanup(func() { cliPool = old })
	cliPool.queueTimeout = 25 * time.Millisecond
	cliPool.slots <- struct{}{}
	bin := t.TempDir() + "/codex"
	if err := os.WriteFile(bin, []byte("not an executable image"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CPA_CANDY_CODEX_BIN", bin)
	hostCall = func(method string, payload any) (json.RawMessage, error) {
		if method == "host.auth.models" {
			return json.RawMessage(`{"credentials":[]}`), nil
		}
		if method != "host.auth.list" {
			t.Error("unexpected host call: " + method)
		}
		return json.RawMessage(`{"files":[{"id":"queued","provider":"codex"}]}`), nil
	}
	resp := candyRunResponse([]byte(`{"runner":"codex_cli","method":"ciallo","all":true,"model":"gpt-5.5","runs":3}`))
	if resp.StatusCode != 200 {
		t.Fatalf("start failed: %d", resp.StatusCode)
	}
	tasks.Wait()
	rows := records.Candies["queued"]
	if len(rows) != 1 || rows[0].Status != "skipped" || rows[0].Attempts != 0 || rows[0].Verdict != "" || rows[0].Error != errCLIQueueTimeout.Error() {
		t.Fatalf("unexpected queue result: %+v", rows)
	}
	for _, run := range []func([]byte) managementResponse{fingerprintRunResponse, audioRunResponse, pelicanRunResponse} {
		resp := run([]byte(`{"runner":"codex_cli","all":true,"model":"gpt-5.5","variant":"original","concurrency":3}`))
		if resp.StatusCode != 200 {
			t.Fatalf("start failed: %d", resp.StatusCode)
		}
		tasks.Wait()
	}
	for _, r := range []record{records.Audios["queued"][0].record, records.Pelicans["queued"][0].record, records.Fingerprints["queued"][0].record} {
		if r.Runner != cliRunner || r.Status != "skipped" || r.Error != errCLIQueueTimeout.Error() {
			t.Fatalf("queue timeout: %+v", r)
		}
	}
	if len(running) != 0 || len(cliPool.slots) != 1 {
		t.Fatal("leaked job or released another task's slot")
	}
}

func TestCLITurnTimeoutHoldsSlotUntilCleanup(t *testing.T) {
	pool := newCLIPool("1")
	pool.turnTimeout = 30 * time.Millisecond
	pool.queueTimeout = 30 * time.Millisecond
	release := make(chan struct{})
	var unblock sync.Once
	defer func() { unblock.Do(func() { close(release) }); tasks.Wait() }()
	_, _, err := pool.run(t.Context(), nil, pool.turnTimeout, func(ctx context.Context) (modelResponse, int, error) {
		<-release // simulate a host call that cannot be cancelled until the stream opens
		return modelResponse{Answer: "late"}, 1, nil
	})
	if !errors.Is(err, errCLITurnTimeout) || len(pool.slots) != 1 {
		t.Fatalf("early release: %v", err)
	}
	if err = pool.acquire(t.Context(), nil); !errors.Is(err, errCLIQueueTimeout) {
		t.Fatalf("stalled slot reused: %v", err)
	}
	unblock.Do(func() { close(release) })
	tasks.Wait()
	if len(pool.slots) != 0 {
		t.Fatal("late callback held slot")
	}
}

func TestCLIBatchExecutable(t *testing.T) {
	if os.Getenv("CPA_CANDY_BENCH_CLI") != "1" {
		t.Skip("opt-in 12 process batch")
	}
	setupTest(t)
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	const count = 12
	seen := sync.Map{}
	hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
		if method == "host.auth.models" {
			return json.RawMessage(`{"credentials":[]}`), nil
		}
		if method == "host.auth.list" {
			files := []credential{}
			for i := range count {
				files = append(files, credential{ID: fmt.Sprintf("account-%d", i), Provider: "codex"})
			}
			return json.Marshal(map[string]any{"files": files})
		}
		if method != "host.model.execute_stream" {
			return nil, fmt.Errorf("unexpected call")
		}
		id := payload.(map[string]any)["auth_id"].(string)
		if _, exists := seen.LoadOrStore(id, true); exists {
			t.Error("duplicate account")
		}
		time.Sleep(time.Second)
		return mockModelResponse("Ciallo " + id), nil
	})
	start := time.Now()
	resp := candyRunResponse([]byte(`{"runner":"codex_cli","method":"ciallo","all":true,"model":"gpt-5.5","effort":"low","runs":1}`))
	if resp.StatusCode != 200 {
		t.Fatalf("start failed: %d", resp.StatusCode)
	}
	tasks.Wait()
	for i := range count {
		id := fmt.Sprintf("account-%d", i)
		if rows := records.Candies[id]; len(rows) != 1 || rows[0].Answer != "Ciallo "+id || rows[0].Attempts != 1 || rows[0].Verdict != "pass" {
			t.Fatalf("wrong answer for %s: %+v", id, rows)
		}
	}
	if files, err := os.ReadDir(dir); err != nil || len(files) > 0 {
		t.Fatal("incomplete batch cleanup")
	}
	t.Logf("batch size=%d concurrency=%d elapsed=%s", count, cap(cliPool.slots), time.Since(start))
}

func TestCLILaunchFailureIsNotGraded(t *testing.T) {
	setupTest(t)
	auth := credential{ID: "local", Provider: "codex", Source: credentialSourceFile}
	for _, method := range []string{"ciallo", "candy"} {
		r := evaluateReply(t.Context(), auth, "gpt-5.5", "low", method, t.TempDir()+"/missing", nil)
		if r.Runner != cliRunner || r.Status != "skipped" || r.Verdict != "" || r.Attempts != 0 || r.Error != errCLIIncomplete.Error() {
			t.Fatalf("unexpected CLI launch failure: %+v", r)
		}
	}
}

func TestCLIExpiredTurnIsNotGraded(t *testing.T) {
	setupTest(t)
	old := cliPool
	cliPool = newCLIPool("1")
	t.Cleanup(func() { cliPool = old })
	cliPool.turnTimeout = time.Nanosecond
	auth := credential{ID: "timeout", Provider: "codex", Source: credentialSourceFile}
	for _, method := range []string{"ciallo", "candy"} {
		r := evaluateReply(t.Context(), auth, "gpt-5.5", "low", method, t.TempDir()+"/unstarted", nil)
		if r.Status != "skipped" || r.Verdict != "" || r.Error != errCLITurnTimeout.Error() || r.Attempts != 0 {
			t.Fatalf("unexpected timeout result: %+v", r)
		}
	}
	tasks.Wait()
	if len(cliPool.slots) != 0 {
		t.Fatal("slot left occupied")
	}
}
