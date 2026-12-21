package gateway

import (
	_ "embed"
	"encoding/json"
	"errors"
	"time"
)

// This file is also bundled by the dashboard. Only Control is sent on the wire.
//
//go:embed timing.json
var timingJSON []byte

type timingLimits struct {
	MinTickMS       int64 `json:"minTickMs"`
	MaxTickMS       int64 `json:"maxTickMs"`
	MinPauseMS      int64 `json:"minPauseMs"`
	MaxPauseMS      int64 `json:"maxPauseMs"`
	MaxLockMS       int64 `json:"maxLockMs"`
	MinMediaGraceMS int64 `json:"minMediaGraceMs"`
	MaxMediaGraceMS int64 `json:"maxMediaGraceMs"`
	MinACKMS        int64 `json:"minAckMs"`
	MaxACKMS        int64 `json:"maxAckMs"`
	MinFeedbackMS   int64 `json:"minFeedbackMs"`
	MaxFeedbackMS   int64 `json:"maxFeedbackMs"`
}

type timingConfig struct {
	Telemetry struct {
		FreshSampleMS     int64 `json:"freshSampleMs"`
		FutureToleranceMS int64 `json:"futureToleranceMs"`
	} `json:"telemetry"`
	Limits                timingLimits        `json:"limits"`
	OperationsFreshnessMS int64               `json:"operationsFreshnessMs"`
	Control               ControlTimingPolicy `json:"control"`
	LeaseMS               int64               `json:"leaseMs"`
	ReceiverTTLMS         int64               `json:"receiverTtlMs"`
	VehicleOnlineMS       int64               `json:"vehicleOnlineMs"`
}

func parseTiming(data []byte) (timingConfig, error) {
	var cfg timingConfig
	if err := json.Unmarshal(data, &cfg); err != nil {
		return timingConfig{}, err
	}
	p, l := cfg.Control, cfg.Limits
	// Keep published values inside the dashboard's safety clamps.
	if p.ControlTickMS < l.MinTickMS || p.ControlTickMS > l.MaxTickMS ||
		p.WatchdogPauseMS < l.MinPauseMS || p.WatchdogPauseMS > l.MaxPauseMS ||
		p.WatchdogLockMS < p.WatchdogPauseMS+p.ControlTickMS || p.WatchdogLockMS > l.MaxLockMS ||
		p.RTCReconnectGraceMS < p.WatchdogPauseMS || p.RTCReconnectGraceMS > p.WatchdogLockMS-p.ControlTickMS ||
		p.MediaPauseGraceMS < l.MinMediaGraceMS || p.MediaPauseGraceMS > l.MaxMediaGraceMS ||
		p.ACKBudgetMS < l.MinACKMS || p.ACKBudgetMS > l.MaxACKMS ||
		p.FeedbackTimeoutMS < l.MinFeedbackMS || p.FeedbackTimeoutMS < p.ACKBudgetMS || p.FeedbackTimeoutMS > l.MaxFeedbackMS {
		return timingConfig{}, errors.New("invalid control timing in timing.json")
	}
	for _, ms := range []int64{p.ContextTTLMS, cfg.LeaseMS, cfg.ReceiverTTLMS, cfg.VehicleOnlineMS, cfg.OperationsFreshnessMS,
		cfg.Telemetry.FreshSampleMS, cfg.Telemetry.FutureToleranceMS,
		l.MinTickMS, l.MinPauseMS, l.MinMediaGraceMS, l.MinACKMS, l.MinFeedbackMS} {
		if ms <= 0 || ms > (1<<63-1)/int64(time.Millisecond) {
			return timingConfig{}, errors.New("invalid duration in timing.json")
		}
	}
	return cfg, nil
}

var timing = func() timingConfig {
	cfg, err := parseTiming(timingJSON)
	if err != nil {
		panic(err)
	}
	return cfg
}()

func defaultControlTimingPolicy() ControlTimingPolicy { return timing.Control }
