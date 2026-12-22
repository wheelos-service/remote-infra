import { DebugSection } from '../features/layout/DebugView'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { DataPacket_Kind, Room, RoomEvent } from 'livekit-client'
import { teleopConfig } from '../lib/teleop-config'
import { ControlSessionClient, isControlReady, type ControllerState } from '../lib/control-session-client'
import { applyControlSafetyStrategy, type ControlSafetyEvent } from '../lib/control-safety'
import { CONTROL_TIMING } from '../lib/control-timing'
import type { ControlCommand } from '../lib/control-protocol'
import { displayChassisDeadline, type ControlReadings } from '../lib/camera-state'
import { readPedals, type PedalReadings } from '../lib/vehicle-telemetry'
import type { DashboardTrace } from '../lib/dashboard-trace'
import type { TeleopDiagnosticsBuffer } from '../lib/teleop-diagnostics'
import {
  ControlInput, GamepadInput, bindGamepadInput, bindKeyboardInput,
  toV2ControlCommand, type GamepadLayouts, type GamepadView, type GamepadMapping,
  parseGamepadLayouts, gamepadLayout, rememberGamepadLayout,
} from '../lib/control-input-adapter'

const stateLabels: Record<ControllerState, string> = {
  idle: '未申请', acquiring: '申请中', connecting: '连接中', ready: '控制会话已连接',
  locked: '已锁定', releasing: '释放中', pending: '等待交接确认', closed: '已结束',
}

function withinBudget(promise: Promise<void>, message: string): Promise<void> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(message)), CONTROL_TIMING.neutralizeBudgetMs)),
  ])
}

type DrivingControlProps = {
  vehicleId: string
  vehicleName?: string
  bearer: string
  requestBlocker?: string
  receiverReady?: boolean
  verifyVideo?: () => boolean
  videoReady: boolean
  onBusyChange: (busy: boolean) => void
  onIntent: (vehicleId: string, command?: ControlCommand) => void
  onReadingsChange: (readings: ControlReadings) => void
  trace?: DashboardTrace
  diagnostics?: TeleopDiagnosticsBuffer
}

export function DrivingControlPanel(props: DrivingControlProps) {
  const [layouts, setLayouts] = useState<GamepadLayouts>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    fetch('gamepad-layouts.json', { cache: 'no-store', signal: abort.signal })
      .then(response => {
        if (!response.ok) throw new Error('Gamepad configuration unavailable')
        return response.json()
      })
      .then(parseGamepadLayouts)
      .then(setLayouts)
      .catch(() => { if (!abort.signal.aborted) setFailed(true) })
    return () => abort.abort()
  }, [])
  if (failed) return <p role="alert">无法加载手柄布局，请检查 gamepad-layouts.json 后刷新页面</p>
  if (!layouts) return <p role="status">正在加载手柄布局</p>
  return <ConfiguredControlPanel {...props} layouts={layouts} />
}

