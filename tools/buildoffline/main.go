// Build the browser worker's parser and its matching Go/JS runtime.
// Run from the repository root with go run ./tools/buildoffline.
package main

import (
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func main() {
	goTool := filepath.Join(runtime.GOROOT(), "bin", "go")
	if runtime.GOOS == "windows" {
		goTool += ".exe"
	}
	cmd := exec.Command(goTool, "build", "-trimpath", "-ldflags", "-s -w", "-o", "web/offline-parser.wasm",
		"offline_wasm.go", "archive_member.go", "parser.go", "parse_errors.go", "model.go", "statistics_parser.go",
		"analysis.go", "tactical.go", "analysis_flash.go", "analysis_round_weapons.go", "analysis_plant.go", "analysis_plant_time.go", "analysis_round_evidence.go",
		"analysis_events.go", "analysis_movement.go", "statistics.go", "statistics_impact.go", "statistics_survival.go", "statistics_postplant.go",
		"insights_match_core.go", "insights_spatial.go")
	cmd.Env = append(os.Environ(), "GOOS=js", "GOARCH=wasm", "CGO_ENABLED=0")
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		log.Fatal(err)
	}
	shim, err := os.ReadFile(filepath.Join(runtime.GOROOT(), "lib", "wasm", "wasm_exec.js"))
	if err != nil {
		log.Fatal(err)
	}
	if err := os.WriteFile("web/offline-go.js", shim, 0644); err != nil {
		log.Fatal(err)
	}
}
