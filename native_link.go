package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The OS may hand us a link from any website. Accept IDs and a round only.
// The actual remote host and resource paths are selected here.
var nativeLinkPattern = regexp.MustCompile(`^cs2replay://(online|offline)/([0-9a-f]+)/([1-9][0-9]{0,4})$`)

const nativeSite = "https://boshgg.com/viewer/api/demos/"

func parseNativeLink(link string) (kind, id string, round int, err error) {
	if len(link) <= 110 {
		parts := nativeLinkPattern.FindStringSubmatch(link)
		if parts != nil && ((parts[1] == "online" && validSessionID(parts[2])) || (parts[1] == "offline" && validSessionHash(parts[2]))) {
			n, _ := strconv.Atoi(parts[3])
			return parts[1], parts[2], n, nil
		}
	}
	return "", "", 0, errors.New("无效的 CS2 回放链接 / Invalid CS2 Replay link")
}

func handleNativeLink(ctx context.Context, link string) error {
	kind, id, round, err := parseNativeLink(link)
	if err != nil {
		return err
	}
	cache, err := nativeCacheDir()
	if err != nil {
		return err
	}
	fmt.Printf("CS2 Replay · 准备第 %d 回合 / Preparing round %d…\n", round, round)
	digest := id
	var tick *int
	var size int64
	client := &http.Client{Timeout: 30 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if kind == "online" {
		res, err := nativeGet(ctx, client, nativeSite+id+"/native-round/"+strconv.Itoa(round))
		if err != nil {
			return err
		}
		var meta struct {
			ID        string `json:"id"`
			Round     int    `json:"round"`
			StartTick *int   `json:"startTick"`
			SHA256    string `json:"sha256"`
			Size      int64  `json:"size"`
		}
		err = json.NewDecoder(io.LimitReader(res.Body, 16<<10)).Decode(&meta)
		res.Body.Close()
		if err != nil || meta.ID != id || meta.Round != round || !validSessionHash(meta.SHA256) || meta.Size <= 0 || meta.Size > maxUploadBytes || (meta.StartTick != nil && (*meta.StartTick < 0 || *meta.StartTick > 2147483647)) {
			return errors.New("服务器返回的回合信息不完整 / Invalid online round metadata")
		}
		digest, tick, size = strings.ToLower(meta.SHA256), meta.StartTick, meta.Size
	}
	path := nativeKnownSource(ctx, cache, digest)
	if path == "" {
		if kind == "offline" {
			path, err = nativePickAndRemember(ctx, cache, digest)
		} else {
			fmt.Printf("下载比赛原片 / Downloading demo (%.1f MiB)…\n", float64(size)/(1<<20))
			var res *http.Response
			res, err = nativeGet(ctx, client, nativeSite+id+"/native-file")
			if err == nil {
				defer res.Body.Close()
				path, err = storeNativeDemo(ctx, cache, digest, res.Body, size)
			}
		}
		if err != nil {
			return err
		}
	}
	if tick == nil {
		start, err := nativeRoundTickForHash(ctx, path, digest, round)
		if err != nil {
			return err
		}
		tick = &start
	}
	return nativePlay(ctx, path, *tick)
}

func nativeGet(ctx context.Context, client *http.Client, url string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	for attempt := 0; ; attempt++ {
		res, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		if res.StatusCode == http.StatusOK {
			return res, nil
		}
		var detail struct{ Error string }
		_ = json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&detail)
		res.Body.Close()
		if res.StatusCode != http.StatusTooManyRequests || attempt >= 6 {
			return nil, fmt.Errorf("在线录像 / Online demo: HTTP %d %s", res.StatusCode, detail.Error)
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(3 * time.Second):
		}
	}
}

func nativeCacheDir() (string, error) {
	base, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	cache := filepath.Join(base, "CS2Replay", "native-demos")
	if err := os.MkdirAll(cache, 0700); err != nil {
		return "", err
	}
	return cache, nil
}

// Staging and verified originals live on the same volume. Only files created by
// this helper are expired; original DEMs and the viewer library are never pruned.
func expireNativeCache(cache string, now time.Time) {
	entries, _ := os.ReadDir(cache)
	for _, e := range entries {
		name := e.Name()
		if len(name) == 68 && strings.HasSuffix(name, ".dem") && validSessionHash(name[:64]) && e.Type().IsRegular() {
			if info, err := e.Info(); err == nil && now.Sub(info.ModTime()) > 7*24*time.Hour {
				_ = os.Remove(filepath.Join(cache, name))
			}
		}
	}
}

func nativeDigestMatches(ctx context.Context, path, digest string) bool {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() < 8 || info.Size() > maxUploadBytes {
		return false
	}
	hash, err := hashStableFile(ctx, path, info)
	return err == nil && hash == digest
}

