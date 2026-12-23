package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func searchProjectionFingerprint(t *testing.T, d *DemoData) [2][32]byte {
	t.Helper()
	project := func(input *DemoData) [32]byte {
		h := sha256.New()
		if err := encodeSearchProjection(context.Background(), h, input); err != nil {
			t.Fatal(err)
		}
		return [32]byte(h.Sum(nil))
	}
	light := *d
	light.Frames = searchUtilityFrames(d)
	light.Shots, light.Damage = nil, nil
	return [2][32]byte{project(d), project(&light)}
}

// Optional local check against an existing replay cache. Never write the
// cache, and release the first decoded recording before trying the second.
func TestSearchDecodeRealCache(t *testing.T) {
	file := os.Getenv("CS2_VIEWER_SEARCH_FIXTURE")
	if file == "" {
		t.Skip("set CS2_VIEWER_SEARCH_FIXTURE to a parsed replay .json.gz")
	}
	id, _, _ := strings.Cut(strings.TrimSuffix(filepath.Base(file), ".json.gz"), "-")
	s := statisticsSnapshot{id: id, file: file}
	var want [2][32]byte
	for i, read := range []func(context.Context, statisticsSnapshot) (*DemoData, error){readStatisticsDemo, readSearchDemo} {
		runtime.GC()
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		start := time.Now()
		d, err := read(context.Background(), s)
		if err != nil {
			t.Fatal(err)
		}
		elapsed := time.Since(start)
		runtime.ReadMemStats(&after)
		t.Logf("reader=%d frames=%d decode=%v alloc=%d MiB heap=%d MiB gc=%d", i, len(d.Frames), elapsed,
			(after.TotalAlloc-before.TotalAlloc)>>20, after.HeapAlloc>>20, after.NumGC-before.NumGC)
		got := searchProjectionFingerprint(t, d)
		if i == 0 {
			want = got
		} else if got != want {
			t.Fatal("full or utility-only projection changed")
		}
	}
}

func TestSearchDecodeEquivalent(t *testing.T) {
	d := sampleDemo()
	d.Frames[0].Players[0].Movement = "walk"
	d.Frames[1].Players[0].Movement = ""
	d.Frames[1].CTName, d.Frames[1].TName = "", ""
	d.Frames[1].Bomb = nil
	d.Rounds[0].FreezeEnd = d.Rounds[0].Start
	d.Rounds[0].Economy = &EconomySnapshot{Source: "freeze_end", Time: d.Rounds[0].Start, Players: d.Frames[0].Players}
	d.Utilities[0].ThrowObserved = false
	d.Events = nil
	d.Damage = []DamageEvent{}
	s := statisticsSnapshot{file: filepath.Join(t.TempDir(), "sample.json.gz"), id: d.ID, mapName: d.Map}
	writeFixtureGzip(t, s.file, d)
	got, err := readSearchDemo(context.Background(), s)
	if err != nil {
		t.Fatal(err)
	}
	if got.Frames[0].Players[0].Weapons != nil || got.Frames[0].Players[0].Inventory != nil ||
		got.Utilities[0].FireFrames != nil || len(got.Utilities[1].Path) > 1 || got.Rounds[0].Economy.Players != nil {
		t.Fatal("kept rendering data in compact replay")
	}
	if searchProjectionFingerprint(t, got) != searchProjectionFingerprint(t, d) {
		t.Fatal("full or utility-only projection changed")
	}
}

func TestSearchDecodeRejectsInvalidReplay(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	s := statisticsSnapshot{file: filepath.Join(t.TempDir(), "sample.json.gz"), id: "id", mapName: "map"}
	if _, err := readSearchDemo(ctx, s); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	ctx = context.Background()
	for _, v := range []DemoData{{ID: "other", Map: "map"}, {ID: "id", Map: "other"}} {
		writeFixtureGzip(t, s.file, v)
		if _, err := readSearchDemo(ctx, s); err == nil {
			t.Fatal("accepted a different identity")
		}
	}
	writeFixtureGzip(t, s.file, DemoData{ID: "id", Map: "map"})
	raw, err := os.ReadFile(s.file)
	if err != nil {
		t.Fatal(err)
	}
	raw[len(raw)-8] ^= 1
	if err := os.WriteFile(s.file, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := readSearchDemo(ctx, s); err == nil {
		t.Fatal("invalid gzip CRC accepted")
	}
	for _, v := range []string{`{"id":"x","id":"y"}`, `{"frames":{}}`, `{"frames":[`, `{"events":"bad"}`, `{}{}`, `null`} {
		if _, err := decodeSearchReplay(ctx, strings.NewReader(v), maxUploadBytes); err == nil {
			t.Fatal("invalid replay accepted", v)
		}
	}
	if _, err := decodeSearchReplay(ctx, strings.NewReader("{} "), 2); err == nil {
		t.Fatal("accepted an oversized replay")
	}
}
