package gateway

import (
	"bytes"
	"compress/gzip"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"os"
	"path"
	"slices"
	"strings"
	"time"
)

type traceAPI struct {
	viewing *ViewingLeaseAPI
	store   *traceStore
	sfuKey  string
}

func (a *traceAPI) register(mux *http.ServeMux) {
	const base = "/api/vehicles/{vehicle_id}/traces"
	for pattern, h := range map[string]http.HandlerFunc{
		"POST " + base:                         a.start,
		"POST " + base + "/{trace_id}/renew":   a.operator,
		"POST " + base + "/{trace_id}/stop":    a.operator,
		"GET " + base + "/{trace_id}":          a.operator,
		"POST " + base + "/{trace_id}/browser": a.operator,
		"POST " + base + "/{trace_id}/bind":    a.operator,
		"GET " + base + "/vehicle/active-gzip": a.device,
		"POST " + base + "/{trace_id}/vehicle": a.device,
	} {
		mux.Handle(pattern, vehicleTelemetryNoStore(AuthenticationMiddleware(h)))
	}
	mux.Handle("GET /internal/traces/livekit", vehicleTelemetryNoStore(http.HandlerFunc(a.livekit)))
	mux.Handle("POST /internal/traces/livekit/{trace_id}", vehicleTelemetryNoStore(http.HandlerFunc(a.livekit)))
}

func readTrace(w http.ResponseWriter, r *http.Request, body any, limit int64) bool {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err != nil || rejectDuplicateJSONFields(raw) != nil || d.Decode(body) != nil || d.Decode(new(any)) != io.EOF {
		http.Error(w, "invalid trace request", 400)
		return false
	}
	return true
}

func (a *traceAPI) start(w http.ResponseWriter, q *http.Request) {
	if !a.viewing.authorize(w, q, false) {
		return
	}
	var body struct {
		Viewing string `json:"viewing_session_id"`
	}
	if !readTrace(w, q, &body, 256) {
		return
	}
	if !validViewingUUID(body.Viewing) {
		http.Error(w, "invalid viewing session", 400)
		return
	}
	vehicle := q.PathValue("vehicle_id")
	owner := viewingOwner(q.Context().Value("user").(*UserClaims))
	if _, err := a.viewing.store.mutate(q.Context(), "token", vehicle, owner, body.Viewing); err != nil {
		writeViewingError(w, err)
		return
	}
	a.store.mu.Lock()
	now := traceNow()
	a.store.sweep(now)
	r := a.store.start(now, vehicle, owner, "observer-"+body.Viewing)
	if r == nil {
		a.store.mu.Unlock()
		http.Error(w, "trace capacity reached", 429)
		return
	}
	status := r.snapshot()
	a.store.mu.Unlock()
	writeJSON(w, 200, status)
}

func (r *recording) snapshot() traceStatus {
	s := r.traceStatus
	s.GatewayMS = traceNow().UnixMilli()
	s.Coverage = maps.Clone(s.Coverage)
	gateway := s.Coverage["gateway"]
	gateway.Last = s.GatewayMS
	if s.Stop != 0 {
		gateway.Last = s.Stop
	}
	s.Coverage["gateway"] = gateway
	return s
}

