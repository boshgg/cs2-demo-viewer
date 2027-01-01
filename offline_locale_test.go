package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

// The worker waits for all batches to complete before switching versions.
// A stale or redirected manifest entry would prevent the installation.
func TestHostedBilingualOfflineManifest(t *testing.T) {
	assets, err := fs.Sub(webFiles, "web")
	if err != nil {
		t.Fatal(err)
	}
	a := newApp(t.TempDir(), assets)
	defer a.close()
	a.hosted, err = newHostedSite("https://viewer.example", "/viewer/", "")
	if err != nil {
		t.Fatal(err)
	}
	handler := a.handler()
	get := func(path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "https://viewer.example/"+path, nil)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}
	if wasm, err := fs.ReadFile(assets, "offline-parser.wasm"); err == nil {
		if !strings.Contains(get("offline-shell.js").Body.String(), fmt.Sprintf("const viewerParser = \"%x\";", sha256.Sum256(wasm))) {
			t.Fatal("worker must check the bundled parser before reusing an older installation")
		}
	}
	var entries []string
	if err := json.Unmarshal(get("offline-assets.json").Body.Bytes(), &entries); err != nil {
		t.Fatal(err)
	}
	files := make(map[string]bool, len(entries))
	for _, path := range entries {
		if path == "./" {
			path = ""
		}
		if files[path] || strings.Contains(path, "locales/") || strings.HasPrefix(path, "api/") {
			t.Fatalf("unexpected offline asset %q", path)
		}
		files[path] = true
		if res := get(path); res.Code != 200 {
			t.Errorf("%q in manifest returned %d", path, res.Code)
		}
	}
	refs := regexp.MustCompile(`(?:src|href)="/viewer/([^"?#]*)`)
	for _, prefix := range []string{"", "en/"} {
		for _, path := range []string{"", "index.html", "analysis.html", "statistics.html", "insights.html", "offline-worker.js"} {
			if !files[prefix+path] {
				t.Errorf("missing offline asset %q", prefix+path)
			}
		}
		for _, page := range []string{"", "analysis.html", "statistics.html", "insights.html"} {
			body := get(prefix + page + replayLinkQuery).Body.String()
			selected := "zh"
			if prefix == "en/" {
				selected = "en"
			}
			checkLanguageLinks(t, body, "/viewer/", page, selected)
			if strings.Contains(body, `<html lang="en">`) != (prefix == "en/") {
				t.Errorf("wrong document language for %q", prefix+page)
			}
			for _, ref := range refs.FindAllStringSubmatch(body, -1) {
				path := ref[1]
				if files[path] {
					continue
				}
				// The worker shares the stylesheet between the two languages.
				if strings.HasSuffix(path, ".css") && strings.HasPrefix(path, "en/") && files[strings.TrimPrefix(path, "en/")] {
					continue
				}
				t.Errorf("uncached page dependency %q on %q", path, prefix+page)
			}
		}
	}
	if !files["maps/manifest.json"] || files["en/maps/manifest.json"] {
		t.Error("shared map manifest listed incorrectly")
	}
	for _, bundled := range []string{"navigation.css", "style.css", "lang.js", "hosted-config.js"} {
		if files[bundled] || files["en/"+bundled] {
			t.Errorf("offline install would request a duplicate copy of %s", bundled)
		}
	}
	// The WASM and shim are generated during packaging, after CI unit tests.
	for _, shared := range []string{"offline-go.js", "offline-parser.wasm"} {
		if _, err := fs.Stat(assets, shared); err == nil && (!files[shared] || files["en/"+shared]) {
			t.Errorf("offline runtime must be cached once: %s", shared)
		}
	}
}