func nativeKnownSource(ctx context.Context, cache, digest string) string {
	if !validSessionHash(digest) {
		return ""
	}
	cached := filepath.Join(cache, digest+".dem")
	if nativeDigestMatches(ctx, cached, digest) {
		now := time.Now()
		_ = os.Chtimes(cached, now, now)
		expireNativeCache(cache, now)
		return cached
	}
	expireNativeCache(cache, time.Now())
	var saved string
	if body, err := os.ReadFile(filepath.Join(cache, digest+".json")); err == nil && json.Unmarshal(body, &saved) == nil && filepath.IsAbs(saved) && strings.EqualFold(filepath.Ext(saved), ".dem") && nativeDigestMatches(ctx, saved, digest) {
		return saved
	}
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	demoDir, dataDir := installationDirectories(exe)
	return nativeManifestSource(ctx, cache, demoDir, dataDir, digest)
}

func nativeManifestSource(ctx context.Context, cache, demoDir, dataDir, digest string) string {
	var manifest libraryManifest
	body, err := os.ReadFile(filepath.Join(dataDir, "library.json"))
	if err != nil || json.Unmarshal(body, &manifest) != nil || manifest.Version != 1 {
		return ""
	}
	if manifest.Directory != nil && *manifest.Directory != "" {
		if !filepath.IsAbs(*manifest.Directory) {
			return ""
		}
		demoDir = *manifest.Directory
	}
	for _, source := range manifest.Sources {
		source.Source = resolveLibraryPath(demoDir, source.Source)
		if source.ContentSHA256 != digest || !validLibrarySource(demoDir, source) || !sourceAvailableIn(demoDir, source) {
			continue
		}
		if source.Member == "" {
			if nativeDigestMatches(ctx, source.Source, digest) {
				return source.Source
			}
		} else if path, err := nativeArchiveDemo(ctx, cache, source.Source, digest, source.Member); err == nil {
			return path
		}
	}
	for _, job := range manifest.Jobs {
		job.Source = resolveLibraryPath(dataDir, job.Source)
		if job.OwnedSource && job.ContentSHA256 == digest && safeSourcePath(dataDir, job.Source) && nativeDigestMatches(ctx, job.Source, digest) {
			return job.Source
		}
	}
	return ""
}

func nativeChooseSource(ctx context.Context, digest string) (string, error) {
	if !validSessionHash(digest) {
		return "", errors.New("缺少原片校验信息 / Missing demo fingerprint")
	}
	cache, err := nativeCacheDir()
	if err != nil {
		return "", err
	}
	if path := nativeKnownSource(ctx, cache, digest); path != "" {
		return path, nil
	}
	return nativePickAndRemember(ctx, cache, digest)
}

func nativePickAndRemember(ctx context.Context, cache, digest string) (string, error) {
	path, err := pickNativeDemo(ctx)
	if err != nil {
		return "", err
	}
	if path == "" {
		return "", errors.New("已取消选择录像 / Demo selection canceled")
	}
	if strings.EqualFold(filepath.Ext(path), ".zip") {
		return nativeArchiveDemo(ctx, cache, path, digest, "")
	}
	if !strings.EqualFold(filepath.Ext(path), ".dem") || !nativeDigestMatches(ctx, path, digest) {
		return "", errors.New("所选文件与当前回放不匹配 / The selected file does not match this replay")
	}
	body, _ := json.Marshal(path)
	_ = os.WriteFile(filepath.Join(cache, digest+".json"), body, 0600)
	return path, nil
}

func nativeArchiveDemo(ctx context.Context, cache, path, digest, member string) (string, error) {
	z, err := zip.OpenReader(path)
	if err != nil {
		return "", err
	}
	defer z.Close()
	for _, f := range z.File {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		if !safeArchiveMember(f.Name) || (member != "" && f.Name != member) || !f.Mode().IsRegular() || f.UncompressedSize64 < 8 || f.UncompressedSize64 > uint64(maxUploadBytes) {
			continue
		}
		r, err := f.Open()
		if err != nil {
			return "", err
		}
		target, err := storeNativeDemo(ctx, cache, digest, r, int64(f.UncompressedSize64))
		r.Close()
		if err == nil {
			return target, nil
		}
		if !errors.Is(err, errNativeDigestMismatch) {
			return "", err
		}
	}
	return "", errors.New("压缩包里找不到与当前回放一致的 DEM / No matching demo in the ZIP")
}

var errNativeDigestMismatch = errors.New("原片内容校验失败 / Demo checksum mismatch")

func storeNativeDemo(ctx context.Context, cache, digest string, r io.Reader, size int64) (string, error) {
	if !validSessionHash(digest) || size < 8 || size > maxUploadBytes {
		return "", errNativeDigestMismatch
	}
	f, err := os.CreateTemp(cache, ".pending-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name())
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, hash), io.LimitReader(contextReader{ctx, r}, size+1))
	closeErr := f.Close()
	if err != nil {
		return "", err
	}
	if closeErr != nil {
		return "", closeErr
	}
	if n != size || hex.EncodeToString(hash.Sum(nil)) != digest {
		return "", errNativeDigestMismatch
	}
	target := filepath.Join(cache, digest+".dem")
	if err = os.Rename(f.Name(), target); err != nil && !nativeDigestMatches(ctx, target, digest) {
		return "", err
	}
	return target, nil
}
