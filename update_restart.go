package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strings"
	"time"
)

type updatePlan struct {
	exe, address, data, override string
	original                     os.FileInfo
	dir, version                 string
}

func (p *updatePlan) candidate() string { return filepath.Join(p.dir, filepath.Base(p.exe)) }

func (p *updatePlan) stillInstalled() bool {
	info, err := os.Lstat(p.exe)
	return err == nil && info.Mode().IsRegular() && os.SameFile(info, p.original) && info.Size() == p.original.Size() && info.ModTime() == p.original.ModTime()
}

func (p *updatePlan) verify(ctx context.Context) error {
	if !p.stillInstalled() {
		return errUpdateInvalid
	}
	// Run the verified executable in version-only mode before stopping the
	// current viewer. Also catches unsupported OS builds and execution policies.
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, p.candidate(), "-version").Output()
	if err != nil || strings.TrimSpace(string(out)) != p.version {
		return errUpdateInvalid
	}
	return nil
}

type updatedViewer struct {
	cmd  *exec.Cmd
	exit <-chan error
}

func (p *updatePlan) restart() error {
	cmd, err := p.replaceAndStart()
	if err != nil {
		return err
	}
	if runtime.GOOS == "darwin" {
		// Keep the .command terminal alive and forward its normal Ctrl+C to
		// the foreground process group. No library or listener is held here.
		debug.FreeOSMemory()
		return <-cmd.exit
	}
	return nil
}

// The running image can be renamed on Windows but not overwritten. Both moves
// stay on the install volume. Keep a single prior image for manual recovery.
func (p *updatePlan) replaceAndStart() (*updatedViewer, error) {
	defer os.RemoveAll(p.dir)
	if !p.stillInstalled() {
		return nil, errors.New("viewer executable changed during update")
	}
	backup := filepath.Join(filepath.Dir(p.exe), ".cs2-viewer.previous")
	rollback := func(cause error) (*updatedViewer, error) {
		log.Printf("Update failed (%v), restarting previous Viewer", cause)
		return p.launch(appVersion, "rollback")
	}
	if err := os.Rename(p.exe, backup); err != nil {
		return rollback(err)
	}
	restore := func(cause error) (*updatedViewer, error) {
		if err := os.Rename(backup, p.exe); err != nil {
			return nil, fmt.Errorf("update failed: %v. Restore the previous viewer from %q: %w", cause, backup, err)
		}
		return rollback(cause)
	}
	if err := os.Rename(p.candidate(), p.exe); err != nil {
		return restore(err)
	}
	child, err := p.launch(p.version, "updated")
	if err != nil {
		return restore(err)
	}
	// Only update release metadata in a packaged install. The checkout, launch
	// scripts, library, recordings and credentials are never extracted or copied.
	dest := filepath.Join(filepath.Dir(filepath.Dir(p.exe)), "VERSION.txt")
	if info, statErr := os.Lstat(dest); statErr == nil && info.Mode().IsRegular() {
		if err := os.Rename(filepath.Join(p.dir, "VERSION.txt"), dest); err != nil {
			log.Printf("Viewer v%s started, could not refresh VERSION.txt: %v", p.version, err)
		}
	}
	return child, nil
}

func (p *updatePlan) launch(version, after string) (*updatedViewer, error) {
	cmd := exec.Command(p.exe, p.arguments()...)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	cmd.Env = append(os.Environ(), "CS2_VIEWER_AFTER_UPDATE="+after)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	exit := make(chan error, 1)
	go func() { exit <- cmd.Wait() }()
	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()
	timeout := time.NewTimer(35 * time.Second)
	defer timeout.Stop()
	client := viewerProbeClient()
	for {
		select {
		case err := <-exit:
			return nil, fmt.Errorf("viewer terminated during startup: %v", err)
		case <-timeout.C:
			_ = cmd.Process.Kill()
			<-exit
			return nil, errors.New("viewer restart timed out")
		case <-ticker.C:
			res, err := client.Get(p.address + "/api/health")
			if err != nil {
				continue
			}
			var health viewerHealth
			err = json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&health)
			res.Body.Close()
			if err == nil && res.StatusCode == http.StatusOK && health.App == "cs2-local-viewer" && health.Version == version {
				return &updatedViewer{cmd, exit}, nil
			}
		}
	}
}
