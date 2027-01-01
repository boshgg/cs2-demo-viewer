package main

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

const playbackBudget int64 = 384 << 20

// Use only server-generated cache names. Browser input is never a path.
func playbackPathFor(file string) string {
	return filepath.Join(filepath.Dir(file), "playback-v1", fmt.Sprintf("%x.pack", sha256.Sum256([]byte(filepath.Base(file)))))
}

func prunePlayback(dir, keep string, budget int64) {
	entries, _ := os.ReadDir(dir)
	var files []os.FileInfo
	var size int64
	for _, e := range entries {
		if !e.Type().IsRegular() || !strings.HasSuffix(e.Name(), ".pack") || len(e.Name()) != 69 {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		size += info.Size()
		if info.Name() != keep {
			files = append(files, info)
		}
	}
	sort.Slice(files, func(i, j int) bool { return files[i].ModTime().Before(files[j].ModTime()) })
	for _, f := range files {
		if size <= budget {
			break
		}
		if os.Remove(filepath.Join(dir, f.Name())) == nil {
			size -= f.Size()
		}
	}
}

func (a *app) makePlaybackPack(ctx context.Context, key statisticsSnapshot, data *DemoData) error {
	dst := playbackPathFor(key.file)
	select {
	case a.playbackGate <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	case <-a.ctx.Done():
		return a.ctx.Err()
	}
	defer func() { <-a.playbackGate }()
	if _, err := os.Stat(dst); err == nil {
		return nil
	}
	dir := filepath.Dir(dst)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".build-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if data != nil {
		err = packParsedReplay(ctx, key, data, f)
	} else {
		err = buildPlaybackPack(ctx, key, f)
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	if ctx.Err() != nil || a.ctx.Err() != nil || data == nil && !a.currentStatisticsSnapshot(key) {
		return context.Canceled
	}
	if err = os.Rename(f.Name(), dst); err != nil {
		return err
	}
	prunePlayback(dir, filepath.Base(dst), playbackBudget)
	return nil
}

func readPlaybackEntry(path, name string) ([]byte, error) {
	pack, err := zip.OpenReader(path)
	if err != nil {
		return nil, err
	}
	defer pack.Close()
	for _, file := range pack.File {
		if file.Name != name {
			continue
		}
		if file.Method != zip.Store || file.UncompressedSize64 > 64<<20 {
			return nil, zip.ErrFormat
		}
		r, err := file.Open()
		if err != nil {
			return nil, err
		}
		defer r.Close()
		payload, err := io.ReadAll(r)
		if err != nil {
			return nil, err
		}
		if len(payload) < 18 || payload[0] != 0x1f || payload[1] != 0x8b {
			return nil, zip.ErrFormat
		}
		return payload, nil
	}
	return nil, os.ErrNotExist
}

func (a *app) playback(w http.ResponseWriter, r *http.Request) {
	// Recheck guest visibility for every part, even on a warm cache hit.
	j := a.getJob(r)
	if j == nil {
		apiError(w, 404, "录像不存在，请从资料库重新选择")
		return
	}
	j.mu.Lock()
	key := statisticsSnapshot{job: j, id: j.ID, revision: j.Revision, file: j.result, mapName: j.Map}
	ready := j.Status == "ready"
	j.mu.Unlock()
	if !ready {
		apiError(w, 409, "Demo 尚未完成解析")
		return
	}
	name := "index"
	q := r.URL.Query()
	if q.Has("part") {
		part, err := strconv.Atoi(q.Get("part"))
		if err != nil || part < 0 || part > 10000 {
			apiError(w, 400, "回合编号无效")
			return
		}
		if q.Get("rev") != key.revision {
			apiError(w, 409, "录像已更新，请重新打开")
			return
		}
		name = strconv.Itoa(part)
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(a.ctx, cancel)
	defer stop()
	path := playbackPathFor(key.file)
	if _, err := os.Stat(path); err != nil {
		if err = a.makePlaybackPack(ctx, key, nil); err != nil {
			apiError(w, 503, "暂时无法分段读取回放")
			return
		}
	}
	b, err := readPlaybackEntry(path, name)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) && name != "index" {
			apiError(w, 404, "回合不存在")
			return
		}
		// Only discard the disposable derivative. The original stays usable.
		if errors.Is(err, zip.ErrChecksum) || errors.Is(err, zip.ErrFormat) {
			_ = os.Remove(path)
		}
		apiError(w, 503, "暂时无法分段读取回放")
		return
	}
	if !a.currentStatisticsSnapshot(key) || a.getJob(r) != j {
		apiError(w, 409, "录像已更新，请重新打开")
		return
	}
	if name == "index" {
		now := time.Now()
		_ = os.Chtimes(path, now, now)
		if a.hosted.edgeEnabled() && hostedGuest(ctx) && edgeID.MatchString(key.id) &&
			edgeRevision.MatchString(key.revision) && strings.HasPrefix(key.revision, key.id) {
			if sums := j.edgeIndex.digests(ctx, path, key.revision); sums != "" {
				w.Header().Set("X-Viewer-Round-Hashes", sums)
			}
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Add("Vary", "Accept-Encoding")
	w.Header().Set("X-Demo-Revision", key.revision)
	// Fetch exposes decoded bytes, while Content-Length refers to compressed bytes.
	w.Header().Set("X-Replay-Bytes", strconv.FormatUint(uint64(binary.LittleEndian.Uint32(b[len(b)-4:])), 10))
	if acceptsGzip(r.Header.Get("Accept-Encoding")) {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Content-Length", strconv.Itoa(len(b)))
		_, _ = w.Write(b)
		return
	}
	gz, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		apiError(w, 503, "暂时无法分段读取回放")
		return
	}
	defer gz.Close()
	_, _ = io.Copy(w, contextReader{ctx, gz})
}
