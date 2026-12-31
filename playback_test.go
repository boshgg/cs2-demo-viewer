package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func playbackFixture(t *testing.T, a *app, d DemoData) *job {
	t.Helper()
	ctx, cancel := context.WithCancel(a.ctx)
	j := &job{ID: d.ID, Revision: d.ID + "-42", Status: "ready", Map: d.Map, result: filepath.Join(a.root, d.ID+".json.gz"), ctx: ctx, cancel: cancel}
	a.jobs[d.ID] = j
	f, err := os.Create(j.result)
	if err != nil {
		t.Fatal(err)
	}
	gz := gzip.NewWriter(f)
	if err = json.NewEncoder(gz).Encode(d); err != nil {
		t.Fatal(err)
	}
	if err = gz.Close(); err != nil {
		t.Fatal(err)
	}
	if err = f.Close(); err != nil {
		t.Fatal(err)
	}
	return j
}

func TestPlaybackRoundAccess(t *testing.T) {
	a := newApp(t.TempDir(), os.DirFS("web"))
	defer a.close()
	p := PlayerFrame{ID: "76561198035120004", Team: 3, HP: 100, Alive: true, Weapon: "AK-47", Weapons: []WeaponItem{{Name: "AK-47", Slot: "primary", Active: true}}, Inventory: []InventoryItem{{Type: "smoke", Count: 2}}, X: 11.1, Y: 123.4, Z: -25, Yaw: 359, Pitch: -3, EyeHeight: 64, Flash: 0.125}
	q := p
	q.X += 7.75
	q.Yaw = 3
	q.Flash = 0
	r := q
	r.Ammo = 11
	r.Movement = "walk"
	r.Inventory = nil
	d := DemoData{ID: "0123456789abcdef01234567", Map: "de_ancient", Duration: 40, ViewVersion: 1, Players: []PlayerInfo{{ID: p.ID, Name: "P"}},
		Rounds: []Round{{Number: 1, Start: 0, End: 19}, {Number: 2, Start: 20, End: 40}},
		Frames: []Frame{{T: 0, Round: 1, Players: []PlayerFrame{p}}, {T: 1.5, Round: 1, Players: []PlayerFrame{q}}, {T: 2, Round: 1, Players: []PlayerFrame{r}}, {T: 20, Round: 2, Players: []PlayerFrame{r}, Bomb: &Bomb{State: "dropped"}}},
		Shots:  []Shot{{Round: 2, T: 23, Weapon: "AK-47"}}, Damage: []DamageEvent{{Round: 2, T: 23, Damage: 40}}, Events: []Event{{Round: 2, Type: "kill", T: 23}},
		Utilities: []Utility{{ID: "g", Round: 2, Start: 21, Detonate: 24, Path: []UtilityPoint{{X: 1, T: 21}, {X: 2, T: 24}}, FireFrames: []FireFrame{{T: 25}}}}}
	j := playbackFixture(t, a, d)
	h := a.handler()
	get := func(query string, want int) []byte {
		req := httptest.NewRequest("GET", "http://127.0.0.1/api/demos/"+d.ID+"/playback"+query, nil)
		req.Host = "127.0.0.1"
		if strings.Contains(query, "part=") {
			req.Header.Set("Accept-Encoding", "gzip")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s: HTTP %d, want %d", query, w.Code, want)
		}
		if want != 200 {
			return nil
		}
		if !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatal("replay persisted in HTTP cache")
		}
		if req.Header.Get("Accept-Encoding") == "" {
			return w.Body.Bytes()
		}
		if w.Header().Get("Content-Encoding") != "gzip" || w.Header().Get("X-Replay-Bytes") == "" {
			t.Fatal("missing compressed delivery or length")
		}
		reader, err := gzip.NewReader(w.Body)
		if err != nil {
			t.Fatal(err)
		}
		defer reader.Close()
		b, err := io.ReadAll(reader)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	var index playbackIndex
	if err := json.Unmarshal(get("", 200), &index); err != nil {
		t.Fatal(err)
	}
	if len(index.Parts) != 2 || index.Parts[1].Offset != 3 || index.Parts[1].Start != 20 || index.Revision != j.Revision || index.Demo.ID != d.ID || len(index.Demo.Frames) != 0 || len(index.Demo.Events) != 1 || index.Demo.Utilities[0].Path != nil {
		t.Fatalf("unexpected metadata %+v", index)
	}
	var first, second playbackPart
	if err := json.Unmarshal(get("?part=0&rev="+j.Revision, 200), &first); err != nil {
		t.Fatal(err)
	}
	if len(first.Frames) != 3 || len(first.States) != 2 || len(first.Paths) != 0 || len(first.Shots) != 0 {
		t.Fatal("unexpected part 0")
	}
	if first.Frames[1].Poses[0] != [8]float64{0, q.X, q.Y, q.Z, q.Yaw, q.Pitch, q.EyeHeight, q.Flash} || first.States[0].Inventory[0].Count != 2 || first.States[1].Ammo != 11 {
		t.Fatal("player change lost")
	}
	if err := json.Unmarshal(get("?part=1&rev="+j.Revision, 200), &second); err != nil {
		t.Fatal(err)
	}
	if len(second.Frames) != 1 || len(second.Paths) != 1 || len(second.Paths[0].Path) != 2 || len(second.Paths[0].FireFrames) != 1 || len(second.Shots) != 1 || len(second.Damage) != 1 || second.Frames[0].Bomb.State != "dropped" {
		t.Fatal("missing part 1 observations")
	}
	get("?part=8&rev="+j.Revision, 404)
	get("?part=-1&rev="+j.Revision, 400)
	get("?part=0&rev=old", 409)
	get("?part=0", 409)
	j.mu.Lock()
	j.Status = "parsing"
	j.mu.Unlock()
	get("", 409)
	delete(a.jobs, j.ID)
	get("", 404)
}

func TestPlaybackRejectsDamagedAndMismatchedCache(t *testing.T) {
	a := newApp(t.TempDir(), os.DirFS("web"))
	defer a.close()
	j := playbackFixture(t, a, DemoData{ID: "one", Frames: []Frame{{Round: 1, T: 0}}})
	key := statisticsSnapshot{job: j, id: "other", file: j.result, revision: j.Revision}
	if err := buildPlaybackPack(a.ctx, key, &bytes.Buffer{}); err == nil {
		t.Fatal("accepted wrong ID")
	}
	key.id = j.ID
	f, err := os.Stat(j.result)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Truncate(j.result, f.Size()-4); err != nil {
		t.Fatal(err)
	}
	if err = buildPlaybackPack(a.ctx, key, &bytes.Buffer{}); err == nil {
		t.Fatal("accepted truncated gzip")
	}
}
