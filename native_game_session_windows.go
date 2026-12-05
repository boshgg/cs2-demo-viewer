package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func nativeSessionRoot() (string, error) {
	base, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	root := filepath.Join(base, "CS2Replay", "playback-sessions")
	return root, os.MkdirAll(root, 0700)
}

func newNativeToken() string {
	var nonce [16]byte
	rand.Read(nonce[:])
	return hex.EncodeToString(nonce[:])
}

func validNativeToken(token string) bool {
	if len(token) != 32 || strings.ToLower(token) != token {
		return false
	}
	_, err := hex.DecodeString(token)
	return err == nil
}

func readNativeState(dir, field string) string {
	b, _ := os.ReadFile(filepath.Join(dir, field))
	return string(b)
}

func acquireNativeLock(ctx context.Context, root string) (*os.File, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	timer := time.NewTicker(100 * time.Millisecond)
	defer timer.Stop()
	for {
		lock, err := lockLibrary(root)
		if !errors.Is(err, syscall.Errno(32)) {
			return lock, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-timer.C:
		}
	}
}

func nativeBrokerAlive(dir string) bool {
	lock, err := lockLibrary(dir)
	if err == nil {
		lock.Close()
	}
	return errors.Is(err, syscall.Errno(32))
}

// Only remove the helper's known state files, after its Windows lock is gone.
func clearNativeSession(dir string) {
	if st, err := os.Lstat(dir); err != nil || !st.IsDir() || st.Mode()&os.ModeSymlink != 0 {
		return
	}
	for _, field := range []string{"started", "request", "ack", "error", "library.lock"} {
		_ = os.Remove(filepath.Join(dir, field))
	}
	_ = os.Remove(dir)
}

func waitNativeState(ctx context.Context, dir, field, expected string) error {
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for {
		if readNativeState(dir, field) == expected {
			return nil
		}
		if message := readNativeState(dir, "error"); message != "" {
			return errors.New(message)
		}
		if field == "ack" && !nativeBrokerAlive(dir) {
			return errors.New("CS2 回放已关闭，请重新打开本回合 / The CS2 replay session closed. Open this round again.")
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("CS2 回放助手没有响应 / CS2 playback helper did not respond: %w", ctx.Err())
		case <-ticker.C:
		}
	}
}

func startNativeSession(ctx context.Context, root string) error {
	token := newNativeToken()
	dir := filepath.Join(root, token)
	if err := os.Mkdir(dir, 0700); err != nil {
		return err
	}
	if err := writeNativeAtomic(filepath.Join(root, "active"), []byte(token)); err != nil {
		return err
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.Command(exe, "-native-session", token)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000} // CREATE_NO_WINDOW
	if err = cmd.Start(); err != nil {
		return err
	}
	if err = cmd.Process.Release(); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	return waitNativeState(ctx, dir, "started", token)
}

// Each helper writes a nonce. The broker never reads or forwards command
// text from its state directory.
func signalNativeRound(ctx context.Context, dir string) error {
	nonce := newNativeToken()
	if err := writeNativeAtomic(filepath.Join(dir, "request"), []byte(nonce)); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	return waitNativeState(ctx, dir, "ack", nonce)
}

func runNativeSession(token string) (result error) {
	if !validNativeToken(token) {
		return errors.New("invalid playback session")
	}
	root, err := nativeSessionRoot()
	if err != nil {
		return err
	}
	if readNativeState(root, "active") != token {
		return errors.New("inactive playback session")
	}
	dir := filepath.Join(root, token)
	lock, err := lockLibrary(dir)
	if err != nil {
		return err
	}
	defer lock.Close()
	defer func() {
		if result != nil {
			_ = writeNativeAtomic(filepath.Join(dir, "error"), []byte(result.Error()))
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	state, err := probeNativeSteam(ctx)
	if err != nil {
		return err
	}
	if state.Running {
		return errNativeGameRunning
	}
	gameExe := filepath.Join(filepath.Dir(filepath.Dir(state.cfg)), "bin", "win64", "cs2.exe")
	pipes, err := newNativeTransport(ctx, token, gameExe)
	if err != nil {
		return err
	}
	defer pipes.close()
	// Valve permits this native local pipe only for an insecure game. Keep the
	// option on this dedicated launch; never edit the user's Steam settings.
	steam := filepath.Join(state.Root, "steam.exe")
	cmd := exec.Command(steam, "-applaunch", "730", "-insecure", "-concommandpipe", pipes.steamArg(), "+exec", nativeRoundConfig)
	if err = cmd.Start(); err != nil {
		return err
	}
	if err = cmd.Process.Release(); err != nil {
		return err
	}
	if err = writeNativeAtomic(filepath.Join(dir, "started"), []byte(token)); err != nil {
		return err
	}
	pid, err := pipes.connect(ctx)
	if err != nil {
		return fmt.Errorf("CS2 回放连接失败 / Could not connect to CS2: %w", err)
	}
	game, err := syscall.OpenProcess(syscall.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return err
	}
	defer syscall.CloseHandle(game)
	var previous string
	for {
		status, err := syscall.WaitForSingleObject(game, 300)
		if err != nil {
			return err
		}
		if status == syscall.WAIT_OBJECT_0 {
			return nil
		}
		request := readNativeState(dir, "request")
		if request == previous || !validNativeToken(request) {
			continue
		}
		if err := pipes.replay(); err != nil {
			return err
		}
		previous = request
		if err := writeNativeAtomic(filepath.Join(dir, "ack"), []byte(request)); err != nil {
			return err
		}
	}
}
