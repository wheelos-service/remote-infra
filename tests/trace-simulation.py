"""Run the camera layouts against disposable Gateway, SFU and vehicle processes."""
import argparse
import contextlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import socket
import statistics
import subprocess
import tempfile
import time

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("trace_reader", ROOT / "infra/scripts/read-trace.py")
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@contextlib.contextmanager
def process(argv, log, **options):
    with log.open("w") as output:
        child = subprocess.Popen(argv, stdout=output, stderr=subprocess.STDOUT, **options)
        try:
            yield child
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


def verify(data, count):
    trace = data["trace"]
    events = trace["events"]
    if data.get("error"):
        raise AssertionError(data["error"])
    producers = {
        "sdk": ("frame.capture", "frame.published", "command.received", "feedback.sent"),
        "apollo": ("command.validated", "command.cyber_published", "feedback.created", "handover.submitted"),
        "livekit": ("frame.ingress", "frame.egress", "command.ingress", "command.forwarded", "feedback.ingress", "feedback.forwarded"),
        "browser": ("frame.presented", "command.created", "command.dispatched", "feedback.received", "feedback.processed", "handover.observed"),
        "gateway": ("handover.received", "handover.outcome"),
    }
    for e in events:
        assert e["stage"] in producers[e["producer"]], (e["stage"], e["producer"])
        if e["stage"] in ("frame.capture", "frame.published"):
            assert e["source_clock"] == "vehicle_monotonic" and e["source_stamp_us"] > 0
    displayed = {e["frame_id"] for e in events if e["stage"] == "frame.presented"}
    assert any(len(frames) == min(count, 3) and "rear-center" not in frames and displayed.issuperset(frames.values())
               for e in events if e["stage"] == "command.dispatched" for frames in [e.get("displayed_frames", {})])
    complete = set()
    for e in events:
        if e["stage"] == "frame.presented" and e["camera"] not in complete:
            if not reader.report(trace, frame=e["frame_id"])["missing"]:
                complete.add(e["camera"])
    assert len(complete) == count, ("missing full camera paths", complete)
    received = {(e["session_id"], e["sequence"]) for e in events if e["stage"] == "command.cyber_published"}
    assert any(not reader.report(trace, session=s, sequence=n)["missing"] for s, n in received), "missing command/ACK path"
    assert any(e["stage"] == "command.validated" and e.get("status") == "REJECTED" and e.get("reason") == "replay" for e in events), "missing replay rejection"
    assert any(e["stage"] == "handover.outcome" and e.get("status") == "CONFIRMED" for e in events), "missing confirmed handover"
    assert any(not reader.report(trace, session=s)["missing"] for s, _ in received), "missing handover path"
    for mode in ["off", "on"]:
        metrics = data[mode]
        assert metrics["state"] == "ready" and metrics["faults"] == 0, (mode, metrics["state"], metrics["faults"])
        print(count, mode, "video kbps", round(metrics["video_kbps"]), "drops", metrics["video_drops"], "/", metrics["video_total"],
              "p95 ACK ms", round(statistics.quantiles(metrics["ack_ms"], n=20)[18], 2), "median dispatch/ACK ms",
              *(round(statistics.median(metrics[k]), 2) for k in ["dispatch_ms", "ack_ms"]))


