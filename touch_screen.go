package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os/exec"
	"runtime"
	"time"
)

// Some macOS touch screen drivers send mouse and wheel events to browsers.
// Ask only for HID Digitizers / Touch Screen (0x0d / 0x04) descriptors.
// No input events are read, and only the capability flag is retained.
func detectMacTouchScreen(parent context.Context) bool {
	if runtime.GOOS != "darwin" {
		return false
	}
	ctx, cancel := context.WithTimeout(parent, time.Second)
	defer cancel()
	data, err := exec.CommandContext(ctx, "/usr/bin/hidutil", "list", "--ndjson",
		"--matching", `{"PrimaryUsagePage":13,"PrimaryUsage":4}`).Output()
	return err == nil && hasTouchScreenHID(data)
}

func hasTouchScreenHID(data []byte) bool {
	for record := range bytes.Lines(data) {
		var device struct {
			PrimaryUsagePage int
			PrimaryUsage     int
		}
		if json.Unmarshal(record, &device) == nil && device.PrimaryUsagePage == 13 && device.PrimaryUsage == 4 {
			return true
		}
	}
	return false
}
