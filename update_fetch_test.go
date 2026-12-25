package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestUpdateReleaseVersions(t *testing.T) {
	for _, v := range []string{"v1.2.3", "4.3", "01.2.3", "1.0.0-beta.1", "1.0.0+nightly", "2.1.-1", "1.0.0/", "1.0.0\n", "1.2.34567891234567891234"} {
		if validReleaseVersion(v) || newerReleaseVersion(v, "0.0.1") || newerReleaseVersion("1.2.3", v) {
			t.Errorf("accepted invalid version %q", v)
		}
	}
	for _, pair := range [][2]string{{"5.0.0", "4.19.2"}, {"4.10.0", "4.9.9"}, {"1.2.12", "1.2.3"}} {
		if !newerReleaseVersion(pair[0], pair[1]) || newerReleaseVersion(pair[1], pair[0]) || newerReleaseVersion(pair[0], pair[0]) {
			t.Errorf("bad ordering of %v", pair)
		}
	}
}

func TestUpdateReleaseManifest(t *testing.T) {
	const base = `{"tag_name":"v4.20.0","target_commitish":"0123456789abcdef0123456789abcdef01234567","draft":false,"prerelease":false,
	"body":"## v4.20.0\r\n- 这次的更新\r\n## v4.19.0\r\n- older","assets":[
	{"id":1234,"state":"uploaded","name":"cs2-demo-viewer-v4.20.0-windows-amd64.zip","size":12100000,
	"digest":"sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
	"browser_download_url":"https://github.com/boshgg/cs2-demo-viewer/releases/download/v4.20.0/cs2-demo-viewer-v4.20.0-windows-amd64.zip"}]}`
	for _, platform := range []string{"windows/amd64", "darwin/amd64", "darwin/arm64"} {
		data := []byte(strings.ReplaceAll(base, "windows-amd64", strings.ReplaceAll(platform, "/", "-")))
		r, err := parseViewerRelease(data, "4.9.0", platform)
		if err != nil || r.Version != "4.20.0" || r.Size != 12100000 || r.Notes != "v4.20.0\n- 这次的更新" || !r.valid() {
			t.Fatalf("%s: unexpected release %+v %v", platform, r, err)
		}
	}
	for _, current := range []string{"4.20.0", "4.21.0", "10.0.0"} {
		r, err := parseViewerRelease([]byte(base), current, "darwin/arm64")
		if err != nil || r.Version != current || r.valid() {
			t.Errorf("non-update became installable: %+v, %v", r, err)
		}
	}
	if _, err := parseViewerRelease([]byte(base), "4.19.0", "darwin/arm64"); !errors.Is(err, errUpdateAsset) {
		t.Fatalf("missing package: %v", err)
	}
	for _, edit := range [][2]string{
		{`"draft":false`, `"draft":true`}, {`"prerelease":false`, `"prerelease":true`},
		{"v4.20.0", "v4.20.0-rc.1"}, {"uploaded", "open"}, {"sha256:", ""}, {"12100000", "987654321"},
		{"0123456789abcdef", "wrong"}, {"boshgg/", "other/"}, {"https://", "http://"}, {`"id":1234`, `"id":0`},
	} {
		if _, err := parseViewerRelease([]byte(strings.Replace(base, edit[0], edit[1], 1)), "4.19.0", "windows/amd64"); !errors.Is(err, errUpdateInvalid) {
			t.Errorf("bad manifest accepted %v: %v", edit, err)
		}
	}
}

func TestUpdateReleaseRedirect(t *testing.T) {
	get := func(url string) *http.Request {
		req, err := http.NewRequest(http.MethodGet, url, nil)
		if err != nil {
			t.Fatal(err)
		}
		return req
	}
	start := get(viewerAssetPrefix + "1234")
	cdn := get("https://release-assets.githubusercontent.com/asset")
	if releaseRedirect(cdn, []*http.Request{start}) != nil || releaseRedirect(cdn, []*http.Request{get(viewerLatestURL)}) == nil {
		t.Fatal("only the archive download may redirect to GitHub's CDN")
	}
	for _, url := range []string{"http://release-assets.githubusercontent.com/", "https://release-assets.githubusercontent.com:222/", "https://release-assets.githubusercontent.com.other.invalid/", "https://user@release-assets.githubusercontent.com/", "https://127.0.0.1/"} {
		if releaseRedirect(get(url), []*http.Request{start}) == nil {
			t.Errorf("accepted %s", url)
		}
	}
}

