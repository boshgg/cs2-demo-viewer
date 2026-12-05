package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNativePlaybackRoundCommand(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "两 支队.dem")
	if err := os.WriteFile(path, []byte("demo fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	cmd, err := nativeDemoCommand(path, 25890)
	if err != nil || cmd != `playdemo "`+filepath.ToSlash(path)+`" start=25890` {
		t.Fatalf("command %q, %v", cmd, err)
	}
	if _, err := nativeDemoCommand(path, 0); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"relative.dem", dir, filepath.Join(dir, "oops;quit.dem"), filepath.Join(dir, "a\"b.dem"), filepath.Join(dir, "a\nb.dem"), filepath.Join(dir, "missing.dem")} {
		if _, err := nativeDemoCommand(path, 1); err == nil {
			t.Errorf("accepted invalid target %q", path)
		}
	}
	if _, err := nativeDemoCommand(path, -1); err == nil {
		t.Error("accepted negative tick")
	}
}

func TestNativePlaybackConfigUpdatesOnlyItsOwnFile(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, nativeRoundConfig+".cfg")
	for _, cmd := range []string{`playdemo "a.dem" start=10`, `playdemo "a.dem" start=55`, `playdemo "a.dem" start=55`} {
		if err := writeNativeRoundConfig(dir, cmd); err != nil {
			t.Fatal(err)
		}
		if data, err := os.ReadFile(file); err != nil || string(data) != nativeRoundConfigHeader+cmd+"\n" {
			t.Fatalf("unexpected config %q (%v)", data, err)
		}
	}
	if err := os.WriteFile(file, []byte("existing user config"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := writeNativeRoundConfig(dir, "test"); err == nil {
		t.Fatal("overwrote user config")
	}
	if data, _ := os.ReadFile(file); string(data) != "existing user config" {
		t.Fatal("existing user config changed")
	}
	if items, err := os.ReadDir(dir); err != nil || len(items) != 1 {
		t.Fatalf("unfinished write %v %v", items, err)
	}
}

func TestNativePlaybackFindsCS2InSeparateSteamLibrary(t *testing.T) {
	root, library := t.TempDir(), t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "steamapps"), 0700); err != nil {
		t.Fatal(err)
	}
	// Steam may list other apps and byte counts alongside the actual path.
	vdf := "\"libraryfolders\"\n{\n\t\"1\"\n\t{\n\t\t\"path\"\t\t\"" + strings.ReplaceAll(library, `\`, `\\`) + "\"\n\t\t\"apps\"\n\t\t{\n\t\t\t\"730\"\t\t\"71783308697\"\n\t\t}\n\t}\n}"
	if err := os.WriteFile(filepath.Join(root, "steamapps", "libraryfolders.vdf"), []byte(vdf), 0600); err != nil {
		t.Fatal(err)
	}
	gameDir := filepath.Join(library, "steamapps", "common", "Counter-Strike Global Offensive", "game", "csgo", "cfg")
	if err := os.MkdirAll(gameDir, 0700); err != nil {
		t.Fatal(err)
	}
	manifest := filepath.Join(library, "steamapps", "appmanifest_730.acf")
	if err := os.WriteFile(manifest, []byte("\"AppState\"\n{\n\t\"installdir\"\t\t\"Counter-Strike Global Offensive\"\n}"), 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := nativeGameConfigDirectory(root); err != nil || got != gameDir {
		t.Fatalf("game cfg = %q, %v", got, err)
	}
	if err := os.WriteFile(manifest, []byte("\"installdir\"\t\"../common/Counter-Strike Global Offensive\""), 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := nativeGameConfigDirectory(root); err == nil {
		t.Fatalf("accepted manifest directory with traversal: %q", got)
	}
}
