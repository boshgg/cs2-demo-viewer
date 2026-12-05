package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io/fs"
	"net/http/httptest"
	"testing"
)

func sampleTacticalQuery() tacticalQuery {
	return tacticalQuery{Map: "de_mirage", Zone: tacticalZone{MinX: -10000, MaxX: 10000, MinY: -10000, MaxY: 10000, Floor: "all"}, Side: 3, Seconds: 20, MinPlayers: 2, FirstContact: true}
}

func TestTacticalSampleAlignedClipsAndScope(t *testing.T) {
	d, q := sampleDemo(), sampleTacticalQuery()
	q.WithClips = true
	res, err := searchTacticalRounds(context.Background(), d, q)
	if err != nil || res.Eligible != 3 || res.Unknown != 0 || len(res.Hits) != 3 {
		t.Fatalf("unexpected sample: %v %+v", err, res)
	}
	for i, h := range res.Hits {
		if h.Round != i+1 || h.Winner != d.Rounds[i].Winner || h.Contact == nil || h.Anchor != *h.Contact || h.Entrants != 5 || h.Anchor-h.Start != 5 || h.End-h.Anchor != 10 || len(h.Frames) < 20 {
			t.Fatalf("bad clip in round %d, entry=%g anchor=%g frames=%d", h.Round, h.Entry, h.Anchor, len(h.Frames))
		}
		states := map[string]bool{}
		for _, frame := range h.Frames {
			for _, player := range frame.Players {
				states[frame.Movement[player[0]]] = true
			}
		}
		if !states["run"] || !states["walk"] || !states["crouch"] || !states["air"] {
			t.Fatalf("missing player movement in round %d: %v", h.Round, states)
		}
	}
	q.TeamIDs = []string{"absent"}
	res, _ = searchTacticalRounds(context.Background(), d, q)
	if res.Eligible != 0 || len(res.Hits) != 0 {
		t.Fatal("team restriction ignored")
	}
	q.TeamIDs = nil
	q.Seconds = 3
	res, _ = searchTacticalRounds(context.Background(), d, q)
	if res.Eligible != 3 || len(res.Hits) != 0 {
		t.Fatal("late contact matched")
	}
	q.FirstContact = false
	res, _ = searchTacticalRounds(context.Background(), d, q)
	if len(res.Hits) != 3 {
		t.Fatal("entry-only search should match")
	}
}

func TestTacticalClipCarriesRecordedCrouchPosture(t *testing.T) {
	const id = "player"
	player := PlayerFrame{ID: id, X: 8, Y: 10, Team: 2, Alive: true, Connected: true, Crouching: true, Movement: "idle"}
	clips := tacticalClip([]*Frame{{T: 5, Players: []PlayerFrame{player}}}, 4, 6, map[string]int{id: 7})
	if len(clips) != 1 || len(clips[0].Crouching) != 1 || clips[0].Crouching[0] != 7 || clips[0].Movement[7] != "idle" {
		t.Fatalf("stationary crouch lost in compact tactical frames: %+v", clips)
	}
}

func TestTacticalFirstContactMustUseSelectedSidesFirstPosition(t *testing.T) {
	d, q := sampleDemo(), sampleTacticalQuery()
	first := d.Damage[0]
	first.T -= .5
	first.VictimTeam, first.AttackerTeam = 3, 2
	outside := Position{X: q.Zone.MaxX + 10, Y: 30, Z: 40}
	first.VictimPos = &outside
	d.Damage = append(d.Damage, first) // earlier event occurs later in the input
	res, _ := searchTacticalRounds(context.Background(), d, q)
	if len(res.Hits) != 2 || res.Eligible != 3 || res.Unknown != 0 {
		t.Fatal("selected team's first position was outside")
	}
	d.Damage[len(d.Damage)-1].VictimPos = nil
	res, _ = searchTacticalRounds(context.Background(), d, q)
	if len(res.Hits) != 2 || res.Unknown != 1 {
		t.Fatal("missing first position counted as known")
	}
	d.Damage = nil
	res, _ = searchTacticalRounds(context.Background(), d, q)
	if res.Unknown != 3 || len(res.Hits) != 0 {
		t.Fatal("missing damage treated as contact evidence")
	}
	d = sampleDemo()
	q.FirstContact = false
	d.Rounds[0].FreezeEnd = d.Rounds[0].Start
	res, _ = searchTacticalRounds(context.Background(), d, q)
	if res.Unknown != 1 || res.Eligible != 3 || len(res.Hits) != 2 {
		t.Fatal("missing freeze end")
	}
	threshold := 50000.
	q.Zone.LowerMaxZ = &threshold
	q.Zone.Floor = "upper"
	res, _ = searchTacticalRounds(context.Background(), d, q)
	if len(res.Hits) != 0 {
		t.Fatal("wrong floor")
	}
}

func TestTacticalRoutes(t *testing.T) {
	assets, _ := fs.Sub(webFiles, "web")
	a := newApp(t.TempDir(), assets)
	defer a.close()
	a.hosted, _ = newHostedSite("https://boshgg.com", "/viewer/", "")
	do := func(url string, query tacticalQuery) (int, tacticalResult) {
		body, _ := json.Marshal(query)
		r := httptest.NewRequest("POST", "https://boshgg.com"+url, bytes.NewReader(body))
		w := httptest.NewRecorder()
		a.handler().ServeHTTP(w, r)
		var result tacticalResult
		_ = json.Unmarshal(w.Body.Bytes(), &result)
		return w.Code, result
	}
	q := sampleTacticalQuery()
	if code, res := do("/api/sample/tactics", q); code != 200 || len(res.Hits) != 3 || len(res.Hits[0].Frames) != 0 {
		t.Fatalf("public sample %d, hits %d", code, len(res.Hits))
	}
	if code, _ := do("/api/demos/c0ffee/tactics", q); code != 404 {
		t.Fatal("unpublished server demo", code)
	}
	q.MinPlayers = 0
	if code, _ := do("/api/sample/tactics", q); code != 400 {
		t.Fatal("invalid search", code)
	}
}
