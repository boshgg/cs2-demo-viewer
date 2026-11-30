package main

type insightsRequest struct {
	DemoIDs  []string `json:"demoIds"`
	PlayerID string   `json:"playerId,omitempty"`
	Team     string   `json:"team,omitempty"`
}

// Impact metrics are reported only for rounds meeting the existing 5v5
// reconstruction requirements. Raw event counts remain useful with partial POVs.
type insightsPlayer struct {
	ID             string          `json:"id"`
	Name           string          `json:"name"`
	Matches        int             `json:"matches"`
	ObservedRounds int             `json:"observedRounds"`
	RecordedKills  int             `json:"recordedKills"`
	RecordedDeaths int             `json:"recordedDeaths"`
	ScoredGunKills int             `json:"scoredGunKills"`
	GunNetScore    int             `json:"gunNetScore"`
	Verified       *insightsImpact `json:"verifiedImpact"`
}

type insightsImpact struct {
	Rounds        int `json:"rounds"`
	ApproxRounds  int `json:"approxRounds"`
	OpeningDeaths int `json:"openingDeaths"`
	KillPoints    int `json:"killPoints"`
	DeathPoints   int `json:"deathPoints"`
}

type insightsSide struct {
	Observed int `json:"observedRounds"`
	Decided  int `json:"decidedRounds"`
	Won      int `json:"wonRounds"`
}

type insightsTeam struct {
	ID                string          `json:"id"`
	Name              string          `json:"name"`
	Matches           int             `json:"matches"`
	CT                insightsSide    `json:"ct"`
	T                 insightsSide    `json:"t"`
	AfterOpeningKill  insightsOutcome `json:"afterOpeningKill"`
	AfterOpeningDeath insightsOutcome `json:"afterOpeningDeath"`
}

type insightsOutcome struct {
	Rounds int `json:"rounds"`
	Wins   int `json:"wins"`
}

type insightsOpening struct {
	Round         int     `json:"round"`
	Seconds       float64 `json:"demoSeconds"`
	KillerID      string  `json:"killerId"`
	VictimID      string  `json:"victimId"`
	VictimSide    int     `json:"victimSide"`
	VictimOutcome string  `json:"victimRoundOutcome"`
	Approx        bool    `json:"approximate"`
}

type insightsMatch struct {
	DemoID             string            `json:"demoId"`
	Revision           string            `json:"revision,omitempty"`
	Map                string            `json:"map"`
	RoundCount         int               `json:"roundCount"`
	SourceWarningCount int               `json:"sourceWarningCount"`
	Players            []insightsPlayer  `json:"players"`
	Teams              []insightsTeam    `json:"teams"`
	Openings           []insightsOpening `json:"openingExamples"`
}

type insightsReport struct {
	Synthetic         bool             `json:"synthetic"`
	StatisticsVersion string           `json:"statisticsVersion"`
	Matches           []insightsMatch  `json:"matches"`
	Players           []insightsPlayer `json:"players"`
	Teams             []insightsTeam   `json:"teams"`
	Spatial           insightsSpatial  `json:"spatial"`
	Notes             []string         `json:"notes"`
}

func (p *insightsPlayer) add(part insightsPlayer) {
	p.ID, p.Name = part.ID, part.Name
	p.Matches += part.Matches
	p.ObservedRounds += part.ObservedRounds
	p.RecordedKills += part.RecordedKills
	p.RecordedDeaths += part.RecordedDeaths
	p.ScoredGunKills += part.ScoredGunKills
	p.GunNetScore += part.GunNetScore
	if v := part.Verified; v != nil {
		if p.Verified == nil {
			p.Verified = &insightsImpact{}
		}
		p.Verified.Rounds += v.Rounds
		p.Verified.ApproxRounds += v.ApproxRounds
		p.Verified.KillPoints += v.KillPoints
		p.Verified.DeathPoints += v.DeathPoints
		p.Verified.OpeningDeaths += v.OpeningDeaths
	}
}

func (s *insightsSide) add(part insightsSide) {
	s.Observed += part.Observed
	s.Decided += part.Decided
	s.Won += part.Won
}

