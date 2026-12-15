# Dashboard trace

Open a vehicle’s live workbench, wait for the viewing connection, then choose **开始追踪** (Start trace). **停止追踪** (Stop trace) closes the recording interval. Keep the workbench open while it prepares the file. When **下载追踪** (Download trace) becomes a link, select it to save the version 1 JSON file. If the transfer fails, **重试准备追踪文件** (Retry preparing trace file) fetches the stopped recording again. Recent diagnostics remain available in the control panel.

A recording belongs to one operator, organization, vehicle and viewing participant. The browser binds each control session through its Gateway-issued session ID and its client instance ID. A viewer can record camera observations. Downloading command details requires the same owner and current control permission. The trace contains timing, identifiers and enumerated outcomes. Each producer selects these fields before upload. The Gateway applies a second allowlist at ingestion.

The workbench shows each producer’s coverage and drop count. The export also counts observations discarded outside the recording interval under `outside_window`. An older vehicle can show both Apollo and SDK coverage missing, or just one if its component and worker builds differ. An upstream LiveKit image leaves LiveKit coverage missing. An instrumented producer can be ready before its first observation. A missing hop can also indicate an unsupported browser callback, packet loss, a restart or a queue drop.

## Reading the file

The top-level interval uses Gateway milliseconds. Each observation has a local timestamp, producer and clock domain. Each process or browser instance has its own domain. A stopped trace can contain later-arriving observations whose calibrated time interval overlaps the recording window. Array order reflects ingestion. Source capture stamps, RTP clocks and process clocks use different units.

Use the reader to inspect a particular displayed frame, control sequence or handover.

```sh
python3 infra/scripts/read-trace.py trace.json --frame 42
python3 infra/scripts/read-trace.py trace.json --session "$session_id" --sequence 19
python3 infra/scripts/read-trace.py trace.json --session "$session_id"
```

- For a displayed frame, start with its browser `frame_id`. The subscriber RTP timestamp and track SID identify candidate SFU egress records. SFU ingress and egress share the publisher RTP timestamp, publisher SSRC, stream generation and track SID. The SFU reads the numeric publisher stamp from the LiveKit marker trailer. That stamp and camera join the source observations. Browser callback generation counts track objects locally. SFU generation identifies its RTP packet-cache generation.
- For native encoded video, `source_stamp_us` preserves the wall-time marker at capture ingestion, with `source_clock` set to `vehicle_realtime`. The distinct `capture_ms` with `vehicle_monotonic` identifies the mapped GStreamer source timestamp when available. Simulation uses generated-frame monotonic microseconds for the marker. A browser-estimated capture timestamp is identified separately. Rows with missing timestamps survive export.
- A dispatch links to the last displayed frame ID per camera. Control stages carry the session, revision and attempted sequence when known. Feedback carries the cumulative `accepted_sequence` and receiver instance. Repeated ACKs stay in the file. Select an attempted sequence to see its validation result. A vehicle handover uses a separate HTTP path and session revision. If multiple revisions or receiver instances match the query, select them with `--revision` and `--receiver`.
- The reader computes exact local-clock differences between unique adjacent observations. Across processes it uses the closest RTT sample within 15 seconds, half the calibration RTT plus one millisecond of timer uncertainty, and an assumed maximum 1,000 ppm clock drift. Ambiguous matches and unmatched records remain visible. Reported bounds can include zero when clock uncertainty exceeds the hop duration.

## Deployment and retention

Build the Gateway and frontend from this checkout. Build the LiveKit image with `infra/livekit/Dockerfile`. It pins upstream revision `4b9f2f75ed3bd0cb66fd38a3446a0a1ddc81fc2c` and applies the SFU trace patch. The Compose generator configures the private Gateway URL and SFU credential on the two backend services. The existing release packager includes the patched binary.