func TestUpdateRejectsInvalidArchives(t *testing.T) {
	r := viewerRelease{Version: "4.20.0", platform: "windows/amd64", commit: strings.Repeat("b", 40)}
	manifest := "version=" + r.Version + "\r\ncommit=" + r.commit + "\r\nplatform=" + r.platform + "\r\n"
	if !r.matchesManifest("\ufeff"+manifest) || r.matchesManifest(manifest+"version=4.20.0") ||
		r.matchesManifest(strings.Replace(manifest, "amd64", "arm64", 1)) || r.matchesManifest(strings.Replace(manifest, r.commit, "HEAD", 1)) {
		t.Fatal("wrong VERSION.txt validation")
	}
	for _, issue := range []string{"wrong digest", "length", "../other", "C:/other", "bin\\..\\bad", "duplicate", "symlink", "wrong metadata", "invalid binary"} {
		t.Run(issue, func(t *testing.T) {
			var b bytes.Buffer
			z := zip.NewWriter(&b)
			put := func(name, value string, mode os.FileMode) {
				h := &zip.FileHeader{Name: r.stem() + "/" + name}
				h.SetMode(mode)
				w, err := z.CreateHeader(h)
				if err != nil {
					t.Fatal(err)
				}
				if _, err = io.WriteString(w, value); err != nil {
					t.Fatal(err)
				}
			}
			meta := manifest
			if issue == "wrong metadata" {
				meta = strings.ReplaceAll(meta, "4.20.0", "4.21.0")
			}
			put("VERSION.txt", meta, 0644)
			put("bin/cs2-viewer.exe", "not an executable", 0755)
			switch issue {
			case "../other", "C:/other", "bin\\..\\bad":
				put(issue, "other", 0644)
			case "duplicate":
				put("VERSION.txt", manifest, 0644)
			case "symlink":
				put("link", "../../target", os.ModeSymlink|0777)
			}
			if err := z.Close(); err != nil {
				t.Fatal(err)
			}
			pkg := r
			pkg.Size = int64(b.Len())
			pkg.digest = fmt.Sprintf("sha256:%x", sha256.Sum256(b.Bytes()))
			if issue == "wrong digest" {
				pkg.digest = "sha256:" + strings.Repeat("a", 64)
			}
			if issue == "length" {
				pkg.Size--
			}
			dir := t.TempDir()
			if err := stageViewerArchive(context.Background(), pkg, dir, &b, nil); !errors.Is(err, errUpdateInvalid) {
				t.Fatalf("archive error=%v", err)
			}
			if entries, err := os.ReadDir(dir); err != nil || len(entries) != 0 {
				t.Fatal("left staged files after failure")
			}
		})
	}
}

func checkStagedViewer(t *testing.T, r viewerRelease, stage func(string, func(int64)) error) {
	t.Helper()
	dir := t.TempDir()
	var bytes int64
	if err := stage(dir, func(n int64) {
		if n < bytes || n > r.Size {
			t.Fatal("invalid download progress")
		}
		bytes = n
	}); err != nil {
		t.Fatal(err)
	}
	if bytes != r.Size {
		t.Fatal("incomplete download")
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 2 {
		t.Fatalf("unexpected files %v: %v", entries, err)
	}
	bin := "cs2-viewer"
	if r.platform == "windows/amd64" {
		bin += ".exe"
	}
	fi, err := os.Stat(filepath.Join(dir, bin))
	if err != nil || !fi.Mode().IsRegular() || (runtime.GOOS != "windows" && fi.Mode().Perm()&0100 == 0) {
		t.Fatalf("missing executable: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "VERSION.txt"))
	if err != nil || !r.matchesManifest(string(raw)) {
		t.Fatalf("manifest: %v", err)
	}
	t.Logf("verified %s %s commit %s from %d bytes", r.Version, r.platform, r.commit, r.Size)
}

// Release jobs run this against the exact ZIP they are about to publish.
func TestUpdatePackagedArchive(t *testing.T) {
	file := os.Getenv("CS2_VIEWER_UPDATE_ARCHIVE")
	if file == "" {
		t.Skip("set CS2_VIEWER_UPDATE_ARCHIVE to a built release ZIP")
	}
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	commit, err := exec.Command("git", "rev-parse", "HEAD").Output()
	if err != nil {
		t.Fatal(err)
	}
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.Seek(0, 0); err != nil {
		t.Fatal(err)
	}
	r := viewerRelease{Version: appVersion, Size: n, digest: fmt.Sprintf("sha256:%x", h.Sum(nil)), commit: strings.TrimSpace(string(commit))}
	for _, platform := range []string{"windows/amd64", "darwin/arm64", "darwin/amd64"} {
		r.platform = platform
		if filepath.Base(file) == r.stem()+".zip" {
			checkStagedViewer(t, r, func(dir string, progress func(int64)) error {
				return stageViewerArchive(context.Background(), r, dir, f, progress)
			})
			return
		}
	}
	t.Fatal("invalid release archive name")
}

// Explicit network smoke test only. The downloaded program is never run.
func TestUpdatePublishedPackage(t *testing.T) {
	platform := os.Getenv("CS2_VIEWER_UPDATE_PLATFORM")
	if platform == "" {
		t.Skip("set CS2_VIEWER_UPDATE_PLATFORM for a live GitHub download check")
	}
	r, err := checkViewerRelease(context.Background(), "0.0.0", platform)
	if err != nil {
		t.Fatal(err)
	}
	if r.Version != appVersion {
		t.Fatalf("latest GitHub version %s, expected %s", r.Version, appVersion)
	}
	checkStagedViewer(t, r, func(dir string, progress func(int64)) error {
		return stageViewerRelease(context.Background(), r, dir, progress)
	})
}