func summarizeInsightsMatch(d *DemoData, stats *StatisticsDemo, req insightsRequest) insightsMatch {
	match := insightsMatch{
		DemoID: d.ID, Map: d.Map, RoundCount: len(stats.Rounds), SourceWarningCount: len(d.Warnings),
		Players: []insightsPlayer{}, Teams: []insightsTeam{}, Openings: []insightsOpening{},
	}
	selectedPlayers := stats.Players
	winners := make(map[int]int, len(d.Rounds))
	for _, r := range d.Rounds {
		if _, seen := winners[r.Number]; !seen && r.Number > 0 && analysisFinite(r.Start) && analysisFinite(r.End) && r.End >= r.Start {
			winners[r.Number] = r.Winner
		}
	}
	if req.Team != "" {
		selectedPlayers = nil
	}
	teamIndex := make(map[string]int)
	for _, group := range stats.Teams {
		if req.PlayerID != "" || (req.Team != "" && group.TeamKey != req.Team) {
			continue
		}
		if req.Team != "" {
			selectedPlayers = group.Players
		}
		t := insightsTeam{ID: group.TeamKey, Name: group.Label, Matches: 1}
		for _, r := range stats.Rounds {
			var side int
			var counts *insightsSide
			switch group.TeamKey {
			case r.CT.TeamKey:
				side, counts = 3, &t.CT
			case r.T.TeamKey:
				side, counts = 2, &t.T
			default:
				continue
			}
			counts.Observed++
			w := winners[r.Number]
			if analysisSide(w) {
				counts.Decided++
			}
			if w == side {
				counts.Won++
			}
		}
		teamIndex[t.ID] = len(match.Teams)
		match.Teams = append(match.Teams, t)
	}
	index := make(map[string]int)
	for _, p := range selectedPlayers {
		id, _ := analysisPlayerID(d.ID, p.ID)
		if req.PlayerID != "" && id != req.PlayerID {
			continue
		}
		index[p.ID] = len(match.Players)
		match.Players = append(match.Players, insightsPlayer{ID: id, Name: p.Name, Matches: 1, RecordedKills: p.Summary.Kills, RecordedDeaths: p.Summary.Deaths, ScoredGunKills: p.Summary.ScoredKills, GunNetScore: p.Summary.Score})
	}
	playerInScope := func(rawID, team string) *insightsPlayer {
		i, found := index[rawID]
		if !found || (req.Team != "" && req.Team != team) {
			return nil
		}
		return &match.Players[i]
	}
	for _, e := range stats.Impact.Rounds {
		p := playerInScope(e.PlayerID, e.TeamKey)
		if p == nil {
			continue
		}
		p.ObservedRounds++
		if e.Eligible {
			if p.Verified == nil {
				p.Verified = &insightsImpact{}
			}
			p.Verified.Rounds++
			if e.Approx {
				p.Verified.ApproxRounds++
			}
		}
	}
	killerTeam := make(map[int]string)
	for _, k := range stats.Impact.Kills {
		killerTeam[k.Index] = k.TeamKey
		if p := playerInScope(k.PlayerID, k.TeamKey); p != nil && k.Score != nil && p.Verified != nil {
			p.Verified.KillPoints += *k.Score
		}
	}
	for _, e := range stats.Impact.Deaths {
		if e.Penalty == nil {
			continue
		}
		victim := playerInScope(e.PlayerID, e.TeamKey)
		if victim != nil && victim.Verified != nil {
			victim.Verified.DeathPoints += *e.Penalty
			if e.FirstDeath {
				victim.Verified.OpeningDeaths++
			}
		}
		if !e.FirstDeath {
			continue
		}
		if i, found := teamIndex[e.TeamKey]; found {
			counts := &match.Teams[i].AfterOpeningDeath
			counts.Rounds++
			if e.Outcome == "win" {
				counts.Wins++
			}
		}
		if i, found := teamIndex[killerTeam[e.Index]]; found {
			counts := &match.Teams[i].AfterOpeningKill
			counts.Rounds++
			if e.Outcome == "loss" {
				counts.Wins++
			}
		}
		if len(match.Openings) == 4 {
			continue
		}
		if victim == nil && playerInScope(e.KillerID, killerTeam[e.Index]) == nil {
			continue
		}
		killerID, _ := analysisPlayerID(d.ID, e.KillerID)
		victimID, _ := analysisPlayerID(d.ID, e.PlayerID)
		match.Openings = append(match.Openings, insightsOpening{e.Round, e.Time, killerID, victimID, e.Side, e.Outcome, e.Approx})
	}
	return match
}
