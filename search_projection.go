package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"sort"
)

// Search uses the same field names as an open replay. Keep each observation,
// but leave out rendering data and inventories for cross-match queries.
type searchPlayer struct {
	ID        string  `json:"id"`
	X         float64 `json:"x"`
	Y         float64 `json:"y"`
	Z         float64 `json:"z"`
	Team      int     `json:"team"`
	Weapon    string  `json:"weapon"`
	Alive     bool    `json:"alive"`
	Connected bool    `json:"connected"`
	Scoped    bool    `json:"scoped"`
	Crouching bool    `json:"crouching"`
	Movement  string  `json:"movement,omitempty"`
	Flash     float64 `json:"flash"`
	HasBomb   bool    `json:"hasBomb"`
}

type searchFrame struct {
	T       float64        `json:"t"`
	Round   int            `json:"round"`
	CTName  string         `json:"ctName,omitempty"`
	TName   string         `json:"tName,omitempty"`
	Players []searchPlayer `json:"players"`
	Bomb    searchBomb     `json:"bomb,omitzero"`
}

type searchBomb struct {
	State string `json:"state"`
}

// Old replays may have freezeEnd set to start by the parser. Keep the proof
// of a real zero-length freeze without exporting the economy's player snapshot.
type searchRound struct {
	Round
	Economy searchClock `json:"economy,omitzero"`
}

type searchClock struct {
	Source string  `json:"source"`
	Time   float64 `json:"time"`
}

func (f *searchFrame) load(src *Frame) {
	f.T, f.Round, f.CTName, f.TName = src.T, src.Round, src.CTName, src.TName
	f.Bomb.State = searchPlantState(src.Bomb)
	f.Players = f.Players[:0]
	for i := range src.Players {
		p := &src.Players[i]
		f.Players = append(f.Players, searchPlayer{
			ID: p.ID, X: p.X, Y: p.Y, Z: p.Z, Team: p.Team, Weapon: p.Weapon,
			Alive: p.Alive, Connected: p.Connected, Scoped: p.Scoped, Crouching: p.Crouching,
			Movement: p.Movement, Flash: p.Flash, HasBomb: p.HasBomb,
		})
	}
}

func searchPlantState(bomb *Bomb) string {
	if bomb != nil {
		switch bomb.State {
		case "planted", "defused", "exploded":
			return bomb.State
		}
	}
	return ""
}

func searchUtility(u Utility) Utility {
	u.FireFrames = nil
	// Match BuildAnalysis: an impact-only path or a late first sample
	// cannot tell us where this grenade was thrown.
	path := u.Path
	u.Path = []UtilityPoint{}
	if u.ThrowObserved && len(path) != 0 {
		p := path[0]
		if analysisPosition(&Position{p.X, p.Y, p.Z}) && math.Abs(p.T-u.Start) <= .25 {
			u.Path = path[:1]
		}
	}
	return u
}

// For grenade-only queries preserve the samples bracketing the throw, or
// the impact when the release is missing. Also keep roster names and the
// earliest evidence of a plant so an incomplete recording stays ambiguous.
func searchUtilityFrames(d *DemoData) []Frame {
	keep := make([]bool, len(d.Frames))
	windows := analysisWindows(d.Rounds)
	plants := make(map[int]bool)
	var seenCT, seenT bool
	for i := range d.Frames {
		f := &d.Frames[i]
		if i == 0 || f.Round != d.Frames[i-1].Round {
			keep[i] = true
			seenCT, seenT = false, false
		}
		if !seenCT && f.CTName != "" {
			keep[i], seenCT = true, true
		}
		if !seenT && f.TName != "" {
			keep[i], seenT = true, true
		}
		w, ok := windows[f.Round]
		if ok && !plants[f.Round] && f.T >= w.start && f.T <= w.end && searchPlantState(f.Bomb) != "" {
			keep[i], plants[f.Round] = true, true
		}
	}
	for i := range d.Utilities {
		u := &d.Utilities[i]
		t := u.Start
		if !u.ThrowObserved {
			t = u.Detonate
		}
		// Parser frames have strictly increasing timestamps.
		j := sort.Search(len(d.Frames), func(j int) bool { return d.Frames[j].T >= t })
		if j > 0 && d.Frames[j-1].Round == u.Round {
			keep[j-1] = true
		}
		if j < len(d.Frames) && d.Frames[j].Round == u.Round {
			keep[j] = true
			if d.Frames[j].T == t && j+1 < len(d.Frames) && d.Frames[j+1].Round == u.Round {
				keep[j+1] = true
			}
		}
	}
	var frames []Frame
	for i, yes := range keep {
		if yes {
			frames = append(frames, d.Frames[i])
		}
	}
	return frames
}

