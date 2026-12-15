package gateway

import (
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// The supported Compose topology has one Gateway. A restart discards volatile diagnostic data.
const (
	traceSafeInteger = 1<<53 - 1
	traceLimit       = 32 << 20
	traceLease       = 30 * time.Second
	traceDuration    = 10 * time.Minute
	traceDrain       = 3 * time.Second
	traceRetention   = 15 * time.Minute
)

type traceEvent struct {
	Stage        string            `json:"stage"`
	Local        float64           `json:"local_ms"`
	Camera       string            `json:"camera,omitempty"`
	Track        string            `json:"track_sid,omitempty"`
	Generation   uint64            `json:"generation,omitempty"`
	SourceRTP    *uint32           `json:"publisher_rtp,omitempty"`
	TargetRTP    *uint32           `json:"subscriber_rtp,omitempty"`
	SSRC         uint32            `json:"publisher_ssrc,omitempty"`
	Frame        uint64            `json:"frame_id,omitempty"`
	Displayed    map[string]uint64 `json:"displayed_frames,omitempty"`
	Capture      *float64          `json:"capture_ms,omitempty"`
	SourceStamp  *uint64           `json:"source_stamp_us,omitempty"`
	SourceClock  string            `json:"source_clock,omitempty"`
	CaptureClock string            `json:"capture_clock,omitempty"`
	Session      string            `json:"session_id,omitempty"`
	Revision     int64             `json:"revision,omitempty"`
	Sequence     *uint64           `json:"sequence,omitempty"`
	Accepted     *uint64           `json:"accepted_sequence,omitempty"`
	Receiver     string            `json:"receiver_instance_id,omitempty"`
	Status       string            `json:"status,omitempty"`
	Reason       string            `json:"reason,omitempty"`
}

type traceClock struct {
	Local       float64 `json:"local_ms"`
	Gateway     float64 `json:"gateway_ms"`
	Uncertainty float64 `json:"uncertainty_ms"`
}

type traceBatch struct {
	Component string       `json:"component,omitempty"`
	Instance  string       `json:"instance"`
	Number    uint64       `json:"batch"`
	Drops     uint64       `json:"drops"`
	Clock     traceClock   `json:"clock"`
	Events    []traceEvent `json:"events"`
}

type traceRecord struct {
	traceEvent
	Producer string `json:"producer"`
	Domain   string `json:"clock_domain"`
}

type traceSample struct {
	traceClock
	Domain string `json:"clock_domain"`
}

type traceCoverage struct {
	Last          int64  `json:"last_seen_ms"`
	Drops         uint64 `json:"drops"`
	OutsideWindow uint64 `json:"outside_window,omitempty"`
}

type traceStatus struct {
	GatewayMS   int64                    `json:"gateway_ms"`
	ID          string                   `json:"trace_id"`
	Vehicle     string                   `json:"vehicle_id"`
	Participant string                   `json:"participant"`
	Start       int64                    `json:"start_ms"`
	Stop        int64                    `json:"stop_ms,omitempty"`
	Reason      string                   `json:"stop_reason,omitempty"`
	Coverage    map[string]traceCoverage `json:"coverage"`
}

type recording struct {
	traceStatus
	owner    string
	lease    time.Time
	sessions map[string]bool
	last     map[string]uint64
	events   []json.RawMessage
	clocks   []traceSample
	size     int
}

type traceStore struct {
	mu     sync.Mutex
	traces map[string]*recording
}

var dashboardTraces = traceStore{traces: make(map[string]*recording)}
var traceStages = map[string][]string{
	"browser": {"frame.presented", "command.created", "command.dispatched", "feedback.received", "feedback.processed", "handover.observed"},
	"livekit": {"frame.ingress", "frame.egress", "command.ingress", "command.forwarded", "feedback.ingress", "feedback.forwarded"},
	"sdk":     {"frame.capture", "frame.published", "command.received", "feedback.sent"},
	"apollo":  {"frame.capture", "command.validated", "command.cyber_published", "command.simulated", "feedback.created", "handover.submitted"},
}
var traceTrack = regexp.MustCompile(`^TR_[A-Za-z0-9_-]{1,64}$`)

func traceCamera(s string) bool {
	return slices.Contains([]string{"front", "left", "center", "right"}, s)
}

func traceReason(s string) string {
	if slices.Contains([]string{"", "awaiting_command", "awaiting_command_gear_v1", "stale_command", "bad_signature", "invalid_signature", "wrong_session", "wrong_receiver", "wrong_revision", "replayed_sequence", "replay", "watchdog_pause", "watchdog_lock", "session_expired", "invalid_command", "neutral_required", "sequence_replay", "not_authorized", "sender_or_size", "invalid_envelope", "recovery_requires_neutral", "command_paused", "validated", "shift_requires_rearm", "session_revoked", "cyber_published", "accepted", "applied", "revoked", "locked", "paused"}, s) {
		return s
	}
	return "other"
}

func validTraceEvent(p string, e traceEvent) bool {
	if !slices.Contains(traceStages[p], e.Stage) || e.Local < 0 || e.Local > traceSafeInteger ||
		e.Frame > traceSafeInteger || e.Revision < 0 || e.Revision > traceSafeInteger ||
		(e.Sequence != nil && *e.Sequence > traceSafeInteger) || (e.Accepted != nil && *e.Accepted > traceSafeInteger) {
		return false
	}
	if e.SourceStamp != nil && *e.SourceStamp > traceSafeInteger || e.SourceClock != "" &&
		(e.SourceStamp == nil || (e.SourceClock != "vehicle_realtime" && e.SourceClock != "vehicle_monotonic")) {
		return false
	}
	if e.Track != "" && !traceTrack.MatchString(e.Track) || e.Camera != "" && !traceCamera(e.Camera) || e.Receiver != "" && !nativeInstance.MatchString(e.Receiver) {
		return false
	}
	if e.Capture != nil && (*e.Capture < 0 || *e.Capture > traceSafeInteger) ||
		!slices.Contains([]string{"", "vehicle_monotonic", "vehicle_realtime", "gateway_bench", "browser_estimated_capture"}, e.CaptureClock) || (e.Capture == nil) != (e.CaptureClock == "") {
		return false
	}
	if !slices.Contains([]string{"", "READY", "ACCEPTED", "APPLIED", "PAUSED", "LOCKED", "DISABLED", "PENDING", "CONFIRMED", "ACTIVE", "REJECTED"}, e.Status) {
		return false
	}
	for k, v := range e.Displayed {
		if !traceCamera(k) || v == 0 || v > traceSafeInteger {
			return false
		}
	}
	if strings.HasPrefix(e.Stage, "frame.") {
		return e.Camera != "" && e.Session == "" && e.Receiver == "" && e.Sequence == nil && e.Accepted == nil && e.Status == "" && e.Reason == "" && e.Revision == 0 && len(e.Displayed) == 0
	}
	return validViewingUUID(e.Session)
}

func (r *recording) stop(t time.Time, reason string) {
	if r.Stop == 0 {
		r.Stop = t.UnixMilli()
		r.Reason = reason
	}
}

func (s *traceStore) sweep(now time.Time) {
	for id, r := range s.traces {
		limit := time.UnixMilli(r.Start).Add(traceDuration)
		if !now.Before(limit) && !limit.After(r.lease) {
			r.stop(limit, "duration_limit")
		} else if !now.Before(r.lease) {
			r.stop(r.lease, "lease_expired")
		}
		if r.Stop != 0 && now.Sub(time.UnixMilli(r.Stop)) >= traceRetention {
			delete(s.traces, id)
		}
	}
}

func (s *traceStore) start(now time.Time, vehicle, owner, participant string) *recording {
	for _, r := range s.traces {
		if r.Vehicle == vehicle && r.Participant == participant && r.owner == owner && r.Stop == 0 {
			return r
		}
	}
	if len(s.traces) >= 16 {
		return nil
	}
	r := &recording{
		traceStatus: traceStatus{ID: uuid.NewString(), Vehicle: vehicle, Participant: participant, Start: now.UnixMilli(),
			Coverage: map[string]traceCoverage{"browser": {}, "livekit": {}, "apollo": {}, "sdk": {}, "gateway": {Last: now.UnixMilli()}},
		},
		owner: owner, lease: now.Add(traceLease), sessions: make(map[string]bool), last: make(map[string]uint64),
		events: []json.RawMessage{}, clocks: []traceSample{}, size: 4096, // Reserve space for the JSON envelope and final counters.
	}
	s.traces[r.ID] = r
	return r
}

func (r *recording) append(now time.Time, producer, domain string, e traceEvent) bool {
	b, _ := json.Marshal(traceRecord{e, producer, domain})
	if r.size+len(b)+1 > traceLimit {
		r.stop(now, "size_limit")
		return false
	}
	r.size += len(b) + 1
	r.events = append(r.events, b)
	return true
}

func (r *recording) ingest(now time.Time, p string, b traceBatch) bool {
	if p == "vehicle" {
		p = b.Component
	}
	domain := p + "/" + b.Instance
	if r.Stop != 0 && now.UnixMilli() >= r.Stop+traceDrain.Milliseconds() {
		return false
	}
	if b.Number <= r.last[domain] {
		return true
	}
	if _, ok := r.last[domain]; !ok && len(r.last) >= 32 {
		return false
	}
	r.last[domain] = b.Number
	c := r.Coverage[p]
	c.Last = now.UnixMilli()
	c.Drops += b.Drops
	sample := traceSample{b.Clock, domain}
	encoded, _ := json.Marshal(sample)
	if r.size+len(encoded)+1 <= traceLimit {
		r.clocks = append(r.clocks, sample)
		r.size += len(encoded) + 1
	} else {
		r.stop(now, "size_limit")
	}
	for _, e := range b.Events {
		if e.Session != "" && !r.sessions[e.Session] {
			continue
		}
		// Keep observations whose uncertainty interval overlaps the capture window.
		delta := e.Local - b.Clock.Local
		errorMS := b.Clock.Uncertainty + math.Abs(delta)*0.001
		estimate := b.Clock.Gateway + delta
		if estimate+errorMS < float64(r.Start) || r.Stop != 0 && estimate-errorMS > float64(r.Stop) {
			c.OutsideWindow++
			continue
		}
		if r.Reason == "size_limit" {
			c.Drops++
			continue
		}
		e.Reason = traceReason(e.Reason)
		if !r.append(now, p, domain, e) {
			c.Drops++
		}
	}
	r.Coverage[p] = c
	return true
}

func (s *traceStore) handover(vehicle, session, instance string, revision int64, received, completed time.Time, status string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweep(completed)
	for _, r := range s.traces {
		if r.Vehicle != vehicle || !r.sessions[session] || r.Stop != 0 && completed.UnixMilli() >= r.Stop+traceDrain.Milliseconds() {
			continue
		}
		c := r.Coverage["gateway"]
		for i, t := range []time.Time{received, completed} {
			if t.UnixMilli() < r.Start || r.Stop != 0 && t.UnixMilli() > r.Stop {
				continue
			}
			e := traceEvent{Stage: "handover.received", Local: float64(t.UnixMicro()) / 1000, Session: session, Revision: revision, Receiver: instance}
			if i == 1 {
				e.Stage = "handover.outcome"
				e.Status = status
			}
			if !r.append(completed, "gateway", "gateway", e) {
				c.Drops++
			}
		}
		c.Last = completed.UnixMilli()
		r.Coverage["gateway"] = c
	}
}
