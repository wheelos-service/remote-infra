package gateway

import (
	"encoding/json"
	"testing"
)

func TestTimingConfig(t *testing.T) {
	var cfg timingConfig
	if err := json.Unmarshal(timingJSON, &cfg); err != nil {
		t.Fatal(err)
	}
	parse := func() (timingConfig, error) {
		data, err := json.Marshal(cfg)
		if err != nil {
			t.Fatal(err)
		}
		return parseTiming(data)
	}
	cfg.Control.ACKBudgetMS = 850
	got, err := parse()
	if err != nil || got.Control.ACKBudgetMS != 850 {
		t.Fatalf("custom ACK budget: %+v, %v", got, err)
	}
	cfg.Control.FeedbackTimeoutMS = cfg.Control.ACKBudgetMS - 1
	if _, err := parse(); err == nil {
		t.Fatal("accepted feedback deadline below ACK budget")
	}
	cfg.Control = timing.Control
	cfg.ReceiverTTLMS = 0
	if _, err := parse(); err == nil {
		t.Fatal("accepted non-expiring receiver")
	}
}
