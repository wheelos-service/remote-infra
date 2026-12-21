// Package teleoptrace observes a bounded subset of SFU forwarding metadata.
package teleoptrace

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
)

type Event struct {
	Status     string  `json:"status,omitempty"`
	Reason     string  `json:"reason,omitempty"`
	Stage      string  `json:"stage"`
	Local      float64 `json:"local_ms"`
	Camera     string  `json:"camera,omitempty"`
	Track      string  `json:"track_sid,omitempty"`
	Generation uint64  `json:"generation,omitempty"`
	SSRC       uint32  `json:"publisher_ssrc,omitempty"`
	Source     *uint32 `json:"publisher_rtp,omitempty"`
	Target     *uint32 `json:"subscriber_rtp,omitempty"`
	Capture    *uint64 `json:"source_stamp_us,omitempty"`
	Session    string  `json:"session_id,omitempty"`
	Revision   int64   `json:"revision,omitempty"`
	Receiver   string  `json:"receiver_instance_id,omitempty"`
	Sequence   *uint64 `json:"sequence,omitempty"`
	Accepted   *uint64 `json:"accepted_sequence,omitempty"`
}
type target struct {
	ID          string   `json:"trace_id"`
	Vehicle     string   `json:"vehicle_id"`
	Participant string   `json:"participant"`
	Sessions    []string `json:"sessions"`
}
type stream struct {
	queue chan Event
	drops atomic.Uint64
	batch uint64
}
type route struct {
	target
	stream *stream
}
type routes []route

var active atomic.Pointer[routes]
var epoch = time.Now()

func now() float64  { return float64(time.Since(epoch).Microseconds()) / 1000 }
func Enabled() bool { return active.Load() != nil }

func camera(name string) string {
	switch name {
	case "camera", "camera0", "camera-front", "front":
		return "front"
	case "left", "center", "right", "camera-left", "camera-center", "camera-right", "rear-center", "camera-rear-center":
		return strings.TrimPrefix(name, "camera-")
	}
	return ""
}
func (s *stream) offer(e Event) {
	select {
	case s.queue <- e:
	default:
		s.drops.Add(1)
	}
}

// Read only the fixed user timestamp TLV in an LKTS marker trailer.
func stamp(payload []byte) *uint64 {
	n := len(payload)
	if n < 5 || string(payload[n-4:]) != "LKTS" {
		return nil
	}
	i := n - int(^payload[n-5])
	if i < 0 || i >= n-5 {
		return nil
	}
	for i+2 <= n-5 {
		tag, size := ^payload[i], int(^payload[i+1])
		i += 2
		if i+size > n-5 {
			return nil
		}
		if tag == 1 && size == 8 {
			var v uint64
			for _, c := range payload[i : i+8] {
				v = v<<8 | uint64(^c)
			}
			if v <= 9007199254740991 {
				return &v
			}
			return nil
		}
		i += size
	}
	return nil
}
func Frame(publisher, subscriber, name, track string, generation uint64, ssrc, source uint32, targetRTP *uint32, payload []byte) {
	rr := active.Load()
	if rr == nil {
		return
	}
	cam := camera(name)
	if cam == "" {
		return
	}
	for _, r := range *rr {
		if publisher != "vehicle-"+r.Vehicle || subscriber != "" && subscriber != r.Participant {
			continue
		}
		stage := "frame.ingress"
		if targetRTP != nil {
			stage = "frame.egress"
		}
		r.stream.offer(Event{Stage: stage, Local: now(), Camera: cam, Track: track, Generation: generation, SSRC: ssrc, Source: &source, Target: targetRTP, Capture: stamp(payload)})
	}
}

