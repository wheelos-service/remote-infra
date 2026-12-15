import type { DashboardTrace } from './dashboard-trace'
import { z } from 'zod'
import { CONTROL_TIMING, resolveControlTiming, type ResolvedControlTiming } from './control-timing'
import { controlSafetyDecision } from './control-safety'
import { GuardianRecovery, type ControlChassis, type GuardianStatus, type TimedSample } from './guardian-recovery'
import { LIVE_SAMPLE_MAX_AGE_MS } from './vehicle-telemetry'
import { organizationHeaders, requestOrganization } from './organization-context'
import {
  base64, controlCommandSchema, controlFeedbackSchema, neutralCommand, signControl,
  type ControlCommand, type ControlFeedback, type Gear,
} from './control-protocol'

const sessionSchema = z.object({
  session_id: z.string().uuid(),
  vehicle_id: z.string(),
  protocol_version: z.literal(2),
  client_instance_id: z.string(),
  contract_version: z.literal(3).optional(),
  receiver_instance_id: z.string().regex(/^[a-f0-9]{32}$/).optional(),
  sender_identity: z.string(),
  status: z.literal('ACTIVE'),
})
const timingPolicySchema = z.object({
  control_tick_ms: z.number().int().positive().optional(),
  watchdog_pause_ms: z.number().int().positive().optional(),
  watchdog_lock_ms: z.number().int().positive().optional(),
  rtc_reconnect_grace_ms: z.number().int().positive().optional(),
  media_pause_grace_ms: z.number().int().positive().optional(),
  ack_budget_ms: z.number().int().positive().optional(),
  feedback_timeout_ms: z.number().int().positive().optional(),
  context_ttl_ms: z.number().int().positive().optional(),
}).optional()
const responseSchema = z.object({
  session: sessionSchema,
  token: z.string().min(1).optional(),
  renew_after_ms: z.number().int().min(CONTROL_TIMING.leaseRenewMinMs).max(CONTROL_TIMING.leaseRenewMaxMs),
  server_time_ms: z.number().int().safe().positive().optional(),
  timing_policy: timingPolicySchema,
})
export type ControllerState = 'idle' | 'acquiring' | 'connecting' | 'ready' | 'locked' | 'releasing' | 'pending' | 'closed'

export function isControlReady(state: ControllerState | undefined, mediaReady: boolean): boolean {
  return state === 'ready' && mediaReady
}

export interface ControlConnection {
  connect(token: string): Promise<void>
  publish(body: Uint8Array): Promise<void>
  disconnect(): Promise<void>
}

// Budgets are centralized in control-timing.ts and measure real progress,
// rather than coupling safety deadlines to packet cadence or sequence count.
const MAX_PENDING_COMMANDS = 64
const MAX_TRACE_EVENTS = 128
const chassisGears = new Map<string, Gear | 'P'>([
  ['GEAR_DRIVE', 'D'], ['GEAR_REVERSE', 'R'], ['GEAR_NEUTRAL', 'N'], ['GEAR_PARKING', 'P'],
])

type TraceEvent = 'input' | 'tick' | 'sign' | 'superseded' | 'dispatch' | 'published' |
  'ack' | 'feedback' | 'renew' | 'fault' | 'disconnect_failed' | 'release_failed' |
  'input_paused' | 'receiver_recovered' | 'guardian_reset' | 'guardian_reset_timeout'
type FaultCode = 'external_fault' | 'invalid_feedback' | 'receiver_changed' | 'unexpected_ack' |
  'vehicle_rejection' | 'stale_command' | 'media_lost' | 'authority_or_feedback_timeout' |
  'send_stalled' | 'ack_timeout' | 'pending_limit' | 'publication_failed' | 'renewal_failed'
export interface ControlTimingEvent {
  event: TraceEvent
  monotonic_ms: number
  sequence: number
  intent_revision: number
  pending_commands: number
  lease_remaining_ms: number
  duration_ms?: number
  wall_elapsed_delta_ms: number
  fault_code?: FaultCode
}

class ControlAPIError extends Error {
  constructor(readonly status: number, detail = '', readonly retryable = false) {
    super(status > 0
      ? `Control API: HTTP ${status}${detail ? ` — ${detail}` : ''}`
      : (detail || 'Control API request failed'))
  }
}

export function steeringAlignedHold(steeringPct?: number): ControlCommand {
  const steering = typeof steeringPct === 'number' && Number.isFinite(steeringPct)
    ? Math.round(Math.max(-100, Math.min(100, -steeringPct))) : 0
  return { steering, throttle: 0, brake: 20, direction: 0 }
}

function isNeutral(c: ControlCommand): boolean {
  return c.steering === 0 && c.throttle === 0 && c.brake === 0 && c.direction === 0 && !c.gear_request
}

function isEmergency(c: ControlCommand): boolean {
  return !c.service_brake && c.brake === 100 && c.throttle === 0 && c.steering === 0 && c.direction === 0
}

function confirmsSafeCommand(sent: ControlCommand, received: ControlCommand | null): boolean {
  return Boolean(received && !sent.gear_request && !received.gear_request &&
    sent.throttle === 0 && sent.direction === 0 && (isNeutral(sent) || sent.brake > 0) &&
    received.steering === sent.steering && received.brake === sent.brake &&
    received.throttle === 0 && received.direction === 0 && received.service_brake === sent.service_brake)
}

