import { CAMERA_TIMING, RECEIVER_TTL_MS } from '../lib/control-timing'
import { useCallback, useEffect, useRef, useState } from 'react'
import { CLOCK_DRIFT, MAX_CAPTURE_AGE_MS, captureAgeMs, captureDeadline, decodeCaptureStamp, readGeneratedFrame, type BenchClock } from '../lib/bench-camera'
import { organizationHeaders, requestOrganization } from '../lib/organization-context'
import { teleopConfig } from '../lib/teleop-config'
import type { CameraFeedTrack } from '../lib/camera-feed'
import { stampedCameras as names, type DrivingCamera } from '../lib/camera-view'
import type { TeleopDiagnosticsBuffer } from '../lib/teleop-diagnostics'

import { BenchVideoStats } from '../lib/bench-video-stats'

type Tracks = Partial<Record<DrivingCamera, CameraFeedTrack>>

export function useBenchCameras(vehicle: string, bearer: string, requested: boolean, connected: boolean,
  tracks: Tracks, frames: Tracks, rear: boolean, diagnostics: TeleopDiagnosticsBuffer) {
  const [eligible, setEligible] = useState(false)
  const receiverUntil = useRef(0)
  const [receiverReady, setReceiverReady] = useState(false)
  const [requestBlocker, setRequestBlocker] = useState('')
  const [ready, setReady] = useState(false)
  const clock = useRef<BenchClock | undefined>(undefined)
  const samples = useRef(new Map<CameraFeedTrack, { until: number; stamp: number; since: number }>())
  // A late frame can be displayed, but must never count towards readiness.
  const displayed = useRef(new Map<CameraFeedTrack, { clock: BenchClock; stamp: number; until: number }>())
  const canvas = useRef<CanvasRenderingContext2D | null>(null)
  const current = useRef({connected, tracks, frames, rear})
  current.current = {connected, tracks, frames, rear}
  const windows = useRef(new Map<string, BenchVideoStats>())
  useEffect(() => {
    if (!eligible) return
    for (const name of names) windows.current.set(name, new BenchVideoStats(performance.now()))
    const timer = setInterval(() => {
      const now = performance.now()
      for (const name of names) {
        if (name === 'rear-center' && !current.current.tracks[name]) continue
        const stats = windows.current.get(name)!
        const window = stats.window(name, now)
        diagnostics.recordWindow(window)
        void stats.transportDelta(current.current.tracks[name]).then(delta => {window.transport = delta}).catch(() => {})
      }
    }, 10000)
    return () => { clearInterval(timer); windows.current.clear() }
  }, [eligible, diagnostics])
  const present = useCallback((name: DrivingCamera, track: CameraFeedTrack, count?: number) => {
    if (current.current.tracks[name] === track) windows.current.get(name)?.present(track, count, performance.now())
  }, [])
  const latency = useCallback((name: typeof names[number], now: number) => {
    const { connected, tracks, frames } = current.current
    const track = tracks[name]
    if (!connected || !track || frames[name] !== track) return
    const sample = displayed.current.get(track)
    if (!sample) return
    // Keep the original clock across resyncs, just like the capture deadline.
    const ageMs = captureAgeMs(sample.clock, sample.stamp, now)
    if (ageMs !== undefined) return { ageMs, overdue: now >= sample.until }
  }, [])
  const check = useCallback(() => {
    const now = performance.now()
    const {connected, tracks, frames, rear} = current.current
    return !document.hidden && connected && names.every(name => {
      // Keep all three front gates, and require the fourth verified feed in reverse.
      if (name === 'rear-center' && !rear) return true
      const track = tracks[name]
      const sample = track && samples.current.get(track)
      return sample && frames[name] === track && sample.until > now && now - sample.since >= CAMERA_TIMING.readyWindowMs
    })
  }, [])
  useEffect(() => {
    if (!requested) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function sync() {
      const started = performance.now()
      try {
        const response = await fetch(teleopConfig.gatewayUrl.replace(/\/$/, '') +
          '/api/vehicles/' + encodeURIComponent(vehicle) + '/control/bench-clock', {
          cache: 'no-store', headers: {Authorization: 'Bearer ' + bearer, ...organizationHeaders(requestOrganization())},
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(CAMERA_TIMING.clockTimeoutMs)]),
        })
        if (response.status === 403) {
          clock.current = undefined
          receiverUntil.current = 0
          samples.current.clear()
          displayed.current.clear()
          return
        }
        if (!response.ok) throw new Error('clock unavailable')
        const data = await response.json()
        if (abort.signal.aborted) return
        if (Number.isSafeInteger(data.epoch) && data.epoch > 0 && Number.isSafeInteger(data.elapsed_ms) && data.elapsed_ms >= 0) {
          if (clock.current?.epoch !== data.epoch) {
            samples.current.clear()
            displayed.current.clear()
          }
          clock.current = {epoch: data.epoch, elapsed_ms: data.elapsed_ms, started, received: performance.now()}
          receiverUntil.current = Number.isSafeInteger(data.receiver_ttl_ms) ? started + Math.min(data.receiver_ttl_ms, RECEIVER_TTL_MS) : 0
          setRequestBlocker(({
            lease_held: '车辆控制权已被占用',
            awaiting_vehicle: '上次控制已撤销，等待车辆确认已退出远程驾驶',
            awaiting_revocation: '等待车端撤销上一次控制',
            operator_busy: '请完成该操作员在其他车辆上的控制交接',
          } as Record<string, string>)[data.control_request_blocker] ?? '')
          setEligible(true)
        }
      } catch { /* Existing samples expire on the monotonic deadline. */ }
      if (!abort.signal.aborted) timer = setTimeout(sync, CAMERA_TIMING.clockSyncMs)
    }
    void sync()
    const poll = setInterval(() => { setReady(check()); setReceiverReady(performance.now() < receiverUntil.current) }, CAMERA_TIMING.readyPollMs)
    return () => {
      abort.abort(); clearTimeout(timer); clearInterval(poll)
      clock.current = undefined; samples.current.clear(); displayed.current.clear()
      setReady(false); setEligible(false); setRequestBlocker('')
    }
  }, [vehicle, bearer, requested, check])
  const invalidate = useCallback((track?: CameraFeedTrack) => {
    if (track) {
      samples.current.delete(track)
      displayed.current.delete(track)
    }
    setReady(check())
  }, [check])
  useEffect(() => {
    if (!connected) { samples.current.clear(); displayed.current.clear(); setReady(false) }
    for (const track of displayed.current.keys()) if (!Object.values(tracks).includes(track)) displayed.current.delete(track)
    for (const track of samples.current.keys()) if (!Object.values(tracks).includes(track)) samples.current.delete(track)
  }, [connected, tracks])
  const sample = useCallback((name: DrivingCamera, track: CameraFeedTrack, video: HTMLVideoElement, rtpTimestamp?: number) => {
    const sync = clock.current
    if (!sync || !current.current.connected || current.current.tracks[name] !== track || name === 'front') return
    const camera = names.indexOf(name)
    const metadata = rtpTimestamp === undefined ? undefined : track.lookupFrameMetadata?.({rtpTimestamp})
    let stamp: number | undefined
    if (metadata) {
      if (metadata.userData) stamp = decodeCaptureStamp(metadata.userData, camera, sync.epoch)
    } else {
      if (!canvas.current) {
        const element = document.createElement('canvas')
        element.width = 96; element.height = 1
        canvas.current = element.getContext('2d', {willReadFrequently: true})
      }
      try {
        if (canvas.current) stamp = readGeneratedFrame(video, canvas.current, camera, sync.epoch)
      } catch { /* An unreadable sample invalidates this track below. */ }
    }
    const now = performance.now()
    const previous = samples.current.get(track)
    const until = stamp === undefined ? 0 : captureDeadline(sync, stamp, now)
    if (previous && stamp === previous.stamp && previous.until > now) return
    if (!until || stamp === undefined || previous && stamp < previous.stamp) {
      if (previous) diagnostics.record('video','generated_frame_rejected',name)
      invalidate(track)
      if (stamp !== undefined && (!previous || stamp >= previous.stamp) && captureAgeMs(sync, stamp, now) !== undefined) {
        displayed.current.set(track, { clock: sync, stamp, until: 0 })
      }
      return
    }
    displayed.current.set(track, { clock: sync, stamp, until })
    windows.current.get(name)?.age(MAX_CAPTURE_AGE_MS - (until - now) * CLOCK_DRIFT)
    samples.current.set(track, {until, stamp, since: previous && previous.until > now ? previous.since : now})
  }, [diagnostics, invalidate])
  return {eligible, ready: ready && check(), requestBlocker, receiverReady, sample, present, check, invalidate, latency}
}
