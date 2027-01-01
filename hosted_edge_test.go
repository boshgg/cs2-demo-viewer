package main

import (
	"compress/gzip"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

const testEdgeOrigin = "https://media.example.org"

func edgeRequest(h http.Handler, method, path string, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "https://boshgg.com/"+path, nil)
	for i := 0; i < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestEdgeExplicitHostedOptIn(t *testing.T) {
	var desktop *hostedSite
	if desktop.configureEdge(testEdgeOrigin) == nil || desktop.edgeEnabled() {
		t.Fatal("allowed desktop edge")
	}
	for _, value := range []string{"https://boshgg.com", "https://other.test/path", "https://other.test/", "https://other.test:8123", "http://other.test", "https://bad.example @x.com", "https://u:p@other.test", "https://a.example; script-src *", "https://127.0.0.1", "https://[::1]", "https://t.example?a"} {
		s, _ := newHostedSite("https://boshgg.com", "/viewer/", "")
		if s.configureEdge(value) == nil || s.edgeEnabled() {
			t.Fatalf("accepted invalid data host %q", value)
		}
	}
	for _, mode := range []string{"", "stage", testEdgeOrigin} {
		a := persistentViewer(t, t.TempDir(), t.TempDir())
		a.hosted, _ = newHostedSite("https://boshgg.com", "/viewer/", "")
		if err := a.hosted.configureEdge(mode); err != nil {
			t.Fatal(err)
		}
		h := a.handler()
		for _, p := range []string{"", "en/", "hosted-config.js", "en/hosted-config.js", "offline-shell.js", "offline-worker.js", "en/offline-worker.js"} {
			w := edgeRequest(h, "GET", p)
			if w.Code != 200 {
				t.Fatalf("%s: %d", p, w.Code)
			}
			csp := w.Header().Get("Content-Security-Policy")
			if strings.Contains(csp, "connect-src 'self' "+testEdgeOrigin) != (mode == testEdgeOrigin) || strings.Contains(csp, "script-src 'self' "+testEdgeOrigin) || strings.Count(csp, testEdgeOrigin) > 1 {
				t.Fatalf("%s: %s", p, csp)
			}
			code := w.Body.String()
			if strings.HasSuffix(p, "hosted-config.js") || p == "offline-shell.js" {
				if strings.Contains(code, testEdgeOrigin) != (mode == testEdgeOrigin) ||
					strings.Contains(code, "ViewerEdge=") != (mode == testEdgeOrigin) {
					t.Fatalf("invalid mirror state %s / %s", mode, p)
				}
			}
		}
		path := "maps/de_ancient.png"
		manifest := edgeRequest(h, "GET", "edge-v1/manifest.json")
		if mode == "" && manifest.Code != 404 || mode != "" && (manifest.Code != 200 ||
			!strings.Contains(manifest.Body.String(), path) || strings.Contains(manifest.Body.String(), "app.js")) {
			t.Fatal("incorrect static asset manifest")
		}
		b, err := fs.ReadFile(a.assets, path)
		if err != nil {
			t.Fatal(err)
		}
		sum := fmt.Sprintf("%x", sha256.Sum256(b))
		res := edgeRequest(h, "GET", "edge-v1/static/"+sum+"/"+path)
		if mode == "" {
			if res.Code != 404 {
				t.Fatal("edge active without opt-in")
			}
			continue
		}
		if res.Code != 200 || res.Body.String() != string(b) || !strings.Contains(res.Header().Get("Cache-Control"), "immutable") {
			t.Fatalf("asset %d", res.Code)
		}
		if r := edgeRequest(h, "GET", "edge-v1/static/"+sum+"/"+path, "Range", "bytes=2-7"); r.Code != 206 || r.Body.String() != string(b[2:8]) {
			t.Fatal("range unavailable")
		}
		for _, f := range []string{"app.js", "hosted-config.js", "maps/manifest.json", "api/library/demos", path + "?x=1", "offline-shell.js", "icons/missing.svg"} {
			if r := edgeRequest(h, "GET", "edge-v1/static/"+sum+"/"+f); r.Code != 404 {
				t.Fatalf("%s returned %d", f, r.Code)
			}
		}
		if r := edgeRequest(h, "GET", "edge-v1/static/"+strings.Repeat("e", 64)+"/"+path); r.Code != 404 {
			t.Fatal("accepted another digest")
		}
	}
}

func TestEdgePublishedRoundsCheckGuestOnEveryRead(t *testing.T) {
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"authenticated":true}`)
	}))
	defer auth.Close()
	a := persistentViewer(t, t.TempDir(), t.TempDir())
	a.hosted, _ = newHostedSite("https://boshgg.com", "/viewer/", auth.URL)
	if err := a.hosted.configureEdge(testEdgeOrigin); err != nil {
		t.Fatal(err)
	}
	const id = "0123456789abcdefabcdef01"
	rev := id + "-123456"
	j, demo := statisticsFixture(t, a, id, rev, "published.dem")
	writeFixtureGzip(t, j.analysisResult, BuildAnalysis(demo))
	file := writeLocalDemo(t, a.demoDir, j.Name)
	j.contentSHA256 = fileHash(t, file)
	if scan, err := a.scanLibrary(); err != nil || len(scan.Errors) != 0 {
		t.Fatal(scan, err)
	}
	h := a.handler()
	index := "api/demos/" + id + "/playback"
	path := "edge-v1/round/" + id + "/" + rev + "/0"
	check := func(method, p string, code int, header ...string) *httptest.ResponseRecorder {
		w := edgeRequest(h, method, p, header...)
		if w.Code != code {
			t.Fatalf("%s %s: %d, expected %d", method, p, w.Code, code)
		}
		return w
	}
	owner := check("GET", index, 200, "Cookie", "boshgg_session=owner")
	if owner.Header().Get("X-Viewer-Round-Hashes") != "" {
		t.Fatal("owner response selected for edge")
	}
	visitor := check("GET", index, 200)
	if !strings.Contains(visitor.Header().Get("Cache-Control"), "no-store") {
		t.Fatal("private API cacheable")
	}
	sums := strings.Split(visitor.Header().Get("X-Viewer-Round-Hashes"), ",")
	if len(sums) != len(demo.Rounds) {
		t.Fatalf("expected %d round hashes, got %d", len(demo.Rounds), len(sums))
	}
	check("HEAD", path, 204)
	r := check("GET", path, 200)
	sum := sha256.Sum256(r.Body.Bytes())
	if sums[0] != base64.StdEncoding.EncodeToString(sum[:]) || r.Header().Get("X-Viewer-Public-Round") != "1" || r.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("guest delivery mismatch")
	}
	gz, err := gzip.NewReader(r.Body)
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(gz)
	gz.Close()
	if err != nil || string(data) != check("GET", index+"?part=0&rev="+rev, 200).Body.String() {
		t.Fatal("changed the playback data")
	}
	for _, method := range []string{"GET", "HEAD"} {
		check(method, path, 403, "Cookie", "boshgg_session=owner")
		check(method, path, 403, "Authorization", "Bearer dummy")
		check(method, path, 403, "Range", "bytes=2-8")
		for _, p := range []string{path + "?a=1", path + "1", strings.Replace(path, rev, id+"-567", 1), strings.TrimSuffix(path, "0") + "60", strings.TrimSuffix(path, "0") + "index"} {
			check(method, p, 403)
		}
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	check("GET", index, 404)
	check("GET", index, 200, "Cookie", "boshgg_session=owner")
	check("HEAD", path, 403)
	check("GET", path, 403)
}
