package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func scenePackFixture(name string) []byte {
	// One triangle in an uncompressed Zstandard frame.
	buf := make([]byte, 72)
	copy(buf, "CSM1")
	copy(buf[4:60], name)
	binary.LittleEndian.PutUint32(buf[60:], 3)
	binary.LittleEndian.PutUint32(buf[64:], 1)
	binary.LittleEndian.PutUint32(buf[68:], 15)
	return append(buf, 0x28, 0xb5, 0x2f, 0xfd, 0x20, 15, 121, 0, 0, 0, 64, 63, 0, 0, 64, 0, 0, 0, 0, 2, 2, 1, 2, 3)
}

func TestHostedScenePacksServeOnlyMatchingPublicMeshes(t *testing.T) {
	a := persistentViewer(t, t.TempDir(), t.TempDir())
	dir := filepath.Join(a.root, "scene-maps")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	good := scenePackFixture("de_ancient")
	corrupt := scenePackFixture("de_nuke")
	binary.LittleEndian.PutUint32(corrupt[60:], 0xffffffff)
	for name, b := range map[string][]byte{
		"de_ancient.csm": good,
		"de_private.csm": scenePackFixture("de_private"),
		"de_mirage.csm":  good,
		"de_nuke.csm":    corrupt,
		"de_train.csm":   good[:51],
		"de_dust2.vpk":   []byte("private file"),
		"de_cache.csm":   make([]byte, len(good)),
	} {
		if err := os.WriteFile(filepath.Join(dir, name), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	sum := sha256.Sum256(good)
	digest := hex.EncodeToString(sum[:])
	path := "/scene-maps/de_ancient/" + digest
	request := func(h http.Handler, method, path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "https://boshgg.com"+path, nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w
	}
	var err error
	a.hosted, err = newHostedSite("https://boshgg.com", "/viewer/", "")
	if err != nil {
		t.Fatal(err)
	}
	h := a.handler()
	expected := fmt.Sprintf(`window.ReplayScenePacks={"de_ancient":{"hash":"%s","size":%d}};`, digest, len(good))
	for _, lang := range []string{"/", "/en/"} {
		config := request(h, "GET", lang+"hosted-config.js")
		if config.Code != 200 || !strings.Contains(config.Body.String(), expected) || !strings.Contains(config.Body.String(), `window.ReplayServiceBase="/viewer/";`) {
			t.Fatalf("invalid %s config: %s", lang, config.Body)
		}
	}
	for _, resource := range []string{"/scene-maps/de_ancient.vpk", "/scene-maps/de_ancient.csm", "/scene-maps/de_ancient/bogus", "/scene-maps/de_dust2/" + digest, "/scene-maps/de_private/" + digest, "/scene-maps/de_mirage/" + digest} {
		if r := request(h, "GET", resource); r.Code != 404 {
			t.Errorf("%s: got %d", resource, r.Code)
		}
	}
	if r := request(h, "POST", path); r.Code < 400 {
		t.Fatal("unexpected upload route")
	}
	if r := request(h, "GET", "/offline-assets.json"); strings.Contains(r.Body.String(), "scene-maps/") || !strings.Contains(r.Body.String(), "scene-runtime.") {
		t.Fatal("preload the decoder only")
	}
	// Changing a file cannot serve different bytes under an immutable old URL.
	if err := os.Remove(filepath.Join(dir, "de_ancient.csm")); err != nil {
		t.Fatal(err)
	}
	r := request(h, "GET", path)
	if r.Code != 200 || !bytes.Equal(r.Body.Bytes(), good) || !strings.Contains(r.Header().Get("Cache-Control"), "immutable") || r.Header().Get("Content-Type") != "application/octet-stream" {
		t.Fatalf("unexpected map response: %d %v", r.Code, r.Header())
	}
	if r := request(h, "HEAD", path); r.Code != 200 || r.Body.Len() != 0 {
		t.Fatal("bad HEAD response")
	}
	if r := request(a.handler(), "GET", path); r.Code != 404 {
		t.Fatal("old pack after restart")
	}
}

func TestDesktopDoesNotPublishScenePacks(t *testing.T) {
	a := persistentViewer(t, t.TempDir(), t.TempDir())
	dir := filepath.Join(a.root, "scene-maps")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	pack := scenePackFixture("de_ancient")
	if err := os.WriteFile(filepath.Join(dir, "de_ancient.csm"), pack, 0600); err != nil {
		t.Fatal(err)
	}
	h := a.handler()
	for _, path := range []string{"/hosted-config.js", fmt.Sprintf("/scene-maps/de_ancient/%x", sha256.Sum256(pack))} {
		r := httptest.NewRequest("GET", "http://127.0.0.1:8765"+path, nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if strings.Contains(w.Body.String(), "ReplayScenePacks") || (strings.HasPrefix(path, "/scene-maps/") && w.Code < 400) {
			t.Fatalf("desktop exposed hosted map: %s", path)
		}
	}
}
