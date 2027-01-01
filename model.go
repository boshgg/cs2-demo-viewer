package main

import "slices"

const currentMovementVersion = 1

type DemoData struct {
	ID                string        `json:"id"`
	Name              string        `json:"name"`
	Map               string        `json:"map"`
	TickRate          float64       `json:"tickRate"`
	Duration          float64       `json:"duration"`
	SampleRate        int           `json:"sampleRate"`
	Players           []PlayerInfo  `json:"players"`
	Rounds            []Round       `json:"rounds"`
	Frames            []Frame       `json:"frames"`
	Events            []Event       `json:"events"`
	Shots             []Shot        `json:"shots"`
	Damage            []DamageEvent `json:"damage"`
	Utilities         []Utility     `json:"utilities"`
	Warnings          []string      `json:"warnings"`
	Synthetic         bool          `json:"synthetic,omitempty"`
	StatisticsVersion int           `json:"statisticsVersion,omitempty"`
	MovementVersion   int           `json:"movementVersion,omitempty"`
	ViewVersion       int           `json:"viewVersion,omitempty"`
}

type PlayerInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Team int    `json:"team"`
}

type PlayerFrame struct {
	ID        string          `json:"id"`
	X         float64         `json:"x"`
	Y         float64         `json:"y"`
	Z         float64         `json:"z"`
	Yaw       float64         `json:"yaw"`
	Pitch     float64         `json:"pitch,omitempty"`
	EyeHeight float64         `json:"eyeHeight,omitempty"`
	HP        int             `json:"hp"`
	Armor     int             `json:"armor"`
	Team      int             `json:"team"`
	Alive     bool            `json:"alive"`
	Weapon    string          `json:"weapon"`
	Weapons   []WeaponItem    `json:"weapons"`
	HasBomb   bool            `json:"hasBomb"`
	Connected bool            `json:"connected"`
	Inventory []InventoryItem `json:"inventory"`
	Ammo      int             `json:"ammo"`
	Reserve   int             `json:"reserve"`
	Money     int             `json:"money"`
	Helmet    bool            `json:"helmet"`
	DefuseKit bool            `json:"defuseKit"`
	Flash     float64         `json:"flash"`
	Scoped    bool            `json:"scoped"`
	Crouching bool            `json:"crouching"`
	Movement  string          `json:"movement,omitempty"`
}

// Weapon is the active item; Weapons is the carried firearm loadout. Grenades
// remain in Inventory so their counts are not confused with weapon slots.
type WeaponItem struct {
	Name   string `json:"name"`
	Slot   string `json:"slot"`
	Active bool   `json:"active"`
}

// Shot is an observed weapon_fire event, not a simulated bullet or hit ray.
type Shot struct {
	T        float64 `json:"t"`
	Round    int     `json:"round"`
	PlayerID string  `json:"playerId"`
	Team     int     `json:"team"`
	Weapon   string  `json:"weapon"`
	X        float64 `json:"x"`
	Y        float64 `json:"y"`
	Z        float64 `json:"z"`
	Yaw      float64 `json:"yaw"`
}

// DamageEvent records an observed player_hurt event. Missing participant
// positions remain nil rather than appearing at an invented map coordinate.
// Damage is actual health removed, excluding weapon over-damage.
type DamageEvent struct {
	T            float64   `json:"t"`
	Round        int       `json:"round"`
	AttackerID   string    `json:"attackerId"`
	VictimID     string    `json:"victimId"`
	AttackerTeam int       `json:"attackerTeam"`
	VictimTeam   int       `json:"victimTeam"`
	Weapon       string    `json:"weapon"`
	Damage       int       `json:"damage"`
	AttackerPos  *Position `json:"attackerPos"`
	VictimPos    *Position `json:"victimPos"`
}

type InventoryItem struct {
	Type  string `json:"type"`
	Count int    `json:"count"`
}

type Position struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	Z float64 `json:"z"`
}