function ConfiguredControlPanel({ vehicleId, vehicleName, bearer, videoReady, verifyVideo, receiverReady = true, requestBlocker, onBusyChange, onIntent, onReadingsChange, diagnostics, trace, layouts }: DrivingControlProps & { layouts: GamepadLayouts }) {
  const v2GamepadMapping = layouts[0].mapping
  const controller = useRef<ControlSessionClient | undefined>(undefined)
  const sessionButton = useRef<HTMLButtonElement>(null)
  const disabledSession = useRef<ControlSessionClient | undefined>(undefined)
  const stoppedSession = useRef<ControlSessionClient | undefined>(undefined)
  const releasingSession = useRef<ControlSessionClient | undefined>(undefined)
  const input = useRef<ControlInput | undefined>(undefined)
  const gamepad = useRef<GamepadInput | undefined>(undefined)
  const mounted = useRef(false)
  const mediaReady = useRef(videoReady)
  const safetyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const mediaPauseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const hiddenAt = useRef<number | undefined>(undefined)
  const autoReleasedFor = useRef<ControlSessionClient | undefined>(undefined)
  mediaReady.current = videoReady
  const [, render] = useState(0)
  const [message, setMessage] = useState('')
  const [faultNotice, setFaultNotice] = useState('')
  const [mediaPaused, setMediaPaused] = useState(false)
  const [vehicleArbitration, setVehicleArbitration] = useState<{
    state?: string; safetyOverride?: string; errorCode?: string; reason?: string; drivingMode?: string; speedMps?: number; steeringPct?: number
    sourceTimeMs?: number; validUntilMs: number; pedals: PedalReadings
  }>()
  const [inputState, setInputState] = useState({ gamepadEnabled: false, message: '输入待命' })
  const [pad, setPad] = useState<GamepadView>()
  const [mapping, setMapping] = useState<GamepadMapping>({ ...v2GamepadMapping })
  const clearSafetyTimer = useCallback(() => {
    if (safetyTimer.current) clearTimeout(safetyTimer.current)
    safetyTimer.current = undefined
  }, [])
  const clearMediaPauseTimer = useCallback(() => {
    if (mediaPauseTimer.current) clearTimeout(mediaPauseTimer.current)
    mediaPauseTimer.current = undefined
  }, [])
  const releaseSession = useCallback(async (active: ControlSessionClient | undefined = controller.current) => {
    if (!active || releasingSession.current === active) return
    releasingSession.current = active
    stoppedSession.current = active
    clearMediaPauseTimer()
    setMediaPaused(false)
    const drained = input.current?.suspendAndWait('正在释放控制权') ?? Promise.resolve()
    await withinBudget(drained, 'Input neutralization timed out').catch(() => undefined)
    let failure: unknown
    try {
      await withinBudget(active.neutralizeAndPublish(CONTROL_TIMING.neutralizeBudgetMs),
        'Safe publication timed out')
    }
    catch (error) { failure = error }
    try { await active.release() }
    catch (error) { failure ??= error }
    releasingSession.current = undefined
    if (failure) {
      if (mounted.current) setMessage(failure instanceof Error ? failure.message : 'Handover pending')
      else console.error('控制释放未确认；需检查 Gateway 交接状态')
    }
  }, [clearMediaPauseTimer])
  const applySafetyEvent = useCallback((event: ControlSafetyEvent,
      active: ControlSessionClient | undefined = controller.current): void => {
    applyControlSafetyStrategy(event, {
      disarm: (safetyEvent, decision) => {
        input.current?.suspend(decision.message)
        if (safetyEvent === 'page_hidden') hiddenAt.current = Date.now()
        if (decision.escalateAfterMs && decision.escalateTo) {
          clearSafetyTimer()
          const escalation = decision.escalateTo
          safetyTimer.current = setTimeout(() => {
            safetyTimer.current = undefined
            if (safetyEvent === 'page_hidden' && !document.hidden) return
            applySafetyEvent(escalation, active)
          }, decision.escalateAfterMs)
        }
      },
      observe: (safetyEvent, decision) => {
        if (safetyEvent === 'rtc_reconnected') {
          if (decision.message) input.current?.suspend(decision.message)
          return
        }
        const restored = safetyEvent === 'page_visible' || (safetyEvent === 'window_focus' && !document.hidden)
        if (!restored) return
        const expired = hiddenAt.current !== undefined &&
          Date.now() - hiddenAt.current >= CONTROL_TIMING.pageHiddenGraceMs
        hiddenAt.current = undefined
        clearSafetyTimer()
        if (expired) {
          applySafetyEvent('page_unload', active)
          return
        }
        if (decision.message) input.current?.suspend(decision.message)
      },
      release: (_safetyEvent, decision) => {
        hiddenAt.current = undefined
        clearSafetyTimer()
        clearMediaPauseTimer()
        setMediaPaused(false)
        if (!active) {
          input.current?.suspend(decision.message)
          return
        }
        void releaseSession(active)
      },
      fault: (_safetyEvent, decision) => {
        hiddenAt.current = undefined
        clearSafetyTimer()
        clearMediaPauseTimer()
        setMediaPaused(false)
        input.current?.suspend(decision.message)
        active?.fail(decision.message)
      },
    })
  }, [clearSafetyTimer, clearMediaPauseTimer, releaseSession])
  const triggerEmergencyStop = useCallback(() => {
    const active = controller.current
    if (!active || active.state !== 'ready') return
    stoppedSession.current = active
    if (input.current?.isAvailable) {
      input.current.emergencyStop()
      return
    }
    const emergency: ControlCommand = { steering: 0, throttle: 0, brake: 100, direction: 0 }
    input.current?.suspend('已触发紧急制动')
    try {
      active.setCommand(emergency)
      onIntent(vehicleId, emergency)
      void active.tick()
    } catch {
      // If session is already locked/closed, no further command can be dispatched.
    }
  }, [onIntent, vehicleId])
  const changed = useCallback(() => {
    if (!mounted.current) return
    const active = controller.current
    const state = active?.state
    const ready = isControlReady(state, mediaReady.current) && Boolean(active?.neutralAcknowledged)
    if (input.current?.isAvailable !== ready) input.current?.setAvailable(ready)
    if (!ready) onIntent(vehicleId)
    if (active && state === 'locked' && autoReleasedFor.current !== active) {
      autoReleasedFor.current = active
      const reason = active.error || '控制已中断'
      setFaultNotice(`已停止发令，正在释放控制权：${reason}`)
      void releaseSession(active)
    }
    onBusyChange(Boolean(state && state !== 'closed' && state !== 'idle'))
    render((n) => n + 1)
  }, [onBusyChange, onIntent, releaseSession, vehicleId])

  useEffect(() => {
    mounted.current = true
    const controls = new ControlInput({
      requireEmergencyConfirmation: true,
      send: async (intent) => {
        const active = controller.current
        if (!active || !isControlReady(active.state, mediaReady.current)) throw new Error('控制或所需画面尚未就绪')
        if (intent.action === 'emergency_stop') stoppedSession.current = active
        const command = toV2ControlCommand(intent)
        active.setCommand(command)
        onIntent(vehicleId, command)
        await active.tick()
      },
      onChange: ({ gamepadEnabled, message }) => {
        if (mounted.current) setInputState({ gamepadEnabled, message })
      },
      onError: (error) => {
        controller.current?.fail(error instanceof Error ? error.message : '输入处理失败')
      },
    })
    const shortcutBlocker = (reset: boolean) => {
      const active = controller.current
      if (!active || !mediaReady.current || releasingSession.current) return '等待控制会话与画面就绪'
      if (disabledSession.current === active) return '本次会话已停用手柄'
      if (document.hidden || !document.hasFocus()) return '请返回驾驶页面'
      if (reset) return active.resetBlocker
      return active.takeoverBlocker || (stoppedSession.current === active ? '等待解除急停确认' : '')
    }
    const monitor = new GamepadInput(controls, (value) => { if (mounted.current) setPad(value) },
      () => controller.current?.propulsionDirection ?? 0, () => controller.current?.supportsGearControl === true,
      {
        standardMapping: v2GamepadMapping,
        mappingForPad: pad => {
          const { mapping: layout } = gamepadLayout(pad, layouts)
          setMapping({ ...layout })
          return layout
        },
        currentGear: () => controller.current?.actualGear,
        canDrive: () => mediaReady.current && controller.current?.handheldReady === true && stoppedSession.current !== controller.current,
        takeoverBlocker: () => shortcutBlocker(false),
        takeover: () => {
          const active = controller.current
          if (!active) return
          const command = active.takeoverHold
          active.setCommand(command)
          onIntent(vehicleId, command)
          void active.tick()
        },
        resetBlocker: () => shortcutBlocker(true),
        resetGuardian: () => {
          const active = controller.current
          if (!active) return
          stoppedSession.current = active
          const reset: ControlCommand = { steering: 0, throttle: 0, brake: 0, direction: 0, guardian_reset: true }
          active.setCommand(reset)
          onIntent(vehicleId, reset)
          void active.tick()
        },
        toggleControl: () => sessionButton.current?.click(),
      })
    setMapping({ ...v2GamepadMapping })
    input.current = controls
    gamepad.current = monitor
    const unbindKeyboard = bindKeyboardInput(controls, window, document, undefined, undefined, applySafetyEvent, triggerEmergencyStop)
    const unbindGamepad = bindGamepadInput(monitor, window, document, navigator)
    const pagehide = (event: PageTransitionEvent) => applySafetyEvent(event.persisted ? 'page_hidden' : 'page_unload')
    window.addEventListener('pagehide', pagehide)
    return () => {
      mounted.current = false
      unbindGamepad()
      unbindKeyboard()
      window.removeEventListener('pagehide', pagehide)
      clearSafetyTimer()
      clearMediaPauseTimer()
      applySafetyEvent('page_unload')
      onIntent(vehicleId)
    }
  }, [layouts, v2GamepadMapping, bearer, vehicleId, onIntent, applySafetyEvent, clearSafetyTimer, clearMediaPauseTimer, triggerEmergencyStop])

  useEffect(() => {
    const active = controller.current
    if (videoReady) {
      if (mediaPauseTimer.current) diagnostics?.record('video', 'media_pause_recovered')
      clearMediaPauseTimer()
      setMediaPaused(false)
      active?.setMediaReady(true)
      changed()
      return
    }
    if (!active || active.state !== 'ready') {
      clearMediaPauseTimer()
      setMediaPaused(false)
      active?.setMediaReady(false)
      changed()
      return
    }
    // L1 pause grace: immediately stop user inputs and hold gentle service brake
    // (only when already REMOTE and not emergency-braking) up to server contract
    // mediaPauseGraceMs while video recovers, before escalating to auto-release.
    if (!mediaPauseTimer.current) {
      const { outcome, command } = active.selectVideoPauseCommand()
      diagnostics?.record('video', 'media_pause_hold', outcome)
      setMediaPaused(true)
      if (outcome !== 'emergency_stop') {
        onIntent(vehicleId, command)
        void active.tick()
      }
      mediaPauseTimer.current = setTimeout(() => {
        mediaPauseTimer.current = undefined
        if (!mediaReady.current && controller.current === active && active.state === 'ready') {
          setMediaPaused(false)
          active.setMediaReady(false)
          changed()
        }
      }, active.timingPolicy.mediaPauseGraceMs)
    }
    changed()
  }, [videoReady, changed, clearMediaPauseTimer, diagnostics, onIntent, vehicleId])

  const acquire = async () => {
    if (!mediaReady.current) return
    if (controller.current && !['idle', 'closed'].includes(controller.current.state)) return
    if (!globalThis.crypto?.subtle || typeof crypto.randomUUID !== 'function') {
      setMessage('控制签名要求 HTTPS 或 localhost，以及支持 Ed25519 的浏览器；不会降级到旧协议。')
      return
    }
    setMessage('')
    setFaultNotice('')
    autoReleasedFor.current = undefined
    clearMediaPauseTimer()
    setMediaPaused(false)
    setVehicleArbitration(undefined)
    // On the pinned SFU a data-only controller needs a publisher transport.
    const room = new Room({ adaptiveStream: false, dynacast: false, singlePeerConnection: false })
    const next = new ControlSessionClient(vehicleId, teleopConfig.gatewayUrl, bearer, {
      connect: async token => {
        await room.connect(teleopConfig.livekitUrl, token, { autoSubscribe: false })
        // Negotiate SCTP before starting the signed-command ACK deadline.
        await room.localParticipant.publishData(new Uint8Array(), {reliable: false, topic: 'vehicle.control.transport-ready',
          destinationIdentities: [`vehicle-${vehicleId}`]})
      },
      publish: async (body) => {
        await room.localParticipant.publishData(new Uint8Array(body), { reliable: false, topic: 'vehicle.control.v2',
          destinationIdentities: [`vehicle-${vehicleId}`] })
      },
      disconnect: async () => { await room.disconnect() },
    }, changed, undefined, verifyVideo, trace)
    next.setMediaReady(mediaReady.current)
    controller.current = next
    room.on(RoomEvent.DataReceived, (body, participant, kind, topic) => {
      if (topic === 'vehicle.control.feedback.v2') {
        next.acceptFeedback(participant?.identity ?? '', kind === DataPacket_Kind.RELIABLE, body)
        return
      }
      if (topic === 'vehicle.state' && participant?.identity === `vehicle-${vehicleId}` &&
          kind === DataPacket_Kind.RELIABLE && body.length <= 16384 && mounted.current && controller.current === next) {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(body)) as {
            type?: string
            sources_omitted?: boolean
            telemetry?: { vehicle_id?: string; published_at_ms?: number; chassis?: {
              age_ms?: number; source_timestamp_ms?: number
              message?: {
                gear_location?: string; driving_mode?: string; speed_mps?: number; steering_percentage?: number
                throttle_percentage?: number; brake_percentage?: number
              }
            } }
            sources?: { vehicle_status?: { age_ms?: number; source_timestamp_ms?: number; message?: { state?: string; safety_override?: string; error_code?: string; reason?: string } } }
          }
          if (parsed?.type !== 'vehicle.state' || parsed.telemetry?.vehicle_id !== vehicleId) return
          const status = parsed.sources?.vehicle_status?.message
          const chassis = parsed.telemetry.chassis?.message
          next.updateChassisGear(parsed.telemetry.chassis, parsed.telemetry.published_at_ms)
          next.updateArbitration(parsed.sources?.vehicle_status, parsed.telemetry.chassis, parsed.telemetry.published_at_ms, parsed.sources_omitted === true)
          // The input monitor outlives a lease. A previous session's B press
          // must not suppress RB once the new receiver confirms safe standby.
          const previousStop = stoppedSession.current !== next && input.current?.isEmergencyLatched && next.cleanStandby
          if ((previousStop || (next.resetConfirmed && stoppedSession.current === next)) &&
              disabledSession.current !== next && !releasingSession.current) {
            input.current?.confirmEmergencyRecovery()
            stoppedSession.current = undefined
          }
          const preserveStatus = Boolean(parsed.sources_omitted && !status)
          if (parsed.sources_omitted) diagnostics?.record('feedback', 'vehicle_state_sources_omitted', status ? 'kept_status' : 'omitted_all')
          const sourceTime = parsed.telemetry.chassis?.source_timestamp_ms
          const validUntilMs = displayChassisDeadline(sourceTime, parsed.telemetry.chassis?.age_ms,
            parsed.telemetry.published_at_ms, Date.now() + next.clockOffset, performance.now())
          setVehicleArbitration(previous => ({
            state: typeof status?.state === 'string' ? status.state : (preserveStatus ? previous?.state : undefined),
            safetyOverride: typeof status?.safety_override === 'string' ? status.safety_override : (preserveStatus ? previous?.safetyOverride : undefined),
            errorCode: typeof status?.error_code === 'string' ? status.error_code : (preserveStatus ? previous?.errorCode : undefined),
            reason: typeof status?.reason === 'string' ? status.reason : (preserveStatus ? previous?.reason : undefined),
            drivingMode: typeof chassis?.driving_mode === 'string' ? chassis.driving_mode : undefined,
            speedMps: typeof chassis?.speed_mps === 'number' ? chassis.speed_mps : undefined,
            sourceTimeMs: typeof sourceTime === 'number' ? sourceTime : undefined,
            validUntilMs, pedals: readPedals(chassis),
            steeringPct: typeof chassis?.steering_percentage === 'number' ? chassis.steering_percentage : undefined,
          }))
        } catch {
          // Ignore malformed optional telemetry envelopes; feedback remains authoritative.
        }
      }
    })
    room.on(RoomEvent.Disconnected, () => {
      if (!['releasing', 'pending', 'closed'].includes(next.state)) applySafetyEvent('rtc_disconnected', next)
    })
    room.on(RoomEvent.Reconnecting, () => {
      next.setRtcReconnecting(true)
      applySafetyEvent('rtc_reconnecting', next)
    })
    room.on(RoomEvent.Reconnected, () => {
      next.setRtcReconnecting(false)
      applySafetyEvent('rtc_reconnected', next)
    })
    try { await next.acquire() } catch (error) {
      if (mounted.current) setMessage(error instanceof Error ? error.message : 'Control acquire failed')
    }
  }
  const downloadDiagnostics = () => {
    const active = controller.current
    if (!active && !diagnostics) return
    const blob = new Blob([JSON.stringify({
      protocol_version: 2, vehicle_id: vehicleId, clock_domain: 'browser-performance',
      time_origin_ms: performance.timeOrigin,
      events: active?.diagnostics ?? [],
      camera_windows: diagnostics?.videoWindows ?? [],
      timeline_events: diagnostics?.entries() ?? [],
    }, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'teleop-diagnostics.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
  const state = controller.current?.state ?? 'idle'
  const ready = isControlReady(state, videoReady) && Boolean(controller.current?.neutralAcknowledged)
  const inputBlocker = !ready ? '等待控制会话与画面就绪'
    : disabledSession.current === controller.current ? '本次会话已停用手柄'
    : !pad?.confirmed ? '请确认手柄映射' : !pad.neutral ? '请将手柄回中并松开按钮' : ''
  const resetBlocker = inputBlocker || controller.current?.resetBlocker
  const takeoverBlocker = inputBlocker || controller.current?.takeoverBlocker ||
    (stoppedSession.current === controller.current || input.current?.isEmergencyLatched ? '等待解除急停确认' : '')
  const busy = state !== 'closed' && state !== 'idle'
  const pendingAfterError = state === 'pending' && Boolean(controller.current?.cleanupError)
  useEffect(() => {
    const active = controller.current
    if (!pendingAfterError || !active) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      if (cancelled || active.state !== 'pending') return
      // A vehicle can finish handback after the initial release request timed out.
      // Keep observing even when the operator leaves the workbench open.
      const confirmed = await active.refreshHandover().catch(() => false)
      if (confirmed && !cancelled) setMessage('')
      if (!confirmed && !cancelled && active.state === 'pending') timer = setTimeout(poll, CONTROL_TIMING.apiTimeoutMs)
    }
    timer = setTimeout(poll, CONTROL_TIMING.apiTimeoutMs)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [pendingAfterError])
  const actualGear = controller.current?.actualGear
  const requestedGear = state === 'ready' ? controller.current?.requestedGear : undefined
  // A missing gear does not invalidate other measurements in a fresh sample.
  const validUntilMs = vehicleArbitration?.validUntilMs ?? 0
  const speedKph = typeof vehicleArbitration?.speedMps === 'number' && Number.isFinite(vehicleArbitration.speedMps)
    ? vehicleArbitration.speedMps * 3.6 : undefined
  const { sourceTimeMs, pedals } = vehicleArbitration ?? {}
  const messageLatency = useCallback((now: number) => controller.current?.messageLatency(now), [])
  useEffect(() => {
    onReadingsChange({ sourceTimeMs, validUntilMs, actualGear, requestedGear, speedKph, pedals, messageLatency })
  }, [sourceTimeMs, validUntilMs, actualGear, requestedGear, speedKph, pedals, messageLatency, onReadingsChange])
  return (
    <section className="pane control-panel">
      <header className="pane-header flex-wrap">
        <h2>远程驾驶控制</h2>
        <span>{vehicleName || vehicleId || '未选择'} · {stateLabels[state]}</span>
      </header>
      <div className="control-columns">
        <div>
          {!busy && requestBlocker && <p role="status">{requestBlocker}</p>}
          {verifyVideo && <p>{receiverReady ? '车端接收器在线' : '等待车端接收器心跳'}
            {state === 'ready' && !controller.current?.neutralAcknowledged && ' · 正在验证中立指令回执'}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <button ref={sessionButton} type="button" className="action"
              disabled={busy ? state === 'releasing' || (state === 'pending' && !controller.current?.cleanupError)
                : !vehicleId || !videoReady || !receiverReady || Boolean(requestBlocker)}
              onClick={() => { if (busy) void releaseSession(); else void acquire() }}>
              {busy ? '释放并等待车辆交接' : '申请控制权'}
            </button>
            <button type="button" disabled={Boolean(takeoverBlocker)} className="action"
              onClick={() => gamepad.current?.requestDashboardAction('takeover')}>
              {controller.current?.remoteControlActive ? '车端已接管 REMOTE' : '请求接管（制动保持）'}
            </button>
            <button type="button" className="action" disabled={Boolean(resetBlocker)}
              onClick={() => gamepad.current?.requestDashboardAction('reset')}>
              解除紧急状态（X）
            </button>
          </div>
          {ready && !controller.current?.remoteControlActive && <p role="status">
            接管：{takeoverBlocker || '按 RB 或点击请求接管'}
          </p>}
          <p role="status">解除紧急状态：{controller.current?.resetStatus || resetBlocker || '按 X 或点击解除按钮'}</p>
          <p className="mt-2">{videoReady
            ? '所需画面正在出帧'
            : mediaPaused
              ? '画面短暂中断：驾驶输入已暂停'
              : '所需画面未就绪：禁止申请或恢复输出'}</p>
        </div>
        <div>
          {pad?.pad && <label className="flex items-center gap-2">手柄布局
            <select disabled={busy} className="rounded border border-slate-700 bg-slate-950 p-2"
              value={layouts.find(layout => Object.entries(layout.mapping).every(([key, value]) =>
                mapping[key as keyof GamepadMapping] === value))?.id ?? ''}
              onChange={event => {
                const layout = layouts.find(item => item.id === event.target.value)
                if (!layout || !pad.pad || busy) return
                setMapping({ ...layout.mapping })
                gamepad.current?.setMapping(layout.mapping)
                if (!rememberGamepadLayout(pad.pad, layout.id)) setMessage('浏览器无法保存布局，仅本次生效')
                event.currentTarget.blur()
              }}>
              {layouts.map(layout => <option key={layout.id} value={layout.id}>{layout.label}</option>)}
              <option value="" disabled>自定义</option>
            </select>
          </label>}
          <details>
            <summary>手柄检测与映射</summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {([
                ['axisX', '转向轴'], ['axisY', '前后轴'],
                ['emergencyButton', '急停按钮'], ['upButton', '加速按钮'], ['downButton', '行车制动按钮'],
                ['resetButton', '解除紧急状态按钮'], ['takeoverButton', '制动接管按钮'],
                ['gearCycleButton', '循环换挡按钮'], ['requestControlButton', '申请 / 释放控制权按钮'],
                ['leftButton', '左转按钮'], ['rightButton', '右转按钮'],
              ] as const).map(([key, label]) => <label key={key} className="flex items-center justify-between gap-2">
                {label}<input type="number" aria-label={`手柄${label}编号`} value={mapping[key]} min={key === 'emergencyButton' ? 0 : -1}
                  className="w-20 rounded border border-slate-700 bg-slate-950 p-2"
                  onChange={event => {
                    const value = { ...mapping, [key]: event.currentTarget.valueAsNumber }
                    setMapping(value)
                    gamepad.current?.setMapping(value)
                  }} />
              </label>)}
              {(['invertX', 'invertY'] as const).map((key, index) => <label key={key}>
                <input type="checkbox" checked={mapping[key]} onChange={event => {
                  const value = { ...mapping, [key]: event.currentTarget.checked }
                  setMapping(value)
                  gamepad.current?.setMapping(value)
                }} /> {index === 0 ? '反转转向轴' : '反转前后轴'}
              </label>)}
            </div>
          </details>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <select aria-label="控制手柄" className="rounded border border-slate-700 bg-slate-950 p-2"
              value={pad?.selectedIndex ?? ''} onChange={(event) => {
                gamepad.current?.select(event.target.value === '' ? null : Number(event.target.value))
                event.currentTarget.blur()
              }}>
              <option value="">选择手柄</option>
              {pad?.devices.map((device) => <option key={device.index} value={device.index}>{device.id}</option>)}
            </select>
            <button type="button" className="action" disabled={!pad?.pad || Boolean(pad.validation)}
              onClick={() => gamepad.current?.confirmMapping(!pad?.confirmed)}>{pad?.confirmed ? '撤销映射确认' : '确认映射'}</button>
          </div>
          {pad?.pad && <p className="mt-2">最近按键：{pad.lastPress || '等待按键'}（急停 {mapping.emergencyButton}，解除 {mapping.resetButton}，接管 {mapping.takeoverButton}）</p>}
          <p className="mt-2">{inputState.message} · {pad?.validation || pad?.message}</p>
        </div>
      </div>
      <div className="control-feedback">
        <p>请求挡位：{controller.current?.requestedGear ?? '—'} · 底盘挡位：{actualGear ?? '未知'}
          {ready && !controller.current?.supportsGearControl && ' · 车端未声明挡位与行车制动支持，手柄仅可急停'}</p>
        <p>车端反馈：{controller.current?.feedback?.reason ?? '等待本次会话反馈'}</p>
        {vehicleArbitration && (vehicleArbitration.state || vehicleArbitration.drivingMode) && (
          <p className="arbitration text-amber-200" data-testid="vehicle-arbitration-status">
            车端仲裁：{vehicleArbitration.state ?? '未知'}
            {vehicleArbitration.safetyOverride ? ` · 覆盖：${vehicleArbitration.safetyOverride}` : ''}
            {vehicleArbitration.drivingMode ? ` · 底盘模式：${vehicleArbitration.drivingMode}` : ''}
            {typeof vehicleArbitration.speedMps === 'number' ? ` · 车速：${vehicleArbitration.speedMps.toFixed(2)} m/s` : ''}
            {vehicleArbitration.errorCode && vehicleArbitration.errorCode !== 'ERROR_NONE' ? ` · 错误：${vehicleArbitration.errorCode}` : ''}
            {vehicleArbitration.reason ? `（${vehicleArbitration.reason}）` : ''}
          </p>
        )}
        <p>纵向配置：{teleopConfig.controlLongitudinalMode === 'speed' ? `速度模式（上限 ${(teleopConfig.maxRemoteSpeedMps ?? 5).toFixed(1)} m/s）` : '油门模式（0–100%）'}</p>
        <p data-testid="control-feedback" data-sequence={controller.current?.feedback?.accepted_sequence}
          data-command={JSON.stringify(controller.current?.feedback?.command)}>
          指令设定（非底盘实测）：
          {controller.current?.feedback?.command
            ? `转向 ${controller.current.feedback.command.steering}% · ${
              teleopConfig.controlLongitudinalMode === 'speed'
                ? `速度 ${controller.current.feedback.command.throttle}% (${((controller.current.feedback.command.throttle / 100) * (teleopConfig.maxRemoteSpeedMps ?? 5)).toFixed(2)} m/s)`
                : `油门 ${controller.current.feedback.command.throttle}%`
            } · 制动 ${controller.current.feedback.command.brake}% · 方向 ${controller.current.feedback.command.direction}`
            : '等待反馈'}
        </p>
        {(faultNotice || message || controller.current?.error) && (
          <p role="alert" className="text-red-300">{faultNotice || controller.current?.error || message}</p>
        )}
        {controller.current?.cleanupError && <p role="alert" className="text-red-300">交接清理：{controller.current.cleanupError}</p>}
      </div>
      <DebugSection title="控制与输入">
        <p>会话状态 · {state}</p>
        <p>反馈序号：{controller.current?.feedback?.accepted_sequence ?? '—'}</p>
        {pad?.pad && <p className="mt-1">轴：{pad.pad.axes.map((value) => value.toFixed(2)).join(' / ')} · 按下按钮：{pad.pad.buttons.flatMap((value, index) => value.pressed ? [index] : []).join(', ') || '无'}</p>}
        <button type="button" className="action mt-2" disabled={!controller.current && !diagnostics}
          onClick={downloadDiagnostics}>导出近期遥操作诊断</button>
      </DebugSection>
      <div className="control-dock fixed inset-x-0 bottom-0 z-[60]">
        <span>{vehicleName || vehicleId} · {stateLabels[state]} · {inputState.gamepadEnabled ? '手柄输入就绪' : '手柄输入待命'}</span>
        <button type="button" disabled={!ready} className="action" onClick={() => {
          disabledSession.current = controller.current
          stoppedSession.current = controller.current
          input.current?.suspend('手柄已停用至本次会话结束')
        }}>停止并停用手柄</button>
        <button type="button" disabled={state !== 'ready'} className="action emergency-stop" onClick={triggerEmergencyStop}>急停（Space）</button>
      </div>
    </section>
  )
}
