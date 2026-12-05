//go:build windows

package main

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

var (
	nativePipeKernel   = syscall.NewLazyDLL("kernel32.dll")
	nativeCreatePipe   = nativePipeKernel.NewProc("CreateNamedPipeW")
	nativeConnectPipe  = nativePipeKernel.NewProc("ConnectNamedPipe")
	nativeClientPID    = nativePipeKernel.NewProc("GetNamedPipeClientProcessId")
	nativeSessionID    = nativePipeKernel.NewProc("ProcessIdToSessionId")
	nativeProcessImage = nativePipeKernel.NewProc("QueryFullProcessImageNameW")
	nativeDescriptor   = syscall.NewLazyDLL("advapi32.dll").NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW")
)

const (
	pipeDuplexFirstInstance = 0x3 | 0x80000 // PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE
	pipeLocalNonblocking    = 0x8 | 0x1     // PIPE_REJECT_REMOTE_CLIENTS | PIPE_NOWAIT, byte mode
	pipeNoData              = syscall.Errno(232)
	pipeNotConnected        = syscall.Errno(233)
	pipeConnected           = syscall.Errno(535)
	pipeListening           = syscall.Errno(536)
)

type nativeTransport struct {
	mu      sync.Mutex
	pipes   [2]syscall.Handle // engine command input, engine output
	names   [2]string
	done    chan struct{}
	user    string
	session uint32
	game    os.FileInfo
	pid     uint32
}

func nativeTokenUser(token syscall.Token) (string, error) {
	u, err := token.GetTokenUser()
	if err != nil {
		return "", err
	}
	return u.User.Sid.String()
}

func nativePipeSession(pid uint32) (uint32, error) {
	var session uint32
	ok, _, err := nativeSessionID.Call(uintptr(pid), uintptr(unsafe.Pointer(&session)))
	if ok == 0 {
		return 0, err
	}
	return session, nil
}

func newNativeTransport(ctx context.Context, token, gameExe string) (*nativeTransport, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	_, err := hex.DecodeString(token)
	if err != nil || len(token) < 32 || len(token) > 64 || token != strings.ToLower(token) || !filepath.IsAbs(gameExe) {
		return nil, errors.New("invalid CS2 replay session")
	}
	game, err := os.Stat(gameExe)
	if err != nil {
		return nil, err
	}
	if !game.Mode().IsRegular() {
		return nil, errors.New("invalid game executable")
	}
	userToken, err := syscall.OpenCurrentProcessToken()
	if err != nil {
		return nil, err
	}
	defer userToken.Close()
	sid, err := nativeTokenUser(userToken)
	if err != nil {
		return nil, err
	}
	session, err := nativePipeSession(uint32(os.Getpid()))
	if err != nil {
		return nil, err
	}
	// Protected DACL, no inherited or anonymous access. The token comes from
	// this process, never from an incoming URI or browser request.
	sddl, err := syscall.UTF16PtrFromString("D:P(A;;GA;;;" + sid + ")")
	if err != nil {
		return nil, err
	}
	var descriptor uintptr
	ok, _, callErr := nativeDescriptor.Call(uintptr(unsafe.Pointer(sddl)), 1, uintptr(unsafe.Pointer(&descriptor)), 0)
	if ok == 0 {
		return nil, callErr
	}
	defer syscall.LocalFree(syscall.Handle(descriptor))
	sa := syscall.SecurityAttributes{SecurityDescriptor: descriptor}
	sa.Length = uint32(unsafe.Sizeof(sa))
	t := &nativeTransport{done: make(chan struct{}), game: game, user: sid, session: session}
	base := `\\.\pipe\cs2viewer-round-` + token
	t.names = [2]string{base + "-cmd", base + "-out"}
	for i, name := range t.names {
		wide, _ := syscall.UTF16PtrFromString(name)
		// Game opens the two endpoints during initialization; both must exist
		// before launching Steam. A single, noninheritable instance is enough.
		h, _, err := nativeCreatePipe.Call(uintptr(unsafe.Pointer(wide)), pipeDuplexFirstInstance, pipeLocalNonblocking, 1, 65536, 65536, 0, uintptr(unsafe.Pointer(&sa)))
		if syscall.Handle(h) == syscall.InvalidHandle {
			t.close()
			return nil, fmt.Errorf("create replay pipe: %w", err)
		}
		t.pipes[i] = syscall.Handle(h)
	}
	return t, nil
}

func (t *nativeTransport) steamArg() string { return strings.Join(t.names[:], ",") }

