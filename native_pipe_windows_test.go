//go:build windows

package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func testPipeToken(t *testing.T) string {
	t.Helper()
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(buf)
}

func testNativePipePair(t *testing.T, token, exe string) *nativeTransport {
	t.Helper()
	pipe, err := newNativeTransport(context.Background(), token, exe)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pipe.close)
	return pipe
}

func openTestNativeClients(t *testing.T, pair *nativeTransport) [2]*os.File {
	t.Helper()
	var clients [2]*os.File
	for i, path := range strings.Split(pair.steamArg(), ",") {
		if !strings.HasPrefix(path, `\\.\pipe\cs2viewer-round-`) {
			t.Fatal("unexpected pipe argument", path)
		}
		f, err := os.OpenFile(path, os.O_RDWR, 0)
		if err != nil {
			t.Fatal(err)
		}
		clients[i] = f
		t.Cleanup(func() { f.Close() })
	}
	return clients
}

func TestNativePipeAcceptsMatchingProcessAndSendsOnlyReplay(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	token := testPipeToken(t)
	pair := testNativePipePair(t, token, exe)
	if second, err := newNativeTransport(context.Background(), token, exe); err == nil {
		second.close()
		t.Fatal("duplicate instance accepted")
	}
	if err = pair.replay(); err == nil {
		t.Fatal("unauthenticated send accepted")
	}
	clients := openTestNativeClients(t, pair)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	pid, err := pair.connect(ctx)
	if err != nil || pid != os.Getpid() {
		t.Fatal("client verification", pid, err)
	}
	for i := 0; i < 2; i++ {
		if err = pair.replay(); err != nil {
			t.Fatal(err)
		}
		want := "exec cs2viewer_round\n"
		buf := make([]byte, len(want))
		if _, err = io.ReadFull(clients[0], buf); err != nil || string(buf) != want {
			t.Fatal(string(buf), err)
		}
	}
	pair.close()
	if err = pair.replay(); err == nil {
		t.Fatal("closed pipe accepted send")
	}
}

func TestNativePipeRejectsWrongExecutable(t *testing.T) {
	wrong := filepath.Join(t.TempDir(), "unexpected-client.exe")
	if err := os.WriteFile(wrong, []byte("unrelated file identity"), 0600); err != nil {
		t.Fatal(err)
	}
	pair := testNativePipePair(t, testPipeToken(t), wrong)
	openTestNativeClients(t, pair)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if _, err := pair.connect(ctx); err == nil || !strings.Contains(err.Error(), "different executable") {
		t.Fatal(err)
	}
	if err := pair.replay(); err == nil {
		t.Fatal("unverified client received send")
	}
}

// Simulate separate processes that run the same executable, in the same
// session, as the same user. They may not claim one endpoint apiece.
func TestNativePipeRejectsSplitClientPIDs(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	pair := testNativePipePair(t, testPipeToken(t), exe)
	client, err := os.OpenFile(pair.names[0], os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	child := exec.CommandContext(ctx, exe, "-test.run=^TestNativePipeChildEndpoint$")
	child.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	child.Env = append(os.Environ(), "CS2_VIEWER_TEST_PIPE="+pair.names[1])
	input, err := child.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := child.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { input.Close(); child.Wait() }()
	var ready [1]byte
	if _, err := io.ReadFull(out, ready[:]); err != nil || ready[0] != '+' {
		t.Fatal("test client did not connect", err)
	}
	if _, err := pair.connect(ctx); err == nil || !strings.Contains(err.Error(), "client mismatch") {
		t.Fatal(err)
	}
}

func TestNativePipeChildEndpoint(t *testing.T) {
	path := os.Getenv("CS2_VIEWER_TEST_PIPE")
	if !strings.HasPrefix(path, `\\.\pipe\cs2viewer-round-`) {
		return
	}
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err = os.Stdout.Write([]byte("+")); err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, os.Stdin)
}

func TestNativePipeCancelsWhileWaiting(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	pair := testNativePipePair(t, testPipeToken(t), exe)
	ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancel()
	if _, err := pair.connect(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("timeout", err)
	}
	done := make(chan error, 1)
	go func() { _, err := pair.connect(context.Background()); done <- err }()
	pair.close()
	select {
	case err := <-done:
		if !errors.Is(err, os.ErrClosed) {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("close did not wake pending connect")
	}
}
