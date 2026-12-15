import { CONTROL_TIMING } from './control-timing'
import { LIVE_SAMPLE_MAX_AGE_MS } from './vehicle-telemetry'

export type GuardianStatus = {
  state?: string
  safety_override?: string
  error_code?: string
  reason?: string
}
export type ControlChassis = {
  driving_mode?: string
  steering_percentage?: number
  speed_mps?: number
}
export type TimedSample<T> = { age_ms?: number; source_timestamp_ms?: number; message?: T }
type ResetRequest = {
  started: number
  previousSource: number
  previousChassis: number
  afterSequence: number
  acknowledgedDispatch?: number
}

// One instance per control session. On Wheel101 the first non-standby write
// (including STOP) makes subsequent neutral packets START, even if Guardian
// rejected the takeover. A later AUTO/MANUAL report cannot undo that fact.
export class GuardianRecovery {
  private status?: GuardianStatus
  private chassis?: ControlChassis
  private source = 0
  private chassisSource = 0
  private statusAt = -Infinity
  private chassisAt = -Infinity
  private resumeAfter = -Infinity
  private pausedSource = 0
  private pausedChassis = 0
  private standby = true
  private request?: ResetRequest
  private result?: 'timeout' | 'cleared'

  observe(status: TimedSample<GuardianStatus> | undefined, statusAge: number,
      chassis: TimedSample<ControlChassis> | undefined, chassisAge: number, omitted: boolean): void {
    const now = performance.now()
    const chassisSource = chassis?.source_timestamp_ms ?? 0
    this.chassis = chassis?.message
    this.chassisAt = this.chassis && chassisSource >= this.chassisSource ? now - chassisAge : -Infinity
    if (Number.isFinite(this.chassisAt)) this.chassisSource = chassisSource
    // A compact snapshot may carry a newer chassis without Guardian. It can
    // invalidate a confirmation, but cannot extend or confirm one.
    if (omitted && !status?.message) {
      if ((!this.chassisControlled || !this.fresh) && this.status?.state === 'REMOTE') this.statusAt = -Infinity
      return
    }
    const source = status?.source_timestamp_ms ?? 0
    this.status = status?.message
    this.statusAt = this.status && source >= this.source ? now - statusAge : -Infinity
    if (Number.isFinite(this.statusAt)) this.source = source
    if (this.status?.state === 'REMOTE') {
      this.standby = false
      if (!this.chassisControlled || !this.fresh) this.statusAt = -Infinity
    }
    this.checkConfirmation()
  }

  requireNewObservation(now: number): void {
    this.resumeAfter = now
    // A duplicate can have the same millisecond as the pause. Require both
    // producers to advance, even if a later envelope repeats that sample.
    this.pausedSource = this.source
    this.pausedChassis = this.chassisSource
    this.statusAt = -Infinity
  }

  private get chassisControlled(): boolean {
    const mode = this.chassis?.driving_mode
    return mode === 'COMPLETE_AUTO_DRIVE' || mode === 'COMPLETE_REMOTE_DRIVE'
  }

  get fresh(): boolean {
    const oldest = Math.min(this.statusAt, this.chassisAt)
    return this.source > this.pausedSource && this.chassisSource > this.pausedChassis &&
      oldest >= this.resumeAfter && performance.now() - oldest < LIVE_SAMPLE_MAX_AGE_MS
  }

  get steering(): number | undefined { return this.chassis?.steering_percentage }
  get pending(): boolean { return Boolean(this.request) }
  get paused(): boolean { return this.fresh && this.status?.reason === 'remote_paused_hold' }
  private get emergencyOverride(): boolean {
    return this.status?.safety_override === 'SAFETY_OVERRIDE_HARD_ESTOP' ||
      this.status?.safety_override === 'SAFETY_OVERRIDE_SOFT_STOP'
  }
  get emergency(): boolean { return this.status?.state === 'EMERGENCY' || this.emergencyOverride }
  get remote(): boolean {
    return this.fresh && this.chassisControlled && this.status?.state === 'REMOTE' &&
      this.status.safety_override === 'SAFETY_OVERRIDE_NONE' && !this.paused
  }
  get takeoverAvailable(): boolean {
    return this.fresh && !this.pending && this.status?.safety_override === 'SAFETY_OVERRIDE_NONE' &&
      (this.chassisControlled || this.chassis?.driving_mode === 'COMPLETE_MANUAL') &&
      (this.status.state === 'AUTO' || this.status.state === 'MANUAL')
  }
  get resetAvailable(): boolean {
    const speed = this.chassis?.speed_mps
    return this.standby && !this.pending && this.fresh && this.status?.state === 'EMERGENCY' && this.emergencyOverride &&
      typeof speed === 'number' && Number.isFinite(speed) && Math.abs(speed) <= 0.1
  }

  leaveStandby(): void {
    this.standby = false
    this.request = undefined
    this.result = undefined
  }

  beginReset(afterSequence: number): void {
    this.result = undefined
    this.request = { started: performance.now(), previousSource: this.source,
      previousChassis: this.chassisSource, afterSequence }
  }

  acknowledgeNeutral(sequence: number, dispatchedAt: number): void {
    if (this.request && sequence > this.request.afterSequence) {
      this.request.acknowledgedDispatch ??= dispatchedAt
      this.checkConfirmation()
    }
  }

  expire(): boolean {
    if (!this.request || performance.now() - this.request.started < CONTROL_TIMING.guardianResetMs) return false
    this.request = undefined
    this.result = 'timeout'
    return true
  }

  private checkConfirmation(): void {
    if (this.expire() || this.request?.acknowledgedDispatch === undefined || !this.fresh ||
        this.source <= this.request.previousSource || this.chassisSource <= this.request.previousChassis ||
        Math.min(this.statusAt, this.chassisAt) < this.request.acknowledgedDispatch ||
        this.status?.safety_override !== 'SAFETY_OVERRIDE_NONE') return
    if (!this.remote && this.status.state !== 'AUTO' && this.status.state !== 'MANUAL') return
    this.result = 'cleared'
    this.request = undefined
  }

  get message(): string {
    if (this.pending) return this.fresh ? '已请求解除急停，等待 Guardian 确认' : '已请求解除急停，等待新的 Guardian 与底盘反馈'
    if (this.emergency && !this.standby) {
      return 'Wheel101 已进入接管流程，中立指令会发送 START，无法通过 RB 解除急停，请现场处理'
    }
    if (!this.fresh) return 'Guardian 或底盘反馈缺失或已过期，驾驶输入已暂停'
    if (this.emergency) {
      if (this.resetAvailable) return this.result === 'timeout' ? '3 秒内未解除急停，排除故障后可重试' : '车辆已停稳，可按 RB 请求解除急停'
      if (this.status?.state !== 'EMERGENCY' || !this.emergencyOverride) return '等待 Guardian 确认急停状态和安全覆盖'
      return '请等待底盘确认车速在 ±0.1 m/s 内'
    }
    if (this.result === 'timeout') return '3 秒内未确认解除急停，请检查车端反馈'
    if (this.result === 'cleared') {
      if (this.remote) return '急停已解除，确认 REMOTE，请松开按钮并回中'
      if (this.takeoverAvailable) return '急停已解除，按 X 请求接管'
    }
    return ''
  }
}
