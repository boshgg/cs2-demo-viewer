package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"time"
)

const maxScenePack = 8 << 20

type scenePackInfo struct {
	Hash string `json:"hash"`
	Size int    `json:"size"`
}

// Map packs are small, immutable display meshes exported by the operator.
// Never mount the data directory or look up files based on a request path.
func (a *app) registerScenePacks(mux *http.ServeMux) string {
	var manifest map[string]json.RawMessage
	data, err := fs.ReadFile(a.assets, "maps/manifest.json")
	if err != nil || json.Unmarshal(data, &manifest) != nil {
		return "{}"
	}
	dir := filepath.Join(a.root, "scene-maps")
	if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
		return "{}"
	}
	folder, err := os.OpenRoot(dir)
	if err != nil {
		return "{}"
	}
	defer folder.Close()
	names := make([]string, 0, len(manifest))
	for name := range manifest {
		if sceneMapName.MatchString(name) {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	catalog := make(map[string]scenePackInfo)
	meshes := make(map[string][]byte)
	remaining := 32 << 20
	for _, name := range names {
		buf := readScenePack(folder, name, remaining)
		if buf == nil {
			continue
		}
		sum := sha256.Sum256(buf)
		catalog[name] = scenePackInfo{Hash: hex.EncodeToString(sum[:]), Size: len(buf)}
		meshes[name] = buf
		remaining -= len(buf)
	}
	mux.HandleFunc("GET /scene-maps/{map}/{hash}", func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("map")
		info, ok := catalog[name]
		if !ok || info.Hash != r.PathValue("hash") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		w.Header().Set("ETag", `"`+info.Hash+`"`)
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(meshes[name]))
	})
	raw, _ := json.Marshal(catalog)
	return string(raw)
}

func readScenePack(folder *os.Root, name string, remaining int) []byte {
	path := name + ".csm"
	info, err := folder.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() < 77 || info.Size() > int64(min(maxScenePack, remaining)) {
		return nil
	}
	f, err := folder.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	buf, err := io.ReadAll(io.LimitReader(f, info.Size()+1))
	if err != nil || int64(len(buf)) != info.Size() {
		return nil
	}
	// CSM1, a zero-padded map ID, vertex/triangle/decoded byte counts, Zstandard.
	var id [56]byte
	copy(id[:], name)
	if string(buf[:4]) != "CSM1" || !bytes.Equal(buf[4:60], id[:]) || binary.LittleEndian.Uint32(buf[72:]) != 0xfd2fb528 {
		return nil
	}
	nv := binary.LittleEndian.Uint32(buf[60:])
	nt := binary.LittleEndian.Uint32(buf[64:])
	size := binary.LittleEndian.Uint32(buf[68:])
	if nv < 3 || nv > 1500000 || nt < 1 || nt > 2000000 || size < nv*4+nt*3 || size > nv*13+nt*12 || size > 32<<20 {
		return nil
	}
	return buf
}
