# Client video statistics and end-to-end traces

Open **调试视图** during live viewing or driving. **客户端视频** shows the client’s received bitrate and decoded dimensions for each subscribed camera, including the rear center. Each row samples the local WebRTC receiver once per second while Debug is open. Bitrate uses the change in inbound video payload bytes divided by the actual sample interval. Dimensions come from `frameWidth` and `frameHeight`. A dash means the measurement is unavailable or a new counter baseline is needed. These local measurements require no additional network traffic and work with tracing disabled.

## Record a session

1. After the viewing connection opens, select **开始追踪** in **端到端链路追踪**. Wait for the required producers to show **已就绪** before the event of interest. Discovery can take several seconds.
2. Close Debug if desired. Recording continues while the viewing lease and the trace lease are valid. Reopen Debug and select **停止追踪**. Allow about three seconds for queued observations.
3. When bandwidth permits, choose **准备追踪文件** to fetch the stopped recording, then **下载追踪** to save the JSON. Retry preparation if it fails. Save before leaving the workbench or starting another recording. The separate recent-diagnostics export remains available.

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
- A dispatch links to the last displayed frame ID per visible camera. The hidden center feed remains attached during gear changes and can contribute frame callbacks. Control stages carry the session, revision and attempted sequence when known. Feedback carries the cumulative `accepted_sequence` and receiver instance. Repeated ACKs stay in the file. Select an attempted sequence to see its validation result. A vehicle handover uses a separate HTTP path and session revision. If multiple revisions or receiver instances match the query, select them with `--revision` and `--receiver`.
- The reader computes exact local-clock differences between unique adjacent observations. Across processes it uses the closest RTT sample within 15 seconds, half the calibration RTT plus one millisecond of timer uncertainty, and an assumed maximum 1,000 ppm clock drift. Ambiguous matches and unmatched records remain visible. Reported bounds can include zero when clock uncertainty exceeds the hop duration.

## Deployment and retention

Build the Gateway and frontend from this checkout. Build the LiveKit image with `infra/livekit/Dockerfile`. It pins upstream revision `4b9f2f75ed3bd0cb66fd38a3446a0a1ddc81fc2c` and applies the SFU trace patch. The Compose generator configures the private Gateway URL and SFU credential on the two backend services. The existing release packager includes the patched binary.

Apply the Apollo patch to source revision `ff2c7caa09839d8b0d9d8e1575d5a1a5a10f5957` and the SDK-Kit patch to revision `21fcc0ee458d4bfa91195dae9943fec42257e03b` in its nested checkout. The equivalent vehicle commits are `df884b7a12` and `b5b7a28`, respectively. The SDK build needs zlib. Build the Teleop component and media worker together using the local SDK module override.

```sh
git -C "$apollo" apply "$remote_infra/infra/apollo/apollo-dashboard-trace.patch"
git -C "$apollo/data/sdk-kit" apply "$remote_infra/infra/apollo/sdk-kit-dashboard-trace.patch"
cd "$apollo"
bazel build --config=dev --lockfile_mode=off --override_module=wheelos_sdk_kit="$PWD/data/sdk-kit" \
  //modules/teleop:libteleop_component.so //modules/teleop:vehicle_media_worker
```

The single-Gateway deployment keeps up to 16 recordings in process memory, with one active recording per vehicle. A 30-second renewable lease stops abandoned recordings. Stopped recordings expire after 15 minutes. Restarting the Gateway clears them. The browser releases its prepared copy on exit.

Recording continues past ten minutes. The latest 31 MiB of serialized events and up to 4,096 clock samples are retained, leaving room for status and calibration in a roughly 32 MiB download. The interval spans the whole recording. Check `evicted_events` for history that rolled out. Early frame references can outlive the corresponding observations. Missing clock samples leave cross-clock timing unavailable.

## Bandwidth controls

