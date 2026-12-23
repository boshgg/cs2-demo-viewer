package main

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"slices"
)

// Search needs all observed timestamps, but neither inventories nor grenade
// rendering data. Decode the existing cache one row at a time: unmarshaling
// DemoData directly buffers the entire uncompressed JSON alongside the replay.
func readSearchDemo(ctx context.Context, snapshot statisticsSnapshot) (*DemoData, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	f, err := os.Open(snapshot.file)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return nil, err
	}
	defer gz.Close()
	data, err := decodeSearchReplay(ctx, gz, maxUploadBytes)
	if err != nil {
		return nil, err
	}
	if data.ID != snapshot.id || snapshot.mapName != "" && data.Map != snapshot.mapName {
		return nil, fmt.Errorf("cache identity mismatch")
	}
	return data, nil
}

func decodeSearchReplay(ctx context.Context, src io.Reader, limit int64) (*DemoData, error) {
	r := &io.LimitedReader{R: contextReader{ctx, src}, N: limit + 1}
	dec := json.NewDecoder(r)
	token, err := dec.Token()
	if err != nil {
		return nil, err
	}
	if token != json.Delim('{') {
		return nil, fmt.Errorf("replay must be an object")
	}
	var d DemoData
	fields := map[string]any{
		"id": &d.ID, "name": &d.Name, "map": &d.Map,
		"duration": &d.Duration, "sampleRate": &d.SampleRate,
		"synthetic": &d.Synthetic, "movementVersion": &d.MovementVersion,
	}
	seen := make(map[string]bool)
	var discard json.RawMessage
	for dec.More() {
		token, err := dec.Token()
		if err != nil {
			return nil, err
		}
		key, ok := token.(string)
		if !ok || seen[key] {
			return nil, fmt.Errorf("invalid or duplicate replay field")
		}
		seen[key] = true
		switch key {
		case "frames":
			err = decodeSearchFrames(ctx, dec, &d)
		case "utilities":
			err = decodeSearchRows(dec, &d.Utilities, 0, func(u *Utility) {
				*u = searchUtility(*u)
				u.Path = slices.Clone(u.Path)
			})
		case "players":
			err = decodeSearchRows(dec, &d.Players, 0, nil)
		case "rounds":
			err = decodeSearchRows(dec, &d.Rounds, 0, func(round *Round) {
				if round.Economy != nil {
					round.Economy.Players = nil
				}
			})
		case "events":
			err = decodeSearchRows(dec, &d.Events, maxReplayEvents, nil)
		case "shots":
			err = decodeSearchRows(dec, &d.Shots, maxShots, nil)
		case "damage":
			err = decodeSearchRows(dec, &d.Damage, maxDamageEvents, nil)
		default:
			target := fields[key]
			if target == nil {
				target = &discard
			}
			err = dec.Decode(target)
		}
		if err != nil {
			return nil, err
		}
	}
	if end, err := dec.Token(); err != nil || end != json.Delim('}') {
		return nil, fmt.Errorf("invalid replay object end: %v", err)
	}
	// Read through EOF to force gzip CRC validation and reject extra values.
	if _, err := dec.Token(); err != io.EOF {
		return nil, fmt.Errorf("invalid replay cache trailer: %v", err)
	}
	if r.N <= 0 {
		return nil, fmt.Errorf("decoded replay exceeds the size limit")
	}
	return &d, ctx.Err()
}

func decodeSearchRows[T any](dec *json.Decoder, out *[]T, maxRows int, compact func(*T)) error {
	start, err := dec.Token()
	if err != nil || start == nil {
		return err // absent evidence must remain nil, not an empty list
	}
	if start != json.Delim('[') {
		return fmt.Errorf("invalid replay array")
	}
	rows := []T{}
	var zero T
	for dec.More() {
		if maxRows > 0 && len(rows) >= maxRows {
			return fmt.Errorf("replay row limit exceeded")
		}
		rows = append(rows, zero)
		row := &rows[len(rows)-1]
		if err := dec.Decode(row); err != nil {
			return err
		}
		if compact != nil {
			compact(row)
		}
	}
	if end, err := dec.Token(); err != nil || end != json.Delim(']') {
		return fmt.Errorf("invalid replay array end: %v", err)
	}
	*out = rows
	return nil
}

func decodeSearchFrames(ctx context.Context, dec *json.Decoder, d *DemoData) error {
	start, err := dec.Token()
	if err != nil || start == nil {
		return err
	}
	if start != json.Delim('[') {
		return fmt.Errorf("invalid replay frame array")
	}
	// The normal writer emits duration and sample rate before frames. Clamp
	// the estimate as older or reordered caches may provide neither.
	capacity := min(maxFrames, max(0, int(d.Duration*float64(d.SampleRate))+1))
	d.Frames = make([]Frame, 0, capacity)
	var src searchFrame
	for dec.More() {
		// parser.go may append one final frame to cover later end events.
		if len(d.Frames) >= maxFrames+1 {
			return fmt.Errorf("replay frame limit exceeded")
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		// Decoder reuses array storage; omitted fields (especially movement,
		// bomb or team names) must not inherit the previous sample's values.
		clear(src.Players)
		src = searchFrame{Players: src.Players[:0]}
		if err := dec.Decode(&src); err != nil {
			return err
		}
		f := Frame{T: src.T, Round: src.Round, CTName: src.CTName, TName: src.TName,
			Players: make([]PlayerFrame, len(src.Players))}
		if src.Bomb.State != "" {
			f.Bomb = &Bomb{State: src.Bomb.State}
		}
		for i := range src.Players {
			p := &src.Players[i]
			f.Players[i] = PlayerFrame{
				ID: p.ID, X: p.X, Y: p.Y, Z: p.Z, Team: p.Team, Weapon: p.Weapon,
				Alive: p.Alive, Connected: p.Connected, Scoped: p.Scoped, Crouching: p.Crouching,
				Movement: p.Movement, Flash: p.Flash, HasBomb: p.HasBomb,
			}
		}
		d.Frames = append(d.Frames, f)
	}
	if end, err := dec.Token(); err != nil || end != json.Delim(']') {
		return fmt.Errorf("invalid replay frame array end: %v", err)
	}
	return nil
}
