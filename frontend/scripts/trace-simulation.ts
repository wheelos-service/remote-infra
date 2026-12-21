// Runs only in the disposable loopback RTC fixture.
import { Room, RoomEvent, DataPacket_Kind } from 'livekit-client'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { ClientVideoStats, TraceControls } from '../src/components/CameraDebug'
import { DebugView } from '../src/features/layout/DebugView'
import { videoSample } from '../src/lib/client-video-stats'
import type { CameraFeedTrack } from '../src/lib/camera-feed'
import type { DrivingCamera } from '../src/lib/camera-view'
import { DashboardTrace } from '../src/lib/dashboard-trace'
import { ControlSessionClient } from '../src/lib/control-session-client'
import { acquireViewing, newViewingId, renewViewing, releaseViewing } from '../src/lib/viewing-api'
import { bindCameraFeed } from '../src/lib/camera-feed'
import { trackCameraName } from '../src/lib/camera-view'

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until(fn: () => boolean, detail: string, ms = 15000) {
  const end = performance.now() + ms
  while (!fn()) { if (performance.now() > end) throw new Error(detail); await sleep(50) }
}

export async function run(sfu: string, cameras: number, mixed = false) {
  if (location.hostname !== '127.0.0.1' || !sfu.startsWith('ws://127.0.0.1:')) throw new Error('loopback required')
  const vehicle = 'car-2', bearer = 'controller'
  const lease = await acquireViewing(vehicle, bearer, newViewingId(), newViewingId())
  const timer = setInterval(() => void renewViewing(vehicle, lease.viewing_session_id, bearer), 7000)
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; top: 25vh; left: 0; width: 100%'
  document.body.append(container)
  const root = createRoot(container)
  const tracks: Partial<Record<DrivingCamera, CameraFeedTrack>> = {}
  const trace = new DashboardTrace(vehicle, bearer, render)
  function render() {
    root.render(createElement(DebugView, {header: null},
      createElement(ClientVideoStats, {tracks}),
      createElement(TraceControls, {trace, viewing: lease.viewing_session_id})))
  }
  const click = async (label: string) => {
    const button = () => Array.from(container.querySelectorAll('button')).find(b =>
      !b.disabled && (b.textContent === label || b.getAttribute('aria-label') === label))
    await until(() => !!button(), 'missing Debug button ' + label)
    button()!.click()
  }
  const download = async () => {
    await click('停止追踪')
    await click('准备追踪文件')
    await until(() => !!trace.file, 'download unavailable')
    const clicked = new Promise<void>(resolve => container.addEventListener('click', () => setTimeout(resolve, 0), {once: true}))
    await clicked
    return JSON.parse(await trace.file!.blob.text())
  }
  const observer = new Room({ adaptiveStream: false, dynacast: false })
  const room = new Room({singlePeerConnection: false})
  const video = new Map<string, HTMLVideoElement>()
  const cleanup: (() => void)[] = []
  const observed = new Set<string>()
  observer.on(RoomEvent.TrackSubscribed, (track, pub, source) => {
    const camera = trackCameraName(pub.trackName)
    if (!camera || camera === 'rear-left' || camera === 'rear-right' || source.identity !== 'vehicle-car-2') return
    tracks[camera] = track
    render()
    const v = document.createElement('video')
    // Keep every video inside the headless viewport. Otherwise Chromium may
    // skip composition for an off-screen feed and count it as dropped.
    v.style.cssText = 'width: 23vw; height: 18vh; object-fit: contain'
    v.autoplay = true; v.muted = true; document.body.append(v); video.set(camera, v)
    cleanup.push(bindCameraFeed(track, v, () => {}, {onPresented: (_, m) => {
      observed.add(camera)
      trace.frame(camera, track, m, camera !== 'rear-center')
    }}))
  })
  let lastCommand: Uint8Array | undefined
  const publish = async (body: Uint8Array) => {
    await room.localParticipant.publishData(new Uint8Array(body), {reliable: false, topic: 'vehicle.control.v2', destinationIdentities: ['vehicle-car-2']})
    lastCommand = body
  }
  const client = new ControlSessionClient(vehicle, location.origin, bearer, {
    connect: async token => {
      await room.connect(sfu, token, {autoSubscribe: false})
      await room.localParticipant.publishData(new Uint8Array(), {reliable: false, topic: 'vehicle.control.transport-ready', destinationIdentities: ['vehicle-car-2']})
      // The SFU batches participant updates. Start the steady-state comparison
      // once the observer has seen the controller in the room roster.
      await until(() => observer.remoteParticipants.has(room.localParticipant.identity), 'controller roster update missing', 3500)
    }, publish, disconnect: () => room.disconnect(),
  }, () => {}, undefined, () => observed.size === cameras, trace)
  room.on(RoomEvent.DataReceived, (body, p, kind, topic) => {
    if (topic === 'vehicle.control.feedback.v2') client.acceptFeedback(p?.identity ?? '', kind === DataPacket_Kind.RELIABLE, body)
  })
  const measure = async () => {
    const quality = (field: 'droppedVideoFrames' | 'totalVideoFrames') =>
      [...video.values()].reduce((n, v) => n + v.getVideoPlaybackQuality()[field], 0)
    const drops = quality('droppedVideoFrames'), total = quality('totalVideoFrames'), start = performance.now()
    const receivers = Object.values(tracks)
    const before = await Promise.all(receivers.map(async track => videoSample(await track.getRTCStatsReport?.())))
    const start_ms = Date.now()
    const recent = []
    let cursor = start
    for (let i = 0; i < 8; ++i) {
      await sleep(1000)
      const end = performance.now()
      recent.push(...client.diagnostics.filter(e => e.monotonic_ms >= cursor && e.monotonic_ms < end))
      cursor = end
    }
    const after = await Promise.all(receivers.map(async (track, i) => videoSample(await track.getRTCStatsReport?.(), before[i])))
    const video_kbps = after.reduce((total, sample) => total + (sample?.bitrate ?? 0), 0) / 1000
    return { start_ms, end_ms: Date.now(), video_kbps, video_drops: quality('droppedVideoFrames') - drops, video_total: quality('totalVideoFrames') - total, state: client.state, dispatch_ms: recent.filter(e=>e.event==='dispatch').map(e=>e.duration_ms),
      ack_ms: recent.filter(e=>e.event==='ack').map(e=>e.duration_ms), faults: recent.filter(e=>e.event==='fault').length }
  }
  try {
    await observer.connect(sfu, lease.token)
    await until(() => observed.size === cameras, 'missing camera callbacks')
    await click('调试视图')
    await until(() => {
      const stats = Array.from(container.querySelectorAll('#debug-view dd'))
      return stats.length === cameras && stats.every(el => /[Mk]bps/.test(el.textContent ?? '') && el.textContent?.includes('×'))
    }, 'missing live client bitrate or resolution')
    if (mixed) {
      await click('开始追踪')
      await until(() => ['sdk', 'apollo'].every(p => trace.status?.coverage[p]?.last_seen_ms), 'missing vehicle coverage')
      await sleep(1000)
      await observer.disconnect()
      observed.clear()
      await observer.connect(sfu, lease.token)
      await until(() => observed.size === cameras, 'missing callbacks after observer reconnect')
      await sleep(700)
      return {trace: await download()}
    }
    client.setMediaReady(true)
    await client.acquire()
    await until(() => !!lastCommand, 'missing command dispatch: ' + client.state)
    const off = await measure()
    await click('开始追踪')
    await until(() => ['sdk','apollo','livekit'].every(p => trace.status?.coverage[p]?.last_seen_ms), 'producer coverage missing')
    await click('关闭调试视图')
    await sleep(300)
    await click('调试视图')
    if (!trace.active) throw new Error('closing Debug stopped the trace')
    const on = await measure()
    if (client.state !== 'ready') {
      const error = client.error
      await client.release()
      return {trace: await download(), error, off, on}
    }
    // Replay a neutral packet in the test-only room and wait for the authentic rejection.
    const previous = lastCommand!
    await sleep(60)
    await publish(previous)
    // Feedback is cumulative. A later accepted command can supersede the rejection.
    await sleep(250)
    await client.release()
    return {trace: await download(), off, on}
  } finally {
    root.unmount(); container.remove()
    clearInterval(timer); trace.dispose(); cleanup.forEach(fn=>fn()); await room.disconnect(); await observer.disconnect()
    await releaseViewing(vehicle, lease.viewing_session_id, bearer)
  }
}