def run(args, folder, count, mixed=False):
    folder.mkdir()
    web = folder / "web"
    web.mkdir()
    (web / "index.html").write_text('<meta charset="utf-8"><script type="module" src="./lab.js"></script>')
    subprocess.run([str(ROOT / "frontend/node_modules/.bin/esbuild"), "scripts/trace-simulation.ts",
                    "--bundle", "--jsx=automatic", "--format=esm", "--outfile=" + str(web / "lab.js")], cwd=ROOT / "frontend", check=True)
    env = dict(os.environ, DASHBOARD_TRACE_FIXTURE=str(folder), TELEOP_TRACE_SFU_KEY=secrets.token_hex(32))
    with contextlib.ExitStack() as stack:
        # Start the test executable directly so cleanup also releases the listener.
        gateway = stack.enter_context(process([str(args.fixture), "-test.run=^TestDashboardTraceServer$"], folder / "gateway.log", env=env))
        for _ in range(200):
            if (folder / "address").exists():
                break
            if gateway.poll() is not None:
                raise RuntimeError("fixture exited")
            time.sleep(.05)
        address = (folder / "address").read_text()
        signal, rtc = port(), port()
        config = folder / "livekit.yaml"
        config.write_text(f"""port: {signal}
bind_addresses: ["127.0.0.1"]
rtc:
  tcp_port: {rtc}
  force_tcp: true
  enable_loopback_candidate: true
  node_ip: 127.0.0.1
  use_external_ip: false
  interfaces:
    includes: ["lo", "lo0"]
keys:
  edge-integration-test: disposable-loopback-only-test-secret
""")
        server = stack.enter_context(process([args.upstream_livekit if mixed else args.livekit, "--config", str(config)], folder / "livekit.log",
                                    env=dict(env, TELEOP_TRACE_GATEWAY=address + "/internal/traces/livekit")))
        for _ in range(200):
            if server.poll() is not None:
                raise RuntimeError("LiveKit exited before listening")
            try:
                with socket.create_connection(("127.0.0.1", signal), timeout=.1):
                    break
            except OSError:
                time.sleep(.05)
        else:
            raise RuntimeError("LiveKit signaling listener unavailable")
        sfu = "ws://127.0.0.1:" + str(signal)
        device = folder / "device.json"
        device.write_text(json.dumps(dict(vehicle_id="car-2", auth_mode="required", gateway_url=address,
                                          token_url=address + "/oauth/token", client_id="fixture", client_secret="fixture",
                                          allow_insecure_localhost=True, livekit_url=sfu, media_enabled=True,
                                          media_worker_path="/proc/self/exe", control_mode="cyber", camera_source="simulation",
                                          camera_layout="single" if count == 1 else "four" if count == 4 else "three")))
        stack.enter_context(process([args.simulator, str(device), "serve"], folder / "vehicle.log",
                                    env=dict(env, TRACE_FIXTURE_RTC_PORT=str(rtc))))
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=args.chrome, headless=True,
                                         args=["--autoplay-policy=no-user-gesture-required"])
            page = browser.new_page()
            page.goto(address + "/lab/index.html")
            try:
                page.evaluate("""([s,n,m]) => {
                    window.result = import('./lab.js').then(lab => lab.run(s,n,m))
                    window.result.catch(error => { window.runError = String(error) })
                }""", [sfu, count, mixed])
                page.wait_for_function("window.runError || document.querySelector('a[download]')", timeout=90000)
                if page.evaluate("window.runError"):
                    raise RuntimeError(page.evaluate("window.runError"))
                with page.expect_download() as downloaded:
                    page.get_by_role("link", name="下载追踪").click()
                data = page.evaluate("window.result")
                download = downloaded.value
                assert download.suggested_filename == f"teleop-trace-car-2-{data['trace']['trace_id']}.json"
                download.save_as(folder / "trace.json")
            finally:
                browser.close()
        (folder / "result.json").write_text(json.dumps(data))
        trace = data["trace"]
        assert json.loads((folder / "trace.json").read_text()) == trace
        if mixed:
            assert set(trace["coverage"]) == {"gateway", "browser", "apollo", "sdk", "livekit"}
            assert trace["coverage"]["livekit"]["last_seen_ms"] == 0
            assert all(trace["coverage"][p]["last_seen_ms"] for p in ("gateway", "browser", "apollo", "sdk"))
            stages = {e["stage"] for e in trace["events"]}
            assert {"frame.capture", "frame.published", "frame.presented"} <= stages
            assert "frame.ingress" not in stages
            assert len({e["generation"] for e in trace["events"] if e["stage"] == "frame.presented"}) >= 2
            print("Mixed-version trace correctly reports missing LiveKit coverage.")
        else:
            uploads = [line.split() for line in (folder / "uploads.tsv").read_text().splitlines()]
            for mode in ("off", "on"):
                start, end = data[mode]["start_ms"], data[mode]["end_ms"]
                for producer in ("browser", "vehicle"):
                    rows = [(int(body), int(total)) for ts, who, body, total in uploads
                            if start <= int(ts) < end and who == producer]
                    assert all(0 <= body <= 4096 for body, _ in rows)
                    if mode == "on":
                        assert any(body > 0 for body, _ in rows)
                    print(count, mode, producer, "upload kbps (body / HTTP)",
                          *(round(8 * sum(col) / (end - start), 2) for col in zip(*(rows or [(0, 0)]))))
            verify(data, count)
        (folder / "stop").touch()
        if gateway.wait(3):
            raise RuntimeError("Gateway fixture failed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--livekit", required=True, help="instrumented livekit-server")
    parser.add_argument("--upstream-livekit", help="unmodified pinned server for the mixed-version check")
    parser.add_argument("--simulator", required=True, help="Apollo trace_simulator executable")
    parser.add_argument("--chrome", required=True, help="Chromium or Chrome executable")
    parser.add_argument("--output", required=True, type=Path, help="new directory for test traces and logs")
    args = parser.parse_args()
    args.output = args.output.resolve()
    args.output.mkdir()
    with tempfile.TemporaryDirectory() as tmp:
        args.fixture = Path(tmp) / "gateway.test"
        subprocess.run(["go", "test", "-c", "-o", str(args.fixture), "./internal/gateway"], cwd=ROOT / "teleop-gateway", check=True)
        errors = []
        for count in (1, 3, 4):
            try:
                run(args, args.output / str(count), count)
            except Exception as error:
                errors.append(f"{count} camera(s): {error}")
        if args.upstream_livekit:
            run(args, args.output / "mixed", 1, mixed=True)
        if errors:
            raise SystemExit("\n".join(errors))
