package main

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"time"
)

var errAnalysisUpgradeStale = errors.New("analysis upgrade revision is no longer current")

type analysisTimingReplay struct {
	ReadFlashDamage bool          `json:"-"`
	Damage          []DamageEvent `json:"-"`
	ID              string        `json:"id"`
	Map             string        `json:"map"`
	Rounds          []Round       `json:"rounds"`
	Utilities       []Utility     `json:"utilities"`
	Events          []Event       `json:"events"`
	FramesPresent   bool          `json:"-"`
}

type analysisUpgradeSnapshot struct {
	job                           *job
	id, revision, replay, summary string
	mapName                       string
}

type analysisCacheFingerprint struct {
	Size, Modified int64
	Exists         bool
}

type analysisUpgradeFailure struct {
	Revision        string
	Replay, Summary analysisCacheFingerprint
	At              time.Time
}

func analysisFingerprint(path string) analysisCacheFingerprint {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return analysisCacheFingerprint{}
	}
	return analysisCacheFingerprint{Size: info.Size(), Modified: info.ModTime().UnixNano(), Exists: true}
}

func (a *app) currentAnalysisUpgradeLocked(snapshot analysisUpgradeSnapshot) bool {
	j := snapshot.job
	return a.jobs[snapshot.id] == j && j.Status == "ready" && j.Revision == snapshot.revision && j.result == snapshot.replay && j.analysisResult == snapshot.summary && a.ctx.Err() == nil && (j.ctx == nil || j.ctx.Err() == nil)
}

func (a *app) currentAnalysisUpgrade(snapshot analysisUpgradeSnapshot) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	snapshot.job.mu.Lock()
	defer snapshot.job.mu.Unlock()
	return a.currentAnalysisUpgradeLocked(snapshot)
}

// Decode a bounded gzip JSON document and verify its complete trailer. Runtime
// replay upgrades use streamAnalysisReplay so the frame array is never retained.
func readAnalysisTimingJSON(ctx context.Context, path string, limit int64, out any) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()
	reader := &io.LimitedReader{R: contextReader{ctx, gz}, N: limit + 1}
	decoder := json.NewDecoder(reader)
	if err = decoder.Decode(out); err != nil {
		return err
	}
	var extra any
	if err = decoder.Decode(&extra); err != io.EOF {
		return fmt.Errorf("invalid JSON or gzip trailer: %v", err)
	}
	if reader.N <= 0 {
		return fmt.Errorf("analysis cache exceeds its size limit")
	}
	return ctx.Err()
}

const analysisTimingUnavailableWarning = "道具投掷时机暂无法从完整回放缓存补齐，已归入“时机未知”；原有热力图和道具数量不变。可重新读取，或在原录像可用时重新解析。"

// One-second spatial bins can exceed the former 64 MiB summary limit in long
// recordings. The app-wide upgrade gate still permits only one decode at a time.
const analysisSummaryReadLimit int64 = 256 << 20

type utilityUpgradeFields struct {
	timing, plant, weapon, flash bool
}

