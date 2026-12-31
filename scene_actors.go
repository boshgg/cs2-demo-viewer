package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
)

const maxActorFile = 8 << 20

func checkActorHeader(h []byte, id string, size int64) bool {
	if len(h) != 128 || len(id) >= 16 || size < 256 || size > maxActorFile || string(h[:4]) != "CSA1" {
		return false
	}
	var padded [16]byte
	copy(padded[:], id)
	if !bytes.Equal(h[4:20], padded[:]) {
		return false
	}
	u := func(n int) uint64 { return uint64(binary.LittleEndian.Uint32(h[n:])) }
	draws, poses, vertices, indices := u(20), u(24), u(28), u(32)
	atlas, cols, rows, tile, raw, compressed := u(36), u(40), u(44), u(48), u(52), u(56)
	return draws > 0 && draws <= 32 && poses > 0 && poses <= 96 &&
		vertices >= 3 && vertices <= 300000 && indices >= 3 && indices <= 1200000 && indices%3 == 0 &&
		atlas > 30 && cols > 0 && rows > 0 && tile >= 64 && tile <= 512 &&
		cols*tile <= 3072 && rows*tile <= 3072 && cols*rows <= 64 &&
		raw >= 32*(draws+poses)+vertices*24+indices*4 && raw <= 16<<20 &&
		compressed > 4 && 128+atlas+compressed == uint64(size)
}

// A fixed inventory only. Neither a client path nor a weapon name can select a file.
func (a *app) registerSceneActors(mux *http.ServeMux) string {
	dir := filepath.Join(a.root, "scene-actors")
	if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
		return "{}"
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "{}"
	}
	defer root.Close()
	catalog := make(map[string]scenePackInfo)
	files := make(map[string]sceneDetailFile)
	for _, id := range []string{"core", "main", "gear", "pistols", "smg", "rifles", "heavy"} {
		item, ok := openSceneDetail(root, id, id+".csa", maxActorFile, checkActorHeader)
		if !ok {
			if id == "core" {
				return "{}"
			}
			continue
		}
		catalog[id] = item.scenePackInfo
		files[id+"/"+item.Hash] = item
	}
	registerDisplayFiles(mux, "scene-actors", dir, files)
	raw, _ := json.Marshal(catalog)
	return string(raw)
}
