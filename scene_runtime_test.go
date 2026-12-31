package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"regexp"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

func TestSceneRuntimeSharesOneContentAddressAcrossLanguages(t *testing.T) {
	assets, err := fs.Sub(webFiles, "web")
	if err != nil {
		t.Fatal(err)
	}
	var shared string
	for _, hosted := range []bool{false, true} {
		a := newApp(t.TempDir(), assets)
		t.Cleanup(a.close)
		base, origin := "/", "http://127.0.0.1"
		if hosted {
			base, origin = "/viewer/", "https://viewer.example"
			a.hosted, err = newHostedSite(origin, base, "")
			if err != nil {
				t.Fatal(err)
			}
		}
		h := a.handler()
		get := func(path, etag string) *httptest.ResponseRecorder {
			req := httptest.NewRequest("GET", origin+"/"+path, nil)
			if etag != "" {
				req.Header.Set("If-None-Match", etag)
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, req)
			return w
		}
		for _, locale := range []string{"", "en/"} {
			cfg := get(locale+"hosted-config.js", "")
			m := regexp.MustCompile(`window\.ReplaySceneWorker="` + regexp.QuoteMeta(base) + `(scene-runtime\.([0-9a-f]{64})\.js)";`).FindStringSubmatch(cfg.Body.String())
			if cfg.Code != 200 || m == nil {
				t.Fatalf("%s %d: %s", locale, cfg.Code, cfg.Body)
			}
			if shared != "" && shared != m[1] {
				t.Fatal("different runtime per origin or locale")
			}
			shared = m[1]
			w := get(shared, "")
			if w.Code != 200 || fmt.Sprintf("%x", sha256.Sum256(w.Body.Bytes())) != m[2] {
				t.Fatalf("incorrect worker digest or status %d", w.Code)
			}
			tag := `"` + m[2] + `"`
			if w.Header().Get("ETag") != tag || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") || !strings.Contains(w.Header().Get("Content-Type"), "javascript") {
				t.Fatal(w.Header())
			}
			if r := get(shared, tag); r.Code != 304 || r.Body.Len() != 0 {
				t.Fatal("runtime validator ignored")
			}
			for _, name := range sceneRuntimeFiles {
				b, err := fs.ReadFile(assets, name)
				if err != nil || !strings.Contains(w.Body.String(), string(b)) {
					t.Fatalf("%s missing from runtime", name)
				}
			}
		}
		if hosted {
			var paths []string
			w := get("offline-assets.json", "")
			if err := json.Unmarshal(w.Body.Bytes(), &paths); err != nil {
				t.Fatal(err)
			}
			if strings.Count(w.Body.String(), "scene-runtime.") != 1 || !slices.Contains(paths, shared) {
				t.Fatal("expected a single shared runtime")
			}
			for _, name := range sceneRuntimeFiles {
				for _, prefix := range []string{"", "en/"} {
					if slices.Contains(paths, prefix+name) == sceneWorkerOnly(name) {
						t.Fatalf("wrong offline inclusion: %s%s", prefix, name)
					}
				}
			}
		}
	}
}

func TestSceneRuntimeRejectsIncompleteBuildAndChangesOnDecoderUpdate(t *testing.T) {
	files := fstest.MapFS{}
	if name := registerSceneRuntime(http.NewServeMux(), files); name != "" {
		t.Fatal("partial runtime")
	}
	for _, name := range sceneRuntimeFiles {
		files[name] = &fstest.MapFile{Data: []byte("// " + name)}
	}
	first := registerSceneRuntime(http.NewServeMux(), files)
	files["scene-detail.js"].Data = []byte("// revised decoder")
	mux := http.NewServeMux()
	next := registerSceneRuntime(mux, files)
	if first == "" || next == "" || first == next {
		t.Fatal("stale worker")
	}
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", "/"+first, nil))
	if w.Code != 404 {
		t.Fatal("stale URL resolved to different code")
	}
}
