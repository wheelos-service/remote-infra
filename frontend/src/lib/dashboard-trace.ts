import { organizationHeaders, requestOrganization } from './organization-context'
import { teleopConfig } from './teleop-config'
import { newViewingId } from './viewing-api'
import type { ControlFeedback } from './control-protocol'
import type { CameraFeedTrack } from './camera-feed'
import type { DrivingCamera } from './camera-view'

type TraceClock = { local_ms: number; gateway_ms: number; uncertainty_ms: number }
type Coverage = Record<string, { last_seen_ms: number; drops: number }>
export interface TraceStatus {
  trace_id: string; participant: string; gateway_ms: number; start_ms: number; stop_ms?: number; stop_reason?: string; evicted_events?: number; coverage: Coverage
}
export interface ControlObservation {
  stage: string; session_id: string; revision: number; receiver_instance_id?: string; sequence?: number
  accepted_sequence?: number; status?: string; reason?: string
}
type Event = (ControlObservation | { stage: 'frame.presented'; camera: DrivingCamera; track_sid?: string
  generation: number; frame_id: number; subscriber_rtp?: number; capture_ms?: number; capture_clock?: string }) & { local_ms: number }

class TraceRequestError extends Error {
  constructor(readonly status: number) { super('Trace HTTP ' + status) }
}

export class DashboardTrace {
  status?: TraceStatus
  file?: {blob: Blob; url: string; name: string}
  private transfer?: AbortController
  error = ''
  busy = false
  active = false
  private queue: Event[] = []
  private drops = 0
  private pending?: {instance: string; batch: number; clock: TraceClock; drops: number; events: Event[]}
  private batch = 0
  private frameId = 0
  private generation = 0
  private tracks = new WeakMap<CameraFeedTrack, number>()
  private displayed: Partial<Record<DrivingCamera, number>> = {}
  private timer?: ReturnType<typeof setInterval>
  private flushing?: Promise<void>
  private finishing?: Promise<void>
  private instance = newViewingId()
  private binding?: {session_id: string; client_instance_id: string}
  private bound = ''
  private clock = { local_ms: 0, gateway_ms: 0, uncertainty_ms: 0 }
  private renewed = 0
  private disposed = false
  private readonly organization = requestOrganization()

