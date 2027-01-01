package main

import (
	"bytes"
	"encoding/json"
	"html"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os/exec"
	"regexp"
	"strings"
	"testing"
)

const replayLinkQuery = "?demo=local%2B1&round=7"

func TestViewerHomeLinks(t *testing.T) {
	for _, mode := range []struct {
		name, origin, base, target string
	}{
		{"hosted", "https://viewer.example", "/viewer/", "/"},
		{"root", "https://viewer.example", "/", ""},
		{"desktop", "http://127.0.0.1:8765", "/", ""},
	} {
		t.Run(mode.name, func(t *testing.T) {
			a, _ := testViewer(t)
			if mode.name != "desktop" {
				var err error
				a.hosted, err = newHostedSite(mode.origin, mode.base, "")
				if err != nil {
					t.Fatal(err)
				}
			}
			h := a.handler()
			if mode.target != "" {
				css := httptest.NewRecorder()
				h.ServeHTTP(css, httptest.NewRequest(http.MethodGet, mode.origin+"/navigation.css", nil))
				version := css.Header().Get("ETag")
				if css.Code != http.StatusOK || version == "" || version == `"`+appVersion+`"` {
					t.Fatal("navigation styles must be versioned independently of the parser")
				}
				worker := httptest.NewRecorder()
				h.ServeHTTP(worker, httptest.NewRequest(http.MethodGet, mode.origin+"/offline-shell.js", nil))
				if !strings.Contains(worker.Body.String(), "const viewerNavigation = "+version+";") {
					t.Fatal("stale offline navigation")
				}
			}
			for prefix, label := range map[string]string{"": "返回 BoshGG 首页", "en/": "Back to BoshGG home"} {
				for _, page := range []string{"", "analysis.html", "statistics.html", "insights.html"} {
					r := httptest.NewRequest(http.MethodGet, mode.origin+"/"+prefix+page+replayLinkQuery, nil)
					w := httptest.NewRecorder()
					h.ServeHTTP(w, r)
					body := w.Body.String()
					if w.Code != http.StatusOK {
						t.Fatalf("%s: HTTP %d", r.URL, w.Code)
					}
					if mode.target == "" {
						if strings.Contains(body, `class="site-home"`) {
							t.Errorf("%s: root installations must not link to themselves", r.URL)
						}
					} else if !regexp.MustCompile(`href="` + regexp.QuoteMeta(mode.base) + `page-[a-z]+\.[0-9a-f]{64}\.css"`).MatchString(body) {
						t.Errorf("%s: expected shared navigation styles", r.URL)
					} else if !strings.Contains(body, `class="site-home" href="`+mode.target+`" aria-label="`+label+`"`) {
						t.Errorf("%s: missing site home link", r.URL)
					}
				}
			}
		})
	}
}

