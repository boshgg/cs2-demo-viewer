package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

// No request values are passed to PowerShell. Steam itself keeps its chosen
// installation directory here, including non-default drives and Unicode paths.
const nativeSteamQuery = `$ErrorActionPreference = 'Stop'
$root = (Get-ItemProperty -LiteralPath 'HKCU:\Software\Valve\Steam' -Name SteamPath -ErrorAction SilentlyContinue).SteamPath
if (-not $root) { $root = (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\WOW6432Node\Valve\Steam' -Name InstallPath -ErrorAction SilentlyContinue).InstallPath }
$running = @(Get-CimInstance Win32_Process -Filter "Name='cs2.exe'" | Where-Object { $_.CommandLine -notmatch '(?i)(?:^|\s)-dedicated(?:\s|$)' }).Count -gt 0
$json = @{ root = [string]$root; running = $running } | ConvertTo-Json -Compress
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::Write($json)`

type nativeSteamState struct {
	Root    string `json:"root"`
	Running bool   `json:"running"`
	cfg     string
}

func probeNativeSteam(ctx context.Context) (nativeSteamState, error) {
	var state nativeSteamState
	powershell := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	probe := exec.CommandContext(ctx, powershell, "-NoProfile", "-NonInteractive", "-Command", nativeSteamQuery)
	probe.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	info, err := probe.Output()
	if err != nil {
		return state, fmt.Errorf("读取 Steam 安装信息失败 / Could not read the Steam installation: %w", err)
	}
	if err = json.Unmarshal(info, &state); err != nil {
		return state, err
	}
	if !filepath.IsAbs(state.Root) {
		return state, errors.New("未找到 Steam，请先安装并启动 Steam / Install and open Steam first")
	}
	if st, err := os.Stat(filepath.Join(state.Root, "steam.exe")); err != nil || !st.Mode().IsRegular() {
		return state, errors.New("未找到 Steam 程序 / Steam executable not found")
	}
	state.cfg, err = nativeGameConfigDirectory(state.Root)
	return state, err
}

func nativePlay(ctx context.Context, demoPath string, startTick int) error {
	command, err := nativeSafeDemoCommand(ctx, demoPath, startTick)
	if err != nil {
		return err
	}
	root, err := nativeSessionRoot()
	if err != nil {
		return err
	}
	// The desktop server and independently opened cs2replay: links share this
	// lock. Hold it until the session acknowledges this particular request.
	lock, err := acquireNativeLock(ctx, root)
	if err != nil {
		return err
	}
	defer lock.Close()
	state, err := probeNativeSteam(ctx)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := writeNativeRoundConfig(state.cfg, command); err != nil {
		return fmt.Errorf("无法写入回合播放配置 / Could not write the CS2 playback config: %w", err)
	}
	token := readNativeState(root, "active")
	if validNativeToken(token) {
		dir := filepath.Join(root, token)
		if nativeBrokerAlive(dir) {
			return signalNativeRound(ctx, dir)
		}
		clearNativeSession(dir)
	}
	if state.Running {
		return errNativeGameRunning
	}
	return startNativeSession(ctx, root)
}

// Windows accepts semicolons in filenames. Keep that path out of the console
// language by reusing the same digest-named cache as downloaded or zipped DEMs.
func nativeSafeDemoCommand(ctx context.Context, path string, tick int) (string, error) {
	command, err := nativeDemoCommand(path, tick)
	if !errors.Is(err, errNativeConsolePath) {
		return command, err
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || info.Size() < 8 || info.Size() > maxUploadBytes {
		return "", errors.New("invalid demo file")
	}
	digest, err := hashStableFile(ctx, path, info)
	if err != nil {
		return "", err
	}
	cache, err := nativeCacheDir()
	if err != nil {
		return "", err
	}
	target := filepath.Join(cache, digest+".dem")
	if !nativeDigestMatches(ctx, target, digest) {
		f, err := os.Open(path)
		if err != nil {
			return "", err
		}
		defer f.Close()
		if _, err = storeNativeDemo(ctx, cache, digest, f, info.Size()); err != nil {
			return "", err
		}
	}
	return nativeDemoCommand(target, tick)
}