func Data(room, source, dest, topic string, body []byte, forwarded bool) {
	rr := active.Load()
	if rr == nil || len(body) > 4096 {
		return
	}
	flow := "command"
	if topic == "vehicle.control.feedback.v2" {
		flow = "feedback"
	} else if topic != "vehicle.control.v2" {
		return
	}
	// Avoid parsing unrelated rooms' control packets on the forwarding path.
	if !slices.ContainsFunc(*rr, func(r route) bool {
		return len(r.Sessions) != 0 && room == "teleop-"+r.Vehicle
	}) {
		return
	}
	var e struct {
		Status    string  `json:"status"`
		Reason    string  `json:"reason"`
		Rejection string  `json:"last_rejection"`
		Session   string  `json:"session_id"`
		Revision  int64   `json:"revision"`
		Receiver  string  `json:"receiver_instance_id"`
		Sequence  *uint64 `json:"sequence"`
		Accepted  *uint64 `json:"accepted_sequence"`
	}
	if json.Unmarshal(body, &e) != nil {
		return
	}
	for _, r := range *rr {
		if room != "teleop-"+r.Vehicle || !slices.Contains(r.Sessions, e.Session) {
			continue
		}
		sender, receiver := "control-"+e.Session, "vehicle-"+r.Vehicle
		if flow == "feedback" {
			sender, receiver = receiver, sender
		}
		if source != sender || forwarded && dest != receiver {
			continue
		}
		stage := flow + ".ingress"
		if forwarded {
			stage = flow + ".forwarded"
		}
		status, reason := "", ""
		if flow == "feedback" && slices.Contains([]string{"READY", "DISABLED", "ACCEPTED", "APPLIED", "PAUSED", "LOCKED"}, e.Status) {
			status, reason = e.Status, e.Reason
			if e.Rejection != "" {
				reason = e.Rejection
			}
			if len(reason) > 64 {
				reason = "other"
			}
		}
		r.stream.offer(Event{Stage: stage, Status: status, Reason: reason, Local: now(), Session: e.Session, Revision: e.Revision, Receiver: e.Receiver, Sequence: e.Sequence, Accepted: e.Accepted})
	}
}

type calibration struct {
	Local       float64 `json:"local_ms"`
	Gateway     int64   `json:"gateway_ms"`
	Uncertainty float64 `json:"uncertainty_ms"`
}

func run(url, key string) {
	client := http.Client{Timeout: 1500 * time.Millisecond, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	call := func(method, path string, body []byte, out any) bool {
		req, err := http.NewRequest(method, url+path, bytes.NewReader(body))
		if err != nil {
			return false
		}
		req.Header.Set("Authorization", "Bearer "+key)
		req.Header.Set("Content-Type", "application/json")
		resp, err := client.Do(req)
		if err != nil {
			return false
		}
		defer resp.Body.Close()
		return resp.StatusCode/100 == 2 && (out == nil || json.NewDecoder(io.LimitReader(resp.Body, 65536)).Decode(out) == nil)
	}
	instance := uuid.NewString()
	streams := map[string]*stream{}
	var clock calibration
	for {
		var discovery struct {
			Gateway int64    `json:"gateway_ms"`
			Targets []target `json:"targets"`
		}
		start := now()
		ok := call("GET", "", nil, &discovery)
		end := now()
		if ok {
			clock = calibration{(start + end) / 2, discovery.Gateway, (end-start)/2 + 1}
		}
		var next routes
		current := map[string]bool{}
		for _, t := range discovery.Targets {
			if !ok {
				break
			}
			if streams[t.ID] == nil {
				streams[t.ID] = &stream{queue: make(chan Event, 512)}
			}
			next = append(next, route{t, streams[t.ID]})
			current[t.ID] = true
		}
		if len(next) == 0 {
			active.Store(nil)
		} else {
			active.Store(&next)
		}
		for id, s := range streams {
			for remaining := len(s.queue); ; {
				events := make([]Event, min(remaining, 200))
				for i := range events {
					events[i] = <-s.queue
				}
				remaining -= len(events)
				drops := s.drops.Swap(0)
				s.batch++
				b, _ := json.Marshal(map[string]any{"instance": instance, "batch": s.batch, "clock": clock, "drops": drops, "events": events})
				if !call("POST", "/"+id, b, nil) {
					s.drops.Add(drops + uint64(len(events)))
					break
				}
				if remaining == 0 {
					break
				}
			}
			if ok && !current[id] {
				delete(streams, id)
			}
		}
		if len(next) == 0 {
			time.Sleep(time.Second)
		} else {
			time.Sleep(250 * time.Millisecond)
		}
	}
}
func init() {
	url, key := os.Getenv("TELEOP_TRACE_GATEWAY"), os.Getenv("TELEOP_TRACE_SFU_KEY")
	if url != "" && len(key) >= 32 {
		go run(strings.TrimRight(url, "/"), key)
	}
}
