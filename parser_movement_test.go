package main

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/golang/geo/r3"
	st "github.com/markus-wa/demoinfocs-golang/v5/pkg/demoinfocs/sendtables"
)

type movementTestPawn struct {
	st.Entity
	properties map[string]any
}

func (p *movementTestPawn) PropertyValue(name string) (st.PropertyValue, bool) {
	v, ok := p.properties[name]
	return st.PropertyValue{Any: v}, ok
}

func TestPlayerMovementUsesWalkFlagOnlyWhileMoving(t *testing.T) {
	start := r3.Vector{X: 400, Y: -650, Z: 100}
	for _, tc := range []struct {
		name        string
		dx, dt      float64
		flags, mode any
		walk        any
		want        string
	}{
		{"ordinary pace", 12, .0625, uint64(1), uint64(2), false, "run"},
		{"slow unmodified movement", .2, .0625, uint64(1), uint64(2), false, "run"},
		{"walk modifier", 6, .0625, uint64(1), uint64(2), true, "walk"},
		{"stationary with modifier", 0, .0625, uint64(1), uint64(2), true, "idle"},
		{"crouched moving", 2, .0625, uint64(3), uint64(2), true, "crouch"},
		{"crouched stationary", 0, .0625, uint64(3), uint64(2), false, "idle"},
		{"jump straight up", 0, .0625, uint64(0), uint64(2), true, "air"},
		{"missing modifier", 10, .0625, uint64(1), uint64(2), nil, ""},
		{"missing ground flags", 10, .0625, nil, uint64(2), false, ""},
		{"other move type", 10, .0625, uint64(0), uint64(9), false, ""},
		{"gap", 10, 2, uint64(1), uint64(2), false, ""},
		{"teleport", 150, .0625, uint64(1), uint64(2), false, ""},
		{"bad position", math.NaN(), .0625, uint64(1), uint64(2), false, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pawn := &movementTestPawn{properties: map[string]any{"m_fFlags": tc.flags, "m_MoveType": tc.mode, "m_bIsWalking": tc.walk}}
			next := start.Add(r3.Vector{X: tc.dx})
			if got := playerMovement(pawn, start, next, tc.dt); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
			if got := playerMovement(pawn, r3.Vector{}, next, tc.dt); got != "" {
				t.Fatalf("first observation returned %q", got)
			}
		})
	}
}

func TestCachedPlayerFrameWithNoMovementField(t *testing.T) {
	var frame PlayerFrame
	if err := json.Unmarshal([]byte(`{"id":"old","alive":true,"crouching":false}`), &frame); err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(frame)
	if err != nil || strings.Contains(string(data), `"movement"`) {
		t.Fatalf("missing observation changed on round trip: %s (%v)", data, err)
	}
}

func TestRealDemoPlayerMovement(t *testing.T) {
	path := os.Getenv("CS2_TEST_DEMO")
	if path == "" {
		t.Skip("Set CS2_TEST_DEMO to check movement from a recorded match")
	}
	d, err := parseDemo(context.Background(), path, "movement", filepath.Base(path), func(float64) {})
	if err != nil {
		t.Fatal(err)
	}
	if d.MovementVersion != currentMovementVersion {
		t.Fatalf("movement version %d", d.MovementVersion)
	}
	counts := map[string]int{}
	for _, frame := range d.Frames {
		for _, player := range frame.Players {
			if player.Movement == "" {
				continue
			}
			if !player.Alive || !player.Connected || player.Movement == "crouch" && !player.Crouching {
				t.Fatalf("invalid observed movement for player %s at %.2f", player.ID, frame.T)
			}
			counts[player.Movement]++
		}
	}
	t.Logf("%s, %d frames, observed player states: %v", d.Map, len(d.Frames), counts)
}
