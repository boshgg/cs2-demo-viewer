package main

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHostedSiteSeparatesPublicAssetsPrivateCatalogAndLocalControls(t *testing.T) {
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cookies := r.Cookies(); len(cookies) != 1 || cookies[0].Name != "boshgg_session" {
			t.Error("unexpected cookies forwarded")
		}
		w.Write([]byte(`{"authenticated":true}`))
	}))
	defer auth.Close()
	assets, _ := fs.Sub(webFiles, "web")
	a := newApp(t.TempDir(), assets)
	defer a.close()
	var err error
	a.hosted, err = newHostedSite("https://boshgg.com", "/viewer/", auth.URL)
	if err != nil {
		t.Fatal(err)
	}
	h := a.handler()
	do := func(method, path, cookie string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://boshgg.com"+path, nil)
		if cookie != "" {
			r.Header.Set("Cookie", "boshgg_session="+cookie+"; other=private")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	for _, path := range []string{"/api/library/demos", "/api/analyses", "/api/library"} {
		if res := do("GET", path, ""); res.Code != 200 || !strings.Contains(res.Body.String(), "requiresLogin") {
			t.Fatal(path, res.Code, res.Body.String())
		}
	}
	if res := do("GET", "/api/library/demos", "owner"); res.Code != 200 || strings.Contains(res.Body.String(), "requiresLogin") {
		t.Fatal("owner catalog")
	}
	for _, path := range []string{"/api/demos", "/api/insights/ask", "/api/insights/credential", "/api/library/directory", "/api/library/reparse"} {
		if res := do("POST", path, "owner"); res.Code != 403 {
			t.Fatal(path, res.Code)
		}
	}
	if res := do("POST", "/api/library/demos/abc/parse", ""); res.Code != 401 {
		t.Fatal("anonymous parse", res.Code)
	}
	if res := do("GET", "/api/demos/test/statistics", ""); res.Code != 401 {
		t.Fatal("anonymous cache", res.Code)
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
