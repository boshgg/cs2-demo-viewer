package main

import (
	"bytes"
	"encoding/json"
	"html"
	"io/fs"
	"net/http"
	"net/url"
	"os/exec"
	"regexp"
	"strings"
	"testing"
)

const replayLinkQuery = "?demo=local%2B1&round=7"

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
