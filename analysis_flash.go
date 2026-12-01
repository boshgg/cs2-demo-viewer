package main

import "sort"

type FlashVictim struct {
	ID       string  `json:"id"`
	Side     int     `json:"side"`
	Time     float64 `json:"time"`
	Duration float64 `json:"duration"`
}

type AnalysisFlashEffect struct {
	Assists         int      `json:"assists"`
	Candidates      int      `json:"candidates"`
	Ambiguous       bool     `json:"ambiguous,omitempty"`
	AssistCoverage  bool     `json:"assistCoverage"`
	Contact         *float64 `json:"contact,omitempty"`
	ContactCoverage bool     `json:"contactCoverage"`
}

// Effects use the same five-second review window for all throws. A kill event
// names the assister, not a projectile. Confirm attribution only when the
// victim was observed blinded by a unique projectile from that assister.
func analysisFlashEffects(rounds []Round, utilities []Utility, events []Event, damage []DamageEvent) map[string]*AnalysisFlashEffect {
	windows := analysisWindows(rounds)
	byRound := map[int][]*Utility{}
	effects := map[string]*AnalysisFlashEffect{}
	duplicates := map[string]bool{}
	for i := range utilities {
		u := &utilities[i]
		w, ok := windows[u.Round]
		if u.Type != "flash" || !u.Detonated || !analysisFinite(u.Detonate) || !ok || u.Detonate < w.start || u.Detonate > w.end || u.ID == "" {
			continue
		}
		if effects[u.ID] != nil {
			duplicates[u.ID] = true
		}
		coverageEnd := min(u.Detonate+5, w.end)
		effects[u.ID] = &AnalysisFlashEffect{
			AssistCoverage:  events != nil && (len(events) < maxReplayEvents || events[len(events)-1].T > coverageEnd) && u.OwnerID != "" && analysisSide(u.Team),
			ContactCoverage: damage != nil && (len(damage) < maxDamageEvents || damage[len(damage)-1].T > coverageEnd) && u.OwnerID != "" && analysisSide(u.Team),
		}
		byRound[u.Round] = append(byRound[u.Round], u)
	}
	for n, flashes := range byRound {
		sort.SliceStable(flashes, func(i, j int) bool { return flashes[i].Detonate < flashes[j].Detonate })
		byRound[n] = flashes
	}
	candidates := func(round int, t float64) []*Utility {
		w, ok := windows[round]
		if !ok || !analysisFinite(t) || t < w.start || t > w.end {
			return nil
		}
		series := byRound[round]
		start := sort.Search(len(series), func(i int) bool { return series[i].Detonate >= t-5 })
		end := sort.Search(len(series), func(i int) bool { return series[i].Detonate > t })
		return series[start:end]
	}
	for _, k := range events {
		if k.Type != "kill" || !k.AssistedFlash || k.AssisterID == "" || k.KillerID == k.AssisterID || k.VictimID == k.AssisterID || !analysisSide(k.KillerTeam) || !analysisSide(k.VictimTeam) || k.KillerTeam == k.VictimTeam {
			continue
		}
		var possible, confirmed []*Utility
		for _, u := range candidates(k.Round, k.T) {
			if u.OwnerID != k.AssisterID || u.Team != k.KillerTeam {
				continue
			}
			possible = append(possible, u)
			for _, v := range u.FlashVictims {
				if v.ID == k.VictimID && v.Side == k.VictimTeam && v.Time <= k.T && k.T <= v.Time+v.Duration {
					confirmed = append(confirmed, u)
					break
				}
			}
		}
		if len(possible) == 1 {
			effect := effects[possible[0].ID]
			if len(confirmed) == 1 {
				effect.Assists++
			} else {
				effect.Candidates++
			}
		} else {
			for _, u := range possible {
				effects[u.ID].Ambiguous = true
			}
		}
	}
	for _, d := range damage {
		if !analysisSide(d.AttackerTeam) || !analysisSide(d.VictimTeam) || d.AttackerTeam == d.VictimTeam || d.AttackerID == "" || d.VictimID == "" || d.AttackerID == d.VictimID || d.Damage < 0 || !analysisFirearm(d.Weapon) {
			continue
		}
		for _, u := range candidates(d.Round, d.T) {
			teammate := (d.AttackerTeam == u.Team && d.AttackerID != u.OwnerID) || (d.VictimTeam == u.Team && d.VictimID != u.OwnerID)
			if !teammate || u.OwnerID == "" {
				continue
			}
			delta := rounded(d.T - u.Detonate)
			effect := effects[u.ID]
			if effect.Contact == nil || delta < *effect.Contact {
				effect.Contact = &delta
			}
		}
	}
	for id := range duplicates {
		delete(effects, id)
	}
	return effects
}
