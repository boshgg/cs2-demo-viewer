package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
)

var sceneMapName = regexp.MustCompile("^(de|ar|cs)_[a-z0-9_]{1,52}$")
var errMapFormat = errors.New("unsupported map layout")

func sceneDirectory() string {
	if dir := os.Getenv("CS2_VIEWER_MAPS"); filepath.IsAbs(dir) {
		return dir
	}
	for _, root := range sceneSteamRoots() {
		if filepath.IsAbs(root) {
			if cfg, err := nativeGameConfigDirectory(root); err == nil {
				return filepath.Join(filepath.Dir(cfg), "maps")
			}
		}
	}
	return ""
}

// This route is only registered on the desktop loopback server. Serve a
// bounded world PHYS section, never an archive, arbitrary path or game files.
func localReplayGeometry(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	address, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || !net.ParseIP(address).IsLoopback() || r.Header.Get("X-Replay-Map") != "1" {
		http.NotFound(w, r)
		return
	}
	name := r.PathValue("map")
	if !sceneMapName.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	dir := sceneDirectory()
	if dir == "" {
		http.NotFound(w, r)
		return
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer root.Close()
	file, err := root.Open(name + ".vpk")
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	stat, err := file.Stat()
	if err != nil || !stat.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	section, err := readSceneSection(file, stat.Size(), name)
	if err != nil {
		w.WriteHeader(http.StatusUnprocessableEntity)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(section.Size(), 10))
	if r.Method == http.MethodGet {
		_, _ = io.Copy(w, section)
	}
}

func readSceneSection(file io.ReaderAt, size int64, name string) (*io.SectionReader, error) {
	le := binary.LittleEndian
	word := func(b []byte) int64 { return int64(le.Uint32(b)) }
	var header [28]byte
	if _, err := file.ReadAt(header[:], 0); err != nil || word(header[:]) != 0x55aa1234 || word(header[4:]) != 2 {
		return nil, errMapFormat
	}
	treeSize := word(header[8:])
	if treeSize <= 0 || treeSize > 8<<20 || treeSize+28 > size {
		return nil, errMapFormat
	}
	tree := make([]byte, treeSize)
	if _, err := file.ReadAt(tree, 28); err != nil {
		return nil, err
	}
	readString := func() string {
		end := bytes.IndexByte(tree, 0)
		if end < 0 || end > 2048 {
			tree = nil
			return ""
		}
		s := string(tree[:end])
		tree = tree[end+1:]
		return s
	}
	for ext := readString(); ext != ""; ext = readString() {
		for path := readString(); path != ""; path = readString() {
			for entry := readString(); entry != ""; entry = readString() {
				if len(tree) < 18 || le.Uint16(tree[16:]) != 0xffff {
					return nil, errMapFormat
				}
				preload := int(le.Uint16(tree[4:]))
				if ext == "vmdl_c" && path == "maps/"+name && entry == "world_physics" {
					offset := 28 + treeSize + word(tree[8:])
					length := word(tree[12:])
					if preload != 0 || le.Uint16(tree[6:]) != 0x7fff || length < 16 || offset+length > size {
						return nil, errMapFormat
					}
					var model [16]byte
					if _, err := file.ReadAt(model[:], offset); err != nil || le.Uint16(model[4:]) != 12 {
						return nil, errMapFormat
					}
					table, count := 8+word(model[8:]), word(model[12:])
					if table < 16 || count > 128 || table+count*12 > length {
						return nil, errMapFormat
					}
					for i := int64(0); i < count; i++ {
						var block [12]byte
						addr := table + i*12
						if _, err := file.ReadAt(block[:], offset+addr); err != nil {
							return nil, err
						}
						if string(block[:4]) == "PHYS" {
							start, n := addr+4+word(block[4:]), word(block[8:])
							if start < table+count*12 || n < 120 || n > 96<<20 || start+n > length {
								return nil, errMapFormat
							}
							return io.NewSectionReader(file, offset+start, n), nil
						}
					}
					return nil, errMapFormat
				}
				if len(tree) < 18+preload {
					return nil, errMapFormat
				}
				tree = tree[18+preload:]
			}
		}
	}
	return nil, errMapFormat
}
