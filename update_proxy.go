package main

import (
	"bytes"
	"context"
	"net"
	"net/http"
	"net/url"
	"os/exec"
	"path"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// Read the current manual proxy settings only after a direct request fails.
// No PAC execution, proxy discovery, credentials or changes to other clients.
func macOSUpdateProxy(ctx context.Context) func(*http.Request) (*url.URL, error) {
	if runtime.GOOS != "darwin" || ctx.Err() != nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	data, err := exec.CommandContext(ctx, "/usr/sbin/scutil", "--proxy").Output()
	if err != nil {
		return nil
	}
	return parseMacOSUpdateProxy(data)
}

func parseMacOSUpdateProxy(data []byte) func(*http.Request) (*url.URL, error) {
	settings := make(map[string]string)
	var exceptions []string
	inExceptions := false
	for raw := range bytes.Lines(data) {
		// scutil indents each dictionary level by two spaces. Ignore scoped
		// interfaces and per-service settings nested below the global policy.
		line, ok := strings.CutPrefix(string(raw), "  ")
		if !ok {
			continue
		}
		key, value, _ := strings.Cut(strings.TrimSpace(line), " : ")
		if strings.HasPrefix(line, "  ") {
			if inExceptions && value != "" {
				exceptions = append(exceptions, strings.ToLower(value))
			}
			continue
		}
		inExceptions = key == "ExceptionsList"
		switch key {
		case "HTTPSEnable", "HTTPSProxy", "HTTPSPort", "SOCKSEnable", "SOCKSProxy", "SOCKSPort":
			settings[key] = value
		}
	}

	// HTTPSProxy is the HTTP CONNECT endpoint for secure destinations.
	for _, route := range []struct{ key, scheme string }{{"HTTPS", "http"}, {"SOCKS", "socks5"}} {
		host := settings[route.key+"Proxy"]
		port, err := strconv.ParseUint(settings[route.key+"Port"], 10, 16)
		if settings[route.key+"Enable"] != "1" || err != nil || port == 0 {
			continue
		}
		if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") && net.ParseIP(host[1:len(host)-1]) != nil {
			host = host[1 : len(host)-1]
		}
		if net.ParseIP(host) == nil && !updateProxyHost.MatchString(host) {
			continue
		}
		proxy := &url.URL{Scheme: route.scheme, Host: net.JoinHostPort(host, strconv.FormatUint(port, 10))}
		return func(req *http.Request) (*url.URL, error) {
			if req.URL.Scheme != "https" {
				return nil, nil
			}
			// An asset request can redirect from the API to a different CDN host.
			target := strings.TrimSuffix(strings.ToLower(req.URL.Hostname()), ".")
			for _, pattern := range exceptions {
				pattern = strings.TrimPrefix(strings.TrimSuffix(pattern, "."), ".")
				if match, _ := path.Match(pattern, target); match || strings.HasSuffix(target, "."+pattern) {
					return nil, nil
				}
			}
			return proxy, nil
		}
	}
	return nil
}

var updateProxyHost = regexp.MustCompile(`(?i)^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.?$`)
