package main

import (
	"compress/gzip"
	"encoding/json"
	"os"
	"testing"
)

func TestPlantStrengthAndOutcome(t *testing.T) {
	snapshot := EconomySnapshot{Complete: true, Source: "freeze_end", Time: 1}
	for side := 2; side <= 3; side++ {
		for i := 0; i < 5; i++ {
			snapshot.Players = append(snapshot.Players, PlayerFrame{ID: string(rune('a' + (side-2)*5 + i)), Team: side, Alive: true, Connected: true})
		}
	}
	players := append([]PlayerFrame{}, snapshot.Players...)
	players[0].Alive = false
	round := Round{Number: 1, Start: 0, FreezeEnd: 1, End: 80, EndedAt: 74, Winner: 3}
	events := []Event{{Type: "kill", VictimID: "a", T: 8}, {Type: "kill", VictimID: "f", T: 30}, {Type: "bomb_planted", Site: "A", T: 30}, {Type: "kill", VictimID: "g", T: 30}, {Type: "bomb_defused", T: 74}}
	frames := []*Frame{{T: 29.95, Players: players}}
	got := statisticsPostPlant(round, events, frames, snapshot)
	if got == nil || got.TAlive == nil || *got.TAlive != 4 || *got.CTAlive != 4 || got.Outcome != "defused" {
		t.Fatalf("unexpected plant: %+v", got)
	}
	if other := statisticsPostPlant(round, events, nil, snapshot); other == nil || other.TAlive != nil || other.Outcome != "defused" {
		t.Fatal("unknown head count must preserve outcome")
	}
	if statisticsPostPlant(round, events[:2], frames, snapshot) != nil {
		t.Fatal("unplanted round counted")
	}
	round.Winner = 2
	if statisticsPostPlant(round, events, frames, snapshot).Outcome != "unknown" {
		t.Fatal("conflicting winner")
	}
}

func TestPostPlantReplayFixture(t *testing.T) {
	path := os.Getenv("CS2_POSTPLANT_REPLAY_GZIP")
	if path == "" {
		t.Skip("set CS2_POSTPLANT_REPLAY_GZIP to test a parsed recording")
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	defer z.Close()
	var d DemoData
	if err := json.NewDecoder(z).Decode(&d); err != nil {
		t.Fatal(err)
	}
	n, known := 0, 0
	for _, r := range BuildStatistics(&d).Rounds {
		if r.PostPlant != nil {
			n++
			if r.PostPlant.TAlive != nil {
				known++
			}
		}
	}
	t.Logf("%s: %d recorded plants, %d verified strengths", d.Name, n, known)
	if n == 0 || known == 0 {
		t.Fatal("fixture should include plants and verified strengths")
	}
}
