# Tests

## Deployment and release contracts

```bash
python3 -m unittest discover -s tests -p test_deployment.py -v
python3 -m unittest discover -s tests -p test_release.py -v
```

These tests exercise configuration generation, shared source/prebuilt launch
ordering, architecture and image-ID validation, packaging contents, checksums,
failed-export cleanup and rejection before loading corrupted images.
Packaging Docker commands are mocked: passing these tests does not prove image
builds, offline deployment or ACME issuance. On an AMD64 build/test host, also
build the bundle, load it on a clean disposable host, run `./teleop all` and
`./teleop verify`, restart and verify again. Test real public domains separately.

## LAN split-DNS HTTPS acceptance

```bash
python3 tests/lan-deployment.py
# Or use an already-built, verified release image manifest:
python3 tests/lan-deployment.py --images /path/to/release-images.json
```

Requires Docker Compose v2 and either Go module network access for the Gateway
image build or a verified release manifest. The test creates an isolated Docker
network whose aliases stand in for the two internal DNS records. An independent
client verifies both names resolve to the test LAN address, rejects the private
CA by default, trusts it explicitly, calls Console and Casdoor over HTTPS, and
checks Gateway discovery/PKCE, CA download, and restart persistence. This does
not validate AdGuard DNS rewrites or router DHCP, query a real LAN resolver, or
exercise a real browser's cookie callback. It also does not test CA rollover, a
separate vehicle Go client, or public ACME issuance; those require dedicated
fixtures/environments.

## Remembered browser login

Use a disposable loopback deployment with its original generated administrator
and Playwright Chromium installed. From the repository root, run
`node frontend/scripts/browser-session-check.mjs "$STATE"` where `STATE` is
the private directory passed to `infra/scripts/deploy.py --local --state`.
The test uses a temporary browser profile and signs out after checking both
portals across reload and restart. The Gateway's `TestBrowserSession` exercises
concurrent rotation and simulated Redis expiration.

## Managed authentication acceptance

```bash
python3 tests/casdoor-contract.py
python3 tests/managed-auth-chain.py
```

Requires Docker and Linux host networking, plus Go 1.24 or the `golang:1.24`
image. Both runners create uniquely named disposable services on loopback,
never use production credentials or modify the Compose deployment, and clean
their containers on exit. Docker fallback caches Go dependencies under the
ignored C++ build directory. The opt-in Go tests skip in ordinary unit runs.

The Casdoor runner pins `casbin/casdoor:v4.25.0`. It verifies management
credentials in Basic headers (not URLs), person/application creation and
reconciliation, actual public-client S256 PKCE, incorrect verifier/code replay,
independent vehicle client credentials, scope/secret rejection and rotation.
Actual provider JWTs pass through the production Gateway JWKS verifier and
PostgreSQL subject binding/role enforcement. It uses disposable SQLite for
Casdoor and PostgreSQL for Gateway; it does not migrate Casdoor's deployed DB.
The same runner starts actual Gateway HTTP onboarding routes, configures
Casdoor's native Email provider against a loopback SMTP sink, consumes the
invitation verification code, completes native account recovery with browser
cookie continuity from the actual delivered setup link and performs a new
email/password public S256 PKCE login. It verifies default no-vehicle authority,
later explicit selected authorization, generated organization/number/random
vehicle IDs and idempotent submissions without stopping a live
RTC reader. The test redeems a one-time ticket directly, obtains OAuth credentials
and verifies identity/vehicle mapping before reporting completion. The retired
mixed-configuration Python installer is not invoked. Explicit recovery rotates a
previously delivered secret; ticket replay is rejected.
It additionally exercises signed device-code registration, manager lookup and
approval, actual per-device OAuth provisioning, key-bound credential redemption
and lost-response retry, exact Gateway vehicle matching and installation
confirmation. PostgreSQL Gateway tests cover replay/expiry/denial, code refresh
without rebinding, cross-organization rejection and rejection of device-bound
tickets at the bearer-only installer.
It does not prove production email delivery, camera/actuation readiness, or
an existing deployment using another version.

The real Apollo C++ bootstrap can also exercise the Gateway wire contract:

```bash
cd teleop-gateway
TZ=UTC \
AUTHZ_POSTGRES_TEST_DSN='<disposable PostgreSQL DSN>' \
VEHICLE_BOOTSTRAP_TEST_BINARY='/absolute/path/to/vehicle_bootstrap' \
go test ./internal/gateway -run 'TestPostgresVehicleBootstrap(Client|DenialAndExpiry)$' -count=1 -v
```

Run this in an isolated root test container with Go 1.24, a compatible bootstrap
binary and disposable PostgreSQL. Keep the test Gateway on UTC, matching the
deployed Gateway's UTC expiry timestamps. It creates protected temporary configuration
and state directories without a name, serial, or platform, approves registration
with an administrator-entered name, verifies credential persistence
and installation acknowledgment, then checks OAuth outages, wrong vehicle mapping,
same-identity `invalid_client` recovery, denied restarts, server-simulated expiry
and graceful cancellation without readiness. OAuth responses are synthetic here.
Never supply a production database DSN.

For the continuous real-C++/real-Casdoor chain, run from the repository root:

```bash
VEHICLE_BOOTSTRAP_TEST_BINARY='/absolute/path/to/vehicle_bootstrap' \
python3 tests/casdoor-contract.py
```

