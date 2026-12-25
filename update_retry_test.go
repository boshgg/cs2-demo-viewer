package main

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net/http"
	"os"
	"runtime"
	"slices"
	"strings"
	"testing"
)

type releaseRoundTrip func(*http.Request) (*http.Response, error)

func (f releaseRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestUpdateDirectFirst(t *testing.T) {
	h := newReleaseHTTP()
	if runtime.GOOS == "darwin" {
		if h.first.(*http.Transport).Proxy != nil || h.fallback == nil {
			t.Fatal("Mac must start direct and defer proxy discovery")
		}
	} else if h.first != nil || h.fallback != nil {
		t.Fatal("changed the default transport outside macOS")
	}
	for _, tc := range []struct {
		name      string
		status    int
		err, want error
		retry     bool
	}{
		{"direct success", 200, nil, nil, false},
		{"timeout", 0, context.DeadlineExceeded, nil, true},
		{"gateway timeout", 504, nil, nil, true},
		{"no release", 404, nil, errUpdateAsset, false},
		{"limit", 429, nil, errUpdateRateLimit, false},
		{"forbidden", 403, nil, errUpdateRateLimit, false},
		{"bad certificate", 0, &tls.CertificateVerificationError{Err: errors.New("bad certificate")}, errUpdateInvalid, false},
		{"metadata redirect", 302, nil, errUpdateInvalid, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var order []string
			h := releaseHTTP{
				first: releaseRoundTrip(func(r *http.Request) (*http.Response, error) {
					order = append(order, "direct")
					if tc.err != nil {
						return nil, tc.err
					}
					return &http.Response{StatusCode: tc.status, Header: http.Header{"Location": {"https://example.org/"}}, Body: http.NoBody}, nil
				}),
				fallback: func(context.Context) http.RoundTripper {
					order = append(order, "lookup")
					return releaseRoundTrip(func(r *http.Request) (*http.Response, error) {
						order = append(order, "proxy")
						if r.URL.String() != viewerLatestURL || r.Header.Get("Accept") != "application/vnd.github+json" {
							t.Fatal("wrong metadata request")
						}
						return &http.Response{StatusCode: 200, Body: http.NoBody}, nil
					})
				},
			}
			err := h.get(t.Context(), viewerLatestURL, func(*http.Response) error { return nil })
			want := []string{"direct"}
			if tc.retry {
				want = append(want, "lookup", "proxy")
			}
			if !errors.Is(err, tc.want) || !slices.Equal(order, want) {
				t.Fatalf("order %v, error %v", order, err)
			}
		})
	}
}

func TestUpdateProxyStopsAfterOneRetry(t *testing.T) {
	for _, tc := range []struct {
		mode           string
		calls, lookups int
	}{
		{"cancel", 1, 0},
		{"no proxy", 1, 1},
		{"proxy failed", 2, 1},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			calls, lookups := 0, 0
			fail := releaseRoundTrip(func(*http.Request) (*http.Response, error) {
				calls++
				if tc.mode == "cancel" {
					cancel()
				}
				return nil, errors.New("private URL")
			})
			h := releaseHTTP{first: fail, fallback: func(context.Context) http.RoundTripper {
				lookups++
				if tc.mode == "no proxy" {
					return nil
				}
				return fail
			}}
			err := h.get(ctx, viewerLatestURL, nil)
			if !errors.Is(err, errUpdateNetwork) || strings.Contains(err.Error(), "private URL") {
				t.Fatalf("unexpected error %v", err)
			}
			if calls != tc.calls || lookups != tc.lookups {
				t.Fatalf("%d requests, %d proxy lookups", calls, lookups)
			}
		})
	}
}

type interruptedRelease struct {
	io.Reader
	closed bool
}

func (b *interruptedRelease) Close() error { b.closed = true; return nil }
func (b *interruptedRelease) Read(p []byte) (int, error) {
	n, err := b.Reader.Read(p)
	if err == io.EOF {
		return 0, io.ErrUnexpectedEOF
	}
	return n, err
}

func TestUpdateProxyRestartsInterruptedAsset(t *testing.T) {
	dir := t.TempDir()
	r := viewerRelease{Version: "4.21.0", platform: "darwin/arm64", commit: strings.Repeat("a", 40), assetID: 19, Size: 8, digest: "sha256:" + strings.Repeat("0", 64)}
	const endpoint = viewerAssetPrefix + "19"
	const cdn = "https://release-assets.githubusercontent.com/archive"
	truncated := &interruptedRelease{Reader: strings.NewReader("1234")}
	var urls []string
	var progress []int64
	transport := func(proxy bool) releaseRoundTrip {
		return func(req *http.Request) (*http.Response, error) {
			urls = append(urls, req.URL.String())
			if req.URL.String() == endpoint {
				return &http.Response{StatusCode: 302, Header: http.Header{"Location": {cdn}}, Body: http.NoBody}, nil
			}
			if req.URL.String() != cdn || req.Header.Get("Accept") != "application/octet-stream" || req.Header.Get("Accept-Encoding") != "identity" {
				t.Fatal("unexpected redirected request")
			}
			var body io.ReadCloser = truncated
			if proxy {
				body = io.NopCloser(io.MultiReader(strings.NewReader("12"), strings.NewReader("345678")))
			}
			return &http.Response{StatusCode: 200, ContentLength: r.Size, Body: body}, nil
		}
	}
	h := releaseHTTP{first: transport(false), fallback: func(context.Context) http.RoundTripper {
		if entries, err := os.ReadDir(dir); !truncated.closed || err != nil || len(entries) > 0 {
			t.Fatal("direct attempt not cleaned up")
		}
		return transport(true)
	}}
	err := h.download(t.Context(), r, dir, func(n int64) { progress = append(progress, n) })
	// The second transfer is complete but deliberately has an invalid SHA-256.
	if !errors.Is(err, errUpdateInvalid) || !slices.Equal(urls, []string{endpoint, cdn, endpoint, cdn}) || !slices.Equal(progress, []int64{4, 8}) {
		t.Fatalf("requests %v progress %v error %v", urls, progress, err)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) > 0 {
		t.Fatal("invalid archive was kept")
	}
	h.first = transport(true)
	h.fallback = func(context.Context) http.RoundTripper { t.Fatal("must not retry digest mismatch"); return nil }
	if !errors.Is(h.download(t.Context(), r, dir, nil), errUpdateInvalid) {
		t.Fatal("invalid archive accepted")
	}
}
