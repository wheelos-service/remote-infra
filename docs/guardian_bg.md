# Guardian reset and network recovery on Wheel101

**A control session and REMOTE authority are separate.** RT acquires the session. X requests takeover. RB asks Guardian to clear an emergency while the session is still in standby. The dashboard shows Guardian’s state, safety override, error code and reason alongside the reported chassis mode and speed.

## When RB is available

1. The operator has an authorized session, all three video feeds are ready, and the bound receiver has acknowledged a signed all-zero standby command.
2. Guardian reports `EMERGENCY` with `SAFETY_OVERRIDE_HARD_ESTOP` or `SAFETY_OVERRIDE_SOFT_STOP`. Both the Guardian and chassis samples must be less than 500 ms old. The measured speed must be finite and within ±0.1 m/s, inclusive.
3. This session has never requested takeover, issued a non-neutral command, or observed Guardian in REMOTE. The control link must be healthy, with no reset already pending.

Press **解除急停（RB）** once. The browser sends an immediate signed neutral command and continues the normal 50 ms standby heartbeat. The receiver must acknowledge a new matching command. Within three seconds the dashboard also needs fresh Guardian and chassis evidence from after that dispatch. A receiver ACK alone cannot establish that the fault cleared.

| Observed result | What the operator sees or does next |
| --- | --- |
| `REMOTE` and override `NONE` with an engaged chassis | Release the buttons and center the sticks. Driving requires a new neutral controller sample. Wheel101 reports `COMPLETE_AUTO_DRIVE` for both AUTO and REMOTE, so check Guardian too. |
| `AUTO` or `MANUAL` and override `NONE` | **急停已解除，按 X 请求接管**. X sends a separate request with steering aligned to the chassis and 20% brake. |
| Emergency persists | Check the displayed fault. After three seconds, another press is available if the vehicle still meets the reset conditions. |
| Feedback is missing, old or inconsistent | Driving stays disabled. Wait for fresh Guardian and chassis feedback and check the actual state. |

**Wheel101 limitation.** After an active takeover, including after a remote B stop, `CyberControlPublisher` translates neutral input to `START`. That path cannot deliver standby `RESET`. The dashboard disables RB for the rest of that session even if a takeover was rejected or Guardian later reports AUTO or MANUAL. Follow the site’s recovery procedure. Handback remains pending until the receiver can confirm exit from remote operation. Restarting Guardian is not a normal reset step.

## What Guardian checks

| Situation | Arbitration |
| --- | --- |
| Remote emergency stop or command timeout | The initiating fault must be gone in the same arbitration cycle that sees the vehicle stopped and a fresh standby RESET. Wheel101’s action freshness window is 500 ms. A single early RESET can expire before the vehicle stops. Normal standby heartbeats can also clear an eligible fault before RB is pressed. |
| Chassis CAN timeout or hardware fault | A latch attributed to that chassis fault can clear automatically once healthy, stationary and free of other active faults. |
| Physical intervention or local Pad RESET | Local intervention retains priority. The local manual reset path selects MANUAL. RB never sends a manual-mode request. A fresh operator takeover goes through the existing 150 ms freshness, speed and alignment checks. |
| Session release | The vehicle brakes to a standstill, requests manual mode, and waits for chassis and Guardian handback evidence. A release does not clear an active emergency. |

## Control interruption while driving

The receiver measures silence from the last accepted operator packet on its steady clock. Guardian independently checks the corresponding vehicle receipt stamp. Neither a rejected packet nor a locally generated hold advances this deadline.

| Interruption | Receiver and Guardian |
| --- | --- |
| Under 300 ms | Normal packet-loss tolerance. Existing command, authority, chassis and fault checks continue. |
| 300–1,499 ms | The receiver enters `PAUSED` and publishes a local hold every 200 ms when takeover is active. Guardian generates `remote_paused_hold` on each arbitration cycle even if the publisher stalls. It sets throttle, speed and acceleration to zero, holds steering, applies 25% service brake, and requests no gear or mode change. |
| At least 1,500 ms | The receiver locks. Guardian escalates to `REMOTE_CMD_TIMEOUT` with a hard stop. A late packet cannot revive the session. |

The browser suspends input at 300 ms without progress, on a receiver pause or during RTC reconnection. It discards old movement and shift requests. Recovery needs a newly signed neutral or service-brake command, a matching receiver acknowledgment, fresh REMOTE and chassis confirmation, and released, centered controls. B takes priority over recovery and can be sent as soon as the transport is available. Explicit stops, invalid authority, malformed timestamps, chassis faults and manual intervention keep their independent handling.

The existing signed v2 format carries all actions. In Cyber, `teleop_paused_hold` identifies a locally generated hold that Guardian ignores as operator input. Signed service braking and active neutral heartbeats are marked `teleop_remote_continuation`. They can maintain REMOTE but cannot initiate takeover. The timeout STOP is marked `teleop_command_timeout`. Use the matching Teleop, Guardian and Canbus changes together.

## Verification scope

The matching Wheel101 Apollo commit is `fa4703ee1fa1e9ed8e25bd7dc647f36717938fd2`, based on `teleop-V1` at `3ac6e22e47`. The server package does not install vehicle software. The Guardian configuration fields `remote_motion_timeout_ms` and `remote_lock_timeout_ms` default to 300 and 1,500. The installed 500 ms `remote_cmd_timeout_ms` setting still governs non-motion actions. The Canbus freshness monitor stays at 300 ms.

The signed interruption tests use an in-memory Cyber writer, synthetic chassis data and Guardian arbitration. The Canbus integration test uses a fake controller. These checks exercise source behavior without deploying the code or commanding a vehicle. See [timing evidence and log keys](remote-control-timestamps.md#network-loss-verification) and the [controller guide](handheld-driving.md).
