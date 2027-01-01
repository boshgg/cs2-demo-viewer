package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func TestFrameReuseRespectsLoadoutChanges(t *testing.T) {
	first := Frame{Players: []PlayerFrame{
		{ID: "a", Weapons: []WeaponItem{{Name: "AK-47"}}, Inventory: []InventoryItem{{Type: "flash", Count: 2}}},
		{ID: "b", Weapons: nil, Inventory: []InventoryItem{}},
		{ID: "c", Weapons: []WeaponItem{{Name: "AWP"}}},
	}}
	next := Frame{Players: []PlayerFrame{
		{ID: "a", Weapons: []WeaponItem{{Name: "AK-47"}}, Inventory: []InventoryItem{{Type: "flash", Count: 1}}},
		{ID: "b", Weapons: []WeaponItem{}, Inventory: nil},
		{ID: "d", Weapons: []WeaponItem{{Name: "AWP"}}},
	}}
	before, _ := json.Marshal(next)
	next.reuseLoadouts(&first)
	after, _ := json.Marshal(next)
	if !bytes.Equal(before, after) {
		t.Fatal("changed carried equipment evidence")
	}
	if &first.Players[0].Weapons[0] != &next.Players[0].Weapons[0] || &first.Players[2].Weapons[0] == &next.Players[2].Weapons[0] {
		t.Fatal("unexpected shared loadout")
	}
}

func TestHostedParseWaitsForStatisticsAndCancels(t *testing.T) {
	a := &app{ctx: context.Background(), hosted: &hostedSite{}, statisticsGate: make(chan struct{}, 1)}
	a.statisticsGate <- struct{}{}
	ctx, cancel := context.WithCancel(a.ctx)
	defer cancel()
	observed := &observedStatisticsContext{Context: ctx, entered: make(chan struct{})}
	source := filepath.Join(t.TempDir(), "owned.dem")
	if err := os.WriteFile(source, []byte("queued"), 0600); err != nil {
		t.Fatal(err)
	}
	j := &job{ctx: observed, source: source, ownedSource: true, Status: "queued"}
	done := make(chan struct{})
	go func() { a.processQueued(j); close(done) }()
	select {
	case <-observed.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("hosted parse did not join statistics queue")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("canceled parse still waiting")
	}
	if j.Status != "queued" || len(a.statisticsGate) != 1 {
		t.Fatal("parse bypassed the busy gate or released another request")
	}
	if _, err := os.Stat(source); !os.IsNotExist(err) {
		t.Fatal("cancellation left scratch data behind")
	}
	<-a.statisticsGate
	a.processQueued(&job{ctx: a.ctx, source: source})
	if len(a.statisticsGate) != 0 {
		t.Fatal("parse failure did not release the gate")
	}
}

func TestReplayCacheMatchesLegacyEncoder(t *testing.T) {
	sample := sampleDemo()
	sample.Name = "录制 <烟> \"frames\":[] & \n"
	sample.Warnings = []string{"\"frames\":null", "a\u2028b"}
	sample.MovementVersion = 1
	sample.ViewVersion = 1
	sample.StatisticsVersion = 1
	sample.Frames[0].Players[0].Pitch = 19.125
	sample.Frames[1].Players[0].Weapons = nil
	for _, d := range []*DemoData{sample, {ID: "nil"}, {ID: "empty", Frames: []Frame{}}, {ID: "one", Frames: []Frame{{T: 5.125}}}} {
		t.Run(d.ID, func(t *testing.T) {
			before, err := json.Marshal(d)
			if err != nil {
				t.Fatal(err)
			}
			var got bytes.Buffer
			if err = writeReplayJSON(context.Background(), &got, d); err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(got.Bytes(), append(before, '\n')) {
				t.Fatal("changed replay format")
			}
			after, err := json.Marshal(d)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatal("mutated input")
			}
			key := statisticsSnapshot{id: d.ID, mapName: d.Map, file: filepath.Join(t.TempDir(), "cache.gz")}
			if err = writeReparseCache(context.Background(), key.file, d); err != nil {
				t.Fatal(err)
			}
			back, err := readStatisticsDemo(context.Background(), key)
			if err != nil {
				t.Fatal(err)
			}
			var want DemoData
			if err = json.Unmarshal(before, &want); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(*back, want) {
				t.Fatal("statistics read lost replay data or nil/empty distinction")
			}
		})
	}
}

