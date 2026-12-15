# Shared teleoperation state machines

Transport-free input intent, keyboard scheduling, gamepad mapping and
camera-view intent. The primary React frontend depends on this local package.
It has no Gateway client, session lease, signing key, v1/v2 wire encoder,
session safety policy or vehicle writer. Window/page interruption only disarms
local input here; the frontend owns control-session release and fault policy.
The React adapter maps LT presses to the next gear in N → D → R → N and
normalized pedal and steering values to the signed v2 contract. A fresh RT
press requests or releases a session, X requests takeover, and RB requests a
standby Guardian reset. These actions work before driving is enabled. The
frontend checks eligibility at the time of the press. B takes priority for an
emergency stop. A confirmed controller activates at neutral after takeover or
recovery. The caller supplies the propulsion direction
from fresh chassis feedback. An unknown direction inhibits throttle. Service
braking is available in every gear.

```bash
npm ci --prefix packages/teleop-shared
npm --prefix packages/teleop-shared test
```

The React build runs the shared build before type-checking and bundles the
result. Build the frontend Dockerfile with the repository root as context.
See [release capabilities](../../docs/compatibility.md) and
[payload schemas](../../api/schemas/) for the browser/server contracts.