This opt-in uses an isolated root Go container and a host-compatible Linux
x86-64 bootstrap binary; it does not require running the host command as root.
It validates actual OAuth `teleop:vehicle` grants and Gateway JWT/JWKS enforcement,
discards the first successful credential response and installation acknowledgment,
restarts the vehicle client, and finishes administrator-approved same-vehicle
credential recovery. Recovery is rejected outside safely drained maintenance,
the old secret cannot obtain a new grant, and credential/state permissions remain
`0600`. It waits the actual **eleven-minute** Gateway quiet window without
advancing a test clock; allow about fifteen minutes plus cold downloads.
Only the disposable fixture's initially issued browser/device tokens are extended
to thirty minutes for that wait. The ordinary Casdoor invocation above remains supported without the C++
binary. No teleop process, systemd unit, existing service or real vehicle is started.

Installer rejection and filesystem checks can also run without services:

```bash
python3 -m unittest discover -s tests -p test_vehicle_auth_installer.py
```

The RTC runner pins `livekit/livekit-server:v1.13.11`. It verifies a real
WebSocket upgrade/join, server-issued reconnect-token signature/expiry,
maintenance rejection for old and refreshed tokens, actual RoomService drain,
and PostgreSQL quiet state across runtime reconstruction. It waits the actual
**11-minute interval**, without advancing a test clock. Allow about 15 minutes
plus cold dependency downloads. It verifies signaling/authorization, not
camera media, physical control, or an external production proxy topology.

## Component unit tests

- Gateway unit tests: `cd teleop-gateway && go test ./...`
- Shared state-machine tests: `npm --prefix packages/teleop-shared test`
- Frontend unit tests: `cd frontend && npm test`
- Vehicle C++ SDK & Apollo Teleop tests live in `apollo-base`:
  - `cd /apollo/data/sdk-kit && bazel test //...`
  - `cd /apollo && bazel test //modules/teleop/... //modules/guardian/... //modules/canbus:canbus_test`
  - [Front and rear camera checks](../infra/apollo/rectification/README.md#verify-with-synthetic-frames)
    exercise device routing, overlay alignment, Jetson NVMM and x86 NVENC with synthetic frames.

With a shared `AUTHZ_POSTGRES_TEST_DSN`, use `go test -p 1 ./...` or separate
databases per package: the managed Gateway instance lock is database-wide,
so isolated schemas alone do not isolate simultaneous package fixtures.
`TestPostgresDeviceEnrollmentConcurrentFleet` exercises 100 simulated devices
sharing a loopback source, simultaneous same-request retries, pending progress,
and per-device poll throttling using actual Ed25519 proofs and PostgreSQL.
This is not a production fleet-size or cellular-network performance claim.

## Platform mock contracts

Run from the repository root, with frontend dependencies already installed:

```bash
python3 -m venv /tmp/remote-infra-contract-venv
/tmp/remote-infra-contract-venv/bin/pip install -r tests/platform-contract-requirements.txt
PLATFORM_PYTHON=/tmp/remote-infra-contract-venv/bin/python bash tests/platform-contract.sh
```

Requires Go 1.24 or Docker (`golang:1.24`), Node, frontend dependencies and a
Python Draft 2020-12 JSON Schema validator. `PLATFORM_PYTHON` selects an isolated
interpreter; it defaults to `python3`. Docker users may set
`PLATFORM_GO_CACHE_DIR` to an existing writable directory to reuse Go caches.
No live Gateway, Redis, LiveKit, vehicle credentials or real vehicle is needed.

Synthetic device packets exercise the actual Gateway HTTP middleware, payload
validation, Redis-compatible test server and SQLite store. Actual response JSON
is then passed through frontend Zod parsers and freshness/history assertions,
followed by published JSON Schema validation. Temporary JSON is removed on exit.
This tests data contracts, not rendered-browser behavior or physical safety.

The 16 HTTP scenarios cover no data, driving/parking/reverse, error occurrence,
missing/stale samples not resolving errors, future clocks, explicit recovery,
all six Mission statuses, offline retained values and stream restart/history
gaps. Wrong-device/tenant and malformed input rejection are also checked.
The same runner validates 20 frontend snapshots across ten explicit preview
scenarios. Existing Gateway and frontend suites additionally exercise duplicate/
out-of-order packets, SQL partial-failure recovery, viewing expiry/cancellation,
independent Rooms and pending-handover fences.

## Dashboard trace simulation

Use the pinned, patched LiveKit binary and the Apollo test-only `//modules/teleop:trace_simulator` target with the [vehicle tracing patches](../docs/dashboard-trace.md#deployment-and-retention). The simulator uses generated camera frames, the actual SDK worker, a test Cyber writer, and synthetic chassis and Guardian handover evidence. All endpoints run on loopback. The Python runner needs Playwright, Chrome or Chromium, Go and the installed frontend dependencies.

```sh
python3 tests/trace-simulation.py --livekit /path/to/livekit-server \
  --upstream-livekit /path/to/unmodified-livekit-server \
  --simulator /path/to/bazel-bin/modules/teleop/trace_simulator \
  --chrome /path/to/chrome --output /tmp/dashboard-trace-results
```

Pass the unmodified binary from the same pinned revision to check mixed-version coverage and observer reconnection. The steady-state comparison waits for video and for the observer to see the controller join the room roster. Single, three and four-camera runs exercise the live Debug readouts, recording controls and JSON download. Each run compares eight-second windows with tracing off and on. The fixture records timestamps, producer names and byte counts in `uploads.tsv` to estimate HTTP upload rates without retaining headers or request bodies. The runner checks complete per-camera paths, a signed command with its returned ACK, replay rejection, confirmed handover, and watchdog faults during the recording comparison. [Trace format and build revisions](../docs/dashboard-trace.md)