  constructor(private vehicle: string, private bearer: string, private notify: () => void) {}
  private async request(path: string, body?: unknown, download?: AbortSignal) {
    const url = teleopConfig.gatewayUrl.replace(/\/$/, '') + '/api/vehicles/' + encodeURIComponent(this.vehicle) + '/traces' + path
    const response = await fetch(url, {method: download ? 'GET' : 'POST', cache: 'no-store',
      headers: {Authorization: 'Bearer ' + this.bearer, ...organizationHeaders(this.organization), 'Content-Type': body instanceof Blob ? 'application/gzip' : 'application/json'},
      body: body instanceof Blob ? body : JSON.stringify(body), signal: download ?? AbortSignal.timeout(4000)})
    if (!response.ok) throw new TraceRequestError(response.status)
    return response
  }
  private async update(path: string, body?: unknown) {
    const start = performance.now()
    const value: TraceStatus = await (await this.request(path, body)).json()
    const end = performance.now()
    if (this.disposed) return value
    this.clock = {local_ms: (start + end) / 2, gateway_ms: value.gateway_ms, uncertainty_ms: (end-start)/2 + 1}
    if (value.trace_id === this.status?.trace_id && this.status.stop_ms && !value.stop_ms) return value
    this.status = value
    this.notify()
    return value
  }
  bind(session_id: string, client_instance_id: string) {
    this.binding = {session_id, client_instance_id}
    // Register the session while the control room connects. Never wait for
    // diagnostics before sending a command or flushing the media connection.
    if (this.active && this.status) void this.ensureBound('/' + this.status.trace_id).catch(() => {})
  }
  private bindingRequest?: Promise<void>
  private async ensureBound(path: string) {
    if (this.bindingRequest) await this.bindingRequest
    const binding = this.binding
    if (!binding || binding.session_id === this.bound) return
    this.bindingRequest = this.request(path + '/bind', binding).then(() => {
      if (path === '/' + this.status?.trace_id) this.bound = binding.session_id
    }).catch(error => {
      if (!(error instanceof TraceRequestError) || error.status !== 403) throw error
      this.unbind(binding.session_id)
    }).finally(() => { this.bindingRequest = undefined })
    await this.bindingRequest
  }
  unbind(session: string) {
    if (session === this.binding?.session_id) this.binding = undefined
  }
  feedback(stage: 'feedback.received' | 'feedback.processed', data: ControlFeedback) {
    if (!this.active) return
    const {session_id, revision, receiver_instance_id, accepted_sequence, status} = data
    this.control({stage, session_id, revision, receiver_instance_id, accepted_sequence, status,
      reason: data.last_rejection || data.reason})
  }
  command(stage: 'command.created' | 'command.dispatched', data: ControlFeedback, sequence: number) {
    if (!this.active) return
    const {session_id, revision, receiver_instance_id} = data
    this.control({stage, session_id, revision, receiver_instance_id, sequence})
  }
  control(e: ControlObservation) {
    if (this.active) this.push({...e, local_ms: performance.now(),
      ...(e.stage === 'command.dispatched' ? {displayed_frames: {...this.displayed}} : {})})
  }
  clearFrame(camera: DrivingCamera) { delete this.displayed[camera] }
  frame(camera: DrivingCamera, track: CameraFeedTrack, metadata?: VideoFrameCallbackMetadata, visible = true) {
    if (!this.active) return
    let generation = this.tracks.get(track)
    if (!generation) { generation = ++this.generation; this.tracks.set(track, generation) }
    const capture = metadata?.captureTime
    const id = ++this.frameId
    if (visible) {
      if (camera === 'center') this.clearFrame('rear-center')
      if (camera === 'rear-center') this.clearFrame('center')
      this.displayed[camera] = id
    } else this.clearFrame(camera)
    this.push({stage: 'frame.presented', camera, track_sid: track.sid, generation, frame_id: id,
      local_ms: performance.now(), subscriber_rtp: metadata?.rtpTimestamp,
      ...(capture !== undefined && Number.isFinite(capture) && capture >= 0
        ? {capture_ms: capture, capture_clock: 'browser_estimated_capture'} : {})})
  }
  private push(event: Event) {
    if (this.queue.length < 1024) this.queue.push(event)
    else this.drops++
  }
  async start(viewing: string) {
    if (this.disposed || this.preparingFile || this.active || !viewing) return
    if (typeof CompressionStream === 'undefined') {
      this.error = '当前浏览器不支持压缩追踪'
      this.notify()
      return
    }
    this.busy = true; this.error = ''; this.notify()
    try {
      const status = await this.update('', {viewing_session_id: viewing})
      if (this.disposed) {
        void this.request('/' + status.trace_id + '/stop').catch(() => {})
        return
      }
      this.clearFile(); this.active = true; this.bound = ''; this.displayed = {}; this.queue = []; this.pending = undefined; this.drops = 0
      this.renewed = performance.now()
      this.timer = setInterval(() => { void this.flush() }, 800)
      void this.flush()
    } catch (e) { this.error = String(e) }
    finally { this.busy = false; this.notify() }
  }
  private flush() {
    if (!this.flushing) this.flushing = this.send().catch(e => {
      this.error = String(e)
      if (e instanceof TraceRequestError && e.status === 404) {
        this.active = false
        this.status = undefined
        clearInterval(this.timer)
      }
      this.notify()
    }).finally(() => { this.flushing = undefined })
    return this.flushing
  }
  private async send() {
    if (!this.status || this.disposed) return
    const path = '/' + this.status.trace_id
    if (this.active && performance.now() - this.renewed > 8000) {
      this.renewed = performance.now()
      const status = await this.update(path + '/renew')
      if (status.stop_ms) { this.active = false; clearInterval(this.timer); void this.finish(); return }
    }
    await this.ensureBound(path)
    if (!this.pending) {
      this.pending = {instance: this.instance, batch: ++this.batch, clock: this.clock,
        drops: this.drops, events: this.queue.splice(0, 200)}
      this.drops = 0
    }
    // A response can be lost after the Gateway accepted the batch.
    // Retrying its serial number lets the Gateway acknowledge it exactly once.
    const batch = this.pending
    try {
      // Keep HTTP off the frame and command callbacks. Bound every upload,
      // including retries. Drop excess diagnostics instead of bursting later.
      let payload: Blob
      for (;;) {
        const raw = new Blob([JSON.stringify(batch)])
        payload = await new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).blob()
        if (payload.size <= 4096 && raw.size <= 128 * 1024) break
        if (!batch.events.length) throw new Error('追踪数据超出带宽限制')
        batch.drops += batch.events.splice(Math.floor(batch.events.length / 2)).length
      }
      if (this.disposed) return
      const result = await this.update(path + '/browser', payload)
      this.pending = undefined
      if (result.stop_ms && this.active) {
        this.active = false
        clearInterval(this.timer)
        void this.finish()
      }
      this.error = ''
    } catch (error) {
      if (error instanceof TraceRequestError && error.status === 409 && this.active) {
        const status = await this.update(path + '/renew')
        if (status.stop_ms) {
          this.active = false
          clearInterval(this.timer)
          void this.finish()
          return
        }
      }
      if (error instanceof TraceRequestError && (error.status === 400 || error.status === 403)) {
        this.drops += batch.events.length + batch.drops
        this.pending = undefined
      }
      throw error
    }
  }
  async stop() {
    if (!this.status || this.busy) return
    this.error = ''; this.busy = true; this.active = false; clearInterval(this.timer); this.notify()
    try {
      await this.update('/' + this.status.trace_id + '/stop')
      await this.finish()
    } catch (e) {
      this.error = String(e)
      if (e instanceof TraceRequestError && e.status === 404) this.status = undefined
    } finally { this.busy = false; this.notify() }
  }
  private finish() {
    if (!this.finishing) this.finishing = this.drain().finally(() => { this.finishing = undefined; if (!this.disposed) this.notify() })
    return this.finishing
  }
  private async drain() {
    const id = this.status?.trace_id
    const deadline = performance.now() + 3100
    await this.flushing
    while (!this.disposed && this.status?.trace_id === id && performance.now() < deadline - 100 &&
        (this.pending || this.queue.length || this.drops)) {
      await new Promise(resolve => setTimeout(resolve, 800))
      if (performance.now() < deadline - 100) await this.flush()
    }
    await new Promise(resolve => setTimeout(resolve, Math.max(0, deadline - performance.now())))
    // Fetch the final coverage only. Large downloads require a separate click.
    if (!this.disposed && this.status?.trace_id === id) {
      try { await this.update('/' + id + '/renew') }
      catch (error) { this.error = String(error) }
    }
  }
  get preparingFile() { return Boolean(this.transfer || this.finishing || this.busy) }

  async collect() {
    const id = this.status?.trace_id
    if (!id || !this.status?.stop_ms || this.disposed || this.preparingFile || this.file) return
    const transfer = new AbortController()
    this.transfer = transfer
    this.error = ''
    this.notify()
    try {
      // A stopped recording can be 32 MiB. Keep the transfer alive until the
      // whole body arrives or the workbench closes, independent of RPC timeouts.
      const blob = await (await this.request('/' + id, undefined, transfer.signal)).blob()
      if (transfer.signal.aborted || this.status?.trace_id !== id) return
      this.file = {blob, url: URL.createObjectURL(blob), name: 'teleop-trace-' + this.vehicle + '-' + id + '.json'}
    } catch (e) {
      if (transfer.signal.aborted || this.status?.trace_id !== id) return
      this.error = String(e)
      if (e instanceof TraceRequestError && e.status === 404) this.status = undefined
    } finally {
      if (this.transfer === transfer) this.transfer = undefined
      if (!this.disposed) this.notify()
    }
  }
  private clearFile() {
    this.transfer?.abort()
    this.transfer = undefined
    if (this.file) URL.revokeObjectURL(this.file.url)
    this.file = undefined
  }
  updateBearer(bearer: string) { this.bearer = bearer }
  attach() { this.disposed = false }
  dispose() {
    if (this.active && this.status) void this.request('/' + this.status.trace_id + '/stop').catch(() => {})
    this.active = false
    this.disposed = true
    clearInterval(this.timer)
    this.clearFile()
  }
}
