//go:build !windows

package main

import (
	"context"
	"errors"
	"log"
)

func registerNativeProtocol(string) error { return nil }
func pickNativeDemo(context.Context) (string, error) {
	return "", errors.New("请使用 Windows 版 Viewer / Open the Windows viewer")
}
func showNativeError(err error) { log.Print(err) }