// Update only the requested utility fields, preserving existing measurements
// and unknown fields from older or newer producers.
func patchAnalysisUtilities(summary map[string]json.RawMessage, replay *analysisTimingReplay, fields utilityUpgradeFields, weapons *analysisRoundWeapons) error {
	var utilities []map[string]json.RawMessage
	if raw := summary["utilities"]; len(raw) > 0 {
		if err := json.Unmarshal(raw, &utilities); err != nil {
			return err
		}
	}
	rounds := map[int]Round{}
	observed := map[string]Utility{}
	ambiguous := map[string]bool{}
	var phases *analysisPlantPhases
	var flashEffects map[string]*AnalysisFlashEffect
	if replay != nil {
		if fields.flash {
			flashEffects = analysisFlashEffects(replay.Rounds, replay.Utilities, replay.Events, replay.Damage)
		}
		rounds = analysisTimingRounds(replay.Rounds)
		if fields.plant {
			phases = newAnalysisPlantPhases(replay.Rounds, replay.Events, analysisWindows(replay.Rounds))
			// The heatmap upgrade already checked contradictions against frames.
			// Reuse those exclusions even when upgrading a v4.3.1 summary alone.
			if raw := summary["plantPhaseUnknownRounds"]; len(raw) > 0 {
				var unknown []int
				if err := json.Unmarshal(raw, &unknown); err != nil {
					return err
				}
				for _, round := range unknown {
					phases.unknown[round] = true
				}
			}
		}
		for _, utility := range replay.Utilities {
			if _, exists := observed[utility.ID]; exists {
				ambiguous[utility.ID] = true
			}
			observed[utility.ID] = utility
		}
	}
	for _, raw := range utilities {
		if raw == nil {
			continue
		}
		var previous struct {
			ID            string   `json:"id"`
			Type          string   `json:"type"`
			PlayerID      string   `json:"playerId"`
			Round         int      `json:"round"`
			Time          *float64 `json:"time"`
			ThrowObserved bool     `json:"throwObserved"`
		}
		body, err := json.Marshal(raw)
		if err != nil {
			return err
		}
		var elapsed *float64
		source, phase := "unknown", "unknown"
		bestWeapon := ""
		var effect *AnalysisFlashEffect
		if err := json.Unmarshal(body, &previous); err == nil {
			original, found := observed[previous.ID]
			when := original.Detonate
			if original.ThrowObserved {
				when = original.Start
			}
			if found && previous.ID != "" && !ambiguous[previous.ID] && previous.ThrowObserved == original.ThrowObserved && previous.Round == original.Round && previous.Type == original.Type && previous.Time != nil && *previous.Time == when {
				if id, _ := analysisPlayerID(replay.ID, original.OwnerID); id == previous.PlayerID && original.Type == "flash" {
					effect = flashEffects[original.ID]
				}
				if fields.timing && original.ThrowObserved {
					elapsed, source = analysisUtilityTiming(original, rounds)
				}
				if phases != nil && original.ThrowObserved {
					phase = phases.throwPhase(original)
				}
				if weapons != nil && original.OwnerID != "" {
					if id, _ := analysisPlayerID(replay.ID, original.OwnerID); id == previous.PlayerID {
						bestWeapon = weapons.name(original.Round, original.OwnerID)
					}
				}
			}
		}
		if fields.flash {
			if effect != nil {
				raw["flashEffect"], _ = json.Marshal(effect)
			} else {
				delete(raw, "flashEffect")
			}
		}
		if fields.timing {
			raw["roundElapsed"], _ = json.Marshal(elapsed)
			raw["timeSource"], _ = json.Marshal(source)
		}
		if fields.plant {
			raw["plantPhase"], _ = json.Marshal(phase)
		}
		if fields.weapon {
			if bestWeapon != "" {
				raw["roundBestWeapon"], _ = json.Marshal(bestWeapon)
			} else {
				delete(raw, "roundBestWeapon")
			}
		}
	}
	if _, exists := summary["utilities"]; exists {
		summary["utilities"], _ = json.Marshal(utilities)
	}
	if replay != nil {
		if fields.flash {
			summary["flashEffectVersion"] = json.RawMessage("1")
		}
		if fields.timing {
			summary["utilityTimingVersion"], _ = json.Marshal(analysisUtilityTimingVersion)
		}
		if fields.plant {
			summary["utilityPlantPhaseVersion"], _ = json.Marshal(analysisUtilityPlantPhaseVersion)
		}
		if fields.weapon {
			summary["utilityWeaponVersion"], _ = json.Marshal(analysisUtilityWeaponVersion)
		}
	} else {
		var warnings []string
		_ = json.Unmarshal(summary["warnings"], &warnings)
		if fields.timing && !slices.Contains(warnings, analysisTimingUnavailableWarning) {
			warnings = append(warnings, analysisTimingUnavailableWarning)
		}
		const plantWarning = "无法从回放缓存核实道具出手时的下包阶段，已将这些投掷归入阶段未知。"
		if fields.plant && !slices.Contains(warnings, plantWarning) {
			warnings = append(warnings, plantWarning)
		}
		const weaponWarning = "无法从回放缓存核实投掷者当回合持有的枪械。"
		if fields.weapon && !slices.Contains(warnings, weaponWarning) {
			warnings = append(warnings, weaponWarning)
		}
		summary["warnings"], _ = json.Marshal(warnings)
	}
	return nil
}

