package main

import (
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type nativeReplaySelection struct {
	job       *job
	directory string
	sources   []librarySource
	size      int64
}

// Only public catalog bindings may supply original bytes on a hosted server,
// even when the visitor happens to be signed in as the owner.
func (a *app) nativeSelection(id string) (*nativeReplaySelection, int) {
	a.mu.Lock()
	defer a.mu.Unlock()
	j := a.jobs[id]
	if j == nil || !validSessionID(id) {
		return nil, 404
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	s := &nativeReplaySelection{directory: a.demoDir}
	for _, src := range a.sourcesForJobLocked(id) {
		if (j.contentSHA256 == "" || src.ContentSHA256 == j.contentSHA256) && validLibrarySource(a.demoDir, src) && sourceAvailableIn(a.demoDir, src) {
			s.sources = append(s.sources, src)
		}
	}
	if a.hosted != nil && len(s.sources) == 0 {
		return nil, 404
	}
	if j.Status != "ready" {
		return nil, 409
	}
	s.job = &job{ID: j.ID, Name: j.Name, Revision: j.Revision, result: j.result, ctx: j.ctx, source: j.source, ownedSource: j.ownedSource, contentSHA256: j.contentSHA256, sourceSize: j.sourceSize, sourceModTime: j.sourceModTime}
	if len(s.sources) > 0 {
		s.size = s.sources[0].MemberSize
		s.job.contentSHA256 = s.sources[0].ContentSHA256
	}
	return s, 200
}

func (a *app) nativeSelectionForRequest(w http.ResponseWriter, r *http.Request) *nativeReplaySelection {
	s, status := a.nativeSelection(r.PathValue("id"))
	if status == 404 {
		apiError(w, status, "录像不存在或已取消发布")
	}
	if status == 409 {
		apiError(w, status, "请先完成录像解析")
	}
	return s
}

var errNativeRound = errors.New("录像中没有这个回合")

// The replay writer places the round table before its large frame array. Read
// just that prefix on normal requests. Older/reordered JSON uses the existing
// streaming reader, which skips frames individually.
func nativeCachedRounds(ctx context.Context, s *nativeReplaySelection) ([]Round, error) {
	f, err := os.Open(s.job.result)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return nil, err
	}
	defer gz.Close()
	d := json.NewDecoder(io.LimitReader(contextReader{ctx, gz}, 4<<20))
	if first, err := d.Token(); err != nil || first != json.Delim('{') {
		return nil, errors.New("invalid replay header")
	}
	var id string
	var rounds []Round
	for d.More() {
		key, err := d.Token()
		if err != nil {
			return nil, err
		}
		switch key {
		case "id":
			err = d.Decode(&id)
		case "rounds":
			err = d.Decode(&rounds)
		case "frames", "damage", "shots", "events", "utilities":
			var metadata analysisTimingReplay
			if err = streamAnalysisReplay(ctx, s.job.result, &metadata, nil); err != nil {
				return nil, err
			}
			if metadata.ID != s.job.ID {
				return nil, errors.New("invalid replay identity")
			}
			return metadata.Rounds, nil
		default:
			var discard json.RawMessage
			err = d.Decode(&discard)
		}
		if err != nil {
			return nil, err
		}
		if id != "" && rounds != nil {
			if id != s.job.ID {
				return nil, errors.New("invalid replay identity")
			}
			return rounds, nil
		}
	}
	return nil, errors.New("invalid replay header")
}

func nativeFindRound(rounds []Round, number int) (*int, error) {
	for _, r := range rounds {
		if r.Number == number {
			if r.StartTick != nil && *r.StartTick < 0 {
				return nil, errors.New("invalid replay tick")
			}
			return r.StartTick, nil
		}
	}
	return nil, errNativeRound
}

func nativeRoundTickFromFile(ctx context.Context, path string, round int) (int, error) {
	return nativeRoundTickForHash(ctx, path, "", round)
}

var nativeIndexGate = make(chan struct{}, 1)

// The helper verifies the original file against digest before entering here.
// A legacy round table is tiny; write it atomically and only once per original.
// A read-only/unavailable cache must not prevent a successful game launch.
func nativeRoundTickForHash(ctx context.Context, path, digest string, round int) (int, error) {
	if round < 1 {
		return 0, errNativeRound
	}
	select {
	case nativeIndexGate <- struct{}{}:
		defer func() { <-nativeIndexGate }()
	case <-ctx.Done():
		return 0, ctx.Err()
	}
	var indexPath string
	if validSessionHash(digest) {
		if dir, err := nativeCacheDir(); err == nil {
			indexPath = filepath.Join(dir, digest+".rounds-v1.json")
			if f, err := os.Open(indexPath); err == nil {
				var ticks map[int]int
				err = json.NewDecoder(io.LimitReader(f, 256<<10)).Decode(&ticks)
				f.Close()
				if tick, ok := ticks[round]; err == nil && ok && tick >= 0 && int64(tick) <= 2147483647 {
					return tick, nil
				}
			}
		}
	}
	// Legacy 2D timestamps omit warmup and compensate for tick resets. Only
	// the original demo can provide the native tick for these cached rounds.
	d, err := parseDemo(ctx, path, "native-round", "native.dem", func(float64) {})
	if err != nil {
		return 0, err
	}
	ticks := make(map[int]int, len(d.Rounds))
	for _, r := range d.Rounds {
		if r.StartTick != nil && *r.StartTick >= 0 {
			ticks[r.Number] = *r.StartTick
		}
	}
	if indexPath != "" && ctx.Err() == nil {
		if f, err := os.CreateTemp(filepath.Dir(indexPath), ".native-rounds-*.tmp"); err == nil {
			defer os.Remove(f.Name())
			writeErr := json.NewEncoder(f).Encode(ticks)
			closeErr := f.Close()
			if writeErr == nil && closeErr == nil {
				_ = os.Rename(f.Name(), indexPath)
			}
		}
	}
	tick, err := nativeFindRound(d.Rounds, round)
	if err != nil {
		return 0, err
	}
	if tick == nil {
		return 0, errors.New("原始录像中没有该回合的 tick")
	}
	return *tick, nil
}

func (a *app) nativeRequestedRound(w http.ResponseWriter, r *http.Request, s *nativeReplaySelection, number int) (*int, bool) {
	rounds, err := nativeCachedRounds(r.Context(), s)
	if err != nil {
		apiError(w, 409, "无法读取录像回合，请重新解析")
		return nil, false
	}
	tick, err := nativeFindRound(rounds, number)
	if err != nil {
		apiError(w, 404, errNativeRound.Error())
		return nil, false
	}
	return tick, true
}

func (a *app) nativeReplayRound(w http.ResponseWriter, r *http.Request) {
	n, err := strconv.Atoi(r.PathValue("round"))
	if err != nil || n < 1 {
		apiError(w, 400, "回合编号无效")
		return
	}
	s := a.nativeSelectionForRequest(w, r)
	if s == nil {
		return
	}
	tick, ok := a.nativeRequestedRound(w, r, s, n)
	if !ok {
		return
	}
	jsonResponse(w, 200, map[string]any{"id": s.job.ID, "name": s.job.Name, "round": n, "startTick": tick, "sha256": s.job.contentSHA256, "size": s.size})
}

func (a *app) nativeReplayPlay(w http.ResponseWriter, r *http.Request) {
	if a.hosted != nil {
		apiError(w, 403, "请使用本机查看器启动 CS2")
		return
	}
	var body struct {
		Round int `json:"round"`
	}
	contentType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	d.DisallowUnknownFields()
	if contentType != "application/json" || d.Decode(&body) != nil || body.Round < 1 || d.Decode(new(any)) != io.EOF {
		apiError(w, 400, "回合编号无效")
		return
	}
	s := a.nativeSelectionForRequest(w, r)
	if s == nil {
		return
	}
	tick, ok := a.nativeRequestedRound(w, r, s, body.Round)
	if !ok {
		return
	}
	file, err := a.nativeDesktopSource(r.Context(), s)
	if err != nil {
		if !validSessionHash(s.job.contentSHA256) {
			apiError(w, 409, "原始录像已移动，请将原文件放回录像目录并刷新")
			return
		}
		file, err = nativeChooseSource(r.Context(), s.job.contentSHA256)
		if err != nil {
			apiError(w, 409, err.Error())
			return
		}
	}
	if tick == nil {
		v, err := nativeRoundTickForHash(r.Context(), file, s.job.contentSHA256, body.Round)
		if err != nil {
			apiError(w, 409, "无法从原始录像读取回合位置")
			return
		}
		tick = &v
	}
	if err = nativePlay(r.Context(), file, *tick); err != nil {
		apiError(w, 409, err.Error())
		return
	}
	jsonResponse(w, 200, map[string]any{"round": body.Round, "startTick": *tick})
}

// Steam reads the path asynchronously. Use the real verified original when
// possible and retain a content-addressed file for an extracted ZIP member.
func (a *app) nativeDesktopSource(ctx context.Context, s *nativeReplaySelection) (string, error) {
	j := s.job
	for _, src := range s.sources {
		if src.Member != "" {
			continue
		}
		f, err := nativeOpenCatalogFile(ctx, s.directory, src)
		if err == nil {
			f.Close()
			return src.Source, nil
		}
	}
	if j.ownedSource && safeSourcePath(a.root, j.source) && nativeDigestMatches(ctx, j.source, j.contentSHA256) {
		return j.source, nil
	}
	if len(s.sources) == 0 && !j.ownedSource && safeSourcePath(s.directory, j.source) && regularDemo(j.source) {
		info, err := os.Stat(j.source)
		if err == nil && info.Size() == j.sourceSize && info.ModTime().UnixNano() == j.sourceModTime && (j.contentSHA256 == "" || nativeDigestMatches(ctx, j.source, j.contentSHA256)) {
			return j.source, nil
		}
	}
	if validSessionHash(j.contentSHA256) {
		cache, err := nativeCacheDir()
		if err != nil {
			return "", err
		}
		if cached := filepath.Join(cache, j.contentSHA256+".dem"); nativeDigestMatches(ctx, cached, j.contentSHA256) {
			now := time.Now()
			_ = os.Chtimes(cached, now, now)
			expireNativeCache(cache, now)
			return cached, nil
		}
		expireNativeCache(cache, time.Now())
		for _, src := range s.sources {
			if src.Member != "" {
				path, err := nativeArchiveDemo(ctx, cache, src.Source, src.ContentSHA256, src.Member)
				if err == nil {
					return path, nil
				}
			}
		}
	}
	return "", errors.New("原始录像不可用")
}

// Use the same opened descriptor for validation and serving. OpenInRoot also
// confines the lookup if a directory entry changes after catalog discovery.
func nativeOpenCatalogFile(ctx context.Context, dir string, src librarySource) (*os.File, error) {
	rel, err := filepath.Rel(dir, src.Source)
	if err != nil {
		return nil, err
	}
	f, err := os.OpenInRoot(dir, rel)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != src.MemberSize || info.ModTime().UnixNano() != src.SourceModTime {
		f.Close()
		return nil, errors.New("catalog source changed")
	}
	h := sha256.New()
	n, err := io.Copy(h, io.LimitReader(contextReader{ctx, f}, src.MemberSize+1))
	if err != nil || n != src.MemberSize || hex.EncodeToString(h.Sum(nil)) != src.ContentSHA256 {
		f.Close()
		return nil, errors.New("catalog content changed")
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

// This operation is separate from 2D replay/analysis. The web app requests it
// only for explicit native playback. Bound concurrent hashing and scratch space.
var nativeDownloadSlots = make(chan struct{}, 2)
var nativeZipSlot = make(chan struct{}, 1)

func (a *app) nativeReplayFile(w http.ResponseWriter, r *http.Request) {
	s := a.nativeSelectionForRequest(w, r)
	if s == nil {
		return
	}
	if len(s.sources) == 0 {
		apiError(w, 404, "原始录像未在录像库中发布")
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	setFileHeaders := func() {
		w.Header().Set("ETag", strconv.Quote(s.job.contentSHA256))
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s.dem"`, s.job.ID))
		w.Header().Set("Content-Type", "application/octet-stream")
	}
	if r.Method == http.MethodHead {
		setFileHeaders()
		http.ServeContent(w, r, s.job.ID+".dem", time.Time{}, io.NewSectionReader(strings.NewReader(""), 0, s.size))
		return
	}
	select {
	case nativeDownloadSlots <- struct{}{}:
		defer func() { <-nativeDownloadSlots }()
	default:
		w.Header().Set("Retry-After", "3")
		apiError(w, 429, "录像下载繁忙，请稍后重试")
		return
	}
	var file *os.File
	var err error
	var zipped []librarySource
	for _, src := range s.sources {
		if src.Member != "" {
			zipped = append(zipped, src)
			continue
		}
		file, err = nativeOpenCatalogFile(r.Context(), s.directory, src)
		if err == nil {
			break
		}
		if r.Context().Err() != nil {
			return
		}
	}
	if file == nil && len(zipped) > 0 {
		select {
		case nativeZipSlot <- struct{}{}:
			defer func() { <-nativeZipSlot }()
		default:
			w.Header().Set("Retry-After", "3")
			apiError(w, 429, "录像下载繁忙，请稍后重试")
			return
		}
		s.job.ctx = r.Context()
		path, cleanup, snapshotErr := a.snapshotSelectedSource(s.job, zipped, s.directory)
		defer cleanup()
		if snapshotErr == nil {
			file, err = os.Open(path)
		}
	}
	if file == nil || err != nil {
		apiError(w, 409, "原始录像已移动或更改，请刷新录像库")
		return
	}
	defer file.Close()
	setFileHeaders()
	info, err := file.Stat()
	if err != nil {
		apiError(w, 409, "无法读取录像")
		return
	}
	http.ServeContent(w, r, s.job.ID+".dem", info.ModTime(), file)
}
