package main

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"slices"
)

// Encoder.Encode buffers its entire argument before the first write. A single
// replay can be hundreds of MiB before compression, in addition to the parsed
// match. Keep the existing wire format, but only buffer one frame at a time.
func writeReplayJSON(ctx context.Context, dst io.Writer, d *DemoData) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if d == nil || len(d.Frames) == 0 {
		return json.NewEncoder(dst).Encode(d)
	}

	// Let encoding/json own the metadata (including tags and omission rules).
	// The unescaped field marker cannot occur inside a quoted player name.
	meta := *d
	meta.Frames = []Frame{}
	doc, err := json.Marshal(&meta)
	if err != nil {
		return err
	}
	const marker = `,"frames":[]`
	at := bytes.Index(doc, []byte(marker))
	if at < 0 || bytes.LastIndex(doc, []byte(marker)) != at {
		return errors.New("invalid replay frame field")
	}
	split := at + len(marker) - 1
	out := bufio.NewWriterSize(dst, 64<<10)
	if _, err = out.Write(doc[:split]); err != nil {
		return err
	}

	var row bytes.Buffer
	enc := json.NewEncoder(&row)
	for i := range d.Frames {
		if err := ctx.Err(); err != nil {
			return err
		}
		if i > 0 {
			if err := out.WriteByte(','); err != nil {
				return err
			}
		}
		row.Reset()
		if err := enc.Encode(&d.Frames[i]); err != nil {
			return err
		}
		// Drop the encoder's per-value newline; the document has one at EOF.
		if _, err := out.Write(row.Bytes()[:row.Len()-1]); err != nil {
			return err
		}
	}
	if _, err := out.Write(doc[split:]); err != nil {
		return err
	}
	if err := out.WriteByte('\n'); err != nil {
		return err
	}
	if err := out.Flush(); err != nil {
		return err
	}
	return ctx.Err()
}

// Statistics keeps the decoded frames. The playback pack consumes each
// frame immediately. Neither needs to retain the uncompressed JSON document.
func readReplayCache(ctx context.Context, key statisticsSnapshot, d *DemoData, visit func(Frame) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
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
	if tok, err := dec.Token(); err != nil {
		return err
	} else if tok != json.Delim('{') {
		return errors.New("bad playback cache")
	}
	fields := map[string]any{"id": &d.ID, "name": &d.Name, "map": &d.Map, "tickRate": &d.TickRate, "duration": &d.Duration, "sampleRate": &d.SampleRate,
		"rounds": &d.Rounds, "players": &d.Players, "events": &d.Events, "shots": &d.Shots, "damage": &d.Damage, "utilities": &d.Utilities, "warnings": &d.Warnings,
		"synthetic": &d.Synthetic, "statisticsVersion": &d.StatisticsVersion, "movementVersion": &d.MovementVersion, "viewVersion": &d.ViewVersion}
	seen := make(map[string]bool)
	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return err
		}
		k, ok := tok.(string)
		if !ok || seen[k] {
			return errors.New("invalid or duplicate replay field")
		}
		seen[k] = true
		if k == "frames" {
			if err := readReplayFrames(ctx, dec, d, visit); err != nil {
				return err
			}
			continue
		}
		field := fields[k]
		if field == nil {
			field = new(json.RawMessage)
		}
		if err := dec.Decode(field); err != nil {
			return err
		}
	}
	if end, err := dec.Token(); err != nil || end != json.Delim('}') {
		return errors.New("invalid replay object end")
	}
	// Reading through EOF verifies the gzip trailer and rejects extra JSON.
	if _, err := dec.Token(); err != io.EOF || limited.N <= 0 {
		return errors.New("invalid replay cache trailer or size")
	}
	if d.ID != key.id || key.mapName != "" && d.Map != key.mapName {
		return errors.New("cache identity mismatch")
	}
	return ctx.Err()
}

func readReplayFrames(ctx context.Context, dec *json.Decoder, d *DemoData, visit func(Frame) error) error {
	start, err := dec.Token()
	if err != nil || start == nil {
		return err
	}
	if start != json.Delim('[') {
		return errors.New("invalid replay frame array")
	}
	if visit == nil {
		// Duration and rate may be absent or follow the frames in older files.
		count := min(maxFrames, max(0, int(d.Duration*float64(d.SampleRate))+1))
		d.Frames = make([]Frame, 0, count)
	}
	for i := 0; dec.More(); i++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		// The parser can append one last sample for a late round-end event.
		if i >= maxFrames+1 {
			return errors.New("replay frame limit exceeded")
		}
		var frame Frame
		if err := dec.Decode(&frame); err != nil {
			return err
		}
		if visit == nil {
			if len(frame.Players) < cap(frame.Players) {
				// The JSON decoder commonly allocates 16 slots for ten players.
				frame.Players = slices.Clone(frame.Players)
			}
			if i > 0 {
				frame.reuseLoadouts(&d.Frames[i-1])
			}
			d.Frames = append(d.Frames, frame)
		} else if err := visit(frame); err != nil {
			return err
		}
	}
	if end, err := dec.Token(); err != nil || end != json.Delim(']') {
		return errors.New("invalid replay frame end")
	}
	return nil
}