type UtilityPoint struct {
	T      float64 `json:"t"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Z      float64 `json:"z"`
	Bounce bool    `json:"bounce,omitempty"`
}

type FireFrame struct {
	T      float64    `json:"t"`
	Points []Position `json:"points"`
}

// Utility follows one physical grenade across its flight and effect lifetime.
// Path and fireFrames are recorded world coordinates, not simulated trajectories.
type Utility struct {
	FlashVictims   []FlashVictim  `json:"flashVictims,omitempty"`
	ID             string         `json:"id"`
	Type           string         `json:"type"`
	OwnerID        string         `json:"ownerId"`
	Owner          string         `json:"owner"`
	Team           int            `json:"team"`
	Round          int            `json:"round"`
	Start          float64        `json:"start"`
	End            float64        `json:"end"`
	Detonate       float64        `json:"detonate"`
	Detonated      bool           `json:"detonated"`
	X              float64        `json:"x"`
	Y              float64        `json:"y"`
	Z              float64        `json:"z"`
	Path           []UtilityPoint `json:"path"`
	FireFrames     []FireFrame    `json:"fireFrames,omitempty"`
	BurnObserved   bool           `json:"burnObserved,omitempty"`
	BurnStart      float64        `json:"burnStart,omitempty"`
	EndObserved    bool           `json:"endObserved"`
	ThrowObserved  bool           `json:"throwObserved"`
	SourceInferred bool           `json:"sourceInferred,omitempty"`
	Approx         bool           `json:"approx"`
}

type Grenade struct {
	ID      string  `json:"id"`
	Type    string  `json:"type"`
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
	Z       float64 `json:"z"`
	OwnerID string  `json:"ownerId,omitempty"`
	Owner   string  `json:"owner,omitempty"`
	Team    int     `json:"team,omitempty"`
}

type Bomb struct {
	X     float64 `json:"x"`
	Y     float64 `json:"y"`
	Z     float64 `json:"z"`
	State string  `json:"state"`
}

type Frame struct {
	T        float64       `json:"t"`
	Round    int           `json:"round"`
	CTScore  int           `json:"ctScore"`
	TScore   int           `json:"tScore"`
	CTName   string        `json:"ctName,omitempty"`
	TName    string        `json:"tName,omitempty"`
	Players  []PlayerFrame `json:"players"`
	Grenades []Grenade     `json:"grenades"`
	Bomb     *Bomb         `json:"bomb,omitempty"`
}

// Equipment snapshots are immutable after capture. Reuse only equal values
// from the previous sample, preserving nil (unobserved) vs empty (observed).
// A player joining or leaving can change indices even in sorted frames.
func (f *Frame) reuseLoadouts(prev *Frame) {
	if f.CTName == prev.CTName {
		f.CTName = prev.CTName
	}
	if f.TName == prev.TName {
		f.TName = prev.TName
	}
	for i := 0; i < min(len(f.Players), len(prev.Players)); i++ {
		cur, old := &f.Players[i], &prev.Players[i]
		if cur.ID != old.ID {
			continue
		}
		cur.ID = old.ID
		if cur.Weapon == old.Weapon {
			cur.Weapon = old.Weapon
		}
		if cur.Movement == old.Movement {
			cur.Movement = old.Movement
		}
		if (cur.Weapons == nil) == (old.Weapons == nil) && slices.Equal(cur.Weapons, old.Weapons) {
			cur.Weapons = old.Weapons
		}
		if (cur.Inventory == nil) == (old.Inventory == nil) && slices.Equal(cur.Inventory, old.Inventory) {
			cur.Inventory = old.Inventory
		}
	}
}

type Round struct {
	Economy   *EconomySnapshot `json:"economy,omitempty"`
	StartTick *int             `json:"startTick,omitempty"`
	Number    int              `json:"number"`
	Start     float64          `json:"start"`
	End       float64          `json:"end"`
	Winner    int              `json:"winner"`
	Reason    string           `json:"reason"`
	FreezeEnd float64          `json:"freezeEnd"`
	EndedAt   float64          `json:"endedAt"`
	CTScore   int              `json:"ctScore"`
	TScore    int              `json:"tScore"`
	TimeLimit int              `json:"timeLimit,omitempty"`
}

type Event struct {
	T                  float64   `json:"t"`
	Type               string    `json:"type"`
	Killer             string    `json:"killer,omitempty"`
	Victim             string    `json:"victim,omitempty"`
	KillerID           string    `json:"killerId,omitempty"`
	VictimID           string    `json:"victimId,omitempty"`
	Weapon             string    `json:"weapon,omitempty"`
	Headshot           bool      `json:"headshot,omitempty"`
	Text               string    `json:"text,omitempty"`
	Round              int       `json:"round"`
	Assister           string    `json:"assister,omitempty"`
	AssisterID         string    `json:"assisterId,omitempty"`
	KillerTeam         int       `json:"killerTeam,omitempty"`
	VictimTeam         int       `json:"victimTeam,omitempty"`
	VictimWeapon       string    `json:"victimWeapon,omitempty"`
	VictimWeaponSource string    `json:"victimWeaponSource,omitempty"`
	VictimWeaponTime   float64   `json:"victimWeaponTime,omitempty"`
	Penetrated         int       `json:"penetrated,omitempty"`
	NoScope            bool      `json:"noScope,omitempty"`
	ThroughSmoke       bool      `json:"throughSmoke,omitempty"`
	AttackerBlind      bool      `json:"attackerBlind,omitempty"`
	AssistedFlash      bool      `json:"assistedFlash,omitempty"`
	KillerPos          *Position `json:"killerPos,omitempty"`
	VictimPos          *Position `json:"victimPos,omitempty"`
	UtilityID          string    `json:"utilityId,omitempty"`
	OwnerID            string    `json:"ownerId,omitempty"`
	Owner              string    `json:"owner,omitempty"`
	Team               int       `json:"team,omitempty"`
	Site               string    `json:"site,omitempty"`
}