func traceBatchBody(w http.ResponseWriter, q *http.Request, p string) (b traceBatch, ok bool) {
	// Bound both the upload and its expanded JSON before parsing. Only the
	// private SFU-to-Gateway connection uses plain JSON batches.
	if p != "livekit" {
		if q.Header.Get("Content-Type") != "application/gzip" {
			http.Error(w, "compressed batch required", 415)
			return
		}
		body := http.MaxBytesReader(w, q.Body, 4096)
		reader, err := gzip.NewReader(body)
		if err != nil {
			http.Error(w, "invalid compressed batch", 400)
			return
		}
		defer reader.Close()
		q.Body = reader
	}
	if !readTrace(w, q, &b, 128<<10) {
		return
	}
	if (p == "vehicle" && b.Component != "apollo" && b.Component != "sdk") || (p != "vehicle" && b.Component != "") ||
		len(b.Events) > 256 || !validViewingUUID(b.Instance) || b.Number == 0 || b.Number > 1<<52 || b.Drops > 1<<32 ||
		b.Clock.Local < 0 || b.Clock.Local > float64(maxTelemetryInteger) || b.Clock.Uncertainty < 0 || b.Clock.Uncertainty > 10000 ||
		b.Clock.Gateway < float64(traceNow().Add(-traceMaxClockAge).UnixMilli()) || b.Clock.Gateway > float64(traceNow().Add(10*time.Second).UnixMilli()) {
		http.Error(w, "invalid trace batch", 400)
		return
	}
	if p == "vehicle" {
		p = b.Component
	}
	for _, e := range b.Events {
		if !validTraceEvent(p, e) {
			http.Error(w, "invalid trace observation", 400)
			return
		}
	}
	return b, true
}

func (a *traceAPI) operator(w http.ResponseWriter, q *http.Request) {
	if !a.viewing.authorize(w, q, false) {
		return
	}
	vehicle, id := q.PathValue("vehicle_id"), q.PathValue("trace_id")
	claims := q.Context().Value("user").(*UserClaims)
	owner := viewingOwner(claims)
	op := path.Base(q.URL.Path)
	var b traceBatch
	var bind struct {
		Session  string `json:"session_id"`
		Instance string `json:"client_instance_id"`
	}
	if q.Method == "POST" && op == "browser" {
		var ok bool
		b, ok = traceBatchBody(w, q, "browser")
		if !ok {
			return
		}
	}
	if op == "bind" {
		if !readTrace(w, q, &bind, 512) {
			return
		}
		if !validViewingUUID(bind.Session) || !validViewingUUID(bind.Instance) {
			http.Error(w, "invalid binding", 400)
			return
		}
		session, err := controlRequestOwner(q, bind.Session)
		if err != nil || session.VehicleID != vehicle || session.ClientInstanceID != bind.Instance {
			http.Error(w, "control binding denied", 403)
			return
		}
	}
	canReadCommands := canControl(claims) && a.viewing.authorizer.Authorize(claims, vehicle, ControlPermission)
	a.store.mu.Lock()
	now := traceNow()
	a.store.sweep(now)
	r := a.store.traces[id]
	if r == nil || r.Vehicle != vehicle || r.owner != owner {
		a.store.mu.Unlock()
		http.NotFound(w, q)
		return
	}
	switch {
	case q.Method == "GET":
		if len(r.sessions) > 0 && !canReadCommands {
			a.store.mu.Unlock()
			http.Error(w, "control permission required", 403)
			return
		}
		if r.Stop == 0 || now.UnixMilli() < r.Stop+traceDrain.Milliseconds() {
			a.store.mu.Unlock()
			http.Error(w, "trace still recording or draining", 409)
			return
		}
		// No writer may enter after drain. Producers check the time under
		// this same lock, so the download can stream outside the lock.
		export := struct {
			Version int `json:"version"`
			traceStatus
			Events []json.RawMessage `json:"events"`
			Clocks []traceSample     `json:"clock_samples"`
		}{1, r.snapshot(), r.events, r.clocks}
		a.store.mu.Unlock()
		writeJSON(w, 200, export)
		return
	case op == "bind" && r.Stop == 0:
		if !canReadCommands {
			a.store.mu.Unlock()
			http.Error(w, "control permission required", 403)
			return
		}
		if len(r.sessions) >= 64 && !r.sessions[bind.Session] {
			a.store.mu.Unlock()
			http.Error(w, "trace binding limit", 403)
			return
		}
		r.sessions[bind.Session] = true
	case op == "renew" && r.Stop == 0:
		// Authenticate the participant against its current Redis lease outside the recording lock.
		participant := strings.TrimPrefix(r.Participant, "observer-")
		a.store.mu.Unlock()
		_, err := a.viewing.store.mutate(q.Context(), "token", vehicle, owner, participant)
		a.store.mu.Lock()
		now = traceNow()
		a.store.sweep(now)
		if errors.Is(err, errViewingGone) {
			r.stop(now, "viewing_ended")
		} else if err != nil {
			a.store.mu.Unlock()
			writeViewingError(w, err)
			return
		} else if r.Stop == 0 {
			r.lease = now.Add(traceLease)
		}
	case op == "stop":
		r.stop(now, "operator")
	case op == "browser":
		if !canReadCommands {
			for _, e := range b.Events {
				if e.Session != "" {
					a.store.mu.Unlock()
					http.Error(w, "control permission required", 403)
					return
				}
			}
		}
		if !r.ingest(now, "browser", b) {
			a.store.mu.Unlock()
			http.Error(w, "capture closed", 409)
			return
		}
	}
	status := r.snapshot()
	a.store.mu.Unlock()
	writeJSON(w, 200, status)
}

