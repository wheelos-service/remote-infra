package gateway

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestTraceScopesAndAllowlist(t *testing.T) {
	f := newControlContextFixture(t)
	viewing := &ViewingLeaseAPI{&ViewingLeaseStore{f.client}, f.api.registry, f.api.authorizer, f.api.identities}
	viewing.register(f.mux)
	store := traceStore{traces: map[string]*recording{}}
	a := traceAPI{viewing, &store, strings.Repeat("a", 32)}
	a.register(f.mux)
	const path = "/api/vehicles/car-2/traces"
	post := func(path, body string, want int) {
		t.Helper()
		var compressed bytes.Buffer
		z := gzip.NewWriter(&compressed)
		z.Write([]byte(body))
		z.Close()
		request := httptest.NewRequest("POST", path, &compressed)
		request.Header.Set("Content-Type", "application/gzip")
		request.Header.Set("Authorization", "Bearer controller")
		response := httptest.NewRecorder()
		f.mux.ServeHTTP(response, request)
		if response.Code != want {
			t.Fatalf("trace batch returned %d, want %d: %s", response.Code, want, response.Body.String())
		}
	}
	sid := uuid.NewString()
	f.request(t, "POST", path, "controller", fmt.Sprintf(`{"viewing_session_id":%q}`, sid), 409)
	var view ViewingLease
	w := f.request(t, "POST", "/api/vehicles/car-2/viewing/acquire", "controller", fmt.Sprintf(`{"request_id":%q,"client_instance_id":%q}`, sid, sid), 200)
	if err := json.Unmarshal(w.Body.Bytes(), &view); err != nil {
		t.Fatal(err)
	}
	start := fmt.Sprintf(`{"viewing_session_id":%q}`, view.ViewingSessionID)
	var status traceStatus
	w = f.request(t, "POST", path, "controller", start, 200)
	if err := json.Unmarshal(w.Body.Bytes(), &status); err != nil || status.ID == "" {
		t.Fatal("missing trace", err)
	}
	base := path + "/" + status.ID
	// Give two other principals vehicle access. Trace ownership must still hold.
	for _, name := range []string{"denied", "wrongtenant"} {
		c := authenticator.(telemetryTestAuthenticator)[name]
		f.api.authorizer.entries = append(f.api.authorizer.entries, VehicleACL{UserID: c.Name, TenantID: c.Organization, VehicleID: "car-2", Permissions: []VehiclePermission{ObservePermission}})
		f.request(t, "POST", path, name, start, 403)
		for _, op := range []string{"renew", "stop"} {
			f.request(t, "POST", base+"/"+op, name, "", 404)
		}
		f.request(t, "GET", base, name, "", 404)
	}
	f.request(t, "GET", path+"/vehicle/active-gzip", "device1", "", 403)
	f.request(t, "GET", path+"/vehicle/active-gzip", "controller", "", 403)
	f.request(t, "GET", "/internal/traces/livekit", "device2", "", 403)
	f.request(t, "GET", base, "controller", "", 409)
	inst := uuid.NewString()
	zero := uint32(0)
	b := traceBatch{Instance: inst, Number: 1, Clock: traceClock{Local: 1, Gateway: float64(status.Start), Uncertainty: 1}, Events: []traceEvent{{Stage: "frame.presented", Local: 1, Camera: "rear-center", TargetRTP: &zero}}}
	send := func(b traceBatch) string { raw, _ := json.Marshal(b); return string(raw) }
	f.request(t, "POST", base+"/browser", "controller", send(b), 415)
	post(base+"/browser", send(b)+strings.Repeat(" ", 128<<10), 400)
	// Valid JSON and a small decoded body can still exceed the wire budget.
	random := rand.New(rand.NewPCG(1, 2))
	var padding strings.Builder
	for i := 0; i < 60000; i++ {
		padding.WriteByte(" \t\n\r"[random.IntN(4)])
	}
	post(base+"/browser", send(b)+padding.String(), 400)
	post(base+"/browser", strings.Replace(send(b), `"stage"`, `"command":{"steering":1},"stage"`, 1), 400)
	post(base+"/browser", send(b), 200)
	post(base+"/browser", send(b), 200)
	b.Number++
	b.Events = []traceEvent{{Stage: "feedback.processed", Session: uuid.NewString(), Local: 2}}
	post(base+"/browser", send(b), 200)
	if len(store.traces[status.ID].events) != 1 {
		t.Fatal("duplicate or unowned event retained")
	}
	f.request(t, "POST", base+"/stop", "controller", "", 200)
	f.request(t, "GET", base, "controller", "", 409)
	store.traces[status.ID].Stop -= traceDrain.Milliseconds() + 1
	w = f.request(t, "GET", base, "controller", "", 200)
	if !strings.Contains(w.Body.String(), `"subscriber_rtp":0`) || strings.Contains(w.Body.String(), b.Events[0].Session) {
		t.Fatal("incorrect export")
	}
	post(base+"/browser", send(b), 409)
}

