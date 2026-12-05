package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNativeHelperReusesPortableLibrarySources(t *testing.T) {
	ctx := context.Background()
	root, data, cache := t.TempDir(), t.TempDir(), t.TempDir()
	selected := filepath.Join(root, "match.dem")
	raw := []byte("PBDEMS2\x00local-source")
	digest := fmt.Sprintf("%x", sha256.Sum256(raw))
	if err := os.WriteFile(selected, raw, 0600); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(selected)
	if err != nil {
		t.Fatal(err)
	}
	manifest := libraryManifest{Version: 1, Directory: &root, Sources: []librarySource{{Source: "match.dem", SourceSize: info.Size(), SourceModTime: info.ModTime().UnixNano(), MemberSize: info.Size(), ContentSHA256: digest, JobID: strings.Repeat("1", 24)}}}
	write := func() {
		b, err := json.Marshal(manifest)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(data, "library.json"), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	write()
	if got := nativeManifestSource(ctx, cache, t.TempDir(), data, digest); got != selected {
		t.Fatalf("local match was not reused: %q", got)
	}
	upload := filepath.Join(data, "upload-example.dem")
	if err := os.WriteFile(upload, raw, 0600); err != nil {
		t.Fatal(err)
	}
	manifest.Sources = nil
	manifest.Jobs = []libraryRecord{{Source: "upload-example.dem", OwnedSource: true, ContentSHA256: digest}}
	write()
	if got := nativeManifestSource(ctx, cache, root, data, digest); got != upload {
		t.Fatalf("owned source was not reused: %q", got)
	}
}

func TestNativeLinksOnlyAcceptDemoIdentitiesAndRound(t *testing.T) {
	id, hash := strings.Repeat("a", 24), strings.Repeat("0", 64)
	for _, tc := range []struct{ kind, id string }{{"online", id}, {"offline", hash}} {
		kind, got, n, err := parseNativeLink("cs2replay://" + tc.kind + "/" + tc.id + "/13")
		if err != nil || kind != tc.kind || got != tc.id || n != 13 {
			t.Fatal(kind, got, n, err)
		}
	}
	for _, s := range []string{"online/" + id + "/0", "offline/" + id + "/2", "online/" + hash + "/2", "online/" + id + "/2?url=x", "online/" + id + "/2#foo", "online/" + id + "/2/../3", "offline/c:/sample.dem/1", "online/" + id + "/-1", "online/" + id + "/2%20%2bquit", "online/" + id + "/999999"} {
		if _, _, _, err := parseNativeLink("cs2replay://" + s); err == nil {
			t.Errorf("accepted %q", s)
		}
	}
}

func TestNativeCacheOnlyPublishesMatchingCompleteDemo(t *testing.T) {
	ctx := context.Background()
	cache := t.TempDir()
	data := []byte("PBDEMS2\x00chosen-test-demo")
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	for _, bad := range [][]byte{data[:7], append(append([]byte(nil), data...), 0), bytes.Repeat([]byte{1}, len(data))} {
		if _, err := storeNativeDemo(ctx, cache, digest, bytes.NewReader(bad), int64(len(data))); err == nil {
			t.Fatal("invalid input cached")
		}
		files, _ := os.ReadDir(cache)
		if len(files) != 0 {
			t.Fatal("partial files", files)
		}
	}
	path, err := storeNativeDemo(ctx, cache, digest, bytes.NewReader(data), int64(len(data)))
	if err != nil || nativeKnownSource(ctx, cache, digest) != path {
		t.Fatal(path, err)
	}
}

func TestOfflineArchiveSelectsByContentAcrossMembers(t *testing.T) {
	folder := t.TempDir()
	path := filepath.Join(folder, "matches.zip")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	z := zip.NewWriter(f)
	chosen := []byte("PBDEMS2\x00correct")
	for _, m := range []struct {
		name string
		data []byte
	}{{"one.dem", []byte("PBDEMS2\x00another")}, {"nested/two.dem", chosen}} {
		w, err := z.Create(m.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = w.Write(m.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	hash := fmt.Sprintf("%x", sha256.Sum256(chosen))
	got, err := nativeArchiveDemo(context.Background(), folder, path, hash, "")
	if err != nil || !nativeDigestMatches(context.Background(), got, hash) {
		t.Fatal(got, err)
	}
}
