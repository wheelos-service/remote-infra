# Handheld driving quick reference

## Take control

1. Open the vehicle in **远程驾驶** and keep the driving tab focused. The first standard controller is selected automatically. If you replace the controller or edit its bindings, check **手柄检测与映射** and click **确认映射**.
2. When the receiver is online and all three camera feeds are ready, tap and release **RT** to request a control session. Wait for the standby acknowledgment. Check Guardian’s state, safety override, error code and reason.
3. From AUTO or MANUAL, tap **X** or click **请求接管（X）**. The request aligns steering to chassis feedback and applies 20% brake. If Guardian reports an emergency, see [Emergency recovery](#emergency-recovery).
4. Wait for **车端已接管 REMOTE**, center both sticks, and release the mapped buttons. Start driving when the dashboard shows **手柄输入就绪**. On Wheel101, look for **Guardian 仲裁：REMOTE** and **底盘模式：COMPLETE_AUTO_DRIVE** together. AUTO also uses this chassis mode.

## Default controls

![Xbox controller with its default driving controls labeled. The table below lists each binding.](xbox-driving-controls.svg)

| Input | Action |
| --- | --- |
| **RT** (button 7) | Tap once to request control. During a session, a fresh tap starts handback. |
| **X** (button 2) | Request REMOTE takeover with a 20% brake hold. |
| **RB** (button 5) | Request a Guardian reset while stationary and in standby. This action does not request takeover. |
| **LT** (button 6) | At a standstill, center both sticks, release the D-pad, and tap to shift **N → D → R → N**. From **P**, the first tap requests **N**. Release LT between shifts. |
| Left stick left / right (axis 0) | Steer. More deflection gives more steering. |
| Right stick up (axis 3) | Apply proportional throttle. **D** drives forward, **R** drives backward, and **N** gives zero throttle. |
| Right stick down (axis 3) | Apply proportional service braking in any gear. Full down requests 100% braking. |
| D-pad up / down (buttons 12 / 13) | Full accelerator / full service brake. |
| D-pad left / right (buttons 14 / 15) | Full left / right steering with the steering stick centered. |
| **B** (button 1) or **Space** | Emergency stop. The dashboard button **急停（Space）** also works. |

RT, X and RB work before driving input is enabled. Press one at a time and release it before trying again. Holding an unavailable button does not queue a request. To change X or RB, edit its button number under **手柄检测与映射** and select **确认映射**. Duplicate assignments block confirmation. Use `-1` to disable an optional binding.

Check **当前挡位** for the gear confirmed by the chassis. If a shift is missed, tap LT again. If the display shows **—**, wait for fresh feedback. Check behind the vehicle before reversing because all three cameras face forward.

## Emergency recovery

While in standby, wait for fresh Guardian and chassis feedback, three ready video feeds and a measured speed within ±0.1 m/s. Press **RB** or click **解除急停（RB）**. The dashboard waits up to three seconds for confirmation. If the fault persists, check the error and reason, resolve the cause and retry when eligible. If **急停已解除，按 X 请求接管** appears, tap X separately. If REMOTE is confirmed, release all buttons and center the sticks before moving.

**Wheel101 cannot use RB after takeover or a remote B stop.** At that point the vehicle converts neutral packets to START. The reset button stays disabled. Follow the on-site recovery procedure. [Guardian behavior and limitations](guardian_bg.md)

## Brief interruptions

On Wheel101, 300 ms without accepted driving commands triggers zero propulsion, steering hold and 25% service braking. At 1,500 ms the receiver locks and Guardian escalates to an emergency stop. B takes priority during recovery. A disconnected transport must recover before it can deliver a button press.

After a brief network, focus or video interruption, release the buttons and center the sticks. Wait for fresh feedback, **车端已接管 REMOTE** and **手柄输入就绪** before applying a new input. Held inputs are discarded. A locked session requires release and a new session after handback.

## Release control

Brake to a standstill, center the sticks, then tap **RT** or click **释放并等待车辆交接**. After an emergency stop or **停止并停用手柄**, complete handback before requesting a new session.

If **申请控制权** is greyed out, read the status. **等待车端撤销上一次控制** means the receiver is acknowledging revocation of the previous session. **上次控制已撤销，等待车辆确认已退出远程驾驶** means the vehicle is confirming it has left remote mode. The dashboard updates automatically, including after a browser refresh. If either message persists, check receiver connectivity and the vehicle’s Guardian and chassis status. [Handback troubleshooting](operations.md)
