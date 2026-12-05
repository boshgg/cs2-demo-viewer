//go:build !windows

package main

import (
	"context"
	"errors"
)

func nativePlay(context.Context, string, int) error {
	return errors.New("请在安装了 CS2 的 Windows 电脑上打开 / Open this on your Windows PC with CS2 installed")
}

func runNativeSession(string) error {
	return errors.New("CS2 playback sessions require Windows")
}