Apply the Apollo patch to source revision `7ed0db67bd4b20c2f0f9fe5c415a0a344b8a3c1b` and the SDK-Kit patch to revision `8d3635bf19b811a0716166442a706b98e62ac5ab` in its nested checkout. Build the Teleop component and media worker together using the local SDK module override.

```sh
git -C "$apollo" apply "$remote_infra/infra/apollo/apollo-dashboard-trace.patch"
git -C "$apollo/data/sdk-kit" apply "$remote_infra/infra/apollo/sdk-kit-dashboard-trace.patch"
cd "$apollo"
bazel build --config=dev --lockfile_mode=off --override_module=wheelos_sdk_kit="$PWD/data/sdk-kit" \
  //modules/teleop:libteleop_component.so //modules/teleop:vehicle_media_worker
```

The single-Gateway Compose deployment stores active traces in process memory. It caps each recording at 10 minutes or 32 MiB, uses a 30-second renewable lease, and drains for up to three seconds. The Gateway retains stopped traces for 15 minutes and holds at most 16 recordings. Restarting the Gateway clears its in-memory traces. The workbench fetches the final file into the current session after drain. Closing the workbench releases that browser copy.

## Wire contract

All operator operations use the standard bearer and organization headers under `/api/vehicles/{vehicle_id}/traces`.

| Method and suffix | Request | Result |
| --- | --- | --- |
| POST collection | `viewing_session_id` | Recording status and Gateway clock sample |
| POST /{id}/renew | Empty | Status, also available after automatic stop |
| POST /{id}/bind | `session_id`, `client_instance_id` | Adds a verified control-session binding |
| POST /{id}/browser | Browser batch | Coverage, drops and latest state |
| POST /{id}/stop | Empty | Frozen interval and stop reason |
| GET /{id} | Empty | Versioned download after drain, HTTP 409 while active or draining |
| GET /vehicle/active | Vehicle-self bearer | Target trace IDs, participants, authorized session IDs and clock sample |
| POST /{id}/vehicle | Vehicle-self batch with `component` set to `apollo` or `sdk` | HTTP 204 |

The SFU polls `GET /internal/traces/livekit` and posts batches to `/internal/traces/livekit/{id}` over the internal Compose network. Each batch includes a process instance UUID, increasing batch number, clock calibration, drop count and up to 256 observations. A repeated batch number is idempotent within a producer instance.

## Simulation verification

On 2026-12-10 the ARM64 Apollo simulator, SDK media worker, instrumented LiveKit server, Gateway and headless Chrome produced browser downloads with 4,560 observations for one camera and 6,919 for three. The reader reconstructed all five stages for a displayed frame from each camera. Both downloads contained a signed neutral command, a successful test Cyber write, its returned cumulative ACK, a separately rejected replay, and a confirmed handover. The producers reported zero trace drops.

Each measurement covered eight seconds at the normal 20 Hz control cadence with generated video at 30 fps per camera. The browser and SFU ran on macOS, with loopback RTC over TCP forwarded to the isolated simulator on the vehicle host.

| Cameras | Recording | Browser video drops / total frames | Median dispatch preparation | Median dispatch to ACK | Control faults |
|---|---|---:|---:|---:|---:|
| 1 | Off | 4 / 239 | 0.3 ms | 19.6 ms | 0 |
| 1 | On | 5 / 240 | 0.3 ms | 21.8 ms | 0 |
| 3 | Off | 278 / 720 | 0.3 ms | 24.0 ms | 0 |
| 3 | On | 289 / 720 | 0.3 ms | 27.6 ms | 0 |

Three-camera playback dropped frames in both sampling windows. Earlier cold-join attempts also hit the first-command ACK deadline with recording off. The steady-state comparison waited for the observer to receive the controller’s room roster update. Production control deadlines were unchanged.

A separate run used the unmodified pinned LiveKit server. The downloaded file showed missing LiveKit coverage, retained the vehicle and browser observations, and recorded two browser track generations across an observer reconnect.