export class ControlSessionClient {
  state: ControllerState = 'idle'
  private gearCapability = false
  get supportsGearControl(): boolean { return this.gearCapability }
  requestedGear?: Gear
  private chassisGear?: Gear | 'P'
  private chassisExpiresAt = 0
  feedback?: ControlFeedback
  error = ''
  cleanupError = ''
  private session?: z.infer<typeof sessionSchema>
  private key?: CryptoKey
  private closing = false
  private acquiring = false
  private renewAt = 0
  private leaseDeadline = 0
  private lastFeedback = 0
  private connectedAt = 0
  private sequence = 0
  private pendingCommands: { sequence: number; dispatchedAt: number; command: ControlCommand }[] = []
  private progressAt?: number
  private recoveryAfter?: number
  private standbyAcknowledged = false
  private guardian = new GuardianRecovery()
  private requiresRemote = false
  private trace: ControlTimingEvent[] = []
  private readonly traceStarted = performance.now()
  private readonly traceWallStarted = Date.now()
  private lastTick?: number
  private connectionStarted = false
  private command: ControlCommand = { ...neutralCommand }
  private intentRevision = 0
  private takeoverRevision = -1
  private publishedIntentRevision = 0
  private publishedIntentCommand?: ControlCommand
  private timer?: ReturnType<typeof setInterval>
  private sending?: { started: number; emergency: boolean }
  private sendImmediately = false
  private renewing = false
  private renewTimer?: ReturnType<typeof setTimeout>
  private renewalSeq = 0
  private clockOffsetMs = 0
  private mediaReady = true
  private rtcReconnecting = false
  private rtcReconnectDeadline = 0
  private timing: ResolvedControlTiming = resolveControlTiming()
  private releaseTask?: Promise<void>
  private readonly instanceId = crypto.randomUUID()
  private readonly organizationId = requestOrganization()

  constructor(
    readonly vehicleId: string,
    private readonly gateway: string,
    private readonly bearer: string,
    private readonly connection: ControlConnection,
    private readonly changed: () => void,
    private readonly request: typeof fetch = (input, init) => fetch(input, init),
    private readonly verifyVideo?: () => boolean,
    private readonly dashboardTrace?: DashboardTrace,
  ) {}

  // Bounded, local diagnostics only. Never include credentials, signed bodies,
  // arbitrary transport errors, or command values in this snapshot.
  get diagnostics(): readonly ControlTimingEvent[] {
    return this.trace.map(event => ({ ...event }))
  }

  get clockOffset(): number {
    return this.clockOffsetMs
  }

  get timingPolicy(): ResolvedControlTiming {
    return this.timing
  }

  get neutralAcknowledged(): boolean {
    return !this.verifyVideo || this.standbyAcknowledged
  }

  get chassisValidUntilMs() { return this.chassisExpiresAt }

  get actualGear() {
    return performance.now() < this.chassisExpiresAt ? this.chassisGear : undefined
  }

  get propulsionDirection(): -1 | 0 | 1 {
    const gear = this.actualGear
    if (!this.supportsGearControl || (this.requestedGear && gear !== this.requestedGear)) return 0
    return gear === 'D' ? 1 : gear === 'R' ? -1 : 0
  }

  private propulsionBlocked(command: ControlCommand): boolean {
    return this.supportsGearControl && command.throttle > 0 &&
      (command.direction === 0 || command.direction !== this.propulsionDirection)
  }

  private sampleAge(sample: TimedSample<unknown> | undefined, publishedAt?: number): number {
    const source = sample?.source_timestamp_ms
    const age = sample?.age_ms
    if (typeof source !== 'number' || typeof age !== 'number' || typeof publishedAt !== 'number' ||
        !Number.isFinite(source) || !Number.isFinite(age) || !Number.isFinite(publishedAt)) return Infinity
    const now = Date.now() + this.clockOffsetMs
    const elapsed = now - publishedAt
    if (elapsed < 0 || age < 0 || source > now) return Infinity
    return Math.max(now - source, elapsed + age)
  }

  updateChassisGear(chassis?: TimedSample<{ gear_location?: string }>, publishedAt?: number): void {
    this.chassisExpiresAt = performance.now() + LIVE_SAMPLE_MAX_AGE_MS - this.sampleAge(chassis, publishedAt)
    this.chassisGear = chassisGears.get(chassis?.message?.gear_location ?? '')
  }

  get isEmergencyStop(): boolean {
    return isEmergency(this.command)
  }

  private calibrateClock(serverTimeMs: number | undefined, started: number, finished: number): void {
    const rtt = finished - started
    if (typeof serverTimeMs !== 'number' || !Number.isFinite(rtt) || rtt < 0 || rtt > CONTROL_TIMING.apiTimeoutMs) return
    this.clockOffsetMs = Math.round(serverTimeMs + rtt / 2 - Date.now())
  }