func TestTraceDurationBytesDrainExpiry(t *testing.T) {
	now := time.Now()
	store := traceStore{traces: map[string]*recording{}}
	r := store.start(now, "a", "x", "observer-a")
	store.sweep(now.Add(traceLease))
	if r.Reason != "lease_expired" || r.Stop != now.Add(traceLease).UnixMilli() {
		t.Fatal(r.traceStatus)
	}
	store.sweep(now.Add(traceLease + traceRetention))
	if len(store.traces) != 0 {
		t.Fatal("expired recording retained")
	}
	r = store.start(now, "a", "x", "observer-a")
	r.lease = now.Add(time.Hour)
	store.sweep(now.Add(30 * time.Minute))
	if r.Stop != 0 || store.start(now, "a", "x", "observer-a") != r || store.start(now, "a", "z", "observer-z") != nil {
		t.Fatal("an active recording must continue without multiplying uploads")
	}
	r = store.start(now, "a", "x", "observer-a")
	r.stop(now.Add(time.Second), "operator")
	b := traceBatch{Number: 1, Instance: uuid.NewString(), Clock: traceClock{0, float64(now.UnixMilli()), 0}, Events: []traceEvent{{Stage: "frame.ingress", Camera: "left", Local: 500}, {Stage: "frame.ingress", Camera: "left", Local: 2000}}}
	if !r.ingest(now.Add(2*time.Second), "livekit", b) || len(r.events) != 1 || r.Coverage["livekit"].OutsideWindow != 1 || r.Coverage["livekit"].Drops != 0 {
		t.Fatal("drain accepted late frame or lost buffered frame")
	}
	r = store.start(now, "b", "y", "observer-b")
	r.size = traceLimit - 1
	r.events = []json.RawMessage{make([]byte, r.size-1)}
	r.ingest(now, "livekit", b)
	if r.Stop != 0 || r.Evicted != 1 || len(r.events) != 2 || r.size > traceLimit {
		t.Fatal(r.traceStatus)
	}
}

func TestTraceRejectsTrailingJSON(t *testing.T) {
	w := httptest.NewRecorder()
	q := httptest.NewRequest("POST", "/", strings.NewReader(`{}{}`))
	if readTrace(w, q, &traceBatch{}, 10) {
		t.Fatal("accepted trailing object")
	}
}

// Used by tests/trace-simulation.py with a disposable loopback SFU and simulator.
func TestDashboardTraceServer(t *testing.T) {
	dir := os.Getenv("DASHBOARD_TRACE_FIXTURE")
	if dir == "" {
		t.Skip("requires the browser and vehicle trace simulation runner")
	}
	f := newControlChainFixture(t)
	t.Setenv("SIMULATED_CONTROL_VEHICLES_JSON", "[]")
	t.Setenv("NATIVE_BENCH_VEHICLES_JSON", `["car-2"]`)
	viewing := &ViewingLeaseAPI{&ViewingLeaseStore{f.client}, f.api.registry, vehicleAuthorizer, f.api.identities}
	(&traceAPI{viewing, &dashboardTraces, os.Getenv("TELEOP_TRACE_SFU_KEY")}).register(f.mux)
	f.mux.Handle("GET /lab/", http.StripPrefix("/lab", http.FileServer(http.Dir(filepath.Join(dir, "web")))))
	// Count sizes only. Do not log request headers or bodies.
	stats, err := os.Create(filepath.Join(dir, "uploads.tsv"))
	if err != nil {
		t.Fatal(err)
	}
	defer stats.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		if strings.Contains(q.URL.Path, "/traces/") && !strings.HasPrefix(q.URL.Path, "/internal/") {
			producer := "browser"
			if strings.HasSuffix(q.URL.Path, "/vehicle") || strings.HasSuffix(q.URL.Path, "/active-gzip") {
				producer = "vehicle"
			}
			size := int64(len(q.Method) + len(q.RequestURI) + len(q.Proto) + len(q.Host) + 14)
			for key, values := range q.Header {
				for _, v := range values {
					size += int64(len(key) + len(v) + 4)
				}
			}
			fmt.Fprintf(stats, "%d\t%s\t%d\t%d\n", time.Now().UnixMilli(), producer, q.ContentLength, size+q.ContentLength)
		}
		f.mux.ServeHTTP(w, q)
	}))
	defer server.Close()
	if err := os.WriteFile(filepath.Join(dir, "address"), []byte(server.URL), 0600); err != nil {
		t.Fatal(err)
	}
	until := time.Now().Add(3 * time.Minute)
	for last := time.Now(); time.Now().Before(until); {
		if _, err := os.Stat(filepath.Join(dir, "stop")); err == nil {
			return
		}
		time.Sleep(100 * time.Millisecond)
		now := time.Now()
		f.redis.FastForward(now.Sub(last))
		last = now
	}
	t.Fatal("runner timeout")
}
