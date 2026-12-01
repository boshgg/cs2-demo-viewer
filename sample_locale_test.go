package main

import (
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"unicode"
)

func TestLocalizedSampleKeepsReplayAndTeamIdentities(t *testing.T) {
	_, handler := testViewer(t)
	body := localRequest(handler, http.MethodGet, "/api/sample?lang=en").Body
	if strings.ContainsFunc(body.String(), func(r rune) bool { return unicode.Is(unicode.Han, r) }) {
		t.Fatal("English sample contains untranslated replay data")
	}
	var replay DemoData
	if err := json.Unmarshal(body.Bytes(), &replay); err != nil {
		t.Fatal(err)
	}
	if !replay.Synthetic || replay.Players[0].Name != "Sample T 1" || replay.Frames[0].CTName != "Sample CT" {
		t.Fatal("English sample is missing its localized players and team names")
	}
	var english AnalysisDemo
	res := localRequest(handler, http.MethodGet, "/api/sample/analysis?lang=en")
	if err := json.Unmarshal(res.Body.Bytes(), &english); err != nil {
		t.Fatal(err)
	}
	chinese := BuildAnalysis(sampleDemo())
	if len(english.Teams) != 2 || len(chinese.Teams) != len(english.Teams) || english.Name != replay.Name {
		t.Fatal("English analysis does not describe the localized sample")
	}
	for i, team := range english.Teams {
		if !strings.HasPrefix(team.Name, "Sample ") || chinese.Teams[i].ID != team.ID || !reflect.DeepEqual(team.PlayerIDs, chinese.Teams[i].PlayerIDs) {
			t.Errorf("team or player identities changed across languages: %v, %v", team, chinese.Teams[i])
		}
	}
}
