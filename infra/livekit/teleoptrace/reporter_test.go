package teleoptrace

import (
	"testing"
)

func TestFrameRoutingAndRTPWrap(t *testing.T) {
	s := &stream{queue: make(chan Event, 3)}
	v := routes{{target: target{Vehicle: "test", Participant: "observer-A"}, stream: s}}
	active.Store(&v)
	t.Cleanup(func() { active.Store(nil) })
	zeros := []byte{^byte(1), ^byte(8), 255, 255, 255, 255, 255, 255, 255, 254, ^byte(15), 'L', 'K', 'T', 'S'}
	Frame("vehicle-test", "", "camera-rear-center", "TR_a", 1, 17, 0xffffffff, nil, zeros)
	zero := uint32(0)
	Frame("vehicle-test", "observer-B", "camera-rear-center", "TR_a", 1, 17, 0xffffffff, &zero, nil)
	Frame("vehicle-test", "observer-A", "camera-rear-center", "TR_a", 1, 17, 0xffffffff, &zero, nil)
	Frame("vehicle-test", "", "camera-rear-center", "TR_b", 2, 18, 0, nil, nil)
	Frame("vehicle-test", "", "camera-rear-center", "TR_b", 2, 18, 1, nil, nil)
	if len(s.queue) != 3 || s.drops.Load() != 1 {
		t.Fatal("wrong subscriber filter or overflow accounting")
	}
	first, second, third := <-s.queue, <-s.queue, <-s.queue
	if first.Camera != "rear-center" || first.Capture == nil || *first.Capture != 1 || second.Target == nil || *second.Target != 0 || *second.Source != 0xffffffff || third.Capture != nil || third.Track != "TR_b" {
		t.Fatal("lost rewrite, restart or missing timestamp")
	}
}

func TestDataUsesActualRoomSenderRecipientAndSession(t *testing.T) {
	s := &stream{queue: make(chan Event, 8)}
	v := routes{{target: target{Vehicle: "test", Sessions: []string{"s"}}, stream: s}}
	active.Store(&v)
	t.Cleanup(func() { active.Store(nil) })
	body := []byte(`{"session_id":"s","accepted_sequence":9,"revision":1,"command":{"steering":1}}`)
	for _, args := range [][3]string{{"teleop-test", "vehicle-test", "control-s"}, {"teleop-other", "vehicle-test", "control-s"}, {"teleop-test", "vehicle-other", "control-s"}, {"teleop-test", "vehicle-test", "control-other"}} {
		Data(args[0], args[1], args[2], "vehicle.control.feedback.v2", body, true)
	}
	if len(s.queue) != 1 {
		t.Fatal("unrelated data reported")
	}
	event := <-s.queue
	if event.Stage != "feedback.forwarded" || event.Sequence != nil || *event.Accepted != 9 {
		t.Fatal("cumulative ack misidentified")
	}
}
