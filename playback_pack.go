package main

import (
	"archive/zip"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"sort"
	"strconv"
)

// The original JSON cache remains the source of truth for exports, analysis,
// search and older viewers. The derived file is a private, seekable collection
// of individually compressed JSON responses, never the original DEM.
type playbackIndex struct {
	Revision string          `json:"revision"`
	Demo     DemoData        `json:"demo"`
	Parts    []playbackRange `json:"parts"`
}
type playbackRange struct {
	Start  float64 `json:"start"`
	Offset int     `json:"offset"`
	Count  int     `json:"count"`
}
type playbackPart struct {
	Frames []playbackFrame `json:"frames"`
	States []PlayerFrame   `json:"states"`
	Paths  []playbackPath  `json:"paths,omitempty"`
	Shots  []Shot          `json:"shots,omitempty"`
	Damage []DamageEvent   `json:"damage,omitempty"`
}
type playbackPath struct {
	Index      int            `json:"index"`
	Path       []UtilityPoint `json:"path"`
	FireFrames []FireFrame    `json:"fireFrames,omitempty"`
}
type playbackFrame struct {
	Frame
	// [state, x, y, z, yaw, pitch, eye height, flash]. Retain the exact
	// recorded numbers and stringify Steam IDs only in the state dictionary.
	Poses [][8]float64 `json:"poses"`
}

func sameEquipment(a, b PlayerFrame) bool {
	return a.ID == b.ID && a.Team == b.Team && a.Alive == b.Alive && a.Connected == b.Connected &&
		a.HP == b.HP && a.Armor == b.Armor && a.Helmet == b.Helmet && a.DefuseKit == b.DefuseKit &&
		a.HasBomb == b.HasBomb && a.Money == b.Money && a.Weapon == b.Weapon && a.Ammo == b.Ammo &&
		a.Reserve == b.Reserve && a.Scoped == b.Scoped && a.Crouching == b.Crouching && a.Movement == b.Movement &&
		slices.Equal(a.Weapons, b.Weapons) && slices.Equal(a.Inventory, b.Inventory)
}

type playbackBuilder struct {
	index    playbackIndex
	parts    []playbackPart
	prev     map[string]int
	frames   int
	lastTime float64
}

func (b *playbackBuilder) add(f Frame) error {
	if b.frames > 0 && f.T < b.lastTime {
		return errors.New("unordered playback frames")
	}
	b.lastTime = f.T
	// Split on time rather than round number. Warmup/restarts can share a number.
	rounds := b.index.Demo.Rounds
	start := 0.0
	if i := sort.Search(len(rounds), func(i int) bool { return rounds[i].Start > f.T }); i > 1 {
		start = rounds[i-1].Start
	}
	n := len(b.parts) - 1
	if n < 0 || start > b.index.Parts[n].Start {
		if n < 0 {
			start = 0
		}
		b.parts = append(b.parts, playbackPart{})
		b.index.Parts = append(b.index.Parts, playbackRange{Start: start, Offset: b.frames})
		b.prev = make(map[string]int)
		n++
	}
	part := &b.parts[n]
	poses := make([][8]float64, len(f.Players))
	for i, p := range f.Players {
		slot, ok := b.prev[p.ID]
		if !ok || !sameEquipment(part.States[slot], p) {
			slot = len(part.States)
			b.prev[p.ID] = slot
			state := p
			state.X, state.Y, state.Z, state.Yaw, state.Pitch, state.EyeHeight, state.Flash = 0, 0, 0, 0, 0, 0, 0
			part.States = append(part.States, state)
		}
		poses[i] = [8]float64{float64(slot), p.X, p.Y, p.Z, p.Yaw, p.Pitch, p.EyeHeight, p.Flash}
	}
	f.Players = nil
	part.Frames = append(part.Frames, playbackFrame{f, poses})
	b.index.Parts[n].Count++
	b.frames++
	return nil
}

