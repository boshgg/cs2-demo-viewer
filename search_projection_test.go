package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http/httptest"
	"reflect"
	"testing"
)

func TestSearchProjectionRetainsObservations(t *testing.T) {
	a, h := testViewer(t)
	const id = "000000000000000000000001"
	j, d := statisticsFixture(t, a, id, id+"-1", "selected.dem")
	d.Rounds[0].Economy = &EconomySnapshot{Source: "freeze_end", Players: d.Frames[0].Players}
	d.Rounds[1].FreezeEnd = d.Rounds[1].Start
	d.Rounds[1].Economy = &EconomySnapshot{Source: "freeze_end", Players: d.Frames[1].Players, Time: d.Rounds[1].Start}
	d.Frames[0].Players[0].HasBomb = true
	d.Frames[0].Players[0].Flash = 2.5
	d.Frames[0].Players[0].Scoped = true
	d.Frames[0].CTName = "Search CT"
	d.Frames[0].TName = "Search T"
	d.Frames[0].Bomb = &Bomb{State: "planted"}
	d.Frames[1].Bomb = nil
	d.Utilities[0].FlashVictims = []FlashVictim{{ID: "1", Side: 2, Time: 9, Duration: 2}}
	d.Utilities[1].ThrowObserved = false
	d.Utilities[2].Path[0].T += 1
	writeFixtureGzip(t, j.result, d)
	base := "/api/demos/" + j.ID + "/search"
	j.Status = "discovered"
	if got := localRequest(h, "GET", base); got.Code != 409 {
		t.Fatalf("unparsed demo = %d", got.Code)
	}
	j.Status = "ready"
	if got := localRequest(h, "GET", "/api/demos/missing/search"); got.Code != 404 {
		t.Fatalf("unknown demo = %d", got.Code)
	}
	w := localRequest(h, "GET", base)
	if w.Code != 200 || w.Header().Get("X-Demo-Revision") != j.Revision || w.Header().Get("Content-Encoding") != "" || j.Analysis || len(a.pending) > 0 {
		t.Fatalf("read-only search projection = %d %v", w.Code, w.Header())
	}
	for _, unwanted := range []string{"inventory", "weapons", "fireFrames", "grenades", "helmet", "money", "warnings"} {
		if bytes.Contains(w.Body.Bytes(), []byte(`"`+unwanted+`":`)) {
			t.Errorf("unexpected %s", unwanted)
		}
	}
	var got DemoData
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.ID != d.ID || got.Name != d.Name || got.Map != d.Map || got.MovementVersion != d.MovementVersion ||
		len(got.Frames) != len(d.Frames) || len(got.Utilities) != len(d.Utilities) || len(got.Rounds) != len(d.Rounds) ||
		!reflect.DeepEqual(got.Players, d.Players) || !reflect.DeepEqual(got.Events, d.Events) ||
		!reflect.DeepEqual(got.Shots, d.Shots) || !reflect.DeepEqual(got.Damage, d.Damage) {
		t.Fatal("projection missing match evidence")
	}
	if got.Rounds[0].Economy != nil || got.Rounds[1].Economy == nil || got.Rounds[1].Economy.Source != "freeze_end" ||
		got.Rounds[1].Economy.Time != d.Rounds[1].Start || got.Rounds[1].Economy.Players != nil ||
		got.Frames[0].Bomb == nil || got.Frames[0].Bomb.State != "planted" || got.Frames[1].Bomb != nil {
		t.Fatal("missing or excessive timing evidence")
	}
	if !reflect.DeepEqual(got.Utilities[0].FlashVictims, d.Utilities[0].FlashVictims) ||
		!reflect.DeepEqual(got.Utilities[0].Path, d.Utilities[0].Path[:1]) ||
		len(got.Utilities[1].Path) != 0 || len(got.Utilities[2].Path) != 0 {
		t.Fatal("flash victims or throw source not preserved correctly")
	}
	for i, f := range d.Frames {
		g := got.Frames[i]
		if f.CTName != g.CTName || f.TName != g.TName || f.Round != g.Round || f.T != g.T || len(f.Players) != len(g.Players) {
			t.Fatalf("frame mismatch at %d", i)
		}
		for k, player := range f.Players {
			p := g.Players[k]
			if p.ID != player.ID || p.X != player.X || p.Y != player.Y || p.Z != player.Z || p.Team != player.Team ||
				p.Alive != player.Alive || p.Connected != player.Connected || p.Crouching != player.Crouching ||
				p.Weapon != player.Weapon || p.Movement != player.Movement || p.Flash != player.Flash ||
				p.HasBomb != player.HasBomb || p.Scoped != player.Scoped {
				t.Fatalf("player mismatch at %d/%d", i, k)
			}
		}
	}
}

