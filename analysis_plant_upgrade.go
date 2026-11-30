package main

import (
	"context"
	"encoding/json"
	"fmt"
)

// The first frame pass resolves team identity and verifies plant coverage.
// The second retains only adjacent frames and streams each type of event.
func upgradeAnalysisPlantPhases(ctx context.Context, path string, replay *analysisTimingReplay, summary map[string]json.RawMessage, needPhase, needTime, needRounds bool) error {
	if !replay.FramesPresent {
		return fmt.Errorf("replay has no frame array")
	}
	windows := analysisWindows(replay.Rounds)
	p := newAnalysisPlantPhases(replay.Rounds, replay.Events, windows)
	if !needPhase {
		if !needRounds {
			p.series = nil
		}
		// Keep coverage restrictions from the phase summary being extended.
		var unknown []int
		if raw := summary["plantPhaseUnknownRounds"]; len(raw) > 0 {
			if err := json.Unmarshal(raw, &unknown); err != nil {
				return err
			}
		}
		for _, round := range unknown {
			p.unknown[round] = true
		}
	}
	if !needTime && !needRounds {
		p.timeline = nil
	}
	rosters := map[int]map[int]*analysisRoster{}
	normalise := func(raw, name string) string {
		if raw == "" {
			return ""
		}
		id, _ := analysisPlayerID(replay.ID, raw)
		return id
	}
	err := streamAnalysisReplay(ctx, path, nil, func(f Frame) { p.observeFrame(f, windows); analysisAddRoster(rosters, windows, f, normalise) })
	if err != nil {
		return err
	}
	teams, _ := analysisIdentifyTeams(replay.ID, windows, rosters)
	keyFor := func(raw, name string, round, side int) analysisSeriesKey {
		team := "demo:" + replay.ID + ":team:unknown"
		if g := teams[round][side]; g != nil {
			team = g.team.ID
		}
		return analysisSeriesKey{normalise(raw, name), team, side}
	}
	anchors := analysisMovementAnchors(replay.Rounds)
	deaths := analysisDeathTimes(replay.Events, windows)
	fullSeries := map[analysisSeriesKey]*analysisSeriesValue{}
	fullFor := func(k analysisSeriesKey) *analysisSeriesValue {
		if fullSeries[k] == nil {
			fullSeries[k] = &analysisSeriesValue{cells: map[analysisGridKey]*analysisCellValue{}}
		}
		return fullSeries[k]
	}
	observer := analysisEventObserver{windows: windows, seen: map[analysisEngagementKey]bool{}, key: keyFor, add: func(k analysisSeriesKey, pos Position, metric, round int, when float64) {
		p.event(k, round, pos, metric, when, anchors[round])
		if needRounds {
			s := fullFor(k)
			s.addCell(pos, metric, 1, round)
			s.events.add(pos, metric, when, anchors[round], round)
		}
	}}
	var previous Frame
	havePrevious := false
	err = streamAnalysisReplayWithVisitor(ctx, path, nil, analysisReplayVisitor{damage: observer.damage, death: observer.death, shot: observer.shot, frame: func(next Frame) {
		if havePrevious {
			round := previous.Round
			analysisObserveMovement(previous, next, windows, deaths, func(player PlayerFrame, pos Position, start, end float64) {
				key := keyFor(player.ID, "", round, player.Team)
				p.movement(key, round, pos, start, end, anchors[round])
				if needRounds {
					s := fullFor(key)
					s.addCell(pos, 3, end-start, round)
					s.movement.add(pos, start, end, anchors[round], round)
				}
			})
		}
		previous = next
		havePrevious = true
	}})
	if err != nil {
		return err
	}
	var series []map[string]json.RawMessage
	if raw := summary["series"]; len(raw) > 0 {
		if err := json.Unmarshal(raw, &series); err != nil {
			return err
		}
	}
	dictionary := newAnalysisRoundDictionary()
	for _, raw := range series {
		if raw == nil {
			continue
		}
		var key analysisSeriesKey
		_ = json.Unmarshal(raw["playerId"], &key.player)
		_ = json.Unmarshal(raw["teamId"], &key.team)
		_ = json.Unmarshal(raw["side"], &key.side)
		if needPhase {
			if blocks := p.heatmaps(key); len(blocks) > 0 {
				rows, err := json.Marshal(blocks)
				if err != nil {
					return err
				}
				raw["plantPhases"] = rows
			} else {
				delete(raw, "plantPhases")
			}
		}
		if needTime {
			if bins := p.timeline[key].rows(); len(bins) > 0 {
				rows, err := json.Marshal(bins)
				if err != nil {
					return err
				}
				raw["plantTimeline"] = rows
			} else {
				delete(raw, "plantTimeline")
			}
		}
		if needRounds {
			if err := dictionary.patch(raw, fullSeries[key], p, key); err != nil {
				return err
			}
		}
	}
	if needRounds {
		summary["roundSets"], _ = json.Marshal(dictionary.sets)
		summary["roundEvidenceVersion"], _ = json.Marshal(analysisRoundEvidenceVersion)
	}
	if _, found := summary["series"]; found {
		rows, err := json.Marshal(series)
		if err != nil {
			return err
		}
		summary["series"] = rows
	}
	if needPhase {
		if unknown := p.unknownRounds(); len(unknown) > 0 {
			summary["plantPhaseUnknownRounds"], _ = json.Marshal(unknown)
		}
		summary["plantPhaseVersion"], _ = json.Marshal(analysisPlantPhaseVersion)
	}
	if needTime {
		summary["plantTimeVersion"], _ = json.Marshal(analysisPlantTimeVersion)
	}
	return nil
}
