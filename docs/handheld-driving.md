# Handheld driving quick reference

## Take control

1. Open the vehicle in **远程驾驶** and keep the driving tab focused. The first standard controller is selected automatically. For a saved mapping or a replacement controller, check the button numbers under **手柄状态** and click **确认映射**.
2. When the receiver is online and all required camera feeds are ready, tap and release **RT** to request control. With controls centered, press **RB** or click **请求接管（制动保持）** when available.
3. Wait for **车端已接管 REMOTE**, center both sticks, and release the mapped buttons. The controller activates automatically. Start driving when the dashboard shows **手柄输入就绪**. On wheel101, the expected status after takeover is **车端仲裁：REMOTE** with **底盘模式：COMPLETE_AUTO_DRIVE**. The button numbers under **手柄状态** show what the browser sees even while driving input is in standby.

## Optional controller setup and diagnostics

Open **远程驾驶 → 手柄设置与验证** from the vehicle list before opening the workbench. The page reads inputs locally and sends no driving commands. You can skip it or leave without saving.

1. Connect the controller, press and release a button to wake it, then select the device. Check the live steering and longitudinal axes and pressed button numbers. The center band is ±0.15.
2. With sticks centered, press and release **RT** (request/release), **RB** (takeover), **A** (emergency stop), **X** (reset), then **LT** (gear cycle). Use one button at a time. The browser records the reported button numbers and cannot check the printed labels. Choose **重新检测** to correct a mistake.
3. Release all buttons and leave both sticks centered for three seconds. Check peak deviation and the five numbers before choosing **保存配置**. This check does not change the dead zone or compensate for drift. Axes and D-pad bindings remain at their configured defaults.
4. Return to the vehicle list. The workbench loads the saved buttons for this browser and controller signature (ID, mapping, axis and button counts). Identical devices may share a configuration. Check **急停** before confirming. **恢复默认配置** on the setup page clears the saved preference.

**Emergency stop uses A after guided setup. The factory layout uses B.** Space and the dashboard emergency button remain available during control.

If a shortcut fails, **最近按键** keeps the last observed button and the reason it was blocked. A request still needs vehicle confirmation.

## Default controls

| Input | Action |
| --- | --- |
| **RT** (button 7) | Tap once to request control. During a session, a fresh tap starts handback. |
| **RB** (button 5) | Request steering-aligned brake hold. Wait for REMOTE before driving. |
| **X** (button 2) | At a standstill with neutral controls, tap once for [Guardian emergency recovery](compatibility.md#guardian-emergency-recovery). After confirmation, press RB separately. |
| **LT** (button 6) | At a standstill, center both sticks, release the D-pad, and tap to shift **N → D → R → N**. From **P**, the first tap requests **N**. Release LT between shifts. |
| Left stick left / right (axis 0) | Steer. More deflection gives more steering. |
| Right stick up (axis 3) | Apply proportional throttle. **D** drives forward, **R** drives backward, and **N** gives zero throttle. |
| Right stick down (axis 3) | Apply proportional service braking in any gear. Full down requests 100% braking. |
| D-pad up / down (buttons 12 / 13) | Full accelerator / full service brake. |
| D-pad left / right (buttons 14 / 15) | Full left / right steering with the steering stick centered. |
| **B** (button 1) or **Space** | Emergency stop. The dashboard button **急停（Space）** also works. |

Check **当前挡位** for the gear confirmed by the chassis. If a shift is missed, tap LT again. If the display shows **—**, wait for fresh feedback. When the chassis confirms **R**, verify the center feed reads **后中** and shows a live rear view before reversing. The side cameras still face forward. If **后视不可用** appears, reverse video is missing and the workbench blocks driving input. After a brief focus or video interruption, recenter the sticks and release the D-pad before driving again.

## Release control

Brake to a standstill, center the sticks, then tap **RT** or click **释放并等待车辆交接**. After **停止并停用手柄**, complete handback before requesting a new session.

If **申请控制权** is greyed out, read the status. **等待车端撤销上一次控制** means the receiver is acknowledging revocation of the previous session. **上次控制已撤销，等待车辆确认已退出远程驾驶** means the vehicle is confirming it has left remote mode. The dashboard updates automatically, including after a browser refresh. If either message persists, check receiver connectivity and the vehicle’s Guardian and chassis status. [Handback troubleshooting](operations.md)
