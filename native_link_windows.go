//go:build windows

package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

func registerNativeProtocol(exe string) error {
	path, err := filepath.Abs(exe)
	if err != nil {
		return err
	}
	reg := filepath.Join(os.Getenv("SystemRoot"), "System32", "reg.exe")
	const key = `HKCU\Software\Classes\cs2replay`
	for _, args := range [][]string{
		{"add", key, "/ve", "/d", "URL:CS2 Replay", "/f"},
		{"add", key, "/v", "URL Protocol", "/d", "", "/f"},
		{"add", key + `\shell\open\command`, "/ve", "/d", fmt.Sprintf(`"%s" -native-link "%%1"`, path), "/f"},
	} {
		cmd := exec.Command(reg, args...)
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
		if err := cmd.Run(); err != nil {
			return err
		}
	}
	return nil
}

const nativeFileDialog = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
$dialog=New-Object System.Windows.Forms.OpenFileDialog
$owner=New-Object System.Windows.Forms.Form
try {
  $owner.ShowInTaskbar=$false
  $owner.TopMost=$true
  $owner.Opacity=0
  $owner.Show()
  $dialog.Title='CS2 Replay - Select the original DEM or ZIP'
  $dialog.Filter='Demo files (*.dem;*.zip)|*.dem;*.zip'
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    $bytes=[Text.Encoding]::UTF8.GetBytes($dialog.FileName)
    [Console]::OpenStandardOutput().Write($bytes,0,$bytes.Length)
  }
} finally {$dialog.Dispose();$owner.Dispose()}`

func pickNativeDemo(ctx context.Context) (string, error) {
	cmd := exec.CommandContext(ctx, filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-NonInteractive", "-STA", "-Command", nativeFileDialog)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	out, err := cmd.Output()
	return string(out), err
}

func showNativeError(err error) {
	message, _ := syscall.UTF16PtrFromString(strings.ReplaceAll(err.Error(), "\x00", ""))
	title, _ := syscall.UTF16PtrFromString("CS2 Replay")
	syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(message)), uintptr(unsafe.Pointer(title)), 0x10040)
}
