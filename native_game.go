package main

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unicode"
)

const nativeRoundConfig = "cs2viewer_round"
const nativeRoundConfigHeader = "// CS2 Replay Viewer: selected demo round\n"

var errNativeGameRunning = errors.New("CS2 已在运行。请在游戏控制台执行 exec cs2viewer_round 播放所选回合。 / CS2 is already running. Run exec cs2viewer_round in the game console to play the selected round.")
var errNativeConsolePath = errors.New("the demo path cannot be represented in the CS2 console")

// playdemo takes a demo playback tick, not a server game tick. Put its option
// in the same console command as the filename, after Steam starts the client.
func nativeDemoCommand(path string, tick int) (string, error) {
	if tick < 0 || int64(tick) > 2147483647 || !filepath.IsAbs(path) || !strings.EqualFold(filepath.Ext(path), ".dem") {
		return "", errors.New("invalid demo path or playback tick")
	}
	if strings.ContainsAny(path, "\";") || strings.IndexFunc(path, unicode.IsControl) >= 0 {
		return "", errNativeConsolePath
	}
	st, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if !st.Mode().IsRegular() {
		return "", errors.New("not a demo file")
	}
	return fmt.Sprintf("playdemo \"%s\" start=%d", filepath.ToSlash(filepath.Clean(path)), tick), nil
}

// Only replace this application's own config, and leave a complete old or
// new command available to CS2 even if a second click arrives mid-write.
func writeNativeRoundConfig(dir, command string) error {
	target := filepath.Join(dir, nativeRoundConfig+".cfg")
	body := []byte(nativeRoundConfigHeader + command + "\n")
	old, err := os.ReadFile(target)
	if err == nil {
		if bytes.Equal(old, body) {
			return nil
		}
		if !bytes.HasPrefix(old, []byte(nativeRoundConfigHeader)) {
			return errors.New("cs2viewer_round.cfg already belongs to another configuration")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return writeNativeAtomic(target, body)
}

func writeNativeAtomic(target string, body []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(target), ".cs2viewer-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(body)
	closeErr := tmp.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	// Windows readers can briefly hold a handle without FILE_SHARE_DELETE.
	// They must finish reading before the complete replacement can be renamed.
	for attempt := 0; ; attempt++ {
		err = os.Rename(tmp.Name(), target)
		if runtime.GOOS != "windows" || attempt == 5 || (!errors.Is(err, syscall.Errno(32)) && !errors.Is(err, os.ErrPermission)) {
			return err
		}
		time.Sleep(10 * time.Millisecond)
	}
}

var libraryPathLine = regexp.MustCompile(`(?m)^\s*"(?:path|[0-9]+)"[ \t]+"([^"\r\n]+)"[ \t]*\r?$`)
var installDirLine = regexp.MustCompile(`(?m)^\s*"installdir"[ \t]+"([^"\r\n]+)"[ \t]*\r?$`)

func nativeGameConfigDirectory(steamRoot string) (string, error) {
	roots := []string{steamRoot}
	// The primary library can still be used when this file does not exist.
	folders, _ := os.ReadFile(filepath.Join(steamRoot, "steamapps", "libraryfolders.vdf"))
	for _, m := range libraryPathLine.FindAllStringSubmatch(string(folders), -1) {
		root := strings.ReplaceAll(m[1], `\\`, `\`)
		if filepath.IsAbs(root) {
			roots = append(roots, root)
		}
	}
	for _, root := range roots {
		apps := filepath.Join(root, "steamapps")
		manifest, err := os.ReadFile(filepath.Join(apps, "appmanifest_730.acf"))
		if err != nil {
			continue
		}
		m := installDirLine.FindStringSubmatch(string(manifest))
		if m == nil || !filepath.IsLocal(m[1]) || strings.ContainsAny(m[1], `/\`) {
			continue
		}
		dir := filepath.Join(apps, "common", m[1], "game", "csgo", "cfg")
		if st, err := os.Stat(dir); err == nil && st.IsDir() {
			return dir, nil
		}
	}
	return "", errors.New("未找到已安装的 CS2 / CS2 was not found in your Steam libraries")
}
