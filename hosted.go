package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// Hosted mode runs on loopback behind the personal site's HTTPS reverse proxy.
// Only published library reads and parsing of already catalogued IDs are exposed.
type hostedSite struct {
	origin, host, base, sessionURL string
	authClient                     *http.Client
	edge                           *hostedEdge
}

var hostedPath = regexp.MustCompile("^/([a-zA-Z0-9_-]+/)*$")

// Hosted requests carry the verified site role. Desktop requests have no role
// value and continue to see their entire local library.
type hostedOwnerKey struct{}

func hostedGuest(ctx context.Context) bool {
	return ctx.Value(hostedOwnerKey{}) == false
}

func newHostedSite(origin, base, sessionURL string) (*hostedSite, error) {
	if origin == "" {
		if sessionURL != "" || base != "/" {
			return nil, fmt.Errorf("hosted options require -hosted-origin")
		}
		return nil, nil
	}
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Host == "" || origin != "https://"+u.Host || u.User != nil || !hostedPath.MatchString(base) {
		return nil, fmt.Errorf("expected HTTPS origin and an absolute, slash-terminated base path")
	}
	if sessionURL != "" {
		v, err := url.Parse(sessionURL)
		if err != nil || v.Scheme != "http" || !net.ParseIP(v.Hostname()).IsLoopback() || v.User != nil || v.RawQuery != "" {
			return nil, fmt.Errorf("session endpoint must use a loopback IP")
		}
	}
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{MaxIdleConnsPerHost: 4}, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	return &hostedSite{origin: origin, host: u.Host, base: base, sessionURL: sessionURL, authClient: client}, nil
}

func (s *hostedSite) isOwner(r *http.Request) bool {
	c, err := r.Cookie("boshgg_session")
	if err != nil || c.Value == "" || s.sessionURL == "" {
		return false
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, s.sessionURL, nil)
	if err != nil {
		return false
	}
	req.AddCookie(&http.Cookie{Name: c.Name, Value: c.Value})
	res, err := s.authClient.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	var auth struct{ Authenticated bool }
	return res.StatusCode == 200 && json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&auth) == nil && auth.Authenticated
}

func (s *hostedSite) serve(mux *http.ServeMux, w http.ResponseWriter, r *http.Request) {
	if r.Host != s.host || (r.Header.Get("Origin") != "" && r.Header.Get("Origin") != s.origin) || (r.Header.Get("Sec-Fetch-Site") == "cross-site" && r.Method != "GET" && r.Method != "HEAD") {
		apiError(w, 403, "站点来源不匹配")
		return
	}
	csp := "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
	if r.URL.Path == "/insights.html" {
		csp = strings.Replace(csp, "connect-src 'self'", "connect-src 'self' https: http://localhost:* http://127.0.0.1:* http://[::1]:*", 1)
		csp = strings.Replace(csp, "img-src 'self'", "img-src 'self' https:", 1)
	} else if s.edgeEnabled() {
		csp = strings.Replace(csp, "connect-src 'self'", "connect-src 'self' "+s.edge.Origin, 1)
	}
	w.Header().Set("Content-Security-Policy", csp)
	if !strings.HasPrefix(r.URL.Path, "/api/") {
		mux.ServeHTTP(w, r)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Add("Vary", "Cookie")
	_, pattern := mux.Handler(r)
	switch pattern {
	case "GET /api/health", "GET /api/maps/{map}", "GET /api/sample", "GET /api/sample/analysis", "GET /api/sample/search", "POST /api/sample/tactics":
	case "GET /api/session-settings":
		jsonResponse(w, 200, map[string]any{"settings": nil})
		return
	case "GET /api/demos/{id}/native-round/{round}", "GET /api/demos/{id}/native-file":
		r = r.WithContext(context.WithValue(r.Context(), hostedOwnerKey{}, false))
	case "GET /api/insights/config":
		jsonResponse(w, 200, map[string]any{"configured": false})
		return
	case "GET /api/library", "GET /api/library/demos", "GET /api/analyses", "GET /api/demos/{id}", "GET /api/demos/{id}/analysis", "GET /api/demos/{id}/statistics", "GET /api/demos/{id}/search", "GET /api/demos/{id}/playback", "GET /api/demos/{id}/status", "POST /api/library/demos/{id}/parse", "POST /api/insights/evidence", "POST /api/demos/{id}/tactics":
		r = r.WithContext(context.WithValue(r.Context(), hostedOwnerKey{}, s.isOwner(r)))
	case "POST /api/library/reparse":
		if !s.isOwner(r) {
			apiError(w, 401, "请先登录个人网站管理员账号，再重新解析服务器录像")
			return
		}
	default:
		apiError(w, 403, "网页托管模式未开放此接口")
		return
	}
	mux.ServeHTTP(w, r)
}
