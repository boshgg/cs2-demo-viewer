package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// The browser may select only the version already offered by this process.
// The package location, installation paths and restart flags never come from HTTP.
type updateState struct {
	Supported bool   `json:"supported"`
	Current   string `json:"current"`
	Platform  string `json:"platform"`
	Status    string `json:"status"`
	Token     string `json:"token"`
	Latest    string `json:"latest,omitempty"`
	Notes     string `json:"notes,omitempty"`
	Error     string `json:"error,omitempty"`
	Received  int64  `json:"received,omitempty"`
	Total     int64  `json:"total,omitempty"`
}

type viewerUpdater struct {
	mu      sync.Mutex
	state   updateState
	release viewerRelease
	checked time.Time
	active  int
	plan    updatePlan
	ready   chan *updatePlan
	check   func(context.Context, string, string) (viewerRelease, error)
	stage   func(context.Context, viewerRelease, string, func(int64)) error
}

func newViewerUpdater(exe, address, data, override, after string) *viewerUpdater {
	platform := runtime.GOOS + "/" + runtime.GOARCH
	if platform != "windows/amd64" && platform != "darwin/amd64" && platform != "darwin/arm64" {
		return nil
	}
	name := "cs2-viewer"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	// Only a normal portable installation can update itself. Never replace
	// go run, a symlink, an unrelated binary or a server executable.
	info, err := os.Lstat(exe)
	if err != nil || !info.Mode().IsRegular() || filepath.Base(exe) != name || filepath.Base(filepath.Dir(exe)) != "bin" {
		return nil
	}
	token := make([]byte, 32)
	if _, err := rand.Read(token); err != nil {
		return nil
	}
	state := updateState{Supported: true, Current: appVersion, Platform: platform, Status: "idle", Token: hex.EncodeToString(token)}
	if after == "rollback" {
		state.Status = "error"
		state.Error = "rollback"
	}
	return &viewerUpdater{state: state, plan: updatePlan{exe: exe, original: info, address: address, data: data, override: override}, ready: make(chan *updatePlan), check: checkViewerRelease, stage: stageViewerRelease}
}

func (u *viewerUpdater) beginRequest() bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.state.Status == "restarting" {
		return false
	}
	u.active++
	return true
}
func (u *viewerUpdater) endRequest() {
	u.mu.Lock()
	u.active--
	u.mu.Unlock()
}

func (a *app) handleUpdate(w http.ResponseWriter, r *http.Request) {
	u := a.updates
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if a.hosted != nil || u == nil || err != nil || !net.ParseIP(host).IsLoopback() {
		http.NotFound(w, r)
		return
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		u.mu.Lock()
		state := u.state
		u.mu.Unlock()
		jsonResponse(w, 200, state)
		return
	}
	var input struct {
		Auto    bool   `json:"auto"`
		Version string `json:"version"`
	}
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	dec.DisallowUnknownFields()
	if media != "application/json" || r.Header.Get("Origin") != "http://"+r.Host || r.Header.Get("X-Viewer-Update") != u.state.Token || dec.Decode(&input) != nil || dec.Decode(new(any)) != io.EOF {
		apiError(w, 403, "forbidden")
		return
	}
	state, code := u.request(a, r.URL.Path == "/api/update/install", input.Auto, input.Version)
	jsonResponse(w, code, state)
}

