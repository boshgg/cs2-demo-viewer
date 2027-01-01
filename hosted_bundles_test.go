package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

func TestHostedBundlesMatchAllPageScripts(t *testing.T) {
	assets, err := fs.Sub(webFiles, "web")
	if err != nil {
		t.Fatal(err)
	}
	a := newApp(t.TempDir(), assets)
	defer a.close()
	a.hosted, _ = newHostedSite("https://boshgg.com", "/viewer/", "")
	h := a.handler()
	get := func(path string) string {
		res := edgeRequest(h, "GET", path)
		if res.Code != 200 {
			t.Fatalf("%s: %d", path, res.Code)
		}
		return res.Body.String()
	}
	var manifest []string
	if err := json.Unmarshal([]byte(get("offline-assets.json")), &manifest); err != nil {
		t.Fatal(err)
	}
	script := regexp.MustCompile(`<script src="/viewer/([^"]+)" defer></script>`)
	for _, prefix := range []string{"", "en/"} {
		for _, filename := range []string{"playback.js", "analysis-core.js", "heat-compare.js", "search-areas.js", "search-engine.js"} {
			if !slices.Contains(manifest, prefix+filename) {
				t.Fatalf("missing worker import %s%s", prefix, filename)
			}
		}
		for _, page := range []string{"index", "analysis", "statistics", "insights"} {
			ref := script.FindAllStringSubmatch(get(prefix+page+".html"), -1)
			if len(ref) != 3 || ref[0][1] != prefix+"lang.js" || ref[1][1] != prefix+"hosted-config.js" {
				t.Fatalf("bootstrap order %s%s: %v", prefix, page, ref)
			}
			path := ref[2][1]
			res := edgeRequest(h, "GET", path)
			b := res.Body.String()
			sum := fmt.Sprintf("%x", sha256.Sum256([]byte(b)))
			if !slices.Contains(manifest, path) || path != prefix+"page-"+page+"."+sum+".js" || !strings.Contains(res.Header().Get("Cache-Control"), "immutable") ||
				edgeRequest(h, "GET", path, "If-None-Match", `"`+sum+`"`).Code != 304 {
				t.Fatalf("invalid immutable script %s", path)
			}
			src, err := fs.ReadFile(assets, page+".html")
			if err != nil {
				t.Fatal(err)
			}
			var want strings.Builder
			for _, match := range pageScriptTag.FindAllStringSubmatch(string(src), -1)[2:] {
				want.WriteString(get(prefix + match[1]))
				want.WriteString("\n;\n")
			}
			if b != want.String() {
				t.Fatalf("script order or translation mismatch on %s", path)
			}
		}
	}
}

func TestHostedBundlesDeclineIncompleteTree(t *testing.T) {
	tree := fstest.MapFS{"index.html": {Data: []byte(`<script src="/lang.js" defer></script><script src="/hosted-config.js" defer></script><script src="/x.js" defer></script><div></div><script src="/y.js" defer></script>`)}}
	b := registerHostedBundles(http.NewServeMux(), tree, viewerLocale{})
	if len(b.paths) > 0 || b.rewrite("index.html", "original", false) != "original" {
		t.Fatal("changed incomplete page")
	}
}
