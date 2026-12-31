package main

import (
	"bytes"
	"encoding/binary"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestRecordedViewPitch(t *testing.T) {
	for angle, expected := range map[float64]float64{0: 0, 27: 27, 270: -90, 359: -1, -7: -7, 180: 0, math.Inf(1): 0} {
		if got := viewPitch(angle); got != expected {
			t.Fatalf("pitch(%v)=%v, want %v", angle, got, expected)
		}
	}
}

func fixtureVPK() ([]byte, []byte) {
	le := binary.LittleEndian
	tree := append([]byte("vmdl_c\x00maps/de_fixture\x00world_physics\x00"), make([]byte, 21)...)
	idx := tree[len(tree)-21:]
	le.PutUint16(idx[6:], 0x7fff)
	le.PutUint16(idx[16:], 0xffff)
	block := bytes.Repeat([]byte("map!"), 32)
	model := make([]byte, 28)
	le.PutUint16(model[4:], 12)
	le.PutUint32(model[8:], 8)
	le.PutUint32(model[12:], 1)
	copy(model[16:], "PHYS")
	le.PutUint32(model[20:], 8)
	le.PutUint32(model[24:], uint32(len(block)))
	le.PutUint32(idx[12:], uint32(len(model)+len(block)))
	header := make([]byte, 28)
	le.PutUint32(header, 0x55aa1234)
	le.PutUint32(header[4:], 2)
	le.PutUint32(header[8:], uint32(len(tree)))
	return bytes.Join([][]byte{header, tree, model, block, []byte("private trailing data")}, nil), block
}

func TestLocalReplayGeometry(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CS2_VIEWER_MAPS", dir)
	vpk, block := fixtureVPK()
	if err := os.WriteFile(filepath.Join(dir, "de_fixture.vpk"), vpk, 0600); err != nil {
		t.Fatal(err)
	}
	_, h := testViewer(t)
	for _, tc := range []struct {
		remote, name, header string
		want                 int
	}{
		{"127.0.0.1:8080", "de_fixture", "1", 200},
		{"[::1]:8080", "de_fixture", "1", 200},
		{"192.0.2.3:8080", "de_fixture", "1", 404},
		{"127.0.0.1:8080", "de_fixture", "", 404},
		{"127.0.0.1:8080", "de_fixture.vpk", "1", 404},
		{"127.0.0.1:8080", "de_bad%2Fde_fixture", "1", 404},
		{"127.0.0.1:8080", "de_unknown", "1", 404},
	} {
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/api/replay/geometry/"+tc.name, nil)
		req.Header.Set("X-Replay-Map", tc.header)
		req.RemoteAddr = tc.remote
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != tc.want || w.Code == 200 && (!bytes.Equal(w.Body.Bytes(), block) || w.Header().Get("Cache-Control") != "private, no-store") {
			t.Fatalf("%+v got %v", tc, w.Code)
		}
	}
	for _, n := range []int{0, 27, 31, len(vpk) - 23} {
		if _, err := readSceneSection(bytes.NewReader(vpk[:n]), int64(n), "de_fixture"); err == nil {
			t.Fatal("accepted truncated package")
		}
	}
	if _, err := readSceneSection(bytes.NewReader(vpk), int64(len(vpk)), "de_wrong"); err == nil {
		t.Fatal("accepted wrong map")
	}
}

func TestInstalledScenePackages(t *testing.T) {
	if os.Getenv("CS2_SCENE_TEST") != "1" {
		t.Skip("set CS2_SCENE_TEST=1 for local Steam check")
	}
	dir := sceneDirectory()
	if dir == "" {
		t.Fatal("missing Steam game folder")
	}
	for _, name := range []string{"de_mirage", "de_inferno", "de_dust2", "de_cache", "de_nuke", "de_ancient", "de_anubis", "de_vertigo", "de_overpass", "de_train"} {
		t.Run(name, func(t *testing.T) {
			f, err := os.Open(filepath.Join(dir, name+".vpk"))
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			st, err := f.Stat()
			if err != nil {
				t.Fatal(err)
			}
			s, err := readSceneSection(f, st.Size(), name)
			if err != nil {
				t.Fatal(err)
			}
			var magic [4]byte
			if _, err := io.ReadFull(s, magic[:]); err != nil || binary.LittleEndian.Uint32(magic[:]) != 0x4b563305 {
				t.Fatal("missing KV3")
			}
			t.Logf("%d bytes", s.Size())
		})
	}
}
