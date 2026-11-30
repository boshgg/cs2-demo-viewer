package main

import (
	"maps"
	"math"
	"slices"
)

// A confirmed no-plant round has a boundary at +Inf. Unknown rounds never
// contribute to either phase, while the original all-phase view stays usable.
type analysisPlantPhases struct {
	windows  map[int]analysisRoundWindow
	boundary map[int]float64
	unknown  map[int]bool
	series   map[analysisSeriesKey]map[string]*analysisSeriesValue
	timeline map[analysisSeriesKey]analysisPlantTimeBins
}

func newAnalysisPlantPhases(rounds []Round, events []Event, windows map[int]analysisRoundWindow) *analysisPlantPhases {
	p := &analysisPlantPhases{windows: windows, boundary: map[int]float64{}, unknown: map[int]bool{}, series: map[analysisSeriesKey]map[string]*analysisSeriesValue{}, timeline: map[analysisSeriesKey]analysisPlantTimeBins{}}
	unique := analysisTimingRounds(rounds)
	for number := range windows {
		p.boundary[number] = math.Inf(1)
		if _, ok := unique[number]; !ok || events == nil {
			p.unknown[number] = true
		}
	}
	resultImpliesPlant := map[int]bool{}
	for _, r := range rounds {
		if r.Reason == "#SFUI_Notice_Target_Bombed" || r.Reason == "#SFUI_Notice_Bomb_Defused" {
			resultImpliesPlant[r.Number] = true
		}
	}
	var lastEvent float64
	for _, e := range events {
		if analysisFinite(e.T) && e.T > lastEvent {
			lastEvent = e.T
		}
		r, ok := unique[e.Round]
		if !ok {
			continue
		}
		switch e.Type {
		case "bomb_planted":
			at := p.boundary[e.Round]
			// Bomb events belong to the recorded round, including the interval
			// between winner declaration and the next round. Heatmap samples
			// still use the shorter playable window.
			if !analysisFinite(e.T) || e.T < r.Start || e.T > r.End || (!math.IsInf(at, 1) && at != e.T) {
				p.unknown[e.Round] = true
			} else {
				p.boundary[e.Round] = e.T
			}
		case "bomb_defused", "bomb_exploded":
			resultImpliesPlant[e.Round] = true
		}
	}
	for round, at := range p.boundary {
		if math.IsInf(at, 1) && (resultImpliesPlant[round] || (len(events) >= maxReplayEvents && windows[round].end >= lastEvent)) {
			p.unknown[round] = true
		}
	}
	return p
}

func (p *analysisPlantPhases) observeFrame(f Frame, windows map[int]analysisRoundWindow) {
	w, ok := windows[f.Round]
	if !ok || !analysisFinite(f.T) || f.T < w.start || f.T > w.end || f.Bomb == nil || f.T >= p.boundary[f.Round] {
		return
	}
	switch f.Bomb.State {
	case "planted", "exploded", "defused":
		p.unknown[f.Round] = true
	}
}

func (p *analysisPlantPhases) unknownRounds() []int {
	return slices.Sorted(maps.Keys(p.unknown))
}
func (p *analysisPlantPhases) part(key analysisSeriesKey, phase string, round int) *analysisSeriesValue {
	groups := p.series[key]
	if groups == nil {
		groups = map[string]*analysisSeriesValue{}
		p.series[key] = groups
	}
	s := groups[phase]
	if s == nil {
		s = &analysisSeriesValue{cells: map[analysisGridKey]*analysisCellValue{}, rounds: map[int]bool{}}
		groups[phase] = s
	}
	s.rounds[round] = true
	return s
}

func (p *analysisPlantPhases) movement(key analysisSeriesKey, round int, pos Position, start, end float64, anchor *float64) {
	if p.unknown[round] {
		return
	}
	split := p.boundary[round]
	if p.timeline != nil && analysisFinite(split) {
		p.bins(key).movement(pos, start, end, split, anchor, round)
	}
	if p.series == nil {
		return
	}
	add := func(phase string, start, end float64) {
		if end <= start {
			return
		}
		s := p.part(key, phase, round)
		s.addCell(pos, 3, end-start, round)
		s.movement.add(pos, start, end, anchor, round)
	}
	add("pre", start, math.Min(end, split))
	add("post", math.Max(start, split), end)
}
func (p *analysisPlantPhases) phaseAt(round int, when float64) string {
	boundary, ok := p.boundary[round]
	if !ok || p.unknown[round] || !analysisFinite(when) {
		return "unknown"
	}
	if when >= boundary {
		return "post"
	}
	return "pre"
}

func (p *analysisPlantPhases) throwPhase(u Utility) string {
	w, ok := p.windows[u.Round]
	if !ok || !u.ThrowObserved || !u.Detonated || !analysisFinite(u.Detonate) || u.Start > u.Detonate || u.Start < w.start || u.Start > w.end {
		return "unknown"
	}
	return p.phaseAt(u.Round, u.Start)
}

func (p *analysisPlantPhases) event(key analysisSeriesKey, round int, pos Position, metric int, when float64, anchor *float64) {
	phase := p.phaseAt(round, when)
	if phase == "unknown" {
		return
	}
	if plant := p.boundary[round]; p.timeline != nil && analysisFinite(plant) {
		plantSecond, _ := analysisPlantTimeBin(when, plant)
		roundSecond, _ := analysisRoundTimeBin(when, anchor)
		p.bins(key).add(pos, analysisGrid(pos), plantSecond, roundSecond, metric, 1, round)
	}
	if p.series == nil {
		return
	}
	s := p.part(key, phase, round)
	s.addCell(pos, metric, 1, round)
	s.events.add(pos, metric, when, anchor, round)
}
func (p *analysisPlantPhases) bins(key analysisSeriesKey) analysisPlantTimeBins {
	bins := p.timeline[key]
	if bins == nil {
		bins = analysisPlantTimeBins{}
		p.timeline[key] = bins
	}
	return bins
}
func (p *analysisPlantPhases) heatmaps(key analysisSeriesKey) map[string]AnalysisHeatmap {
	if len(p.series[key]) == 0 {
		return nil
	}
	out := map[string]AnalysisHeatmap{}
	for phase, s := range p.series[key] {
		out[phase] = s.heatmap()
	}
	return out
}