func TestSearchCacheRefreshesOnReparseAndChecksVisibility(t *testing.T) {
	a, h := testViewer(t)
	const id = "000000000000000000000007"
	j, data := statisticsFixture(t, a, id, id+"-1", "first.dem")
	url := "/api/demos/" + id + "/search"
	first := localRequest(h, "GET", url)
	if first.Code != 200 || len(a.searchCache.rows) != 2 {
		t.Fatalf("expected full and compact cache, got %d / %d", first.Code, len(a.searchCache.rows))
	}
	data.Name = "second.dem"
	writeFixtureGzip(t, j.result, data)
	if again := localRequest(h, "GET", url); !bytes.Equal(again.Body.Bytes(), first.Body.Bytes()) {
		t.Fatal("unchanged revision should reuse the compressed entry")
	}
	j.Revision = id + "-2"
	if again := localRequest(h, "GET", url); again.Code != 200 || !bytes.Contains(again.Body.Bytes(), []byte("second.dem")) {
		t.Fatal("new revision reused stale replay")
	}
	j.Status = "parsing"
	if w := localRequest(h, "GET", url+"?utility=1"); w.Code != 409 {
		t.Fatalf("unready cache visible: %d", w.Code)
	}
	a.mu.Lock()
	delete(a.jobs, id)
	a.mu.Unlock()
	if w := localRequest(h, "GET", url); w.Code != 404 {
		t.Fatalf("removed cache visible: %d", w.Code)
	}
}

func TestSearchCacheEvictsLeastRecentlyUsedAndBoundsBytes(t *testing.T) {
	var c searchCache
	a, b, d := statisticsSnapshot{job: &job{}, id: "a"}, statisticsSnapshot{job: &job{}, id: "b"}, statisticsSnapshot{job: &job{}, id: "d"}
	c.store(a, false, []byte("aa"), 4)
	c.store(b, false, []byte("bb"), 4)
	if string(c.find(a, false)) != "aa" {
		t.Fatal("missing cached payload")
	}
	c.store(d, true, []byte("dd"), 4)
	c.store(b, false, []byte("large"), 4)
	if c.size != 4 || c.find(b, false) != nil || c.find(d, false) != nil || string(c.find(d, true)) != "dd" || string(c.find(a, false)) != "aa" {
		t.Fatal("cache lost its size or scope invariants")
	}
}

func TestSearchProjectionSampleAndCancellation(t *testing.T) {
	a, _ := testViewer(t)
	a.hosted, _ = newHostedSite("https://boshgg.com", "/viewer/", "")
	h := a.handler()
	for _, encoding := range []string{"gzip", "gzip;q=0"} {
		r := httptest.NewRequest("GET", "https://boshgg.com/api/sample/search?lang=en", nil)
		r.Header.Set("Accept-Encoding", encoding)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 200 || (w.Header().Get("Content-Encoding") == "gzip") != (encoding == "gzip") {
			t.Fatalf("sample = %d %v", w.Code, w.Header())
		}
		var body io.Reader = w.Body
		if encoding == "gzip" {
			gz, err := gzip.NewReader(body)
			if err != nil {
				t.Fatal(err)
			}
			defer gz.Close()
			body = gz
		}
		var got DemoData
		if err := json.NewDecoder(body).Decode(&got); err != nil || !got.Synthetic || got.ID != "sample" || got.Name != sampleDemoForLanguage("en").Name {
			t.Fatalf("English sample unavailable: %v", err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := encodeSearchProjection(ctx, io.Discard, sampleDemo()); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation ignored: %v", err)
	}
}

func TestSearchProjectionUtilityOnly(t *testing.T) {
	a, h := testViewer(t)
	const id = "000000000000000000000002"
	j, d := statisticsFixture(t, a, id, id+"-1", "utility.dem")
	// An incomplete demo has a recorded bomb but no plant event. It must
	// remain unknown, and an impact cannot be treated as a throw position.
	d.Events = nil
	d.Frames[0].TName = ""
	d.Frames[0].CTName = ""
	d.Utilities[0].ThrowObserved = false
	d.Utilities[1].Start += .01
	writeFixtureGzip(t, j.result, d)
	w := localRequest(h, "GET", "/api/demos/"+j.ID+"/search?utility=1")
	var got DemoData
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != 200 {
		t.Fatalf("utility query = %d, %v", w.Code, err)
	}
	if got.Events != nil || got.Shots != nil || got.Damage != nil || len(got.Frames) >= len(d.Frames)/4 ||
		len(got.Utilities) != len(d.Utilities) || len(got.Utilities[0].Path) != 0 {
		t.Fatal("utility query returned wrong evidence")
	}
	have := map[float64]Frame{}
	last := -1.
	for _, f := range got.Frames {
		if f.T <= last {
			t.Fatal("duplicate or out-of-order frame")
		}
		last, have[f.T] = f.T, f
	}
	if have[d.Frames[1].T].TName == "" || have[d.Frames[1].T].CTName == "" {
		t.Fatal("missing first named roster")
	}
	for _, r := range got.Rounds {
		b := have[r.Start+20].Bomb
		if b == nil || b.State != "planted" || have[r.Start].Round != r.Number {
			t.Fatalf("missing plant or roster evidence in round %d", r.Number)
		}
	}
	for _, u := range got.Utilities {
		at := u.Start
		if !u.ThrowObserved {
			at = u.Detonate
		}
		for i, f := range d.Frames {
			if f.T >= at {
				if have[f.T].Round != f.Round || have[d.Frames[i-1].T].Round != f.Round {
					t.Fatalf("samples missing around %s at %v", u.ID, at)
				}
				break
			}
		}
	}
}
