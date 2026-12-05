package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestNativeRoundWaitsForItsOwnAcknowledgment(t *testing.T) {
	dir := t.TempDir()
	broker, err := lockLibrary(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer broker.Close()
	stale := newNativeToken()
	if err := writeNativeAtomic(filepath.Join(dir, "ack"), []byte(stale)); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- signalNativeRound(ctx, dir) }()
	var sent string
	for sent == "" {
		select {
		case <-ctx.Done():
			t.Fatal("no request")
		case <-time.After(10 * time.Millisecond):
			sent = readNativeState(dir, "request")
		}
	}
	if !validNativeToken(sent) || sent == stale {
		t.Fatal("invalid request nonce")
	}
	select {
	case err := <-done:
		t.Fatalf("accepted stale acknowledgement: %v", err)
	default:
	}
	if err := writeNativeAtomic(filepath.Join(dir, "ack"), []byte(sent)); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestNativeHelperRejectsUnregisteredSession(t *testing.T) {
	t.Setenv("LocalAppData", t.TempDir())
	for _, token := range []string{"..", "abc", newNativeToken()} {
		if err := runNativeSession(token); err == nil {
			t.Fatalf("started unknown session %q", token)
		}
	}
}

func TestNativeRoundSafelyStagesSemicolonInFilename(t *testing.T) {
	t.Setenv("LocalAppData", t.TempDir())
	dir := t.TempDir()
	path := filepath.Join(dir, "team;opponent.dem")
	original := []byte("PBDEMS2\x00demo-data")
	if err := os.WriteFile(path, original, 0600); err != nil {
		t.Fatal(err)
	}
	command, err := nativeSafeDemoCommand(context.Background(), path, 7184)
	if err != nil {
		t.Fatal(err)
	}
	cache, err := nativeCacheDir()
	if err != nil {
		t.Fatal(err)
	}
	matches, err := filepath.Glob(filepath.Join(cache, "*.dem"))
	if err != nil || len(matches) != 1 {
		t.Fatalf("cache files %v (%v)", matches, err)
	}
	if strings.Contains(command, ";") || command != `playdemo "`+filepath.ToSlash(matches[0])+`" start=7184` {
		t.Fatal(command)
	}
	if b, err := os.ReadFile(matches[0]); err != nil || string(b) != string(original) {
		t.Fatal("cached demo differs", err)
	}
}
