package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"debug/buildinfo"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const (
	viewerReleaseAPI  = "https://api.github.com/repos/boshgg/cs2-demo-viewer/releases/"
	viewerLatestURL   = viewerReleaseAPI + "latest"
	viewerAssetPrefix = viewerReleaseAPI + "assets/"
	maxReleaseJSON    = 1 << 20
	maxReleaseBytes   = 256 << 20
)

var (
	errUpdateNetwork   = errors.New("GitHub connection failed")
	errUpdateTransfer  = fmt.Errorf("%w: transfer interrupted", errUpdateNetwork)
	errUpdateRateLimit = errors.New("GitHub rate limit reached")
	errUpdateAsset     = errors.New("no compatible release package")
	errUpdateInvalid   = errors.New("release verification failed")

	releaseVersionPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$`)
	releaseCommitPattern  = regexp.MustCompile(`^[0-9a-f]{40}$`)
	releaseDigestPattern  = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
)

func validReleaseVersion(v string) bool { return releaseVersionPattern.MatchString(v) }

func newerReleaseVersion(candidate, current string) bool {
	if !validReleaseVersion(candidate) || !validReleaseVersion(current) {
		return false
	}
	a, b := strings.Split(candidate, "."), strings.Split(current, ".")
	for i, part := range a {
		x, _ := strconv.Atoi(part)
		y, _ := strconv.Atoi(b[i])
		if x != y {
			return x > y
		}
	}
	return false
}

type viewerRelease struct {
	Version, Notes           string
	Size                     int64
	assetID                  int64
	platform, commit, digest string
}

func (r viewerRelease) stem() string {
	return "cs2-demo-viewer-v" + r.Version + "-" + strings.ReplaceAll(r.platform, "/", "-")
}

func (r viewerRelease) downloadURL() string {
	return "https://github.com/boshgg/cs2-demo-viewer/releases/download/v" + r.Version + "/" + r.stem() + ".zip"
}

func (r viewerRelease) valid() bool {
	return (r.platform == "windows/amd64" || r.platform == "darwin/amd64" || r.platform == "darwin/arm64") &&
		validReleaseVersion(r.Version) && releaseCommitPattern.MatchString(r.commit) &&
		releaseDigestPattern.MatchString(r.digest) && r.Size > 0 && r.Size <= maxReleaseBytes
}

// Metadata never redirects. A public download can redirect to GitHub's asset
// CDN. Never send browser, repository or viewer credentials with either GET.
func releaseRedirect(req *http.Request, via []*http.Request) error {
	u := req.URL
	if len(via) == 0 || len(via) >= 4 || !strings.HasPrefix(via[0].URL.String(), viewerAssetPrefix) || u.Scheme != "https" || u.User != nil ||
		(u.Host != "release-assets.githubusercontent.com" && u.Host != "objects.githubusercontent.com") {
		return errUpdateInvalid
	}
	return nil
}

// The proxy is scoped to one update request, never the browser, localhost or
// other Viewer clients. A non-Mac build keeps Go's normal environment handling.
type releaseHTTP struct {
	first    http.RoundTripper
	fallback func(context.Context) http.RoundTripper
}

// A large download can take minutes, but a silent connection should not block
// failover for the whole download timeout. Apply this only to updater sockets.
type releaseConn struct{ net.Conn }

func (c releaseConn) Read(b []byte) (int, error) {
	if err := c.SetReadDeadline(time.Now().Add(30 * time.Second)); err != nil {
		return 0, err
	}
	return c.Conn.Read(b)
}

func macReleaseTransport(proxy func(*http.Request) (*url.URL, error)) *http.Transport {
	dialer := &net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}
	return &http.Transport{
		Proxy: proxy,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			conn, err := dialer.DialContext(ctx, network, addr)
			if err != nil {
				return nil, err
			}
			return releaseConn{conn}, nil
		},
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 15 * time.Second,
	}
}

func newReleaseHTTP() releaseHTTP {
	if runtime.GOOS != "darwin" {
		return releaseHTTP{}
	}
	return releaseHTTP{
		first: macReleaseTransport(nil),
		fallback: func(ctx context.Context) http.RoundTripper {
			proxy := macOSUpdateProxy(ctx)
			if proxy == nil {
				return nil
			}
			return macReleaseTransport(proxy)
		},
	}
}

// Retry the complete operation, including body reads. Start at the fixed API
// URL again, never a possibly expired signed redirect or a partial ZIP.
func (h releaseHTTP) get(ctx context.Context, endpoint string, consume func(*http.Response) error) error {
	err := releaseAttempt(ctx, h.first, endpoint, consume)
	if !errors.Is(err, errUpdateTransfer) || h.fallback == nil || ctx.Err() != nil {
		return err
	}
	viaProxy := h.fallback(ctx)
	if viaProxy == nil || ctx.Err() != nil {
		return err
	}
	return releaseAttempt(ctx, viaProxy, endpoint, consume)
}

func releaseAttempt(ctx context.Context, transport http.RoundTripper, endpoint string, consume func(*http.Response) error) error {
	client := http.Client{Transport: transport, Timeout: 20 * time.Minute, CheckRedirect: releaseRedirect}
	if transport != nil {
		defer client.CloseIdleConnections()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return errUpdateInvalid
	}
	req.Header.Set("User-Agent", "cs2-demo-viewer/"+appVersion)
	if endpoint == viewerLatestURL {
		client.Timeout = 30 * time.Second
		req.Header.Set("Accept", "application/vnd.github+json")
	} else {
		req.Header.Set("Accept", "application/octet-stream")
		req.Header.Set("Accept-Encoding", "identity")
	}
	res, err := client.Do(req)
	if err != nil {
		var cert *tls.CertificateVerificationError
		if errors.Is(err, errUpdateInvalid) || errors.As(err, &cert) {
			return errUpdateInvalid
		}
		return errUpdateTransfer // never surface a signed CDN URL
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
		return consume(res)
	case http.StatusForbidden, http.StatusTooManyRequests:
		return errUpdateRateLimit
	case http.StatusNotFound:
		return errUpdateAsset
	case http.StatusRequestTimeout, http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
		return errUpdateTransfer
	default:
		return errUpdateNetwork
	}
}

func checkViewerRelease(ctx context.Context, current, platform string) (viewerRelease, error) {
	var raw []byte
	err := newReleaseHTTP().get(ctx, viewerLatestURL, func(res *http.Response) error {
		var err error
		raw, err = io.ReadAll(io.LimitReader(res.Body, maxReleaseJSON+1))
		if err != nil {
			return errUpdateTransfer
		}
		return nil
	})
	if err != nil {
		return viewerRelease{}, err
	}
	return parseViewerRelease(raw, current, platform)
}

func parseViewerRelease(raw []byte, current, platform string) (viewerRelease, error) {
	var latest struct {
		Tag               string `json:"tag_name"`
		Commit            string `json:"target_commitish"`
		Body              string
		Draft, Prerelease bool
		Assets            []struct {
			Name, State, Digest string
			ID, Size            int64
			URL                 string `json:"browser_download_url"`
		}
	}
	if len(raw) > maxReleaseJSON || json.Unmarshal(raw, &latest) != nil || latest.Draft || latest.Prerelease ||
		!strings.HasPrefix(latest.Tag, "v") || !validReleaseVersion(latest.Tag[1:]) || !validReleaseVersion(current) {
		return viewerRelease{}, errUpdateInvalid
	}
	r := viewerRelease{Version: latest.Tag[1:], platform: platform, commit: latest.Commit}
	if !newerReleaseVersion(r.Version, current) {
		return viewerRelease{Version: current}, nil
	}
	// Our release notes also contain older releases. Show just the first entry.
	notes, _, _ := strings.Cut(strings.ReplaceAll(latest.Body, "\r\n", "\n"), "\n## ")
	r.Notes = strings.TrimPrefix(strings.TrimSpace(notes), "## ")
	found := false
	for _, a := range latest.Assets {
		if a.Name != r.stem()+".zip" {
			continue
		}
		r.assetID, r.Size, r.digest = a.ID, a.Size, a.Digest
		if found || a.ID <= 0 || a.State != "uploaded" || a.URL != r.downloadURL() || !r.valid() {
			return viewerRelease{}, errUpdateInvalid
		}
		found = true
	}
	if !found {
		return viewerRelease{}, errUpdateAsset
	}
	return r, nil
}

func stageViewerRelease(ctx context.Context, r viewerRelease, dir string, progress func(int64)) error {
	if !r.valid() || r.assetID <= 0 {
		return errUpdateInvalid
	}
	return newReleaseHTTP().download(ctx, r, dir, progress)
}

func (h releaseHTTP) download(ctx context.Context, r viewerRelease, dir string, progress func(int64)) error {
	// A retry gets a fresh temporary file. Do not count the same bytes twice.
	var reported int64
	report := func(n int64) {
		if progress != nil && n > reported && n <= r.Size {
			reported = n
			progress(n)
		}
	}
	return h.get(ctx, viewerAssetPrefix+strconv.FormatInt(r.assetID, 10), func(res *http.Response) error {
		if res.ContentLength >= 0 && res.ContentLength != r.Size {
			return errUpdateInvalid
		}
		return stageViewerArchive(ctx, r, dir, res.Body, report)
	})
}

// The caller owns a new private directory on the installation volume.
// Verify the GitHub-provided SHA-256 *before* looking at any archive member.
func stageViewerArchive(ctx context.Context, r viewerRelease, dir string, src io.Reader, progress func(int64)) error {
	if !r.valid() {
		return errUpdateInvalid
	}
	tmp, err := os.CreateTemp(dir, "download-*.zip")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	h := sha256.New()
	var received int64
	dst := io.MultiWriter(tmp, h)
	buf := make([]byte, 64<<10)
	limited := io.LimitReader(contextReader{ctx, src}, r.Size+1)
	for {
		n, readErr := limited.Read(buf)
		if n > 0 {
			if _, err := dst.Write(buf[:n]); err != nil {
				return err
			}
			received += int64(n)
			if progress != nil {
				progress(received)
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return errUpdateTransfer
		}
	}
	if received != r.Size || "sha256:"+hex.EncodeToString(h.Sum(nil)) != r.digest {
		return errUpdateInvalid
	}
	z, err := zip.NewReader(tmp, r.Size)
	if err != nil || len(z.File) > 512 {
		return errUpdateInvalid
	}
	return unpackViewerRelease(ctx, r, dir, z)
}

func unpackViewerRelease(ctx context.Context, r viewerRelease, dir string, z *zip.Reader) error {
	exe := "cs2-viewer"
	if r.platform == "windows/amd64" {
		exe += ".exe"
	}
	root := r.stem() + "/"
	seen := map[string]bool{}
	var manifest, binary *zip.File
	for _, f := range z.File {
		// Older Windows ZIP writers used DOS separators. Normalize them
		// before applying the same path and duplicate checks.
		entry := f.Name
		if r.platform == "windows/amd64" {
			entry = strings.ReplaceAll(entry, "\\", "/")
		}
		name := strings.TrimSuffix(entry, "/")
		key := strings.ToLower(name)
		if seen[key] || !strings.HasPrefix(entry, root) || !fs.ValidPath(name) || strings.ContainsAny(name, "\\:\x00") ||
			(!f.Mode().IsRegular() && !f.Mode().IsDir()) {
			return errUpdateInvalid
		}
		seen[key] = true
		switch entry {
		case root + "VERSION.txt":
			manifest = f
		case root + "bin/" + exe:
			binary = f
		}
	}
	if manifest == nil || binary == nil || !manifest.Mode().IsRegular() || !binary.Mode().IsRegular() ||
		manifest.UncompressedSize64 > 4096 || binary.UncompressedSize64 == 0 || binary.UncompressedSize64 > maxReleaseBytes {
		return errUpdateInvalid
	}
	meta, err := manifest.Open()
	if err != nil {
		return errUpdateInvalid
	}
	raw, err := io.ReadAll(io.LimitReader(meta, 4097))
	meta.Close()
	if err != nil || len(raw) > 4096 || !r.matchesManifest(string(raw)) {
		return errUpdateInvalid
	}
	src, err := binary.Open()
	if err != nil {
		return errUpdateInvalid
	}
	defer src.Close()
	// No archive-supplied name is ever used to construct an output path.
	dst := filepath.Join(dir, exe)
	output, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0755)
	if err != nil {
		return err
	}
	keep := false
	defer func() {
		output.Close()
		if !keep {
			os.Remove(dst)
		}
	}()
	n, err := io.Copy(output, io.LimitReader(contextReader{ctx, src}, maxReleaseBytes+1))
	if err != nil {
		var local *os.PathError
		if errors.As(err, &local) {
			return err
		}
		return errUpdateInvalid
	}
	if uint64(n) != binary.UncompressedSize64 || !r.matchesBinary(output) {
		return errUpdateInvalid
	}
	if err := output.Sync(); err != nil {
		return err
	}
	file, err := os.OpenFile(filepath.Join(dir, "VERSION.txt"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if err != nil {
		return err
	}
	_, err = file.Write(raw)
	closeErr := file.Close()
	if err != nil {
		return err
	}
	keep = closeErr == nil
	return closeErr
}

func (r viewerRelease) matchesManifest(raw string) bool {
	fields := map[string]string{}
	for _, line := range strings.Split(strings.TrimPrefix(raw, "\ufeff"), "\n") {
		if line == "" {
			continue
		}
		key, value, ok := strings.Cut(strings.TrimSuffix(line, "\r"), "=")
		if _, dup := fields[key]; !ok || key == "" || dup {
			return false
		}
		fields[key] = value
	}
	return fields["version"] == r.Version && fields["platform"] == r.platform && fields["commit"] == r.commit
}

func (r viewerRelease) matchesBinary(file *os.File) bool {
	info, err := buildinfo.Read(file)
	if err != nil || info.Path != "cs2-local-viewer" {
		return false
	}
	settings := map[string]string{}
	for _, s := range info.Settings {
		settings[s.Key] = s.Value
	}
	commit := settings["vcs.revision"]
	return settings["GOOS"]+"/"+settings["GOARCH"] == r.platform && (commit == "" || commit == r.commit)
}
