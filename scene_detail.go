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
	"time"
)

// Detail is a display layer only. The collision map is kept independently for
// camera movement, smoke, the quick first frame and fallback on smaller GPUs.
// Only bounded files with matching ID/header pairs can enter this catalogue.
const maxSceneDetail = 80 << 20

type sceneDetailFile struct {
	scenePackInfo
	file  string
	stamp time.Time
}

func checkDetailHeader(h []byte, id string, size int64) bool {
	if len(h) != 128 || len(id) > 55 || size < 256 || size > maxSceneDetail || string(h[:4]) != "CSH1" {
		return false
	}
	var padded [56]byte
	copy(padded[:], id)
	if !bytes.Equal(h[4:60], padded[:]) {
		return false
	}
	word := func(offset int) uint64 { return uint64(binary.LittleEndian.Uint32(h[offset:])) }
	n, v, i := word(60), word(64), word(68)
	atlas, light := word(72), word(76)
	grid, tile, border, surfaces := word(80), word(84), word(88), word(92)
	return n > 0 && n <= 128 && v >= 3 && v <= 10000000 && i >= 3 && i <= 36000000 && i%3 == 0 &&
		atlas > 12 && atlas <= 16<<20 && light > 12 && light <= 8<<20 && atlas+light+128+n*16 < uint64(size) &&
		grid > 0 && grid <= 32 && tile >= 32 && tile <= 512 && border > 0 && border*4 < tile &&
		grid*tile <= 4096 && surfaces > 0 && surfaces <= grid*grid
}

func openSceneDetail(root *os.Root, id, filename string, free int64, check func([]byte, string, int64) bool) (sceneDetailFile, bool) {
	var result sceneDetailFile
	info, err := root.Lstat(filename)
	if err != nil || !info.Mode().IsRegular() || info.Size() > free || info.Size() > maxSceneDetail {
		return result, false
	}
	f, err := root.Open(filename)
	if err != nil {
		return result, false
	}
	defer f.Close()
	hash := sha256.New()
	stream := io.TeeReader(io.LimitReader(f, info.Size()+1), hash)
	var h [128]byte
	if _, err = io.ReadFull(stream, h[:]); err != nil || !check(h[:], id, info.Size()) {
		return result, false
	}
	if n, err := io.Copy(io.Discard, stream); err != nil || n != info.Size()-128 {
		return result, false
	}
	result.file = filename
	result.stamp = info.ModTime()
	result.Hash = hex.EncodeToString(hash.Sum(nil))
	result.Size = int(info.Size())
	return result, true
}

func (a *app) registerSceneDetails(mux *http.ServeMux) string {
	dir := filepath.Join(a.root, "scene-detail")
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() {
		return "{}"
	}
	data, err := fs.ReadFile(a.assets, "maps/manifest.json")
	var maps map[string]json.RawMessage
	if err != nil || json.Unmarshal(data, &maps) != nil {
		return "{}"
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "{}"
	}
	defer root.Close()
	catalog := make(map[string]map[string]scenePackInfo)
	files := make(map[string]sceneDetailFile)
	free := int64(1 << 30)
	for id := range maps {
		if !sceneMapName.MatchString(id) {
			continue
		}
		for _, tier := range []string{"hd", "full"} {
			file, ok := openSceneDetail(root, id, id+"."+tier+".csh", free, checkDetailHeader)
			if !ok {
				continue
			}
			if catalog[id] == nil {
				catalog[id] = map[string]scenePackInfo{}
			}
			catalog[id][tier] = file.scenePackInfo
			files[id+"/"+file.Hash] = file
			free -= int64(file.Size)
		}
	}
	registerDisplayFiles(mux, "scene-detail", dir, files)
	raw, _ := json.Marshal(catalog)
	return string(raw)
}

func registerDisplayFiles(mux *http.ServeMux, route, dir string, files map[string]sceneDetailFile) {
	mux.HandleFunc("GET /"+route+"/{id}/{hash}", func(w http.ResponseWriter, r *http.Request) {
		item, ok := files[r.PathValue("id")+"/"+r.PathValue("hash")]
		if !ok {
			http.NotFound(w, r)
			return
		}
		// Keep large meshes on disk. Use a root-relative path from the
		// validated catalogue and reject changes under an immutable URL.
		folder, err := os.OpenRoot(dir)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer folder.Close()
		stat, err := folder.Lstat(item.file)
		if err != nil || !stat.Mode().IsRegular() || stat.Size() != int64(item.Size) || !stat.ModTime().Equal(item.stamp) {
			http.NotFound(w, r)
			return
		}
		f, err := folder.Open(item.file)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		w.Header().Set("ETag", `"`+item.Hash+`"`)
		http.ServeContent(w, r, "", time.Time{}, f)
	})
}
