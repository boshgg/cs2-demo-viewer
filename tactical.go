package main

import (
	"context"
	"errors"
	"math"
	"slices"
)

type tacticalZone struct {
	MinX      float64  `json:"minX"`
	MaxX      float64  `json:"maxX"`
	MinY      float64  `json:"minY"`
	MaxY      float64  `json:"maxY"`
	Floor     string   `json:"floor"`
	LowerMaxZ *float64 `json:"lowerMaxZ,omitempty"`
}

type tacticalQuery struct {
	Map          string       `json:"map"`
	Zone         tacticalZone `json:"zone"`
	TeamIDs      []string     `json:"teamIds"` // nil = any team on the selected side
	Side         int          `json:"side"`
	Seconds      int          `json:"seconds"`
	MinPlayers   int          `json:"minPlayers"`
	WithClips    bool         `json:"withClips,omitempty"`
	FirstContact bool         `json:"firstContact"`
}

func (q tacticalQuery) validate() error {
	z := q.Zone
	if q.Map == "" || !analysisSide(q.Side) || q.Seconds < 1 || q.Seconds > 180 || q.MinPlayers < 1 || q.MinPlayers > 5 ||
		!analysisFinite(z.MinX) || !analysisFinite(z.MaxX) || !analysisFinite(z.MinY) || !analysisFinite(z.MaxY) ||
		z.MinX >= z.MaxX || z.MinY >= z.MaxY || (z.Floor != "all" && z.Floor != "lower" && z.Floor != "upper") ||
		(z.Floor != "all" && (z.LowerMaxZ == nil || !analysisFinite(*z.LowerMaxZ))) {
		return errors.New("请检查地图、区域边界、阵营、人数和开局时间")
	}
	return nil
}

func (z tacticalZone) contains(p *Position) bool {
	return analysisPosition(p) && p.X >= z.MinX && p.X <= z.MaxX && p.Y >= z.MinY && p.Y <= z.MaxY &&
		(z.Floor == "all" || (p.Z < *z.LowerMaxZ) == (z.Floor == "lower"))
}

type tacticalFrame struct {
	Time      float64        `json:"time"`
	Players   [][6]int       `json:"players"`             // name index, X, Y, Z, side, HP
	Movement  map[int]string `json:"movement,omitempty"`  // keyed by the player name index
	Crouching []int          `json:"crouching,omitempty"` // name indices, including players holding still
}

type tacticalHit struct {
	Round     int             `json:"round"`
	Winner    int             `json:"winner"`
	Team      string          `json:"team"`
	Entrants  int             `json:"entrants"`
	FreezeEnd float64         `json:"freezeEnd"`
	Entry     float64         `json:"entry"`
	Contact   *float64        `json:"contact,omitempty"`
	Anchor    float64         `json:"anchor"`
	Start     float64         `json:"start"`
	End       float64         `json:"end"`
	Frames    []tacticalFrame `json:"frames,omitempty"`
}

type tacticalResult struct {
	ID       string        `json:"id"`
	Name     string        `json:"name"`
	Eligible int           `json:"eligible"`
	Unknown  int           `json:"unknown"`
	Names    []string      `json:"names"`
	Hits     []tacticalHit `json:"hits"`
}

func firstTacticalContacts(d *DemoData, windows map[int]analysisRoundWindow) map[int][]DamageEvent {
	first := map[int][]DamageEvent{}
	for _, e := range d.Damage {
		w, ok := windows[e.Round]
		if !ok || !analysisFinite(e.T) || e.T < w.start || e.T > w.end || !analysisGunfight(e) {
			continue
		}
		rows := first[e.Round]
		if len(rows) == 0 || e.T < rows[0].T {
			rows = nil
		}
		if len(rows) == 0 || e.T == rows[0].T {
			first[e.Round] = append(rows, e)
		}
	}
	return first
}

// Track every distinct living player seen in the zone during the opening window.
func tacticalEntrants(frames []*Frame, q tacticalQuery, start, end float64) (count int, entry float64, observed bool) {
	ids := map[string]bool{}
	for i := range frames {
		f := frames[i]
		if f.T < start || f.T > end {
			continue
		}
		for _, p := range f.Players {
			if p.Team != q.Side || p.ID == "" || !p.Alive || !p.Connected {
				continue
			}
			pos := Position{p.X, p.Y, p.Z}
			if !analysisPosition(&pos) {
				continue
			}
			observed = true
			if ids[p.ID] || !q.Zone.contains(&pos) {
				continue
			}
			ids[p.ID] = true
			if len(ids) == q.MinPlayers {
				entry = f.T
			}
		}
	}
	return len(ids), entry, observed
}

