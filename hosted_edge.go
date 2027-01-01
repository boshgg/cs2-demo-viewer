package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The edge is an optional, read-only data origin. The web application, the
// library, all authentication and every write stay on the primary origin.
type hostedEdge struct {
	Origin  string                   `json:"origin"`
	Files   map[string]scenePackInfo `json:"files"`
	Staging bool                     `json:"-"`
}

var edgeHost = regexp.MustCompile(`^https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)
var edgeArt = regexp.MustCompile(`^(?:maps/[a-z0-9_]+\.png|icons/[a-z0-9_]+\.svg)$`)
var edgeID = regexp.MustCompile(`^[0-9a-f]{24}$`)
var edgeRevision = regexp.MustCompile(`^[0-9a-f]{24}(?:-[0-9]{1,20})?$`)

func (s *hostedSite) configureEdge(origin string) error {
	if origin == "" {
		return nil
	}
	if s == nil || s.base != "/viewer/" || origin == s.origin || (origin != "stage" && (len(origin) > 261 || !edgeHost.MatchString(origin))) {
		return fmt.Errorf("expected an independent HTTPS data origin for hosted /viewer/")
	}
	s.edge = &hostedEdge{Origin: origin, Staging: origin == "stage"}
	return nil
}

func (s *hostedSite) edgeEnabled() bool {
	return s != nil && s.edge != nil && !s.edge.Staging
}

// No HTML, JS, JSON configuration, demo sources, directory enumeration or
// arbitrary proxy targets. The edge can only fetch these exact public bytes.
func (a *app) registerEdge(mux *http.ServeMux, parserDigest string) (config, client string) {
	if a.hosted == nil || a.hosted.edge == nil {
		return
	}
	files := make(map[string]scenePackInfo)
	for _, dir := range []string{"maps", "icons"} {
		entries, _ := fs.ReadDir(a.assets, dir)
		for _, entry := range entries {
			path := dir + "/" + entry.Name()
			if entry.IsDir() || !edgeArt.MatchString(path) {
				continue
			}
			if b, err := fs.ReadFile(a.assets, path); err == nil {
				files[path] = scenePackInfo{Hash: fmt.Sprintf("%x", sha256.Sum256(b)), Size: len(b)}
			}
		}
	}
	if info, err := fs.Stat(a.assets, "offline-parser.wasm"); err == nil && len(parserDigest) == 64 {
		files["offline-parser.wasm"] = scenePackInfo{Hash: parserDigest, Size: int(info.Size())}
	}
	// The deployment probe can warm only these public, versioned assets before
	// changing a single client URL. There is no demo or account data here.
	mux.HandleFunc("GET /edge-v1/manifest.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		jsonResponse(w, http.StatusOK, files)
	})
	mux.HandleFunc("GET /edge-v1/static/{hash}/{path...}", func(w http.ResponseWriter, r *http.Request) {
		path := r.PathValue("path")
		file, ok := files[path]
		if !ok || r.URL.RawQuery != "" || file.Hash != r.PathValue("hash") {
			http.NotFound(w, r)
			return
		}
		f, err := a.assets.Open(path)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		stream, ok := f.(io.ReadSeeker)
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		w.Header().Set("ETag", strconv.Quote(file.Hash))
		http.ServeContent(w, r, path, time.Time{}, stream)
	})
	mux.HandleFunc("GET /edge-v1/round/{id}/{rev}/{part}", a.edgeRound)
	if !a.hosted.edgeEnabled() {
		return
	}
	helper, err := fs.ReadFile(a.assets, "viewer-edge.js")
	if err != nil {
		return
	}
	settings := hostedEdge{Origin: a.hosted.edge.Origin, Files: files}
	b, _ := json.Marshal(settings)
	return string(b), string(helper)
}

// A browser receives hashes only after a guest read of a published index.
// Hash the compressed bytes, so checking a pack never needs to inflate it.
// Hold a separate lock from the job to avoid blocking playback and revocation.
type edgeRoundIndex struct {
	mu               sync.Mutex
	revision, hashes string
}

func (e *edgeRoundIndex) digests(ctx context.Context, path, rev string) string {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.revision == rev && e.hashes != "" {
		return e.hashes
	}
	pack, err := zip.OpenReader(path)
	if err != nil {
		return ""
	}
	defer pack.Close()
	// Leave room for other fields in a 4 KiB upstream response header. Longer matches
	// can still use the regular transport with no change to round selection.
	if len(pack.File) < 2 || len(pack.File) > 61 {
		return ""
	}
	hashes := make([]string, len(pack.File)-1)
	for _, f := range pack.File {
		if f.Name == "index" {
			continue
		}
		i, err := strconv.Atoi(f.Name)
		if err != nil || i < 0 || i >= len(hashes) || hashes[i] != "" || f.Method != zip.Store || f.UncompressedSize64 > 64<<20 {
			return ""
		}
		r, err := f.Open()
		if err != nil {
			return ""
		}
		h := sha256.New()
		_, err = io.Copy(h, contextReader{ctx, r})
		r.Close()
		if err != nil {
			return ""
		}
		hashes[i] = base64.StdEncoding.EncodeToString(h.Sum(nil))
	}
	for _, h := range hashes {
		if h == "" {
			return ""
		}
	}
	e.revision, e.hashes = rev, strings.Join(hashes, ",")
	return e.hashes
}

// The edge runs a fresh, uncached HEAD authorization before serving *any*
// cached round. A visitor must still be able to open the original now.
// The only body available here is an existing gzip member of a public pack.
func (a *app) edgeRound(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	reject := func() { w.WriteHeader(http.StatusForbidden) }
	id, rev, part := r.PathValue("id"), r.PathValue("rev"), r.PathValue("part")
	i, err := strconv.Atoi(part)
	if err != nil || i < 0 || i >= 60 || strconv.Itoa(i) != part || !edgeID.MatchString(id) || !edgeRevision.MatchString(rev) || !strings.HasPrefix(rev, id) ||
		r.URL.RawQuery != "" || r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" || r.Header.Get("Range") != "" {
		reject()
		return
	}
	r = r.WithContext(context.WithValue(r.Context(), hostedOwnerKey{}, false))
	j := a.getJob(r)
	if j == nil {
		reject()
		return
	}
	j.mu.Lock()
	key := statisticsSnapshot{job: j, id: j.ID, revision: j.Revision, file: j.result, mapName: j.Map}
	ready := j.Status == "ready"
	j.mu.Unlock()
	if !ready || key.revision != rev || key.id != id || key.file == "" {
		reject()
		return
	}
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	b, err := readPlaybackEntry(playbackPathFor(key.file), part)
	if err != nil || !a.currentStatisticsSnapshot(key) || a.getJob(r) != j {
		reject()
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	w.Header().Set("X-Viewer-Public-Round", "1")
	_, _ = w.Write(b)
}