type traceTarget struct {
	ID          string   `json:"trace_id"`
	Vehicle     string   `json:"vehicle_id"`
	Participant string   `json:"participant"`
	Sessions    []string `json:"sessions"`
}

func (a *traceAPI) producer(w http.ResponseWriter, q *http.Request, p, vehicle string) {
	id := q.PathValue("trace_id")
	var b traceBatch
	if id != "" {
		var ok bool
		b, ok = traceBatchBody(w, q, p)
		if !ok {
			return
		}
	}
	a.store.mu.Lock()
	now := traceNow()
	a.store.sweep(now)
	if id == "" {
		targets := []traceTarget{}
		for _, r := range a.store.traces {
			if r.Stop == 0 && (vehicle == "" || r.Vehicle == vehicle) {
				targets = append(targets, traceTarget{r.ID, r.Vehicle, r.Participant, slices.Collect(maps.Keys(r.sessions))})
			}
		}
		a.store.mu.Unlock()
		writeJSON(w, 200, struct {
			Now     int64         `json:"gateway_ms"`
			Targets []traceTarget `json:"targets"`
		}{now.UnixMilli(), targets})
		return
	}
	r := a.store.traces[id]
	if r == nil || vehicle != "" && r.Vehicle != vehicle {
		a.store.mu.Unlock()
		http.NotFound(w, q)
		return
	}
	ok := r.ingest(now, p, b)
	a.store.mu.Unlock()
	if !ok {
		http.Error(w, "capture closed", 409)
		return
	}
	w.WriteHeader(204)
}

func (a *traceAPI) device(w http.ResponseWriter, q *http.Request) {
	if a.viewing.authorize(w, q, true) {
		a.producer(w, q, "vehicle", q.PathValue("vehicle_id"))
	}
}

func (a *traceAPI) livekit(w http.ResponseWriter, q *http.Request) {
	if len(a.sfuKey) < 32 || subtle.ConstantTimeCompare([]byte(q.Header.Get("Authorization")), []byte("Bearer "+a.sfuKey)) != 1 {
		http.Error(w, "forbidden", 403)
		return
	}
	a.producer(w, q, "livekit", "")
}

func registerTraces(mux *http.ServeMux, viewing *ViewingLeaseAPI) func() {
	(&traceAPI{viewing, &dashboardTraces, os.Getenv("TELEOP_TRACE_SFU_KEY")}).register(mux)
	done := make(chan struct{})
	go func() {
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		for {
			select {
			case <-done:
				return
			case <-tick.C:
				dashboardTraces.mu.Lock()
				dashboardTraces.sweep(traceNow())
				dashboardTraces.mu.Unlock()
			}
		}
	}()
	return func() { close(done) }
}

// Keep the Gateway reference continuous across wall-clock corrections.
var traceEpoch = time.Now()

func traceNow() time.Time { return traceEpoch.Add(time.Since(traceEpoch)) }
