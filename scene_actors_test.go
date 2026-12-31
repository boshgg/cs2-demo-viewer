package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func actorFixture(id string) []byte {
	b := make([]byte, 320)
	copy(b, "CSA1"+id)
	for i, n := range []uint32{1, 3, 3, 3, 48, 1, 1, 64, 9476, 144} {
		binary.LittleEndian.PutUint32(b[20+i*4:], n)
	}
	return b
}

func TestActorHeaderRejectsInvalidSizeOrIdentity(t *testing.T) {
	h := actorFixture("main")[:128]
	if !checkActorHeader(h, "main", 320) || checkActorHeader(h, "core", 320) ||
		checkActorHeader(h[:60], "main", 320) || checkActorHeader(h, "main", 319) ||
		checkActorHeader(h, "main", maxActorFile+1) {
		t.Fatal("invalid size/identity check")
	}
	for field, invalid := range map[int]uint32{0: 0, 8: 1, 20: 0, 24: 97, 28: 300001, 32: 10, 36: 0, 40: 49, 44: 65, 48: 0, 52: 0xffffffff, 56: 1} {
		bad := bytes.Clone(h)
		binary.LittleEndian.PutUint32(bad[field:], invalid)
		if checkActorHeader(bad, "main", 320) {
			t.Errorf("accepted field %d", field)
		}
	}
}

func TestActorCatalogueNeedsCoreAndExposesHashedEntriesOnly(t *testing.T) {
	for _, hosted := range []bool{true, false} {
		a := persistentViewer(t, t.TempDir(), t.TempDir())
		if hosted {
			var err error
			a.hosted, err = newHostedSite("https://boshgg.com", "/viewer/", "")
			if err != nil {
				t.Fatal(err)
			}
		}
		dir := filepath.Join(a.root, "scene-actors")
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		save := func(name string, b []byte) {
			t.Helper()
			if err := os.WriteFile(filepath.Join(dir, name), b, 0600); err != nil {
				t.Fatal(err)
			}
		}
		item, core := actorFixture("gear"), actorFixture("core")
		save("gear.csa", item)
		save("rifles.csa", item)
		save("smg.csa", actorFixture("smg")[:120])
		save("private.csa", actorFixture("private"))
		save("local.vpk", []byte("input"))
		h := a.handler()
		request := func(method, path, segment, tag string) *httptest.ResponseRecorder {
			host := "http://127.0.0.1"
			if hosted {
				host = "https://boshgg.com"
			}
			r := httptest.NewRequest(method, host+path, nil)
			if segment != "" {
				r.Header.Set("Range", segment)
			}
			if tag != "" {
				r.Header.Set("If-None-Match", tag)
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			return w
		}
		if strings.Contains(request("GET", "/hosted-config.js", "", "").Body.String(), "ReplaySceneActors") {
			t.Fatal("advertising gear without a valid core")
		}
		save("core.csa", core)
		h = a.handler()
		want := fmt.Sprintf(`window.ReplaySceneActors={"core":{"hash":"%x","size":320},"gear":{"hash":"%x","size":320}};`, sha256.Sum256(core), sha256.Sum256(item))
		for _, path := range []string{"/hosted-config.js", "/en/hosted-config.js"} {
			body := request("GET", path, "", "").Body.String()
			if !strings.Contains(body, want) || strings.Contains(body, dir) {
				t.Fatal("unexpected configuration", path, hosted)
			}
		}
		digest := fmt.Sprintf("%x", sha256.Sum256(item))
		path := "/scene-actors/gear/" + digest
		w := request("GET", path, "bytes=4-12", "")
		tag := w.Header().Get("ETag")
		if w.Code != 206 || !bytes.Equal(w.Body.Bytes(), item[4:13]) || tag != `"`+digest+`"` ||
			!strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
			t.Fatal("range/ETag mismatch", w.Code)
		}
		if w := request("GET", path, "", tag); w.Code != 304 || w.Body.Len() != 0 {
			t.Error("304", w.Code)
		}
		if w := request("HEAD", path, "", ""); w.Code != 200 || w.Body.Len() != 0 || w.Header().Get("Content-Length") != "320" {
			t.Error("HEAD", w.Code)
		}
		for _, p := range []string{"local.vpk", "private.csa", "core/" + digest, "gear.csa", "gear/unknown", "rifles/" + digest} {
			if w := request("GET", "/scene-actors/"+p, "", ""); w.Code != 404 {
				t.Errorf("unexpected route %s %d", p, w.Code)
			}
		}
		if w := request("POST", path, "", ""); w.Code < 400 {
			t.Fatal("unexpected write route")
		}
		save("gear.csa", item[:100])
		if w := request("GET", path, "", ""); w.Code != 404 {
			t.Fatal("stale digest after replacement")
		}
		if hosted {
			shell := request("GET", "/offline-assets.json", "", "").Body.String()
			if !strings.Contains(shell, "scene-actors.js") || !strings.Contains(shell, "scene-actor-pack.js") || strings.Contains(shell, "scene-actors/") {
				t.Fatal("offline shell must not preload 3D assets")
			}
		}
	}
}