func tacticalFirstInZone(events []DamageEvent, q tacticalQuery) (match, missing bool) {
	for _, e := range events {
		pos := e.AttackerPos
		if q.Side == e.VictimTeam {
			pos = e.VictimPos
		}
		if q.Zone.contains(pos) {
			return true, false
		}
		missing = missing || !analysisPosition(pos)
	}
	return false, missing
}

func tacticalClip(frames []*Frame, start, end float64, index map[string]int) []tacticalFrame {
	var clip []tacticalFrame
	for i := range frames {
		f := frames[i]
		if f.T < start || f.T > end || (len(clip) > 0 && f.T < clip[len(clip)-1].Time+.24) {
			continue
		}
		row := tacticalFrame{Time: f.T}
		for _, p := range f.Players {
			id, ok := index[p.ID]
			if !ok || !p.Connected || !p.Alive || !analysisSide(p.Team) || !analysisPosition(&Position{p.X, p.Y, p.Z}) {
				continue
			}
			row.Players = append(row.Players, [6]int{id, int(math.Round(p.X)), int(math.Round(p.Y)), int(math.Round(p.Z)), p.Team, p.HP})
			if p.Crouching {
				row.Crouching = append(row.Crouching, id)
			}
			if p.Movement != "" {
				if row.Movement == nil {
					row.Movement = make(map[int]string)
				}
				row.Movement[id] = p.Movement
			}
		}
		clip = append(clip, row)
	}
	return clip
}

func searchTacticalRounds(ctx context.Context, d *DemoData, q tacticalQuery) (*tacticalResult, error) {
	if err := q.validate(); err != nil {
		return nil, err
	}
	if q.Map != d.Map {
		return nil, errors.New("录像地图与所选报点不一致")
	}
	out := &tacticalResult{ID: d.ID, Name: d.Name, Hits: []tacticalHit{}}
	names := map[string]int{}
	addName := func(id, name string) {
		if id == "" {
			return
		}
		if _, ok := names[id]; ok {
			return
		}
		if name == "" {
			name = id
		}
		names[id] = len(out.Names)
		out.Names = append(out.Names, name)
	}
	for _, p := range d.Players {
		addName(p.ID, p.Name)
	}
	windows := analysisWindows(d.Rounds)
	anchors := analysisMovementAnchors(d.Rounds)
	frames := map[int][]*Frame{}
	rosters := map[int]map[int]*analysisRoster{}
	playerIDs := map[string]string{}
	normalize := func(raw, _ string) string {
		if id, ok := playerIDs[raw]; ok {
			return id
		}
		if raw == "" {
			return ""
		}
		id, _ := analysisPlayerID(d.ID, raw)
		playerIDs[raw] = id
		addName(raw, raw)
		return id
	}
	for i := range d.Frames {
		if i%512 == 0 && ctx.Err() != nil {
			return nil, ctx.Err()
		}
		f := &d.Frames[i]
		if _, ok := windows[f.Round]; !ok || !analysisFinite(f.T) {
			continue
		}
		analysisAddRoster(rosters, windows, *f, normalize)
		frames[f.Round] = append(frames[f.Round], f)
	}
	teams, _ := analysisIdentifyTeams(d.ID, windows, rosters)
	first := firstTacticalContacts(d, windows)
	seen := map[int]bool{}
	for _, r := range d.Rounds {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		w, ok := windows[r.Number]
		if !ok || seen[r.Number] {
			continue
		}
		seen[r.Number] = true
		group := teams[r.Number][q.Side]
		team := ""
		if group != nil {
			team = group.team.ID
		}
		if q.TeamIDs != nil && !slices.Contains(q.TeamIDs, team) {
			continue
		}
		out.Eligible++
		anchor := anchors[r.Number]
		if anchor == nil || (q.FirstContact && d.Damage == nil) {
			out.Unknown++
			continue
		}
		end := min(w.end, *anchor+float64(q.Seconds))
		rows := frames[r.Number]
		count, entry, observed := tacticalEntrants(rows, q, *anchor, end)
		if !observed {
			out.Unknown++
			continue
		}
		if count < q.MinPlayers {
			continue
		}
		events := first[r.Number]
		var contact *float64
		if len(events) > 0 {
			contact = &events[0].T
		}
		if q.FirstContact {
			if contact == nil || *contact > end {
				continue
			}
			in, missing := tacticalFirstInZone(events, q)
			if !in {
				if missing {
					out.Unknown++
				}
				continue
			}
		}
		t := entry
		if contact != nil {
			t = *contact
		}
		hit := tacticalHit{Round: r.Number, Winner: r.Winner, Team: team, Entrants: count, FreezeEnd: *anchor, Entry: entry, Contact: contact, Anchor: t, Start: max(w.start, t-5), End: min(w.end, t+10)}
		if q.WithClips {
			hit.Frames = tacticalClip(rows, hit.Start, hit.End, names)
		}
		out.Hits = append(out.Hits, hit)
	}
	return out, nil
}
