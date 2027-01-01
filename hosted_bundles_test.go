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
	style := regexp.MustCompile(`<link rel="stylesheet" href="/viewer/([^"]+)">`)
	check := func(path, base, suffix, mime, expected string) {
		t.Helper()
		res := edgeRequest(h, "GET", path)
		sum := fmt.Sprintf("%x", sha256.Sum256([]byte(expected)))
		if res.Code != 200 || res.Body.String() != expected || !strings.HasPrefix(res.Header().Get("Content-Type"), mime) ||
			!slices.Contains(manifest, path) || path != base+"."+sum+suffix || !strings.Contains(res.Header().Get("Cache-Control"), "immutable") ||
			edgeRequest(h, "GET", path, "If-None-Match", `"`+sum+`"`).Code != 304 {
			t.Fatalf("wrong content, ordering or caching on %s", path)
		}
	}
	for _, prefix := range []string{"", "en/"} {
		for _, filename := range []string{"playback.js", "analysis-core.js", "heat-compare.js", "search-areas.js", "search-engine.js"} {
			if !slices.Contains(manifest, prefix+filename) {
				t.Fatalf("missing worker import %s%s", prefix, filename)
			}
		}
		for _, page := range []string{"index", "analysis", "statistics", "insights"} {
			html := get(prefix + page + ".html")
			ref, css := script.FindAllStringSubmatch(html, -1), style.FindAllStringSubmatch(html, -1)
			if len(ref) != 2 || len(css) != 1 || strings.Count(html, "<script ") != 2 || strings.Count(html, `rel="stylesheet"`) != 1 {
				t.Fatalf("%s%s: want one stylesheet and two scripts, got %d styles and %d scripts", prefix, page, len(css), len(ref))
			}
			check(ref[0][1], prefix+"page-bootstrap", ".js", "application/javascript", get(prefix+"lang.js")+"\n;\n"+get(prefix+"hosted-config.js"))
			src, err := fs.ReadFile(assets, page+".html")
			if err != nil {
				t.Fatal(err)
			}
			var want strings.Builder
			for _, match := range pageScriptTag.FindAllStringSubmatch(string(src), -1)[2:] {
				want.WriteString(get(prefix + match[1]))
				want.WriteString("\n;\n")
			}
			check(ref[1][1], prefix+"page-"+page, ".js", "application/javascript", want.String())
			want.Reset()
			for _, m := range regexp.MustCompile(`<link rel="stylesheet" href="/([^"]+)">`).FindAllStringSubmatch(string(src), -1) {
				want.WriteString(get(m[1]))
				want.WriteString("\n")
			}
			check(css[0][1], "page-"+page, ".css", "text/css", want.String())
		}
	}
}

func TestHostedBundlesDeclineIncompleteTree(t *testing.T) {
	tree := fstest.MapFS{
		"lang.js":    {Data: []byte("lang()")},
		"x.js":       {Data: []byte("x()")},
		"index.html": {Data: []byte(`<script src="/lang.js" defer></script><script src="/hosted-config.js" defer></script><script src="/x.js" defer></script><div></div><script src="/y.js" defer></script>`)},
	}
	b := registerHostedBundles(http.NewServeMux(), tree, viewerLocale{}, nil)
	if len(b.paths) > 0 || b.rewrite("index.html", "original", false) != "original" {
		t.Fatal("changed incomplete page")
	}
}
