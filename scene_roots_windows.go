package main

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"syscall"
)

// Discover Steam without querying, launching or attaching to a game process.
func sceneSteamRoots() []string {
	var roots []string
	var key syscall.Handle
	path, _ := syscall.UTF16PtrFromString("Software\\Valve\\Steam")
	if syscall.RegOpenKeyEx(syscall.HKEY_CURRENT_USER, path, 0, syscall.KEY_QUERY_VALUE, &key) == nil {
		defer syscall.RegCloseKey(key)
		value, _ := syscall.UTF16PtrFromString("SteamPath")
		buf := make([]byte, 8192)
		n, kind := uint32(len(buf)), uint32(0)
		if syscall.RegQueryValueEx(key, value, nil, &kind, &buf[0], &n) == nil && kind == syscall.REG_SZ && n <= uint32(len(buf)) {
			chars := make([]uint16, n/2)
			for i := range chars {
				chars[i] = binary.LittleEndian.Uint16(buf[2*i:])
			}
			roots = append(roots, syscall.UTF16ToString(chars))
		}
	}
	return append(roots, filepath.Join(os.Getenv("ProgramFiles(x86)"), "Steam"))
}
