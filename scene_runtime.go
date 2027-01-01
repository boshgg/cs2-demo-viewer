package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"io/fs"
	"net/http"
	"slices"
	"time"
)

var sceneRuntimeFiles = []string{
	"vendor/fzstd.js", "scene-map.js", "scene-geometry.js", "scene-pack.js",
	"scene-detail.js", "scene-actor-pack.js", "viewer-edge.js", "scene-worker.js",
}

// The page also uses these two standalone scripts on the main thread.
func sceneWorkerOnly(name string) bool {
	return name != "scene-map.js" && name != "scene-geometry.js" && slices.Contains(sceneRuntimeFiles, name)
}

// One immutable script for the base mesh, textured surfaces and every
// equipment group. Workers can read IndexedDB without first revalidating
// their individual imports. Only application code belongs here.
func registerSceneRuntime(mux *http.ServeMux, assets fs.FS) string {
	var bundle bytes.Buffer
	bundle.WriteString("'use strict';\n")
	for _, file := range sceneRuntimeFiles {
		source, err := fs.ReadFile(assets, file)
		if err != nil || len(source) == 0 {
			// A partial development tree can still use the standalone worker.
			return ""
		}
		bundle.Write(source)
		bundle.WriteString("\n;\n")
	}
	return registerViewerJS(mux, "scene-runtime", bundle.Bytes())
}

func registerViewerJS(mux *http.ServeMux, name string, body []byte) string {
	return registerViewerAsset(mux, name, ".js", "application/javascript; charset=utf-8", body)
}

func registerViewerAsset(mux *http.ServeMux, name, suffix, mime string, body []byte) string {
	digest := fmt.Sprintf("%x", sha256.Sum256(body))
	path := name + "." + digest + suffix
	mux.HandleFunc("GET /"+path, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", mime)
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		w.Header().Set("ETag", `"`+digest+`"`)
		http.ServeContent(w, r, path, time.Time{}, bytes.NewReader(body))
	})
	return path
}