// Encode single rows to avoid duplicating the entire frame array, either as
// structs or as raw JSON. Only the compressed result survives the decode gate,
// so a slow client cannot stall other searches or statistics requests.
func encodeSearchProjection(ctx context.Context, dst io.Writer, d *DemoData) error {
	head, err := json.Marshal(map[string]any{
		"id": d.ID, "name": d.Name, "map": d.Map, "players": d.Players,
		"movementVersion": d.MovementVersion, "synthetic": d.Synthetic,
		"sampleRate": d.SampleRate, "duration": d.Duration,
	})
	if err != nil {
		return err
	}
	gz, _ := gzip.NewWriterLevel(dst, gzip.BestSpeed)
	if _, err := gz.Write(head[:len(head)-1]); err != nil {
		return err
	}
	encoder := json.NewEncoder(gz)
	frame := searchFrame{Players: make([]searchPlayer, 0, 10)}
	for _, field := range []struct {
		key     string
		n       int
		missing bool
		row     func(int) any
	}{
		{"rounds", len(d.Rounds), d.Rounds == nil, func(i int) any {
			r := searchRound{Round: d.Rounds[i]}
			if e := r.Round.Economy; r.Start == r.FreezeEnd && e != nil && e.Source == "freeze_end" {
				r.Economy = searchClock{Source: e.Source, Time: e.Time}
			}
			return r
		}},
		{"events", len(d.Events), d.Events == nil, func(i int) any { return &d.Events[i] }},
		{"shots", len(d.Shots), d.Shots == nil, func(i int) any { return &d.Shots[i] }},
		{"damage", len(d.Damage), d.Damage == nil, func(i int) any { return &d.Damage[i] }},
		{"utilities", len(d.Utilities), d.Utilities == nil, func(i int) any { return searchUtility(d.Utilities[i]) }},
		{"frames", len(d.Frames), d.Frames == nil, func(i int) any {
			frame.load(&d.Frames[i])
			return &frame
		}},
	} {
		// Null events, unlike [], cannot establish that no plant happened.
		if field.missing {
			if _, err := io.WriteString(gz, `,"`+field.key+`":null`); err != nil {
				return err
			}
			continue
		}
		if _, err := io.WriteString(gz, `,"`+field.key+`":[`); err != nil {
			return err
		}
		for i := range field.n {
			if err := ctx.Err(); err != nil {
				return err
			}
			if i > 0 {
				if _, err := gz.Write([]byte{','}); err != nil {
					return err
				}
			}
			if err := encoder.Encode(field.row(i)); err != nil {
				return err
			}
		}
		if _, err := gz.Write([]byte{']'}); err != nil {
			return err
		}
	}
	if _, err := gz.Write([]byte{'}'}); err != nil {
		return err
	}
	return gz.Close()
}

// Only immutable gzip payloads survive the request. Entries are guarded by
// statisticsGate, after caller visibility and current revision checks. No
// extra files in the user's library, and no retained full player frames.
const searchCacheLimit = 96 << 20

type searchEntry struct {
	key     statisticsSnapshot
	compact bool
	gzip    []byte
}

type searchCache struct {
	rows []searchEntry
	size int
}

func (c *searchCache) find(key statisticsSnapshot, compact bool) []byte {
	for i, item := range c.rows {
		if item.key == key && item.compact == compact {
			copy(c.rows[1:i+1], c.rows[:i])
			c.rows[0] = item
			return item.gzip
		}
	}
	return nil
}

func (c *searchCache) store(key statisticsSnapshot, compact bool, payload []byte, budget int) {
	if key.job == nil || len(payload) > budget {
		return
	}
	for c.size+len(payload) > budget || len(c.rows) >= 128 {
		last := len(c.rows) - 1
		c.size -= len(c.rows[last].gzip)
		c.rows[last] = searchEntry{}
		c.rows = c.rows[:last]
	}
	c.size += len(payload)
	c.rows = append([]searchEntry{{key, compact, bytes.Clone(payload)}}, c.rows...)
}

func (a *app) searchProjection(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if id == "" {
		id = "sample"
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(a.ctx, cancel)
	defer stop()
	if id == "sample" && r.URL.Query().Get("lang") == "en" {
		ctx = context.WithValue(ctx, localeContextKey{}, "en")
	}
	compact := r.URL.Query().Get("utility") == "1"
	var payload []byte
	snapshot, err := a.withMatchSnapshot(ctx, id, func(key statisticsSnapshot) error {
		payload = a.searchCache.find(key, compact)
		if payload != nil {
			return nil
		}
		d, err := a.decodeSnapshot(ctx, key, readSearchDemo)
		if err != nil {
			return err
		}
		// When the full recording is needed, prepare the smaller utility
		// response in the same decode pass for subsequent searches.
		if compact || (key.job != nil && a.searchCache.find(key, true) == nil) {
			sparse := *d
			sparse.Frames = searchUtilityFrames(d)
			sparse.Damage, sparse.Shots = nil, nil
			var small bytes.Buffer
			if err := encodeSearchProjection(ctx, &small, &sparse); err != nil {
				return err
			}
			a.searchCache.store(key, true, small.Bytes(), searchCacheLimit)
			if compact {
				payload = small.Bytes()
				return nil
			}
		}
		var full bytes.Buffer
		if err := encodeSearchProjection(ctx, &full, d); err != nil {
			return err
		}
		payload = full.Bytes()
		a.searchCache.store(key, false, payload, searchCacheLimit)
		return nil
	})
	if err != nil {
		writeInsightsError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Add("Vary", "Accept-Encoding")
	if snapshot.revision != "" {
		w.Header().Set("X-Demo-Revision", snapshot.revision)
	}
	if acceptsGzip(r.Header.Get("Accept-Encoding")) {
		w.Header().Set("Content-Encoding", "gzip")
		_, _ = w.Write(payload)
		return
	}
	gz, err := gzip.NewReader(bytes.NewReader(payload))
	if err != nil {
		writeInsightsError(w, err)
		return
	}
	defer gz.Close()
	_, _ = io.Copy(w, contextReader{ctx, gz})
}
