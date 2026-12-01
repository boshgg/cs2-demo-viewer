package main

import (
	"sort"
	"strings"
)

type StatisticsPostPlant struct {
	Time    float64 `json:"time"`
	Site    string  `json:"site"`
	TAlive  *int    `json:"tAlive,omitempty"`
	CTAlive *int    `json:"ctAlive,omitempty"`
	Outcome string  `json:"outcome"`
}

// Cross-check the freeze roster and observed deaths against a nearby frame.
// Processing events in recording order resolves kills on the plant tick.
func plantStrength(events []Event, plant int, frames []*Frame, snapshot EconomySnapshot) (*int, *int) {
	roster, valid := impactRoster(snapshot)
	if !valid {
		return nil, nil
	}
	at := events[plant].T
	prior := sort.Search(len(frames), func(i int) bool { return frames[i].T >= at }) - 1
	if prior < 0 || at-frames[prior].T > .5 || frames[prior].T < snapshot.Time {
		return nil, nil
	}
	frame := frames[prior]
	alive := make(map[string]int, len(roster))
	for id, p := range roster {
		alive[id] = p.Team
	}
	remove := func(e Event) bool {
		if e.Type != "kill" && e.Type != "death" {
			return true
		}
		if _, ok := alive[e.VictimID]; !ok {
			return false
		}
		delete(alive, e.VictimID)
		return true
	}
	for _, e := range events[:plant] {
		if e.T >= snapshot.Time && e.T <= frame.T && !remove(e) {
			return nil, nil
		}
	}
	seen := map[string]bool{}
	for _, p := range frame.Players {
		if !p.Alive || !p.Connected || !analysisSide(p.Team) {
			continue
		}
		if seen[p.ID] || alive[p.ID] != p.Team {
			return nil, nil
		}
		seen[p.ID] = true
	}
	if len(seen) != len(alive) {
		return nil, nil
	}
	for _, e := range events[:plant] {
		if e.T > frame.T && e.T <= at && !remove(e) {
			return nil, nil
		}
	}
	t, ct := 0, 0
	for _, side := range alive {
		if side == 2 {
			t++
		} else {
			ct++
		}
	}
	return &t, &ct
}

func statisticsPostPlant(round Round, events []Event, frames []*Frame, snapshot EconomySnapshot) *StatisticsPostPlant {
	plant := -1
	defused, exploded := false, false
	end := round.End
	if round.EndedAt > round.Start && round.EndedAt <= end {
		end = round.EndedAt
	}
	for i, e := range events {
		if !analysisFinite(e.T) || e.T < round.Start || e.T > round.End {
			continue
		}
		switch e.Type {
		case "bomb_planted":
			if e.T < round.FreezeEnd || e.T > end {
				continue
			}
			if plant >= 0 {
				return nil
			}
			plant = i
		case "bomb_defused":
			defused = plant >= 0 || defused
		case "bomb_exploded":
			exploded = plant >= 0 || exploded
		}
	}
	if plant < 0 {
		return nil
	}
	event := events[plant]
	site := strings.ToUpper(strings.TrimSpace(event.Site))
	if site != "A" && site != "B" {
		site = "未知包点"
	}
	defused = defused || round.Reason == "#SFUI_Notice_Bomb_Defused"
	exploded = exploded || round.Reason == "#SFUI_Notice_Target_Bombed"
	outcome := "unknown"
	switch {
	case defused && (exploded || round.Winner == 2), exploded && round.Winner == 3:
	case defused:
		outcome = "defused"
	case exploded || round.Winner == 2:
		outcome = "tWin"
	case round.Winner == 3:
		outcome = "ctWin"
	}
	t, ct := plantStrength(events, plant, frames, snapshot)
	return &StatisticsPostPlant{Time: event.T, Site: site, TAlive: t, CTAlive: ct, Outcome: outcome}
}
