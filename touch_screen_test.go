package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
)

func TestTouchScreenHID(t *testing.T) {
	const screen = `{"type":"device","Product":"Sample","PrimaryUsagePage":13,"PrimaryUsage":4}`
	const trackpad = `{"type":"service","PrimaryUsagePage":13,"PrimaryUsage":5}`
	for _, tc := range []struct {
		data string
		want bool
	}{
		{screen, true},
		{trackpad + "\n" + screen + "\n", true},
		{trackpad, false},
		{`{"PrimaryUsagePage":1,"PrimaryUsage":4,"Product":"TouchScreen"}`, false},
		{`{"PrimaryUsagePage":13}` + "\n" + `{"PrimaryUsage":4}`, false},
		{`{"PrimaryUsagePage":13,"PrimaryUsage":4`, false},
		{"", false},
	} {
		if hasTouchScreenHID([]byte(tc.data)) != tc.want {
			t.Errorf("unexpected touch capability for %q", tc.data)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if detectMacTouchScreen(ctx) {
		t.Fatal("cancelled probe should fall back to normal browser input")
	}
}

func TestTouchScreenConfig(t *testing.T) {
	a, handler := testViewer(t)
	const flag = "window.ReplayTouchScreen=true;"
	var localFlag bool
	for _, base := range []string{"/", "/en/"} {
		w := localRequest(handler, http.MethodGet, base+"hosted-config.js")
		config := w.Body.String()
		want := `window.ReplayHosted=false;window.ReplayHostedBase="` + base + `";window.ReplayServiceBase="/";`
		if w.Code != http.StatusOK || strings.TrimSuffix(config, flag) != want || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("local config must only add a boolean touch capability")
		}
		if base == "/" {
			localFlag = strings.HasSuffix(config, flag)
			if runtime.GOOS != "darwin" && localFlag {
				t.Fatal("touch screen hint sent outside macOS")
			}
		} else if strings.HasSuffix(config, flag) != localFlag {
			t.Fatal("different touch screen capability across languages")
		}
	}
	var err error
	a.hosted, err = newHostedSite("https://viewer.example", "/viewer/", "")
	if err != nil {
		t.Fatal(err)
	}
	hosted := a.handler()
	for _, path := range []string{"/hosted-config.js", "/en/hosted-config.js"} {
		w := httptest.NewRecorder()
		hosted.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "https://viewer.example"+path, nil))
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "serviceWorker.register") || strings.Contains(w.Body.String(), "ReplayTouchScreen") {
			t.Fatal("hosted config must remain independent of the server's hardware")
		}
	}
}
