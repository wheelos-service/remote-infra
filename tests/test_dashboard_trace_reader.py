import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("trace_reader", Path(__file__).resolve().parents[1] / "infra/scripts/read-trace.py")
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)


class DashboardTraceReaderTest(unittest.TestCase):
    def test_duplicate_and_cumulative_ack(self):
        def feedback(accepted, revision):
            return dict(stage="feedback.processed", accepted_sequence=accepted, revision=revision, session_id="s",
                        clock_domain="browser", local_ms=1)
        trace = dict(version=1, clock_samples=[], events=[feedback(3, 1), feedback(3, 1), feedback(3, 2)])
        self.assertTrue(reader.report(trace, session="s", sequence=3)["ambiguous"])
        result = reader.report(trace, session="s", sequence=3, revision=1)
        self.assertEqual(len(result["observations"]["feedback.processed"]), 2)
        earlier = reader.report(trace, session="s", sequence=2, revision=1)
        self.assertIn("feedback.processed", earlier["missing"])

    def test_clock_calibration_expires(self):
        a = dict(clock_domain="browser", local_ms=10)
        b = dict(clock_domain="vehicle", local_ms=20)
        sample = dict(local_ms=10, gateway_ms=100, uncertainty_ms=2)
        self.assertEqual(reader.duration(a, b, {}), {})
        self.assertEqual(reader.duration(a, dict(a, local_ms=12), {}), {"duration_ms": 2})
        bounds = reader.duration(a, b, {"browser": [sample], "vehicle": [sample]})["duration_bounds_ms"]
        self.assertLess(bounds[0], 10)
        self.assertGreater(bounds[1], 10)
        self.assertEqual(reader.duration(a, dict(b, local_ms=20000), {"browser": [sample], "vehicle": [sample]}), {})

    def test_ambiguous_rtp_after_restart(self):
        presented = dict(stage="frame.presented", frame_id=1, track_sid="TR_t", subscriber_rtp=0, camera="front")
        marker = dict(stage="frame.egress", track_sid="TR_t", subscriber_rtp=0, clock_domain="livekit/a")
        events = [presented, marker, dict(marker, clock_domain="livekit/b"), dict(stage="frame.capture")]
        self.assertEqual(reader.frame_path(events, 1), [events[1], events[2], presented])