- The browser and each of the two vehicle processes send at most one gzip batch per 800 ms cycle. Each request body is capped at 4,096 bytes. This bounds sustained batch payloads at 40.96 kbps for the client and 81.92 kbps for both vehicle processes combined. HTTP headers, discovery, lease operations, transport and retransmission overhead are additional.
- The Gateway enforces both the compressed limit and a 128 KiB decoded limit. Older uncompressed vehicle reporters receive no targets. Build both vehicle processes with this SDK to enable their coverage.
- The vehicle reporters use bounded queues, nonblocking offers and background HTTP. Under pressure they discard trace observations. They poll every two seconds when idle. The browser keeps a bounded queue and one batch in flight. Retries reuse its batch number. The SFU uploads inside the private backend network. Trace batches never travel over the control data channel or as camera frames.
- Stopping a recording fetches only status. The separate manual download can use significant downstream bandwidth. Defer it until control is released. On a saturated link even small diagnostic uploads can contend with video. Stop recording if the session lacks spare capacity.

## Wire contract

All operator operations use the standard bearer and organization headers under `/api/vehicles/{vehicle_id}/traces`.

| Method and suffix | Request | Result |
| --- | --- | --- |
| POST collection | `viewing_session_id` | Recording status and Gateway clock sample |
| POST /{id}/renew | Empty | Status, also available after automatic stop |
| POST /{id}/bind | `session_id`, `client_instance_id` | Adds a verified control-session binding |
| POST /{id}/browser | Browser batch, `application/gzip` | Coverage, drops and latest state |
| POST /{id}/stop | Empty | Frozen interval and stop reason |
| GET /{id} | Empty | Versioned download after drain, HTTP 409 while active or draining |
| GET /vehicle/active-gzip | Vehicle-self bearer | Target trace IDs, participants, authorized session IDs and clock sample |
| POST /{id}/vehicle | Vehicle-self `application/gzip` batch with `component` set to `apollo` or `sdk` | HTTP 204 |

The SFU polls `GET /internal/traces/livekit` and posts batches to `/internal/traces/livekit/{id}` over the internal Compose network. Each batch includes a process instance UUID, increasing batch number, clock calibration, drop count and up to 256 observations. A repeated batch number is idempotent within a producer instance.

## Simulation verification

The [loopback test](../tests/README.md#dashboard-trace-simulation) runs the Gateway and pinned LiveKit with headless Chrome and an isolated ARM64 Apollo simulator. It uses generated video, signed neutral commands at 20 Hz and a test writer. No hardware commands are sent. It exercises Debug, drawer close and reopen, browser download, per-camera paths, command and cumulative ACK paths, replay rejection and confirmed handover. A separate unpatched LiveKit run checks missing coverage and observer reconnect.

On 2026-12-21 the simulator ran on the vehicle host over loopback TCP forwarded to the test machine. All tiles were visible. Each pair below covers eight seconds off followed by eight seconds on. All three recordings contained complete frame paths for every camera, command and ACK paths, and handover. There were zero control faults and zero producer-reported trace drops.

| Cameras | Vehicle trace upload, kbps | Browser trace upload, kbps | Received video, Mbps off → on | Dropped video frames off → on | Median ACK, ms off → on | p95 ACK, ms off → on |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 35.13 | 21.51 | 1.509 → 1.503 | 0/240 → 0/240 | 14.0 → 14.35 | 23.06 → 26.17 |
| 3 | 51.10 | 28.15 | 3.577 → 3.614 | 1/720 → 4/720 | 14.2 → 15.0 | 24.56 → 23.57 |
| 4 | 57.65 | 30.32 | 3.707 → 3.622 | 27/960 → 18/960 | 16.3 → 19.1 | 44.09 → 45.46 |

Upload estimates include HTTP request headers and discovery with fixture credentials. Idle discovery was 1.4 kbps per vehicle and the browser sent no trace traffic before Start. The two upload columns use different links. The four-camera vehicle trace upload was about 1.6% of the received video payload rate. Production credentials, TLS, packet overhead, retransmissions and network contention can change the result. These short runs measure the cost on the test setup and cannot establish a latency guarantee on a constrained vehicle link.