// A nil response means the existing cache is current or has been atomically
// upgraded. A non-nil response is a safe unknown-timing view after an upgrade
// failure; the original summary file has not been overwritten.
func (a *app) ensureAnalysisUtilityTiming(request context.Context, j *job) ([]byte, error) {
	j.mu.Lock()
	snapshot := analysisUpgradeSnapshot{job: j, id: j.ID, revision: j.Revision, replay: j.result, summary: j.analysisResult, mapName: j.Map}
	j.mu.Unlock()
	ctx, cancel := context.WithCancel(request)
	defer cancel()
	stopApp := context.AfterFunc(a.ctx, cancel)
	defer stopApp()
	if j.ctx != nil {
		stopJob := context.AfterFunc(j.ctx, cancel)
		defer stopJob()
	}
	select {
	case a.analysisUpgradeGate <- struct{}{}:
		defer func() { <-a.analysisUpgradeGate }()
	case <-ctx.Done():
		if !a.currentAnalysisUpgrade(snapshot) {
			return nil, errAnalysisUpgradeStale
		}
		return nil, ctx.Err()
	}
	if !a.currentAnalysisUpgrade(snapshot) {
		return nil, errAnalysisUpgradeStale
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	before := analysisFingerprint(snapshot.summary)
	var summary map[string]json.RawMessage
	if err := readAnalysisTimingJSON(ctx, snapshot.summary, analysisSummaryReadLimit, &summary); err != nil {
		if !a.currentAnalysisUpgrade(snapshot) {
			return nil, errAnalysisUpgradeStale
		}
		return nil, err
	}
	if summary == nil {
		return nil, fmt.Errorf("invalid analysis summary")
	}
	if !a.currentAnalysisUpgrade(snapshot) {
		return nil, errAnalysisUpgradeStale
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var version, movementVersion, eventVersion, plantVersion, utilityPlantVersion, plantTimeVersion int
	_ = json.Unmarshal(summary["plantTimeVersion"], &plantTimeVersion)
	needPlantTime := plantTimeVersion < analysisPlantTimeVersion
	_ = json.Unmarshal(summary["utilityPlantPhaseVersion"], &utilityPlantVersion)
	needUtilityPlant := utilityPlantVersion < analysisUtilityPlantPhaseVersion
	_ = json.Unmarshal(summary["plantPhaseVersion"], &plantVersion)
	needPlant := plantVersion < analysisPlantPhaseVersion
	var roundVersion int
	_ = json.Unmarshal(summary["roundEvidenceVersion"], &roundVersion)
	needRounds := roundVersion < analysisRoundEvidenceVersion || needPlant
	_ = json.Unmarshal(summary["utilityTimingVersion"], &version)
	_ = json.Unmarshal(summary["movementTimingVersion"], &movementVersion)
	_ = json.Unmarshal(summary["eventTimingVersion"], &eventVersion)
	needUtility, needMovement := version < analysisUtilityTimingVersion, movementVersion < analysisMovementTimingVersion
	needEvents := eventVersion < analysisEventTimingVersion
	var weaponVersion int
	_ = json.Unmarshal(summary["utilityWeaponVersion"], &weaponVersion)
	var flashVersion int
	_ = json.Unmarshal(summary["flashEffectVersion"], &flashVersion)
	fields := utilityUpgradeFields{flash: flashVersion < 1, timing: needUtility, plant: needUtilityPlant, weapon: weaponVersion < analysisUtilityWeaponVersion}
	patchUtilities := fields != (utilityUpgradeFields{})
	if !patchUtilities && !needMovement && !needEvents && !needPlant && !needPlantTime && !needRounds {
		return nil, nil
	}
	var id string
	_ = json.Unmarshal(summary["id"], &id)
	replayFingerprint := analysisFingerprint(snapshot.replay)
	previous, failed := a.analysisUpgradeFailures[snapshot.id]
	skipRetry := failed && previous.Revision == snapshot.revision && previous.Replay == replayFingerprint && previous.Summary == before && time.Since(previous.At) < time.Minute
	replay := analysisTimingReplay{ReadFlashDamage: fields.flash}
	var weapons *analysisRoundWeapons
	var upgradeErr error
	if id != snapshot.id {
		upgradeErr = fmt.Errorf("analysis identity mismatch")
	} else if skipRetry {
		upgradeErr = fmt.Errorf("unchanged cache upgrade previously failed")
	} else {
		if fields.weapon {
			weapons, upgradeErr = readAnalysisWeaponReplay(ctx, snapshot.replay, &replay)
		} else {
			upgradeErr = streamAnalysisReplay(ctx, snapshot.replay, &replay, nil)
		}
		if upgradeErr == nil && (replay.ID != snapshot.id || snapshot.mapName != "" && !strings.EqualFold(replay.Map, snapshot.mapName)) {
			upgradeErr = fmt.Errorf("replay identity mismatch")
		}
	}
	if !a.currentAnalysisUpgrade(snapshot) {
		return nil, errAnalysisUpgradeStale
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if upgradeErr == nil {
		if needMovement {
			var movements map[analysisSeriesKey]*analysisMovementAccumulator
			movements, upgradeErr = upgradeAnalysisMovement(ctx, snapshot.replay, &replay)
			if upgradeErr == nil {
				upgradeErr = patchAnalysisMovementTiming(summary, movements)
			}
		}
		if upgradeErr == nil && needEvents {
			var events map[analysisSeriesKey]*analysisEventAccumulator
			events, upgradeErr = upgradeAnalysisEvents(ctx, snapshot.replay, &replay)
			if upgradeErr == nil {
				upgradeErr = patchAnalysisEventTiming(summary, events)
			}
		}
		if upgradeErr == nil && (needPlant || needPlantTime || needRounds) {
			upgradeErr = upgradeAnalysisPlantPhases(ctx, snapshot.replay, &replay, summary, needPlant, needPlantTime, needRounds)
		}
		if upgradeErr == nil && patchUtilities {
			upgradeErr = patchAnalysisUtilities(summary, &replay, fields, weapons)
		}

		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if upgradeErr == nil && analysisFingerprint(snapshot.replay) != replayFingerprint {
			upgradeErr = fmt.Errorf("replay changed during timing upgrade")
		}
		if upgradeErr == nil {
			upgradeErr = a.commitAnalysisTiming(ctx, snapshot, before, summary)
		}
		if upgradeErr == nil {
			delete(a.analysisUpgradeFailures, snapshot.id)
			return nil, nil
		}
		if errors.Is(upgradeErr, errAnalysisUpgradeStale) {
			return nil, upgradeErr
		}
		// A failed atomic write must not pretend the on-disk upgrade completed.
		if needUtility {
			delete(summary, "utilityTimingVersion")
		}
		if needUtilityPlant {
			delete(summary, "utilityPlantPhaseVersion")
		}
		if fields.weapon {
			delete(summary, "utilityWeaponVersion")
		}
		if needMovement {
			delete(summary, "movementTimingVersion")
		}
		if needEvents {
			delete(summary, "eventTimingVersion")
		}
	}
	if !skipRetry {
		a.analysisUpgradeFailures[snapshot.id] = analysisUpgradeFailure{Revision: snapshot.revision, Replay: replayFingerprint, Summary: before, At: time.Now()}
	}
	if !a.currentAnalysisUpgrade(snapshot) {
		return nil, errAnalysisUpgradeStale
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if patchUtilities {
		if err := patchAnalysisUtilities(summary, nil, fields, nil); err != nil {
			return nil, err
		}
	}
	if needMovement {
		if err := patchAnalysisMovementTiming(summary, nil); err != nil {
			return nil, err
		}
	}
	if needEvents {
		if err := patchAnalysisEventTiming(summary, nil); err != nil {
			return nil, err
		}
	}
	if needPlant {
		delete(summary, "plantPhaseVersion")
		var warnings []string
		_ = json.Unmarshal(summary["warnings"], &warnings)
		warnings = append(warnings, "无法从回放缓存核实下包阶段，按下包前后筛选时将跳过这场比赛。")
		summary["warnings"], _ = json.Marshal(warnings)
	}
	if needRounds {
		delete(summary, "roundEvidenceVersion")
		var warnings []string
		_ = json.Unmarshal(summary["warnings"], &warnings)
		warnings = append(warnings, "当前回放缓存无法核实各项热力统计的来源回合数。")
		summary["warnings"], _ = json.Marshal(warnings)
	}
	if needPlantTime {
		delete(summary, "plantTimeVersion")
		var warnings []string
		_ = json.Unmarshal(summary["warnings"], &warnings)
		warnings = append(warnings, "回放缓存缺少可核实的下包相对时间，按距下包秒数筛选时将跳过这场比赛。")
		summary["warnings"], _ = json.Marshal(warnings)
	}
	return json.Marshal(summary)
}

func (a *app) commitAnalysisTiming(ctx context.Context, snapshot analysisUpgradeSnapshot, before analysisCacheFingerprint, summary map[string]json.RawMessage) error {
	f, err := os.CreateTemp(a.root, ".analysis-timing-*.tmp")
	if err != nil {
		return err
	}
	temporary := f.Name()
	defer os.Remove(temporary)
	gz, _ := gzip.NewWriterLevel(f, gzip.BestSpeed)
	err = json.NewEncoder(gz).Encode(summary)
	if closeErr := gz.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	snapshot.job.mu.Lock()
	defer snapshot.job.mu.Unlock()
	if !a.currentAnalysisUpgradeLocked(snapshot) || ctx.Err() != nil || before != analysisFingerprint(snapshot.summary) {
		return errAnalysisUpgradeStale
	}
	return os.Rename(temporary, snapshot.summary)
}