// Runs once per process, not once per tab. Opening another workspace won't
// contact GitHub again. Explicit checks bypass the background check interval.
func (u *viewerUpdater) request(a *app, install, auto bool, version string) (updateState, int) {
	u.mu.Lock()
	defer u.mu.Unlock()
	s := &u.state
	switch s.Status {
	case "checking", "downloading", "installing", "restarting":
		return *s, 202
	}
	if !install && auto && time.Since(u.checked) < 6*time.Hour {
		return *s, 200
	}
	if install && (s.Status != "available" || version != u.release.Version || !newerReleaseVersion(version, s.Current)) {
		result := *s
		result.Status = "error"
		result.Error = "stale"
		return result, 409
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.ctx.Err() != nil {
		return *s, 503
	}
	s.Error = ""
	s.Received = 0
	if install {
		if u.busyLocked(a) {
			s.Status = "error"
			s.Error = "busy"
			return *s, 409
		}
		s.Status = "downloading"
	} else {
		s.Status = "checking"
		s.Latest, s.Total, s.Notes = "", 0, ""
		u.checked = time.Now()
	}
	a.wg.Add(1)
	go func() {
		defer a.wg.Done()
		if install {
			u.install(a)
			return
		}
		release, err := u.check(a.ctx, u.state.Current, u.state.Platform)
		u.mu.Lock()
		defer u.mu.Unlock()
		if err != nil {
			u.failLocked(err)
			return
		}
		u.release = release
		s.Latest, s.Total, s.Notes = release.Version, release.Size, release.Notes
		s.Status = "current"
		if newerReleaseVersion(s.Latest, s.Current) {
			s.Status = "available"
		}
	}()
	return *s, 202
}

// Caller holds both u.mu and a.mu. Check twice, because a user may start
// parsing a demo in another tab while the release is being downloaded.
func (u *viewerUpdater) busyLocked(a *app) bool {
	if u.active > 0 || a.scanning || len(a.pending) > 0 || len(a.slots) > 0 || len(a.insightsGate) > 0 || len(a.analysisUpgradeGate) > 0 {
		return true
	}
	for _, j := range a.jobs {
		j.mu.Lock()
		busy := j.Status == "queued" || j.Status == "parsing" || j.reparseStage != nil
		j.mu.Unlock()
		if busy {
			return true
		}
	}
	return false
}

func (u *viewerUpdater) failLocked(err error) {
	code := "write"
	switch {
	case errors.Is(err, errUpdateNetwork):
		code = "network"
	case errors.Is(err, errUpdateRateLimit):
		code = "rate_limit"
	case errors.Is(err, errUpdateAsset):
		code = "missing_asset"
	case errors.Is(err, errUpdateInvalid):
		code = "invalid"
	}
	u.state.Status, u.state.Error = "error", code
}

func (u *viewerUpdater) install(a *app) {
	plan := u.plan
	release := u.release
	dir, err := os.MkdirTemp(filepath.Dir(plan.exe), ".viewer-update-")
	if err == nil {
		defer func() {
			if dir != "" {
				os.RemoveAll(dir)
			}
		}()
		err = u.stage(a.ctx, release, dir, func(n int64) {
			u.mu.Lock()
			u.state.Received = n
			if n >= release.Size {
				u.state.Status = "installing"
			}
			u.mu.Unlock()
		})
	}
	if err == nil {
		plan.dir, plan.version = dir, release.Version
		err = plan.verify(a.ctx)
	}
	u.mu.Lock()
	if err != nil {
		u.failLocked(err)
		u.mu.Unlock()
		return
	}
	a.mu.Lock()
	if u.busyLocked(a) || a.ctx.Err() != nil {
		u.state.Status, u.state.Error = "error", "busy"
		a.mu.Unlock()
		u.mu.Unlock()
		return
	}
	// Prevent new API work before releasing the library mutex.
	// A directory chosen in the UI supersedes a startup override.
	if plan.override != "" {
		plan.override = a.demoDir
	}
	u.state.Status = "restarting"
	a.mu.Unlock()
	u.mu.Unlock()
	select {
	case u.ready <- &plan:
		dir = "" // ownership passes to restart after app.close has joined this worker
	case <-a.ctx.Done():
	}
}

// Keep the same browser origin even when the preferred port was occupied.
func (p *updatePlan) arguments() []string {
	args := []string{"-port", strings.TrimPrefix(p.address, "http://127.0.0.1:"), "-data-dir", p.data}
	if p.override != "" {
		args = append(args, "-demo-dir", p.override)
	}
	return args
}