type replayWriteProbe struct {
	size, max int
	stop      func()
	err       error
}

func (p *replayWriteProbe) Write(b []byte) (int, error) {
	if p.err != nil {
		return 0, p.err
	}
	if p.stop != nil {
		p.stop()
	}
	p.size += len(b)
	p.max = max(p.max, len(b))
	return len(b), nil
}

func TestReplayCacheStreamsFramesAndStops(t *testing.T) {
	d := &DemoData{Frames: make([]Frame, 4096)}
	for i := range d.Frames {
		d.Frames[i] = Frame{T: float64(i), Players: []PlayerFrame{{ID: "a", Alive: true}}}
	}
	var w replayWriteProbe
	ctx := context.Background()
	if err := writeReplayJSON(ctx, &w, d); err != nil {
		t.Fatal(err)
	}
	if w.size < 1<<20 || w.max > 128<<10 {
		t.Fatalf("unexpected write sizes total=%d max=%d", w.size, w.max)
	}
	interrupted, cancel := context.WithCancel(ctx)
	defer cancel()
	partial := replayWriteProbe{stop: cancel}
	if err := writeReplayJSON(interrupted, &partial, d); !errors.Is(err, context.Canceled) || partial.size >= w.size {
		t.Fatalf("canceled after %d bytes: %v", partial.size, err)
	}
	if err := writeReplayJSON(interrupted, &partial, d); !errors.Is(err, context.Canceled) {
		t.Fatalf("pre-canceled: %v", err)
	}
	if err := writeReplayJSON(ctx, &replayWriteProbe{err: io.ErrClosedPipe}, d); !errors.Is(err, io.ErrClosedPipe) {
		t.Fatalf("write failure: %v", err)
	}
	d.Frames[500].T = math.NaN()
	if err := writeReplayJSON(ctx, io.Discard, d); err == nil {
		t.Fatal("NaN accepted")
	}
}

func TestStreamingStatisticsReadsLegacyCache(t *testing.T) {
	key := statisticsSnapshot{id: "demo", mapName: "de_mirage", file: filepath.Join(t.TempDir(), "old.gz")}
	write := func(raw string) {
		t.Helper()
		var buf bytes.Buffer
		gz := gzip.NewWriter(&buf)
		if _, err := io.WriteString(gz, raw); err != nil {
			t.Fatal(err)
		}
		if err := gz.Close(); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(key.file, buf.Bytes(), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const raw = `{"frames":[{"t":1,"players":[{"id":"1","money":500}]},{"t":2}],"newField":{"inner":1},"id":"demo","map":"de_mirage"}`
	write(raw)
	d, err := readStatisticsDemo(context.Background(), key)
	if err != nil || len(d.Frames) != 2 || d.Frames[0].Players[0].Money != 500 || d.Frames[1].Players != nil {
		t.Fatalf("old cache: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := readStatisticsDemo(ctx, key); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel: %v", err)
	}
	b, err := os.ReadFile(key.file)
	if err != nil {
		t.Fatal(err)
	}
	b[len(b)-8] ^= 1
	if err = os.WriteFile(key.file, b, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = readStatisticsDemo(context.Background(), key); err == nil {
		t.Fatal("accepted damaged gzip trailer")
	}
	for _, input := range []string{raw + " {}", raw[:len(raw)-1], `{"id":"demo","map":"de_mirage","frames":{}}`, `{"id":"demo","map":"wrong","frames":[]}`, `{"id":"other","map":"de_mirage","frames":[]}`} {
		write(input)
		if _, err = readStatisticsDemo(context.Background(), key); err == nil {
			t.Fatalf("accepted %s", input)
		}
	}
}