// Inspect the server response before any page scripts run. Both languages
// must be reachable even while a mobile browser is loading the offline shell.
func checkLanguageLinks(t *testing.T, body, base, page, selected string) {
	t.Helper()
	origin, err := url.Parse("https://viewer.example" + base)
	if err != nil {
		t.Fatal(err)
	}
	enPath := base + "en/" + page
	zhPath := base + page
	current := zhPath
	if selected == "en" {
		current = enPath
	}
	origin.Path = current
	header := regexp.MustCompile(`(?s)<header\b[^>]*class="app-topbar"[^>]*>.*?</header>`).FindString(body)
	if !strings.Contains(header, `class="viewer-language"`) || !strings.Contains(header, `aria-label="中文 / English"`) {
		t.Fatalf("missing static bilingual controls in header at %s", current)
	}
	anchors := regexp.MustCompile(`(?s)<a\b([^>]*\bdata-viewer-lang="[^"]+"[^>]*)>(.*?)</a>`).FindAllStringSubmatch(header, -1)
	if len(anchors) != 2 {
		t.Fatalf("%s: got %d language links", current, len(anchors))
	}
	expected := map[string]string{"zh": "中文", "en": "English"}
	attrs := regexp.MustCompile(`([\w-]+)="([^"]*)"`)
	for _, anchor := range anchors {
		fields := map[string]string{}
		for _, attr := range attrs.FindAllStringSubmatch(anchor[1], -1) {
			if attr[1] == "href" && strings.Contains(strings.ReplaceAll(attr[2], "&amp;", ""), "&") {
				t.Errorf("%s: unescaped query separator in fallback link %q", current, attr[2])
			}
			fields[attr[1]] = html.UnescapeString(attr[2])
		}
		lang := fields["data-viewer-lang"]
		wantText, ok := expected[lang]
		text := strings.TrimSpace(regexp.MustCompile(`<[^>]*>`).ReplaceAllString(anchor[2], ""))
		if !ok || text != wantText {
			t.Fatalf("%s: invalid language link %q %q", current, lang, text)
		}
		delete(expected, lang)
		if (fields["aria-current"] == "true") != (lang == selected) {
			t.Errorf("%s: incorrect selected state for %s", current, lang)
		}
		dest, err := origin.Parse(fields["href"])
		if err != nil {
			t.Fatal(err)
		}
		if fields["href"] == "" || dest.Host != origin.Host || dest.Scheme != origin.Scheme ||
			dest.Query().Get("demo") != "local+1" || dest.Query().Get("round") != "7" ||
			(lang == "zh" && (dest.Path != zhPath || dest.Query().Get("lang") != "zh")) ||
			(lang == "en" && dest.Path != enPath) {
			t.Errorf("%s: incorrect %s fallback link %q", current, lang, fields["href"])
		}
	}
}

func TestEnglishAssetsCompileAndShareNavigation(t *testing.T) {
	app, handler := testViewer(t)
	scripts := map[string]string{}
	names, _ := fs.Glob(app.assets, "*.js")
	for _, name := range names {
		if !localizedScript(name) {
			continue
		}
		res := localRequest(handler, http.MethodGet, "/en/"+name)
		if res.Code != 200 {
			t.Fatalf("%s: %d", name, res.Code)
		}
		scripts[name] = res.Body.String()
	}
	for _, page := range []string{"", "analysis.html", "statistics.html", "insights.html"} {
		english := localRequest(handler, http.MethodGet, "/en/"+page+replayLinkQuery).Body.String()
		checkLanguageLinks(t, english, "/", page, "en")
		for _, phrase := range []string{`lang="en"`, `src="/en/lang.js"`, `href="/en/analysis.html"`, ">Match Replay<", ">Map Analysis<", ">Statistics<", ">AI Review<"} {
			if !strings.Contains(english, phrase) {
				t.Errorf("%s: missing %q", page, phrase)
			}
		}
		chinese := localRequest(handler, http.MethodGet, "/"+page+replayLinkQuery).Body.String()
		checkLanguageLinks(t, chinese, "/", page, "zh")
		versionLabel := `class="app-brand-version">v` + appVersion + `</span>`
		if !strings.Contains(chinese, versionLabel) || !strings.Contains(english, versionLabel) {
			t.Errorf("missing viewer version in the navigation for %q", page)
		}
		if !strings.Contains(chinese, ">比赛回放<") || !strings.Contains(chinese, `lang="zh-CN"`) {
			t.Errorf("Chinese UI missing at /%s", page)
		}
	}
	if res := localRequest(handler, http.MethodGet, "/en/api/library"); res.Code != 404 {
		t.Errorf("localized API alias returned %d", res.Code)
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node is required to compile the English JavaScript")
	}
	data, err := json.Marshal(scripts)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(node, "-e", `const vm=require("node:vm"); for (const [filename,source] of Object.entries(JSON.parse(require("node:fs").readFileSync(0,"utf8")))) new vm.Script(source,{filename});`)
	cmd.Stdin = bytes.NewReader(data)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("English JavaScript: %s: %v", output, err)
	}
}