func (t *nativeTransport) close() {
	t.mu.Lock()
	defer t.mu.Unlock()
	select {
	case <-t.done:
		return
	default:
		close(t.done)
	}
	for i, h := range t.pipes {
		if h != 0 {
			_ = syscall.CloseHandle(h)
			t.pipes[i] = 0
		}
	}
	t.pid = 0
}

func connectedNativePID(h syscall.Handle) (uint32, error) {
	ok, _, err := nativeConnectPipe.Call(uintptr(h), 0)
	if ok == 0 && err != pipeConnected {
		if err == pipeListening {
			return 0, nil
		}
		return 0, err
	}
	var pid uint32
	ok, _, err = nativeClientPID.Call(uintptr(h), uintptr(unsafe.Pointer(&pid)))
	if ok == 0 {
		if err == pipeListening || err == pipeNotConnected {
			return 0, nil
		}
		return 0, err
	}
	return pid, nil
}

func (t *nativeTransport) validateClient(pid uint32) error {
	const processQueryLimitedInformation = 0x1000
	proc, err := syscall.OpenProcess(processQueryLimitedInformation, false, pid)
	if err != nil {
		return err
	}
	defer syscall.CloseHandle(proc)
	session, err := nativePipeSession(pid)
	if err != nil {
		return err
	}
	if session != t.session {
		return errors.New("CS2 pipe client belongs to a different Windows session")
	}
	var token syscall.Token
	if err := syscall.OpenProcessToken(proc, syscall.TOKEN_QUERY, &token); err != nil {
		return err
	}
	defer token.Close()
	user, err := nativeTokenUser(token)
	if err != nil {
		return err
	}
	if user != t.user {
		return errors.New("CS2 pipe client belongs to a different user")
	}
	buf := make([]uint16, 32768)
	n := uint32(len(buf))
	ok, _, err := nativeProcessImage.Call(uintptr(proc), 0, uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&n)))
	if ok == 0 {
		return err
	}
	actual, err := os.Stat(syscall.UTF16ToString(buf[:n]))
	if err != nil {
		return err
	}
	if !os.SameFile(t.game, actual) {
		return errors.New("CS2 pipe connected to a different executable")
	}
	return nil
}

func (t *nativeTransport) pollClient() (uint32, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	select {
	case <-t.done:
		return 0, os.ErrClosed
	default:
	}
	if t.pid != 0 {
		return t.pid, nil
	}
	var peers [2]uint32
	for i, h := range t.pipes {
		pid, err := connectedNativePID(h)
		if err != nil {
			return 0, err
		}
		peers[i] = pid
	}
	if peers[0] == 0 || peers[1] == 0 {
		return 0, nil
	}
	if peers[0] != peers[1] {
		return 0, errors.New("CS2 pipe client mismatch")
	}
	if err := t.validateClient(peers[0]); err != nil {
		return 0, err
	}
	t.pid = peers[0]
	go t.drainOutput()
	return t.pid, nil
}

func (t *nativeTransport) connect(ctx context.Context) (int, error) {
	ticker := time.NewTicker(40 * time.Millisecond)
	defer ticker.Stop()
	for {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		pid, err := t.pollClient()
		if err != nil || pid != 0 {
			return int(pid), err
		}
		select {
		case <-ctx.Done():
			return 0, ctx.Err()
		case <-t.done:
			return 0, os.ErrClosed
		case <-ticker.C:
		}
	}
}

// Discard the game's output so the engine never blocks on a full output
// buffer. No text is interpreted or retained.
func (t *nativeTransport) drainOutput() {
	buf := make([]byte, 32768)
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-t.done:
			return
		case <-ticker.C:
		}
		t.mu.Lock()
		h := t.pipes[1]
		if h == 0 {
			t.mu.Unlock()
			return
		}
		var n uint32
		err := syscall.ReadFile(h, buf, &n, nil)
		t.mu.Unlock()
		if err != nil && err != pipeNoData {
			return
		}
	}
}

// There is intentionally no arbitrary console-string argument. In nonblocking
// mode this short command either fits into the local pipe or returns an error.
func (t *nativeTransport) replay() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.pid == 0 {
		return errors.New("CS2 replay pipe is not connected")
	}
	data := []byte("exec cs2viewer_round\n")
	var n uint32
	if err := syscall.WriteFile(t.pipes[0], data, &n, nil); err != nil {
		return err
	}
	if int(n) != len(data) {
		return io.ErrShortWrite
	}
	return nil
}
