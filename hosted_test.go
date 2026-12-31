package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHostedPublicLibraryAndOwnerControls(t *testing.T) {
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cookies := r.Cookies(); len(cookies) != 1 || cookies[0].Name != "boshgg_session" {
			t.Error("unexpected cookies forwarded")
		}
		cookie, _ := r.Cookie("boshgg_session")
		json.NewEncoder(w).Encode(map[string]bool{"authenticated": cookie != nil && cookie.Value == "owner"})
	}))
	defer auth.Close()
	a := persistentViewer(t, t.TempDir(), t.TempDir())
	ready, match := statisticsFixture(t, a, "000000000000000000000001", "000000000000000000000001", "online.dem")
	writeFixtureGzip(t, ready.analysisResult, BuildAnalysis(match))
	file := writeLocalDemo(t, a.demoDir, ready.Name)
	ready.contentSHA256 = fileHash(t, file)
	ready.Reparse = &reparseState{Status: "error", Error: filepath.Join(a.root, "private-detail")}
	private := seedReadyContent(t, a, 2, "private.dem", []byte("private"))
	original, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	duplicate := filepath.Join(a.demoDir, "withdrawn.dem")
	if err := os.WriteFile(duplicate, original, 0600); err != nil {
		t.Fatal(err)
	}
	fresh := writeLocalDemo(t, a.demoDir, "unparsed.dem")
	if scan, err := a.scanLibrary(); err != nil || len(scan.Errors) != 0 {
		t.Fatal(scan, err)
	}
	if err := os.Remove(duplicate); err != nil {
		t.Fatal(err)
	}
	freshID := a.sources[sourceKey(librarySource{Source: fresh})].JobID
	a.hosted, err = newHostedSite("https://boshgg.com", "/viewer/", auth.URL)
	if err != nil {
		t.Fatal(err)
	}
	h := a.handler()
	doBody := func(method, path, cookie, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://boshgg.com"+path, strings.NewReader(body))
		if cookie != "" {
			r.Header.Set("Cookie", "boshgg_session="+cookie+"; other=private")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	do := func(method, path, cookie string) *httptest.ResponseRecorder { return doBody(method, path, cookie, "") }
	for _, cookie := range []string{"", "expired"} {
		res := do("GET", "/api/library/demos", cookie)
		body := res.Body.String()
		if res.Code != 200 || !strings.Contains(body, ready.ID) || !strings.Contains(body, freshID) ||
			!strings.Contains(body, `"canReparse":false`) || strings.Contains(body, private.ID) ||
			strings.Contains(body, "private-detail") || strings.Contains(body, "withdrawn.dem") ||
			!strings.Contains(body, `"sourceCount":1`) || strings.Contains(body, "requiresLogin") {
			t.Fatal("public catalog", cookie, res.Code, body)
		}
		if res := doBody("POST", "/api/library/reparse", cookie, `{"ids":["`+ready.ID+`"]}`); res.Code != 401 {
			t.Fatal("visitor reparse", res.Code)
		}
	}
	if res := do("GET", "/api/library", ""); res.Code != 200 || !strings.Contains(res.Body.String(), `"count":2`) || !strings.Contains(res.Body.String(), `"directory":"服务器录像库"`) {
		t.Fatal("guest library info", res.Code, res.Body.String())
	}
	if res := do("GET", "/api/library/demos", "owner"); res.Code != 200 || !strings.Contains(res.Body.String(), `"canReparse":true`) || !strings.Contains(res.Body.String(), private.ID) {
		t.Fatal("owner catalog")
	}
	tactics, _ := json.Marshal(sampleTacticalQuery())
	for _, demo := range []*job{ready, private} {
		want := http.StatusOK
		if demo == private {
			want = http.StatusNotFound
		}
		base := "/api/demos/" + demo.ID
		if res := do("GET", base+"/playback?part=0&rev="+demo.Revision, ""); res.Code != want {
			t.Fatalf("guest round access %s: HTTP %d, expected %d", demo.ID, res.Code, want)
		}
		for _, suffix := range []string{"", "/status", "/analysis", "/statistics", "/search", "/playback"} {
			if res := do("GET", base+suffix, ""); res.Code != want || strings.Contains(res.Body.String(), "private-detail") {
				t.Fatalf("GET %s%s = %d, want %d", base, suffix, res.Code, want)
			}
		}
		if res := doBody("POST", base+"/tactics", "", string(tactics)); res.Code != want {
			t.Fatal("guest tactics", demo.ID, res.Code, res.Body.String())
		}
		if res := doBody("POST", "/api/insights/evidence", "", `{"demoIds":["`+demo.ID+`"]}`); res.Code != want {
			t.Fatal("guest evidence", demo.ID, res.Code, res.Body.String())
		}
	}
	if res := do("GET", "/api/analyses", ""); res.Code != 200 || strings.Contains(res.Body.String(), private.ID) {
		t.Fatal("guest analysis list", res.Code, res.Body.String())
	}
	for _, path := range []string{"/api/demos", "/api/insights/ask", "/api/insights/credential", "/api/library/directory"} {
		if res := do("POST", path, "owner"); res.Code != 403 {
			t.Fatal(path, res.Code)
		}
	}
	for _, body := range []string{"", "{}", `{"ids":[]}`} {
		if res := doBody("POST", "/api/library/reparse", "owner", body); res.Code != 400 {
			t.Fatal("hosted reparse without explicit selection", res.Code)
		}
	}
	selected := `{"ids":["match-a"]}`
	if res := doBody("POST", "/api/library/reparse", "", selected); res.Code != 401 {
		t.Fatal("anonymous reparse", res.Code)
	}
	if res := doBody("POST", "/api/library/reparse", "owner", selected); res.Code != 202 || !strings.Contains(res.Body.String(), "match-a") {
		t.Fatal("owner reparse by ID", res.Code, res.Body.String())
	}
	if res := do("POST", "/api/library/demos/"+private.ID+"/parse", ""); res.Code != 404 {
		t.Fatal("private parse", res.Code)
	}
	responses := make(chan *httptest.ResponseRecorder, 4)
	for range cap(responses) {
		go func() {
			responses <- doBody("POST", "/api/library/demos/"+ready.ID+"/parse", "", `{"mode":"analysis"}`)
		}()
	}
	for range cap(responses) {
		res := <-responses
		if res.Code != 200 || !strings.Contains(res.Body.String(), `"cached":true`) || !strings.Contains(res.Body.String(), ready.Revision) {
			t.Errorf("guest cached parse = %d, %s", res.Code, res.Body.String())
		}
	}
	if ready.Analysis {
		t.Fatal("guest cached parse changed shared selection")
	}
	if res := doBody("POST", "/api/library/demos/"+freshID+"/parse?mode=analysis", "", ""); res.Code != 202 || !strings.Contains(res.Body.String(), `"analysis":false`) {
		t.Fatal("guest first parse", res.Code, res.Body.String())
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if res := do("GET", "/api/demos/"+ready.ID, ""); res.Code != 404 {
		t.Fatal("withdrawn demo still public", res.Code)
	}
	if res := do("GET", "/api/demos/"+ready.ID, "owner"); res.Code != 200 {
		t.Fatal("owner lost cached replay", res.Code)
	}
	if res := do("GET", "/statistics.html", ""); res.Code != 200 || !strings.Contains(res.Body.String(), `href="/viewer/analysis.html"`) || !strings.Contains(res.Body.String(), `src="/viewer/hosted-config.js"`) {
		t.Fatal("bad hosted navigation")
	}
	if res := do("GET", "/api/maps/de_ancient", ""); res.Code != 200 || !strings.Contains(res.Body.String(), "/viewer/maps/") {
		t.Fatal("radar path", res.Body.String())
	}
	if res := do("GET", "/offline-assets.json", ""); res.Code != 200 || !strings.Contains(res.Body.String(), "offline-worker.js") || strings.Contains(res.Body.String(), "/api/demos") {
		t.Fatal("offline manifest")
	}
	if res := do("GET", "/offline-shell.js?v=4.6.0", ""); res.Code != 200 || !strings.Contains(res.Body.String(), `const viewerRelease = "`+appVersion+`"`) {
		t.Fatal("previous worker URL does not install the current release")
	}
	for _, bad := range []string{"https://example.com/auth", "http://example.com/", "http://127.0.0.1.example.com/"} {
		if _, err := newHostedSite("https://boshgg.com", "/viewer/", bad); err == nil {
			t.Fatal(bad)
		}
	}
}