// Read legacy caches a frame at a time. A long match can exceed 200 MB of
// uncompressed JSON, most of which is identical player loadout information.
func (b *playbackBuilder) read(ctx context.Context, key statisticsSnapshot) error {
	f, err := os.Open(key.file)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()
	limited := &io.LimitedReader{R: contextReader{ctx, gz}, N: maxUploadBytes + 1}
	dec := json.NewDecoder(limited)
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return errors.New("bad playback cache")
	}
	d := &b.index.Demo
	fields := map[string]any{"id": &d.ID, "name": &d.Name, "map": &d.Map, "tickRate": &d.TickRate, "duration": &d.Duration, "sampleRate": &d.SampleRate,
		"rounds": &d.Rounds, "players": &d.Players, "events": &d.Events, "shots": &d.Shots, "damage": &d.Damage, "utilities": &d.Utilities, "warnings": &d.Warnings,
		"synthetic": &d.Synthetic, "statisticsVersion": &d.StatisticsVersion, "movementVersion": &d.MovementVersion, "viewVersion": &d.ViewVersion}
	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return err
		}
		if tok == "frames" {
			if tok, err := dec.Token(); err != nil || tok != json.Delim('[') {
				return errors.New("missing frame list")
			}
			for dec.More() {
				var frame Frame
				if err := dec.Decode(&frame); err != nil {
					return err
				}
				if err := b.add(frame); err != nil {
					return err
				}
			}
			if _, err = dec.Token(); err != nil {
				return err
			}
			continue
		}
		field := fields[tok.(string)]
		if field == nil {
			field = new(json.RawMessage)
		}
		if err := dec.Decode(field); err != nil {
			return err
		}
	}
	if _, err := dec.Token(); err != nil {
		return err
	}
	if _, err := dec.Token(); err != io.EOF || limited.N <= 0 {
		return errors.New("bad playback trailer")
	}
	return nil
}

func (b *playbackBuilder) write(ctx context.Context, key statisticsSnapshot, out io.Writer) error {
	d := &b.index.Demo
	if len(b.parts) == 0 || d.ID != key.id || key.mapName != "" && d.Map != key.mapName {
		return errors.New("playback cache identity mismatch")
	}
	b.index.Revision = key.revision
	at := func(t float64) *playbackPart {
		i := sort.Search(len(b.parts), func(i int) bool { return b.index.Parts[i].Start > t })
		return &b.parts[max(0, i-1)]
	}
	for i, u := range d.Utilities {
		p := at(u.Start)
		p.Paths = append(p.Paths, playbackPath{i, u.Path, u.FireFrames})
		d.Utilities[i].Path = nil
		d.Utilities[i].FireFrames = nil
	}
	for _, s := range d.Shots {
		p := at(s.T)
		p.Shots = append(p.Shots, s)
	}
	for _, v := range d.Damage {
		p := at(v.T)
		p.Damage = append(p.Damage, v)
	}
	d.Shots = nil
	d.Damage = nil
	z := zip.NewWriter(out)
	gz, _ := gzip.NewWriterLevel(io.Discard, 4)
	entry := func(name string, data any) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		w, err := z.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if err != nil {
			return err
		}
		gz.Reset(w)
		if err = json.NewEncoder(gz).Encode(data); err != nil {
			return err
		}
		return gz.Close()
	}
	if err := entry("index", &b.index); err != nil {
		return err
	}
	for i := range b.parts {
		if err := entry(strconv.Itoa(i), &b.parts[i]); err != nil {
			return err
		}
		b.parts[i] = playbackPart{}
	}
	return z.Close()
}

func buildPlaybackPack(ctx context.Context, key statisticsSnapshot, out io.Writer) error {
	var b playbackBuilder
	if err := b.read(ctx, key); err != nil {
		return fmt.Errorf("read playback: %w", err)
	}
	return b.write(ctx, key, out)
}

// New parses can build directly from samples before releasing them, without
// re-reading the cache. Do not mutate the shared model or its utility rows.
func packParsedReplay(ctx context.Context, key statisticsSnapshot, d *DemoData, out io.Writer) error {
	var b playbackBuilder
	b.index.Demo = *d
	b.index.Demo.Frames = nil
	b.index.Demo.Utilities = slices.Clone(d.Utilities)
	for _, f := range d.Frames {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := b.add(f); err != nil {
			return err
		}
	}
	return b.write(ctx, key, out)
}