  private record(event: TraceEvent, sequence = this.sequence, duration_ms?: number, fault_code?: FaultCode): void {
    const now = performance.now()
    this.trace.push({ event, monotonic_ms: now, sequence, intent_revision: this.intentRevision,
      pending_commands: this.pendingCommands.length, lease_remaining_ms: Math.max(0, this.leaseDeadline - now),
      duration_ms, fault_code, wall_elapsed_delta_ms: Date.now() - this.traceWallStarted - (now - this.traceStarted) })
    if (this.trace.length > MAX_TRACE_EVENTS) this.trace.shift()
  }

  private async api(path: string, body?: unknown, allowGone = false): Promise<unknown> {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        (async () => {
          const response = await this.request(`${this.gateway.replace(/\/$/, '')}${path}`, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { Authorization: `Bearer ${this.bearer}`, ...organizationHeaders(this.organizationId), 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: abort.signal,
            cache: 'no-store',
          }).catch((cause: unknown) => {
            if (cause instanceof TypeError) throw new ControlAPIError(0, 'Control API network unavailable', true)
            throw cause
          })
          if (allowGone && response.status === 404) return null
          if (!response.ok) {
            let detail = ''
            let retryable = response.status === 429 || [500, 502, 503, 504].includes(response.status)
            if ((response.status === 409 || response.status === 503) && typeof response.text === 'function') {
              const reason = (await response.text().catch(() => '')).trim().slice(0, 512)
              if (response.status === 409) {
                if (reason === 'control lease is already held') {
                  detail = '控制权已被占用，请先在持有控制权的浏览器中释放，再重试。'
                } else if (reason === 'previous vehicle handover is not confirmed') {
                  detail = '上一次车辆交接尚未确认，请等待车端确认；同一操作员的其他车辆会话也可能阻止申请。'
                }
              } else if (response.status === 503) {
                if (reason.includes('handover support required')) {
                  detail = '受管实车控制暂未开放（缺少实车交接确认支持）'
                  retryable = false
                } else if (reason.includes('CONTROL_RECEIVER_UNAVAILABLE')) {
                  detail = '车端控制接收器未就绪，请检查车端连接'
                  retryable = false
                } else if (reason.includes('MANAGED_MAINTENANCE_REQUIRED') || reason.includes('maintenance')) {
                  detail = '平台处于维护排空窗口，暂不可申请或续约控制'
                  retryable = false
                } else if (reason) {
                  detail = '网关服务暂时不可用，请稍后重试'
                }
              }
            }
            throw new ControlAPIError(response.status, detail, retryable)
          }
          return response.status === 204 ? null : await response.json()
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new ControlAPIError(0, 'Control API timed out', true))
            abort.abort()
          }, CONTROL_TIMING.apiTimeoutMs)
        }),
      ])
    } finally { clearTimeout(timer) }
  }

  async acquire(): Promise<void> {
    if (this.state !== 'idle') throw new Error('Controller is already in use')
    if (!this.mediaReady || this.verifyVideo && !this.verifyVideo()) throw new Error('Three camera feeds are not ready')
    this.guardian = new GuardianRecovery()
    this.acquiring = true
    this.error = ''
    this.state = 'acquiring'
    this.changed()
    try {
      const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']) as CryptoKeyPair
      this.key = pair.privateKey
      const publicKey = base64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
      let started = 0
      let response: unknown
      for (let attempt = 0; ; attempt++) {
        started = performance.now()
        try {
          response = await this.api(`/api/vehicles/${encodeURIComponent(this.vehicleId)}/control/acquire`, {
            ...(this.verifyVideo ? {contract_version: 3} : {}), protocol_version: 2, client_instance_id: this.instanceId, public_key_b64: publicKey,
          })
          break
        } catch (error) {
          if (!this.canContinue() || !(error instanceof ControlAPIError) ||
              !error.retryable || error.status === 0 || attempt >= 2) {
            throw error
          }
          await new Promise<void>(resolve => setTimeout(resolve, 500 * 2 ** attempt))
          if (!this.canContinue()) return
        }
      }
      const data = responseSchema.parse(response)
      if (data.timing_policy) this.timing = resolveControlTiming(data.timing_policy)
      this.calibrateClock(data.server_time_ms, started, performance.now())
      this.session = data.session
      if (this.verifyVideo && (data.session.contract_version !== 3 || !data.session.receiver_instance_id) ||
          data.session.vehicle_id !== this.vehicleId ||
          data.session.client_instance_id !== this.instanceId ||
          data.session.sender_identity !== `control-${data.session.session_id}` || !data.token) {
        throw new Error('Control session binding mismatch')
      }
      this.dashboardTrace?.bind(data.session.session_id, this.instanceId)
      this.leaseDeadline = started + data.renew_after_ms * 2
      this.renewAt = started + data.renew_after_ms
      if (!this.canContinue()) return
      if (performance.now() >= this.leaseDeadline) throw new Error('Control lease expired during acquisition')
      this.state = 'connecting'
      this.changed()
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        this.connectionStarted = true
        this.connectedAt = performance.now()
        await Promise.race([
          this.connection.connect(data.token).then(async () => {
            if (this.closing || this.state === 'locked') await this.connection.disconnect()
          }),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error('Control RTC connection timed out')), CONTROL_TIMING.rtcConnectTimeoutMs)
          }),
        ])
      } finally { clearTimeout(timeout) }
      if (!this.canContinue()) return
      if (performance.now() >= this.leaseDeadline) throw new Error('Control lease expired while connecting')
      this.connectedAt = performance.now()
      this.timer = setInterval(() => { void this.tick() }, this.timing.tickMs)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Control connection failed'
      // Explicit HTTP rejections (400/403/409/503) before any session exists
      // created nothing to release; return to idle so the operator can retry
      // without waiting on a phantom handover. Uncertain timeouts (status=0)
      // and safety locks remain latched.
      if (error instanceof ControlAPIError && error.status > 0 &&
          !this.session && !this.closing && this.state === 'acquiring') {
        this.error = message
        this.state = 'idle'
        this.changed()
      } else {
        this.fail(message)
      }
      throw error
    } finally {
      this.acquiring = false
      if (this.closing) {
        await this.connection.disconnect()
        if (this.session) await this.releaseSession()
        else {
          this.state = 'closed'
          this.changed()
        }
      }
    }
  }

  acceptFeedback(sender: string, reliable: boolean, body: Uint8Array): void {
    if (this.closing || this.state === 'locked' || !this.session || sender !== `vehicle-${this.vehicleId}` || !reliable || body.length > 4096) return
    let data: ControlFeedback
    try {
      data = controlFeedbackSchema.parse(JSON.parse(new TextDecoder().decode(body)))
    } catch {
      this.fail('Invalid vehicle control feedback', 'invalid_feedback')
      return
    }
    if (data.session_id !== this.session.session_id || data.vehicle_id !== this.vehicleId) return
    if (this.dashboardTrace?.active) this.dashboardTrace.control({stage: 'feedback.received', session_id: data.session_id, revision: data.revision, receiver_instance_id: data.receiver_instance_id, accepted_sequence: data.accepted_sequence, status: data.status, reason: data.last_rejection || data.reason})
    if (this.session.receiver_instance_id ? data.receiver_instance_id !== this.session.receiver_instance_id || data.simulation === true :
        data.simulation === undefined) {
      this.fail('Incompatible vehicle feedback', 'invalid_feedback')
      return
    }
    if (this.feedback && (data.receiver_instance_id !== this.feedback.receiver_instance_id ||
        data.revision !== this.feedback.revision || data.simulation !== this.feedback.simulation || data.accepted_sequence < this.feedback.accepted_sequence)) {
      this.fail('Receiver changed; release and acquire a new session', 'receiver_changed')
      return
    }
    const previous = this.feedback?.accepted_sequence ?? 0
    const acknowledged = this.pendingCommands.find(command => command.sequence === data.accepted_sequence)
    if (data.accepted_sequence !== previous && !acknowledged) {
      this.fail('Unexpected control acknowledgement', 'unexpected_ack')
      return
    }
    // Check before consuming the ACK: a delayed callback must not revive a
    // command whose progress deadline elapsed before the interval callback ran.
    const now = performance.now()
    if (!this.checkDeadlines(now)) return
    if (acknowledged) {
      this.record('ack', acknowledged.sequence, performance.now() - acknowledged.dispatchedAt)
      this.pendingCommands = this.pendingCommands.filter(command => command.sequence > data.accepted_sequence)
    }
    if (data.status === 'READY' && data.reason === 'awaiting_command_gear_v1') this.gearCapability = true
    if (this.dashboardTrace?.active) this.dashboardTrace.control({stage: 'feedback.processed', session_id: data.session_id, revision: data.revision, receiver_instance_id: data.receiver_instance_id, accepted_sequence: data.accepted_sequence, status: data.status, reason: data.last_rejection || data.reason})
    this.feedback = data
    this.lastFeedback = now
    this.record('feedback', data.accepted_sequence)
    const paused = data.status === 'PAUSED'
    const neutralRequired = paused && data.last_rejection === 'recovery_requires_neutral'
    if (data.status === 'LOCKED' || data.status === 'DISABLED' || (data.last_rejection && !neutralRequired)) {
      const reason = data.last_rejection || data.reason
      this.fail(reason, reason === 'stale_command' ? 'stale_command' : 'vehicle_rejection')
      return
    }
    this.state = 'ready'
    if (paused || data.reason === 'cyber_write_failed' || data.reason === 'cyber_not_published') {
      this.pauseInput(now)
    } else if (acknowledged && (data.status === 'ACCEPTED' || data.status === 'APPLIED')) {
      const freshSafe = now - acknowledged.dispatchedAt < this.timing.pauseMs &&
        confirmsSafeCommand(acknowledged.command, data.command)
      if (freshSafe && isNeutral(acknowledged.command)) {
        this.standbyAcknowledged = true
        this.guardian.acknowledgeNeutral(acknowledged.sequence, acknowledged.dispatchedAt)
      }
      if (this.recoveryAfter !== undefined && !this.rtcReconnecting &&
          acknowledged.sequence > this.recoveryAfter && freshSafe) {
        this.recoveryAfter = undefined
        this.requiresRemote = !isNeutral(this.command) && !this.isEmergencyStop
        this.discardStaleMotion()
        this.record('receiver_recovered', acknowledged.sequence)
      }
      if (!this.inputSuspended) this.progressAt = acknowledged.dispatchedAt
    }
    this.changed()
  }

  get inputSuspended(): boolean { return this.recoveryAfter !== undefined || this.rtcReconnecting }

  private pauseInput(now: number): void {
    if (this.recoveryAfter !== undefined || this.state !== 'ready') return
    // Any signatures already being computed and ACKs already in flight belong
    // to the old intent. Keep the ACK ledger, but never re-use that intent.
    this.recoveryAfter = this.sequence
    this.progressAt ??= this.sending?.started ?? now
    this.requiresRemote = false
    if (!this.isEmergencyStop) {
      this.command = this.neutralAcknowledged && this.remoteControlActive && this.supportsGearControl
        ? { ...steeringAlignedHold(this.guardian.steering), brake: 25, service_brake: true }
        : { ...neutralCommand }
      this.intentRevision++
    }
    this.guardian.requireNewObservation(now)
    this.record('input_paused')
    this.changed()
  }

  setRtcReconnecting(reconnecting: boolean): void {
    if (this.closing || this.state === 'closed' || this.state === 'locked') return
    const now = performance.now()
    if (reconnecting) {
      if (!this.rtcReconnecting) {
        this.rtcReconnecting = true
        this.rtcReconnectDeadline = now + this.timing.rtcReconnectGraceMs
        this.pauseInput(now)
      }
      return
    }
    if (!this.rtcReconnecting || !this.checkDeadlines(now)) return
    this.rtcReconnecting = false
    this.rtcReconnectDeadline = 0
    // Reconnected is a transport event. Only fresh, matching feedback proves
    // progress, so neither ACK nor feedback deadlines are rebased here.
    this.changed()
    if (this.isEmergencyStop) void this.tick()
  }

  private videoHoldRevision = -1

  updateArbitration(status: TimedSample<GuardianStatus> | undefined,
      chassis: TimedSample<ControlChassis> | undefined,
      publishedAt?: number, sourcesOmitted = false): void {
    this.guardian.observe(status, this.sampleAge(status, publishedAt),
      chassis, this.sampleAge(chassis, publishedAt), sourcesOmitted)
    if (this.guardian.paused) this.pauseInput(performance.now())
    this.discardStaleMotion()
  }

  get remoteControlActive(): boolean {
    return this.guardian.remote
  }

  get handheldReady(): boolean {
    return this.actionsReady && this.remoteControlActive
  }

  private get actionsReady(): boolean {
    const now = performance.now()
    return this.state === 'ready' && this.mediaReady && !this.closing && this.neutralAcknowledged &&
      !this.inputSuspended && !this.isEmergencyStop && !this.guardian.pending &&
      now < this.leaseDeadline && now - this.lastFeedback < this.timing.pauseMs &&
      (this.progressAt === undefined || now - this.progressAt < this.timing.pauseMs) &&
      (!this.verifyVideo || this.verifyVideo())
  }

  get canRequestTakeover(): boolean { return this.actionsReady && this.guardian.takeoverAvailable }
  get canResetGuardian(): boolean {
    return this.actionsReady && this.standbyAcknowledged && this.guardian.resetAvailable
  }
  get recoveryMessage(): string {
    if (this.isEmergencyStop) return '已请求急停。Wheel101 接管后的中立指令为 START，无法通过 RB 解除急停，请现场处理'
    if (this.inputSuspended || this.guardian.paused) return '控制链路中断，输入已暂停，等待车端确认恢复'
    if (!this.standbyAcknowledged && this.guardian.resetAvailable) return '等待车端确认中立指令'
    return this.guardian.message
  }

  requestTakeover(): ControlCommand | undefined {
    if (!this.canRequestTakeover) return
    const command = steeringAlignedHold(this.guardian.steering)
    this.setCommand(command)
    this.takeoverRevision = this.intentRevision
    this.sendNow()
    return command
  }

  requestGuardianReset(): boolean {
    if (!this.canResetGuardian) return false
    this.guardian.beginReset(this.sequence)
    this.command = { ...neutralCommand }
    this.intentRevision++
    this.record('guardian_reset')
    this.changed()
    this.sendNow()
    return true
  }

  private sendNow(): void {
    if (this.sending) this.sendImmediately = true
    else void this.tick()
  }

  private discardStaleMotion(): void {
    if (!this.requiresRemote || this.remoteControlActive || this.isEmergencyStop) return
    this.requiresRemote = false
    this.command = { ...neutralCommand }
    this.intentRevision++
    this.changed()
  }

  selectVideoPauseCommand() {
    if (this.isEmergencyStop) return { outcome: 'emergency_stop', command: { ...this.command } } as const
    if (this.inputSuspended) return { outcome: 'control_paused', command: { ...this.command } } as const
    if (this.neutralAcknowledged && this.remoteControlActive) {
      const command = steeringAlignedHold(this.guardian.steering)
      if (this.supportsGearControl) command.service_brake = true
      this.setCommand(command)
      this.videoHoldRevision = this.intentRevision
      return { outcome: 'remote_brake_20', command } as const
    }
    this.setCommand(neutralCommand)
    return { outcome: 'standby', command: { ...neutralCommand } } as const
  }

  setCommand(command: ControlCommand): void {
    if (this.state !== 'ready' || !this.mediaReady) throw new Error('Vehicle control is not ready')
    const next = controlCommandSchema.parse(command)
    if (!isEmergency(next) && (this.isEmergencyStop || this.inputSuspended || this.guardian.pending)) return
    this.videoHoldRevision = -1
    if ((next.gear_request || next.service_brake) && !this.supportsGearControl) throw new Error('车端未开放手柄挡位与行车制动')
    const neutral = !next.gear_request && !next.service_brake && next.steering === 0 && next.throttle === 0 && next.direction === 0
    if (!this.neutralAcknowledged && !(neutral && (next.brake === 0 || next.brake === 100))) {
      throw new Error('Waiting for signed standby acknowledgement')
    }
    if (!isNeutral(next)) this.guardian.leaveStandby()
    this.requiresRemote = this.remoteControlActive && !isNeutral(next) && !isEmergency(next)
    if (next.gear_request) this.requestedGear = next.gear_request
    if (next.gear_request === this.command.gear_request && next.service_brake === this.command.service_brake &&
        next.steering === this.command.steering && next.throttle === this.command.throttle &&
        next.brake === this.command.brake && next.direction === this.command.direction) return
    this.command = next
    this.intentRevision++
    this.record('input')
  }

  setMediaReady(ready: boolean): void {
    this.mediaReady = ready
    if (!ready && ['acquiring', 'connecting', 'ready'].includes(this.state)) {
      this.fail(controlSafetyDecision('media_lost').message, 'media_lost')
    }
  }

  private canContinue(): boolean {
    return !this.closing && this.state !== 'locked' && this.mediaReady
  }

  fail(message: string, code: FaultCode = 'external_fault'): void {
    if (this.closing || this.state === 'closed' || this.state === 'locked') return
    this.command = { ...neutralCommand }
    this.error = message
    this.state = 'locked'
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    if (this.renewTimer) clearTimeout(this.renewTimer)
    this.renewTimer = undefined
    this.renewing = false
    this.renewalSeq++
    this.record('fault', this.sequence, undefined, code)
    this.changed()
    // Closing the RTC connection stops resume/replay attempts. Receiver fencing
    // and freshness checks remain authoritative for anything already enqueued.
    if (this.connectionStarted) {
      void this.disconnectAfterFault()
    }
  }

  private async disconnectAfterFault(): Promise<void> {
    try { await this.connection.disconnect() } catch {
      if (this.closing || this.state === 'closed') return
      this.cleanupError = 'Control RTC disconnect failed; release is still required'
      this.record('disconnect_failed')
      this.changed()
    }
  }

  private checkDeadlines(now: number): boolean {
    if (now >= this.leaseDeadline) {
      this.fail(controlSafetyDecision('feedback_timeout').message, 'authority_or_feedback_timeout')
      return false
    }
    if (this.rtcReconnecting && now >= this.rtcReconnectDeadline) {
      this.fail('Control RTC reconnection timed out', 'authority_or_feedback_timeout')
      return false
    }
    if (this.feedback
      ? now - this.lastFeedback >= this.timing.feedbackTimeoutMs
      : now - this.connectedAt >= CONTROL_TIMING.initialFeedbackTimeoutMs) {
      this.fail(controlSafetyDecision('feedback_timeout').message, 'authority_or_feedback_timeout')
      return false
    }
    const sendAge = this.sending ? now - this.sending.started : 0
    if (sendAge >= this.timing.lockMs) {
      this.fail('Control signing or publication stalled', 'send_stalled')
      return false
    }
    // Use the dispatch time of the last acknowledged command. Repeated status
    // packets, including PAUSED, cannot move either deadline forward.
    const progressAge = this.progressAt === undefined ? 0 : now - this.progressAt
    if (progressAge >= this.timing.ackBudgetMs) {
      this.fail('Control acknowledgement progress timed out', 'ack_timeout')
      return false
    }
    if (Math.max(sendAge, progressAge, this.feedback ? now - this.lastFeedback : 0) >= this.timing.pauseMs) {
      this.pauseInput(now)
    }
    return true
  }

  async tick(): Promise<void> {
    if (this.closing || this.state === 'locked' || !this.session) return
    const now = performance.now()
    this.record('tick', this.sequence, this.lastTick === undefined ? undefined : now - this.lastTick)
    this.lastTick = now
    if (!this.checkDeadlines(now)) return
    if (this.guardian.expire()) {
      this.record('guardian_reset_timeout')
      this.changed()
    }
    this.discardStaleMotion()
    if (!this.renewing && now >= this.renewAt) {
      this.renewing = true
      void this.renew(0, ++this.renewalSeq)
    }
    if (this.rtcReconnecting || this.state !== 'ready' || !this.feedback || !this.key) return
    // B can supersede a stalled signature or publish. The receiver's sequence
    // fence also protects against an older packet arriving after the stop.
    if (this.sending && (!this.isEmergencyStop || this.sending.emergency)) return
    const flight = { started: now, emergency: this.isEmergencyStop }
    this.sending = flight
    this.sendImmediately = false
    const intentRevision = this.intentRevision
    const signedCommand = { ...this.command }
    if (this.propulsionBlocked(signedCommand)) {
      signedCommand.throttle = 0
      signedCommand.direction = 0
    }
    const sequence = ++this.sequence
    let dispatched = false
    try {
      if (this.dashboardTrace?.active) this.dashboardTrace.control({stage: 'command.created', session_id: this.session.session_id, revision: this.feedback.revision, receiver_instance_id: this.feedback.receiver_instance_id, sequence})
      const body = await signControl(this.key, {
        version: 2, type: 'control', vehicle_id: this.vehicleId,
        session_id: this.session.session_id, client_instance_id: this.instanceId,
        receiver_instance_id: this.feedback.receiver_instance_id, revision: this.feedback.revision,
        sequence, timestamp_ms: Math.max(1, Math.round(Date.now() + this.clockOffsetMs)), command: signedCommand,
      })
      this.record('sign', sequence, performance.now() - now)
      if (this.sending !== flight || !this.canContinue() || this.state !== 'ready' ||
          !this.checkDeadlines(performance.now()) || this.rtcReconnecting) return
      this.discardStaleMotion()
      // Recheck the takeover gate after signing. The chassis or Guardian
      // may have changed since the operator pressed X.
      if (intentRevision === this.takeoverRevision && intentRevision === this.intentRevision &&
          !this.canRequestTakeover) {
        this.command = { ...neutralCommand }
        this.intentRevision++
      }
      if (intentRevision !== this.intentRevision || this.propulsionBlocked(signedCommand) ||
          performance.now() - now >= this.timing.pauseMs) {
        this.record('superseded', sequence)
        return
      }
      if (this.verifyVideo && !this.verifyVideo() && intentRevision !== this.videoHoldRevision &&
          !this.inputSuspended && !this.isEmergencyStop && !isNeutral(signedCommand)) {
        // A frame can expire before the video effect disarms the input.
        // Supersede the signature immediately and retain the video grace.
        this.selectVideoPauseCommand()
        this.record('superseded', sequence)
        this.changed()
        return
      }
      if (this.pendingCommands.length >= MAX_PENDING_COMMANDS) {
        this.fail('Too many unacknowledged control commands', 'pending_limit')
        return
      }
      const dispatchedAt = performance.now()
      // Register before calling publish: feedback may arrive before its promise
      // settles. Sequence numbers consumed by discarded signatures stay unique.
      if (signedCommand.gear_request) {
        this.command = { ...neutralCommand }
        this.intentRevision++
      } else if (intentRevision === this.takeoverRevision) {
        // Only the press is a takeover. Subsequent 50 ms heartbeats may hold
        // the brake in REMOTE, but cannot repeat a denied or lost request.
        this.command = this.supportsGearControl
          ? { ...signedCommand, service_brake: true }
          : { ...neutralCommand }
        this.intentRevision++
      }
      this.pendingCommands.push({ sequence, dispatchedAt, command: signedCommand })
      this.progressAt ??= dispatchedAt
      dispatched = true
      this.record('dispatch', sequence, dispatchedAt - now)
      if (this.dashboardTrace?.active) this.dashboardTrace.control({stage: 'command.dispatched', session_id: this.session.session_id, revision: this.feedback.revision, receiver_instance_id: this.feedback.receiver_instance_id, sequence})
      await this.connection.publish(new TextEncoder().encode(body))
      if (this.sending !== flight || !this.canContinue()) return
      this.publishedIntentRevision = intentRevision
      this.publishedIntentCommand = signedCommand
      this.record('published', sequence, performance.now() - dispatchedAt)
      this.checkDeadlines(performance.now())
    } catch {
      if (this.sending !== flight || !this.canContinue()) return
      if (!dispatched) this.fail('Control signing failed', 'publication_failed')
      else if (this.checkDeadlines(performance.now())) this.pauseInput(performance.now())
    } finally {
      if (this.sending === flight) {
        this.sending = undefined
        if (this.sendImmediately && this.canContinue()) void this.tick()
      }
    }
  }

  async neutralizeAndPublish(timeoutMs = CONTROL_TIMING.neutralizeBudgetMs): Promise<void> {
    if (!isControlReady(this.state, this.mediaReady)) return
    const safeCommand = this.isEmergencyStop || this.inputSuspended ? { ...this.command } : { ...neutralCommand }
    this.setCommand(safeCommand)
    const targetRevision = this.intentRevision
    const deadline = performance.now() + timeoutMs
    while (performance.now() < deadline && this.canContinue()) {
      await this.tick()
      const published = this.publishedIntentCommand
      if (this.publishedIntentRevision === targetRevision && published &&
          published.steering === safeCommand.steering && published.throttle === safeCommand.throttle &&
          published.brake === safeCommand.brake && published.direction === safeCommand.direction) return
      await new Promise((resolve) => setTimeout(resolve, CONTROL_TIMING.controlYieldMs))
    }
    this.fail('Safe control publication timed out', 'publication_failed')
    throw new Error('Safe control publication timed out')
  }

  private async renew(attempt = 0, seq = this.renewalSeq): Promise<void> {
    const session = this.session
    if (!session || !this.canContinue() || seq !== this.renewalSeq) {
      this.renewing = false
      return
    }
    const started = performance.now()
    if (started >= this.leaseDeadline) {
      this.renewing = false
      this.fail(controlSafetyDecision('feedback_timeout').message, 'authority_or_feedback_timeout')
      return
    }
    try {
      const data = responseSchema.parse(await this.api(`/api/control/${session.session_id}/renew`, {}))
      if (data.session.session_id !== session.session_id ||
          data.session.client_instance_id !== this.instanceId ||
          data.session.vehicle_id !== this.vehicleId ||
          data.session.sender_identity !== session.sender_identity) throw new Error('Renew binding mismatch')
      if (performance.now() >= this.leaseDeadline) throw new Error('Lease expired during renewal')
      if (!this.canContinue() || seq !== this.renewalSeq) {
        this.renewing = false
        return
      }
      if (performance.now() >= started + data.renew_after_ms * 2) throw new Error('Renewed lease already expired')
      if (data.timing_policy) this.timing = resolveControlTiming(data.timing_policy)
      this.calibrateClock(data.server_time_ms, started, performance.now())
      this.leaseDeadline = started + data.renew_after_ms * 2
      this.renewAt = started + data.renew_after_ms
      this.renewing = false
      this.record('renew', this.sequence, performance.now() - started)
    } catch (error) {
      if (!this.canContinue() || seq !== this.renewalSeq) {
        this.renewing = false
        return
      }
      if (error instanceof ControlAPIError && error.retryable) {
        const delay = Math.min(500 * 2 ** attempt, 2_000)
        if (performance.now() + delay + CONTROL_TIMING.apiTimeoutMs < this.leaseDeadline) {
          this.renewTimer = setTimeout(() => {
            this.renewTimer = undefined
            void this.renew(attempt + 1, seq)
          }, delay)
          return
        }
      }
      this.renewing = false
      this.fail('Control renewal failed', 'renewal_failed')
    }
  }

  async release(): Promise<void> {
    if (this.state === 'closed') return
    this.closing = true
    this.cleanupError = ''
    if (this.timer) clearInterval(this.timer)
    if (this.renewTimer) clearTimeout(this.renewTimer)
    this.renewTimer = undefined
    this.renewing = false
    this.renewalSeq++
    this.command = { ...neutralCommand }
    this.state = 'releasing'
    this.changed()
    // An acquire already in flight is released in acquire's finally block.
    if (!this.session) {
      await this.connection.disconnect()
      if (!this.acquiring) {
        this.state = 'closed'
        this.changed()
      }
      return
    }
    await this.releaseSession()
  }

  private releaseSession(): Promise<void> {
    if (this.releaseTask) return this.releaseTask
    this.releaseTask = this.finishRelease()
    return this.releaseTask
  }

  private async handoverConfirmed(sessionID: string): Promise<boolean> {
    const status = z.object({
      vehicle_id: z.string(), session_id: z.string(), state: z.string(), revision: z.number().int().optional(),
      vehicle_handover_confirmed: z.boolean(),
    }).parse(await this.api(`/api/vehicles/${encodeURIComponent(this.vehicleId)}/control/handover`))
    if (this.dashboardTrace?.active && status.vehicle_id === this.vehicleId && status.session_id === sessionID && status.revision !== undefined) this.dashboardTrace.control({stage: 'handover.observed', session_id: sessionID, revision: status.revision, status: status.state})
    return status.vehicle_id === this.vehicleId && status.session_id === sessionID &&
      status.state === 'CONFIRMED' && status.vehicle_handover_confirmed
  }

  async refreshHandover(): Promise<boolean> {
    if (this.state !== 'pending' || this.releaseTask || !this.session) return false
    if (!await this.handoverConfirmed(this.session.session_id) || this.releaseTask || this.state !== 'pending') return false
    this.state = 'closed'
    this.dashboardTrace?.unbind(this.session.session_id)
    this.cleanupError = ''
    this.changed()
    return true
  }

  private async finishRelease(): Promise<void> {
    try {
      let disconnectCleanupError = ''
      let disconnectTimer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          this.connection.disconnect(),
          new Promise<never>((_, reject) => {
            disconnectTimer = setTimeout(() => reject(new Error('Control RTC disconnect timed out')),
              CONTROL_TIMING.rtcDisconnectBudgetMs)
          }),
        ])
      } catch {
        disconnectCleanupError = 'Control RTC disconnect failed; release continues through Gateway'
        this.record('disconnect_failed')
      } finally { clearTimeout(disconnectTimer) }
      if (this.session) await this.api(`/api/control/${this.session.session_id}/release`, {}, true)
      const session = this.session
      if (!session) return
      this.state = 'pending'
      this.changed()
      const until = performance.now() + CONTROL_TIMING.handoverTimeoutMs
      while (performance.now() < until) {
        if (await this.handoverConfirmed(session.session_id)) {
          this.state = 'closed'
          this.dashboardTrace?.unbind(session.session_id)
          this.cleanupError = disconnectCleanupError
          this.changed()
          return
        }
        await new Promise((resolve) => setTimeout(resolve, CONTROL_TIMING.handoverPollMs))
      }
      throw new Error('Vehicle handover is still pending')
    } catch (error) {
      this.state = 'pending'
      this.cleanupError = error instanceof ControlAPIError ? error.message :
        error instanceof Error && error.message === 'Vehicle handover is still pending' ? error.message :
          'Control release failed; vehicle handover is not confirmed'
      this.record('release_failed')
      this.changed()
      this.releaseTask = undefined
      throw new Error(this.cleanupError)
    }
  }
}
