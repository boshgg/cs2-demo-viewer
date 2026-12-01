package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestFlashEffectAttributionAndContact(t *testing.T) {
	r := []Round{{Number: 1, Start: 0, FreezeEnd: 1, End: 60, EndedAt: 50}}
	a := Utility{ID: "a", Round: 1, Type: "flash", Detonate: 10, Detonated: true, OwnerID: "support", Team: 2, FlashVictims: []FlashVictim{{ID: "v", Side: 3, Time: 10, Duration: 3}}}
	k := Event{Type: "kill", Round: 1, T: 12, AssistedFlash: true, AssisterID: "support", KillerID: "entry", KillerTeam: 2, VictimID: "v", VictimTeam: 3}
	hit := DamageEvent{Round: 1, T: 11.25, AttackerID: "v", AttackerTeam: 3, VictimID: "entry", VictimTeam: 2, Weapon: "AK-47", Damage: 9}
	self := hit
	self.T = 10.25
	self.VictimID = "support"
	want := analysisFlashEffects(r, []Utility{a}, []Event{k}, []DamageEvent{hit, self})["a"]
	if want.Assists != 1 || want.Candidates != 0 || want.Contact == nil || *want.Contact != 1.25 || !want.AssistCoverage || !want.ContactCoverage {
		t.Fatalf("wrong effect: %+v", want)
	}
	b := a
	b.ID = "b"
	b.Detonate = 11
	b.FlashVictims = nil
	group := analysisFlashEffects(r, []Utility{a, b}, []Event{k}, nil)
	if !group["a"].Ambiguous || !group["b"].Ambiguous || group["a"].Assists != 0 || group["b"].ContactCoverage {
		t.Fatal("multi-flash attribution or missing data")
	}
	a.FlashVictims = nil
	old := analysisFlashEffects(r, []Utility{a}, []Event{k}, nil)["a"]
	if old.Candidates != 1 || old.Assists != 0 {
		t.Fatal("unverified cache was counted as proven")
	}
	k.T = 16
	hit.T = 16
	outside := analysisFlashEffects(r, []Utility{a}, []Event{k}, []DamageEvent{hit})["a"]
	if outside.Assists != 0 || outside.Candidates != 0 || outside.Contact != nil {
		t.Fatal("out of window")
	}
}

func TestFlashEvidenceRecording(t *testing.T) {
	path := os.Getenv("CS2_FLASH_EFFECT_DEMO")
	if path == "" {
		t.Skip("set CS2_FLASH_EFFECT_DEMO to check a recorded match")
	}
	d, err := parseDemo(context.Background(), path, "fixture", filepath.Base(path), func(float64) {})
	if err != nil {
		t.Fatal(err)
	}
	effects := analysisFlashEffects(d.Rounds, d.Utilities, d.Events, d.Damage)
	victims, assists, candidates, overlaps, contacts := 0, 0, 0, 0, 0
	for _, u := range d.Utilities {
		if u.Type == "flash" {
			victims += len(u.FlashVictims)
		}
	}
	for _, e := range effects {
		assists += e.Assists
		candidates += e.Candidates
		if e.Ambiguous {
			overlaps++
		}
		if e.Contact != nil {
			contacts++
		}
	}
	t.Logf("%d flashes, %d recorded blind events, %d confirmed assists, %d candidates, %d ambiguous flashes, %d teammate contacts", len(effects), victims, assists, candidates, overlaps, contacts)
	if len(effects) == 0 || victims == 0 || contacts == 0 {
		t.Fatal("expected flash and contact observations")
	}
}

func TestUpgradeOlderFlashSummaryPreservesThrows(t *testing.T) {
	r := Round{Number: 1, Start: 0, FreezeEnd: 1, End: 60, EndedAt: 50}
	d := &analysisTimingReplay{ID: "abc", Rounds: []Round{r}, Utilities: []Utility{{ID: "u", Type: "flash", OwnerID: "76561198001234567", Team: 2, Round: 1, Detonate: 11, Detonated: true}}, Events: []Event{}, Damage: []DamageEvent{{T: 12, Round: 1, AttackerID: "team", AttackerTeam: 2, VictimID: "enemy", VictimTeam: 3, Weapon: "AK-47", Damage: 33}}}
	raw := map[string]json.RawMessage{"utilities": json.RawMessage(`[{"id":"u","type":"flash","round":1,"playerId":"76561198001234567","time":11,"throwObserved":false,"custom":"untouched"}]`)}
	if err := patchAnalysisUtilities(raw, d, utilityUpgradeFields{flash: true}, nil); err != nil {
		t.Fatal(err)
	}
	var got []struct {
		Effect *AnalysisFlashEffect `json:"flashEffect"`
		Custom string               `json:"custom"`
	}
	if err := json.Unmarshal(raw["utilities"], &got); err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Effect == nil || got[0].Effect.Contact == nil || *got[0].Effect.Contact != 1 || got[0].Custom != "untouched" {
		t.Fatalf("data loss or missing flash: %s", raw["utilities"])
	}
}
