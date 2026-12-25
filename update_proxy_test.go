package main

import (
	"context"
	"net/http"
	"testing"
)

func TestUpdateMacOSProxy(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if macOSUpdateProxy(ctx) != nil {
		t.Fatal("cancelled update must not use a proxy")
	}
	req, _ := http.NewRequest(http.MethodGet, viewerLatestURL, nil)
	const socks = "  SOCKSEnable : 1\n  SOCKSProxy : [::1]\n  SOCKSPort : 1081\n"
	const enabled = "  HTTPSEnable : 1\n"
	const loopback = enabled + "  HTTPSProxy : 127.0.0.1\n"
	const manual = loopback + "  HTTPSPort : 8123\n"
	const scoped = "  __SCOPED__ : <dictionary> {\n    en0 : <dictionary> {\n      HTTPSEnable : 1\n      HTTPSProxy : other\n      HTTPSPort : 9000\n    }\n  }\n"
	for _, tc := range []struct{ name, config, want string }{
		{"prefer CONNECT", socks + manual + scoped, "http://127.0.0.1:8123"},
		{"SOCKS fallback", loopback + "  HTTPSPort : 0\n" + socks, "socks5://[::1]:1081"},
		{"DNS endpoint", enabled + "  HTTPSProxy : proxy-a.local\n  HTTPSPort : 65535\n", "http://proxy-a.local:65535"},
		{"disabled", "  HTTPSEnable : 0\n  HTTPSProxy : example.com\n  HTTPSPort : 8888\n", ""},
		{"scoped only", scoped, ""},
		{"HTTP only", "  HTTPEnable : 1\n  HTTPProxy : localhost\n  HTTPPort : 7777\n", ""},
		{"PAC only", "  ProxyAutoConfigEnable : 1\n  ProxyAutoConfigURLString : https://example.com/proxy.pac\n", ""},
		{"missing port", loopback, ""},
		{"out of range", loopback + "  HTTPSPort : 65536\n", ""},
		{"non-numeric", loopback + "  HTTPSPort : 8123x\n", ""},
		{"credentials", enabled + "  HTTPSProxy : user:pass@proxy.local\n  HTTPSPort : 88\n", ""},
		{"URL", enabled + "  HTTPSProxy : http://proxy.local/\n  HTTPSPort : 88\n", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resolve := parseMacOSUpdateProxy([]byte("<dictionary> {\n" + tc.config + "}\n"))
			if tc.want == "" {
				if resolve != nil {
					t.Fatal("unexpected proxy")
				}
				return
			}
			if resolve == nil {
				t.Fatal("missing proxy")
			}
			if got, err := resolve(req); err != nil || got == nil || got.String() != tc.want {
				t.Fatalf("proxy = %v, %v, want %s", got, err, tc.want)
			}
		})
	}
}

func TestUpdateMacOSProxyExceptions(t *testing.T) {
	resolve := parseMacOSUpdateProxy([]byte(`<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : API.GitHub.com
    2 : *.githubusercontent.com
  }
  HTTPSEnable : 1
  HTTPSPort : 3128
  HTTPSProxy : localhost
}
`))
	if resolve == nil {
		t.Fatal("missing proxy")
	}
	for target, bypass := range map[string]bool{
		viewerLatestURL: true, viewerAssetPrefix + "123": true,
		"https://release-assets.githubusercontent.com/archive": true,
		"https://objects.githubusercontent.com/archive":        true,
		"https://github.com/":                                  false, "https://notapi.github.com/": false,
	} {
		req, _ := http.NewRequest(http.MethodGet, target, nil)
		if proxy, err := resolve(req); err != nil || (proxy == nil) != bypass {
			t.Errorf("incorrect bypass for %s", target)
		}
	}
}
