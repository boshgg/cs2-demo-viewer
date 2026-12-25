package main

import (
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func updateTestApp(t *testing.T) *app {
	t.Helper()
	assets, err := fs.Sub(webFiles, "web")
	if err != nil {
		t.Fatal(err)
	}
	a := newApp(t.TempDir(), assets)
	t.Cleanup(a.close)
	a.updates = &viewerUpdater{
		state: updateState{Supported: true, Current: "1.2.0", Platform: "windows/amd64", Token: "local-test", Status: "idle"},
		ready: make(chan *updatePlan),
		check: func(context.Context, string, string) (viewerRelease, error) {
			return viewerRelease{Version: "1.3.0", Size: 15}, nil
		},
	}
	return a
}

func updateCall(h http.Handler, method, path, origin, token, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://127.0.0.1:9988"+path, strings.NewReader(body))
	r.RemoteAddr = "127.0.0.1:44444"
	r.Header.Set("Content-Type", "application/json")
	if origin != "" {
		r.Header.Set("Origin", origin)
	}
	if token != "" {
		r.Header.Set("X-Viewer-Update", token)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestUpdateLocalOnly(t *testing.T) {
	a := updateTestApp(t)
	h := a.handler()
	const origin = "http://127.0.0.1:9988"
	for _, path := range []string{"/", "/en/", "/analysis.html", "/en/statistics.html", "/insights.html"} {
		r := updateCall(h, "GET", path, "", "", "")
		if r.Code != 200 || !strings.Contains(r.Body.String(), `src="/update.js"`) || !strings.Contains(r.Body.String(), `href="/update.css"`) {
			t.Fatalf("missing update controls on %s", path)
		}
	}
	for _, v := range []struct{ url, token, body string }{
		{"https://other.invalid", "local-test", "{}"}, {"", "local-test", "{}"}, {origin, "bad", "{}"},
		{origin, "", "{}"}, {origin, "local-test", `{"url":"https://example.org"}`}, {origin, "local-test", "{}{}"},
	} {
		if w := updateCall(h, "POST", "/api/update/check", v.url, v.token, v.body); w.Code != 403 {
			t.Errorf("accepted %v: %d", v, w.Code)
		}
	}
	if w := updateCall(h, "POST", "/api/update/check", origin, "local-test", "{}"); w.Code != 202 {
		t.Fatal(w.Code)
	}
	waitForUpdate(t, a.updates, "available")
	if w := updateCall(h, "POST", "/api/update/check", origin, "local-test", `{"auto":true}`); w.Code != 200 {
		t.Fatal("automatic check not cached")
	}
	if w := updateCall(h, "POST", "/api/update/install", origin, "local-test", `{"version":"1.1.0"}`); w.Code != 409 {
		t.Fatal("downgrade accepted")
	}
	a.mu.Lock()
	a.scanning = true
	a.mu.Unlock()
	if w := updateCall(h, "POST", "/api/update/install", origin, "local-test", `{"version":"1.3.0"}`); w.Code != 409 || !strings.Contains(w.Body.String(), "busy") {
		t.Fatal(w.Code, w.Body.String())
	}
	a.hosted = &hostedSite{base: "/viewer/", origin: "https://boshgg.com", host: "boshgg.com"}
	h = a.handler()
	for _, path := range []string{"/", "/api/update", "/api/update/install"} {
		w := httptest.NewRecorder()
		method := "GET"
		if path == "/api/update/install" {
			method = "POST"
		}
		h.ServeHTTP(w, httptest.NewRequest(method, "https://boshgg.com"+path, nil))
		if strings.Contains(w.Body.String(), "local-test") || strings.Contains(w.Body.String(), "/update.js") || (path != "/" && w.Code < 400) {
			t.Fatalf("update access in hosted mode %s: %d", path, w.Code)
		}
	}
}

func waitForUpdate(t *testing.T, u *viewerUpdater, status string) updateState {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for {
		u.mu.Lock()
		s := u.state
		u.mu.Unlock()
		if s.Status == status {
			return s
		}
		if time.Now().After(deadline) || s.Status == "error" {
			t.Fatalf("expected %s, got %s %s", status, s.Status, s.Error)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestUpdateFailurePreservesViewer(t *testing.T) {
	a := updateTestApp(t)
	u := a.updates
	u.plan.exe = filepath.Join(t.TempDir(), "cs2-viewer.exe")
	if err := os.WriteFile(u.plan.exe, []byte("old"), 0600); err != nil {
		t.Fatal(err)
	}
	u.stage = func(ctx context.Context, r viewerRelease, dir string, progress func(int64)) error {
		progress(8)
		return errUpdateInvalid
	}
	u.request(a, false, false, "")
	waitForUpdate(t, u, "available")
	u.request(a, true, false, "1.3.0")
	if s := waitForUpdate(t, u, "error"); s.Error != "invalid" || s.Received != 8 {
		t.Fatal(s)
	}
	if b, err := os.ReadFile(u.plan.exe); err != nil || string(b) != "old" {
		t.Fatal("old executable changed")
	}
	a.close()
	if entries, err := os.ReadDir(filepath.Dir(u.plan.exe)); err != nil || len(entries) != 1 {
		t.Fatal("staging not cleaned up", err)
	}
}

// Launch the real viewer on a reserved test port with an isolated library.
// No browser, registry registration, network checkout or user data needed.
func TestUpdateRestartAndRollback(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a real viewer executable")
	}
	if runtime.GOOS != "darwin" && runtime.GOOS != "windows" {
		t.Skip("desktop platforms only")
	}
	folder := filepath.Join(t.TempDir(), "Viewer 本地")
	bin := filepath.Join(folder, "bin")
	if err := os.MkdirAll(bin, 0700); err != nil {
		t.Fatal(err)
	}
	name := "cs2-viewer"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	exe := filepath.Join(bin, name)
	if b, err := exec.Command("go", "build", "-o", exe, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v %s", err, b)
	}
	raw, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	write := func(path string, b []byte) {
		t.Helper()
		if err := os.WriteFile(path, b, 0755); err != nil {
			t.Fatal(err)
		}
	}
	meta := filepath.Join(folder, "VERSION.txt")
	data := filepath.Join(folder, "custom data")
	demo := filepath.Join(folder, "demo")
	for _, p := range []string{demo, data} {
		if err := os.MkdirAll(p, 0700); err != nil {
			t.Fatal(err)
		}
		write(filepath.Join(p, "keep"), []byte("keep"))
	}
	for _, kind := range []string{"success", "rollback", "busy"} {
		t.Run(kind, func(t *testing.T) {
			write(meta, []byte("old"))
			l, err := net.Listen("tcp4", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			addr := "http://" + l.Addr().String()
			defer l.Close()
			a := updateTestApp(t)
			u := newViewerUpdater(exe, addr, data, demo, "")
			if u == nil {
				t.Fatal("updater missing")
			}
			a.updates = u
			u.state.Current = "0.0.1"
			u.check = func(context.Context, string, string) (viewerRelease, error) {
				return viewerRelease{Version: appVersion, Size: int64(len(raw))}, nil
			}
			u.stage = func(_ context.Context, r viewerRelease, dir string, progress func(int64)) error {
				if err := os.WriteFile(filepath.Join(dir, name), raw, 0755); err != nil {
					return err
				}
				if kind == "busy" {
					a.mu.Lock()
					a.scanning = true
					a.mu.Unlock()
				}
				progress(r.Size)
				return os.WriteFile(filepath.Join(dir, "VERSION.txt"), []byte(appVersion), 0644)
			}
			u.request(a, false, false, "")
			waitForUpdate(t, u, "available")
			u.request(a, true, false, appVersion)
			if kind == "busy" {
				if s := waitForUpdate(t, u, "error"); s.Error != "busy" {
					t.Fatal(s)
				}
				return
			}
			var p *updatePlan
			select {
			case p = <-u.ready:
			case <-time.After(20 * time.Second):
				t.Fatal("update not prepared")
			}
			a.close()
			if u.beginRequest() {
				t.Fatal("new work permitted during restart")
			}
			if kind == "rollback" {
				write(p.candidate(), []byte("damaged"))
			}
			l.Close()
			child, err := p.replaceAndStart()
			if err != nil {
				t.Fatal(err)
			}
			defer func() { child.cmd.Process.Kill(); <-child.exit }()
			res, err := viewerProbeClient().Get(addr + "/api/update")
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			var state updateState
			if err := json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&state); err != nil {
				t.Fatal(err)
			}
			if state.Current != appVersion || (state.Error == "rollback") != (kind == "rollback") {
				t.Fatalf("unexpected version/state: %s %s", state.Current, state.Error)
			}
			expected := appVersion
			if kind == "rollback" {
				expected = "old"
			}
			for file, want := range map[string]string{meta: expected, filepath.Join(data, "keep"): "keep", filepath.Join(demo, "keep"): "keep"} {
				if b, err := os.ReadFile(file); err != nil || string(b) != want {
					t.Fatalf("%s changed: %s %v", file, b, err)
				}
			}
			if _, err := os.Stat(filepath.Join(data, "library.json")); err != nil {
				t.Fatal(err)
			}
		})
	}
}
