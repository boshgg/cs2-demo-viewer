package main

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"net/http"
	"os/exec"
	"strings"
	"testing"
)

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
		english := localRequest(handler, http.MethodGet, "/en/"+page).Body.String()
		for _, phrase := range []string{`lang="en"`, `src="/en/lang.js"`, `href="/en/analysis.html"`, ">Match Replay<", ">Map Analysis<", ">Statistics<", ">AI Review<"} {
			if !strings.Contains(english, phrase) {
				t.Errorf("%s: missing %q", page, phrase)
			}
		}
		chinese := localRequest(handler, http.MethodGet, "/"+page).Body.String()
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
