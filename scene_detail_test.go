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

func sceneDetailFixture(mapID string) []byte {
	b := make([]byte, 300)
	copy(b, "CSH1")
	copy(b[4:60], mapID)
	for i, n := range []uint32{1, 3, 3, 20, 20, 1, 256, 4, 1, 0, 0, 0, 0x3e000000, 0x3e000000, 0x3e000000} {
		binary.LittleEndian.PutUint32(b[60+4*i:], n)
	}
	return b
}

func TestDetailCatalogAndBoundedRanges(t *testing.T) {
	for _, online := range []bool{true, false} {
		a := persistentViewer(t, t.TempDir(), t.TempDir())
		dir := filepath.Join(a.root, "scene-detail")
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		full := sceneDetailFixture("de_nuke")
		hd := bytes.Clone(full)
		hd[168] = 2
		bad := sceneDetailFixture("de_cache")
		binary.LittleEndian.PutUint32(bad[84:], 0xffffffff)
		for n, b := range map[string][]byte{
			"de_nuke.full.csh": full, "de_nuke.hd.csh": hd, "de_mirage.hd.csh": hd,
			"de_cache.full.csh": bad, "de_inferno.full.csh": full[:80],
			"de_private.full.csh": sceneDetailFixture("de_private"),
			"de_nuke.vpk":         []byte("local input"),
		} {
			if err := os.WriteFile(filepath.Join(dir, n), b, 0600); err != nil {
				t.Fatal(err)
			}
		}
		if online {
			var err error
			a.hosted, err = newHostedSite("https://boshgg.com", "/viewer/", "")
			if err != nil {
				t.Fatal(err)
			}
		}
		h := a.handler()
		request := func(path, method, segment string) *httptest.ResponseRecorder {
			host := "http://127.0.0.1"
			if online {
				host = "https://boshgg.com"
			}
			r := httptest.NewRequest(method, host+path, nil)
			if segment != "" {
				r.Header.Set("Range", segment)
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			return w
		}
		for _, lang := range []string{"/", "/en/"} {
			config := request(lang+"hosted-config.js", "GET", "").Body.String()
			expected := fmt.Sprintf(`window.ReplaySceneDetail={"de_nuke":{"full":{"hash":"%x","size":300},"hd":{"hash":"%x","size":300}}};`, sha256.Sum256(full), sha256.Sum256(hd))
			if !strings.Contains(config, expected) {
				t.Fatalf("%v %s missing detail metadata: %.350s", online, lang, config)
			}
		}
		path := fmt.Sprintf("/scene-detail/de_nuke/%x", sha256.Sum256(full))
		if w := request(path, "GET", "bytes=8-19"); w.Code != 206 || !bytes.Equal(w.Body.Bytes(), full[8:20]) || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
			t.Fatalf("range: %d %v", w.Code, w.Header())
		}
		if w := request(path, "HEAD", ""); w.Code != 200 || w.Body.Len() != 0 || w.Header().Get("Content-Length") != "300" {
			t.Fatalf("head: %d %v", w.Code, w.Header())
		}
		for _, p := range []string{"/scene-detail/de_nuke.vpk", "/scene-detail/de_nuke.full.csh", "/scene-detail/de_nuke/no", strings.Replace(path, "nuke", "mirage", 1)} {
			if w := request(p, "GET", ""); w.Code != 404 {
				t.Errorf("unexpected path %s %d", p, w.Code)
			}
		}
		if w := request(path, "POST", ""); w.Code < 400 {
			t.Fatal("unexpected write route")
		}
		if err := os.WriteFile(filepath.Join(dir, "de_nuke.full.csh"), hd[:100], 0600); err != nil {
			t.Fatal(err)
		}
		if w := request(path, "GET", ""); w.Code != 404 {
			t.Fatal("mutated data under old digest")
		}
		if online {
			offline := request("/offline-assets.json", "GET", "").Body.String()
			if strings.Contains(offline, "scene-detail/") || !strings.Contains(offline, "scene-quality.js") || !strings.Contains(offline, "scene-detail.js") {
				t.Fatal("invalid shell prefetch")
			}
		}
	}
}
