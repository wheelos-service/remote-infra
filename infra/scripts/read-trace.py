#!/usr/bin/env python3
"""Follow a displayed frame, control sequence or handover in a v1 dashboard download."""
import argparse
import json
from collections import defaultdict
from pathlib import Path


def bounds(event, samples):
    """Gateway millisecond interval using the nearest recent RTT calibration."""
    local, domain = event["local_ms"], event["clock_domain"]
    if domain == "gateway":
        return local, local
    candidates = samples.get(domain, [])
    if not candidates:
        return None
    sample = min(candidates, key=lambda s: abs(local - s["local_ms"]))
    delta = local - sample["local_ms"]
    if abs(delta) > 15000:
        return None
    radius = sample["uncertainty_ms"] + abs(delta) * .001
    middle = sample["gateway_ms"] + delta
    return middle - radius, middle + radius


def duration(a, b, samples):
    if a["clock_domain"] == b["clock_domain"]:
        return {"duration_ms": round(b["local_ms"] - a["local_ms"], 3)}
    left, right = bounds(a, samples), bounds(b, samples)
    if left and right:
        return {"duration_bounds_ms": [round(right[0] - left[1], 3), round(right[1] - left[0], 3)]}
    return {}


def frame_path(events, frame):
    presented = [e for e in events if e["stage"] == "frame.presented" and e.get("frame_id") == frame]
    if len(presented) != 1:
        return presented
    display = presented[0]
    if not display.get("track_sid") or "subscriber_rtp" not in display:
        return presented
    forwarded = [e for e in events if e["stage"] == "frame.egress"
                 and (e.get("track_sid"), e.get("subscriber_rtp")) ==
                 (display["track_sid"], display["subscriber_rtp"])]
    if len(forwarded) != 1:
        return forwarded + presented
    fields = ("clock_domain", "track_sid", "generation", "publisher_ssrc", "publisher_rtp")
    ingress = [e for e in events if e["stage"] == "frame.ingress"
               and all(e.get(k) == forwarded[0].get(k) for k in fields)]
    source = []
    if len(ingress) == 1 and "source_stamp_us" in ingress[0]:
        source = [e for e in events if e["stage"] in ("frame.capture", "frame.published")
                  and e["camera"] == display["camera"] and e.get("source_stamp_us") == ingress[0]["source_stamp_us"]]
    return source + ingress + forwarded + presented


def report(trace, frame=None, session=None, sequence=None, revision=None, receiver=None):
    if trace.get("version") != 1:
        raise ValueError("unsupported trace version")
    events = trace["events"] or []
    samples = defaultdict(list)
    for s in trace["clock_samples"] or []:
        samples[s["clock_domain"]].append(s)
    if frame is not None:
        path = frame_path(events, frame)
        stages = ["frame.capture", "frame.published", "frame.ingress", "frame.egress", "frame.presented"]
    elif sequence is not None:
        path = [e for e in events if e.get("session_id") == session
                and (e.get("sequence") == sequence or e["stage"].startswith("feedback.") and e.get("accepted_sequence") == sequence)]
        stages = ["command.created", "command.dispatched", "command.ingress", "command.forwarded", "command.received",
                  "command.validated", "command.cyber_published", "feedback.created", "feedback.sent",
                  "feedback.ingress", "feedback.forwarded", "feedback.received", "feedback.processed"]
        if any(e["stage"] == "command.simulated" for e in path):
            stages[6] = "command.simulated"
    else:
        path = [e for e in events if e.get("session_id") == session and e["stage"].startswith("handover.")]
        stages = ["handover.submitted", "handover.received", "handover.outcome", "handover.observed"]
    if frame is None:
        if revision is not None:
            path = [e for e in path if e.get("revision") == revision]
        if receiver is not None:
            path = [e for e in path if e.get("receiver_instance_id") == receiver or
                    (e["stage"] == "handover.observed" and "receiver_instance_id" not in e)]
        revisions = sorted({e["revision"] for e in path if "revision" in e})
        receivers = sorted({e["receiver_instance_id"] for e in path if e.get("receiver_instance_id")})
        if len(revisions) > 1 or len(receivers) > 1:
            return {"ambiguous": True, "revisions": revisions, "receivers": receivers,
                    "observations": path, "timing": [], "missing": ["select a revision and receiver"]}
    grouped = {s: [e for e in path if e["stage"] == s] for s in stages}
    hops = []
    for a, b in zip(stages, stages[1:]):
        if len(grouped[a]) == len(grouped[b]) == 1:
            hops.append({"from": a, "to": b, **duration(grouped[a][0], grouped[b][0], samples)})
    return {"observations": grouped, "timing": hops, "missing": [s for s in stages if not grouped[s]]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--frame", type=int, help="browser frame_id")
    group.add_argument("--session", help="control session UUID")
    parser.add_argument("--sequence", type=int, help="command and reported ACK sequence")
    parser.add_argument("--revision", type=int, help="control session revision")
    parser.add_argument("--receiver", help="receiver instance ID")
    args = parser.parse_args()
    if any(value is not None for value in (args.sequence, args.revision, args.receiver)) and not args.session:
        parser.error("command filters require --session")
    print(json.dumps(report(json.loads(args.file.read_bytes()), args.frame, args.session, args.sequence,
                            args.revision, args.receiver), indent=2))
