package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestNativeHostedReplayReadsOnlyPublishedOriginalAndExactRound(t *testing.T) {
	a := persistentViewer(t, t.TempDir(), t.TempDir())
	raw := []byte("PBDEMS2\x00round-specific recording")
	j := seedReadyContent(t, a, 1, "match.dem", raw)
	private := seedReadyContent(t, a, 2, "private.dem", []byte("private source"))
	path := filepath.Join(a.demoDir, "match.dem")
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	zipPath := writeTestArchive(t, a.demoDir, "series.zip", testArchiveMember{"match/demo.dem", raw, 0})
	if _, err := a.scanLibrary(); err != nil {
		t.Fatal(err)
	}
	tick := 17731
	writeFixtureGzip(t, j.result, DemoData{ID: j.ID, Rounds: []Round{{Number: 7, Start: 0, StartTick: &tick}, {Number: 9, Start: 23}}})
	a.hosted, _ = newHostedSite("https://site.test", "/viewer/", "")
	h := a.handler()
	request := func(method, id, suffix, byteRange string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://site.test/api/demos/"+id+"/"+suffix, nil)
		r.Header.Set("Range", byteRange)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	for _, c := range []struct {
		path   string
		status int
		needle string
	}{
		{"native-round/7", 200, `"startTick":17731`}, {"native-round/9", 200, `"startTick":null`}, {"native-round/8", 404, ""}, {"native-round/-1", 400, ""},
	} {
		w := request("GET", j.ID, c.path, "")
		if w.Code != c.status || !strings.Contains(w.Body.String(), c.needle) {
			t.Fatal(c, w.Code, w.Body.String())
		}
		if c.status == 200 {
			var m struct {
				ID, SHA256 string
				Size       int64
			}
			if json.Unmarshal(w.Body.Bytes(), &m) != nil || m.ID != j.ID || m.SHA256 != j.contentSHA256 || m.Size != int64(len(raw)) {
				t.Fatal(m)
			}
		}
	}
	for _, endpoint := range []string{"native-round/7", "native-file"} {
		if code := request("GET", private.ID, endpoint, "").Code; code != 404 {
			t.Fatal("private", endpoint, code)
		}
	}
	if code := request("POST", j.ID, "native-play", "").Code; code != 403 {
		t.Fatal("remote launch", code)
	}
	head := request("HEAD", j.ID, "native-file", "")
	if head.Code != 200 || head.Body.Len() != 0 || head.Header().Get("Content-Length") != strconv.Itoa(len(raw)) {
		t.Fatal("HEAD", head.Code, head.Header())
	}
	full := request("GET", j.ID, "native-file", "")
	if full.Code != 200 || !bytes.Equal(full.Body.Bytes(), raw) || full.Header().Get("X-Accel-Buffering") != "no" {
		t.Fatal("full attachment", full.Code)
	}
	// ZIP is an alternative by digest. It must yield just the member and
	// retain range support even after the direct source disappears.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	partial := request("GET", j.ID, "native-file", "bytes=1-5")
	if partial.Code != 206 || !bytes.Equal(partial.Body.Bytes(), raw[1:6]) {
		t.Fatal("ZIP range", partial.Code, partial.Body.String())
	}
	if files, _ := filepath.Glob(filepath.Join(a.root, "extract-*.dem")); len(files) > 0 {
		t.Fatal("stale temporary member")
	}
	if err := os.Remove(zipPath); err != nil {
		t.Fatal(err)
	}
	if code := request("GET", j.ID, "native-file", "").Code; code != 404 {
		t.Fatal("withdrawn", code)
	}
}

func TestNativeDesktopUploadRetentionAndDeduplication(t *testing.T) {
	a := persistentViewer(t, t.TempDir(), t.TempDir())
	raw := []byte("PBDEMS2\x00uploaded original")
	j := seedReadyContent(t, a, 1, "import.dem", raw)
	// An explicit upload can reattach the source to a pre-feature ready cache.
	for i := 0; i < 2; i++ {
		if id := acceptedDemoID(t, submitTestDemo(t, a.handler(), "import.dem", raw)); id != j.ID {
			t.Fatal(id)
		}
	}
	if files, _ := filepath.Glob(filepath.Join(a.root, "upload-*.dem")); len(files) != 1 {
		t.Fatal("expected one retained original", files)
	}
	a.cleanupCompletedUpload(j)
	s, code := a.nativeSelection(j.ID)
	if code != 200 {
		t.Fatal(code)
	}
	source, err := a.nativeDesktopSource(context.Background(), s)
	if err != nil || !nativeDigestMatches(context.Background(), source, j.contentSHA256) {
		t.Fatal(source, err)
	}
	a.close()
	b := persistentViewer(t, a.root, a.demoDir)
	if b.jobs[j.ID].source != source {
		t.Fatal("lost original on restart")
	}
	w := localRequest(b.handler(), "DELETE", "/api/library/demos/"+j.ID)
	if _, err := os.Stat(source); w.Code != 204 || !os.IsNotExist(err) {
		t.Fatal("owned source not removed", w.Code, err)
	}
}

func TestNativeCatalogFileRejectsChangedBytesEvenWithSameMtime(t *testing.T) {
	a := persistentViewer(t, t.TempDir(), t.TempDir())
	raw := []byte("PBDEMS2\x00match material")
	j := seedReadyContent(t, a, 1, "match.dem", raw)
	path := filepath.Join(a.demoDir, "match.dem")
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.scanLibrary(); err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(path)
	if err := os.WriteFile(path, bytes.Repeat([]byte("x"), len(raw)), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	w := localRequest(a.handler(), "GET", "/api/demos/"+j.ID+"/native-file")
	if w.Code == 200 || bytes.Contains(w.Body.Bytes(), []byte("xxxxxx")) {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestNativeRoundIndexRealDemo(t *testing.T) {
	path := os.Getenv("CS2_NATIVE_TEST_DEMO")
	if path == "" {
		t.Skip("set CS2_NATIVE_TEST_DEMO to an original recording")
	}
	tmp := t.TempDir()
	t.Setenv("LOCALAPPDATA", tmp)
	t.Setenv("XDG_CACHE_HOME", tmp)
	digest := fileHash(t, path)
	parsed, err := parseDemo(context.Background(), path, "fixture", "fixture.dem", func(float64) {})
	if err != nil || len(parsed.Rounds) == 0 {
		t.Fatal("fixture has no playable rounds", err)
	}
	round := parsed.Rounds[len(parsed.Rounds)-1]
	if round.StartTick == nil {
		t.Fatal("missing original tick")
	}
	tick, err := nativeRoundTickForHash(context.Background(), path, digest, round.Number)
	if err != nil {
		t.Fatal(err)
	}
	// Reading a cached round must not require a second parse of the original.
	if tick != *round.StartTick {
		t.Fatal("indexed tick differs from parser", tick, *round.StartTick)
	}
	if got, err := nativeRoundTickForHash(context.Background(), "", digest, round.Number); err != nil || got != tick {
		t.Fatal(got, tick, err)
	}
	blocked := filepath.Join(tmp, "not-a-directory")
	if err := os.WriteFile(blocked, []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("LOCALAPPDATA", blocked)
	t.Setenv("XDG_CACHE_HOME", blocked)
	if got, err := nativeRoundTickForHash(context.Background(), path, digest, round.Number); got != tick || err != nil {
		t.Fatal(got, tick, err)
	}
	t.Logf("verified round %d starts at demo tick %d", round.Number, tick)
}

func TestNativePlayRejectsPathOrInvalidRound(t *testing.T) {
	_, h := testViewer(t)
	for _, body := range []string{`{"path":"outside.dem","round":3}`, `{"round":-1}`, `{"round":2}{}`} {
		r := httptest.NewRequest("POST", fmt.Sprintf("http://127.0.0.1:8765/api/demos/%024x/native-play", 1), strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusBadRequest {
			t.Fatal(body, w.Code)
		}
	}
}
