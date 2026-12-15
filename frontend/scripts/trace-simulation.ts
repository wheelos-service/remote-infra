// Runs only in the disposable loopback RTC fixture.
import { Room, RoomEvent, DataPacket_Kind } from 'livekit-client'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import TraceDownload from '../src/components/TraceDownload'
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
  const trace = new DashboardTrace(vehicle, bearer, () => {})
  const download = async () => {
    if (!trace.file) throw new Error(trace.error || 'download unavailable')
    const data = JSON.parse(await trace.file.blob.text())
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const clicked = new Promise<void>(resolve => container.addEventListener('click', () => setTimeout(resolve, 0), {once: true}))
    root.render(createElement(TraceDownload, {trace}))
    await clicked
    root.unmount()
    container.remove()
    return data
  }
  const observer = new Room({ adaptiveStream: false, dynacast: false })
  const room = new Room({singlePeerConnection: false})
  const video = new Map<string, HTMLVideoElement>()
  const cleanup: (() => void)[] = []
  const observed = new Set<string>()
  observer.on(RoomEvent.TrackSubscribed, (track, pub, source) => {
    const camera = trackCameraName(pub.trackName)
    if (!camera || camera.startsWith('rear') || source.identity !== 'vehicle-car-2') return
    const v = document.createElement('video')
    v.autoplay = true; v.muted = true; document.body.append(v); video.set(camera, v)
    cleanup.push(bindCameraFeed(track, v, () => {}, {onPresented: (_, m) => {
      observed.add(camera)
      trace.frame(camera as 'front', track, m)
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
    const recent = []
    let cursor = start
    for (let i = 0; i < 8; ++i) {
      await sleep(1000)
      const end = performance.now()
      recent.push(...client.diagnostics.filter(e => e.monotonic_ms >= cursor && e.monotonic_ms < end))
      cursor = end
    }
    return { video_drops: quality('droppedVideoFrames') - drops, video_total: quality('totalVideoFrames') - total, state: client.state, dispatch_ms: recent.filter(e=>e.event==='dispatch').map(e=>e.duration_ms),
      ack_ms: recent.filter(e=>e.event==='ack').map(e=>e.duration_ms), faults: recent.filter(e=>e.event==='fault').length }
  }
  try {
    await observer.connect(sfu, lease.token)
    await until(() => observed.size === cameras, 'missing camera callbacks')
    // Let the camera publisher settle before comparing steady playback.
    await sleep(2000)
    if (mixed) {
      await trace.start(lease.viewing_session_id)
      await until(() => ['sdk', 'apollo'].every(p => trace.status?.coverage[p]?.last_seen_ms), 'missing vehicle coverage')
      await sleep(1000)
      await observer.disconnect()
      observed.clear()
      await observer.connect(sfu, lease.token)
      await until(() => observed.size === cameras, 'missing callbacks after observer reconnect')
      await sleep(700)
      await trace.stop()
      return {trace: await download()}
    }
    client.setMediaReady(true)
    await client.acquire()
    await until(() => !!lastCommand, 'missing command dispatch: ' + client.state)
    const off = await measure()
    await trace.start(lease.viewing_session_id)
    await until(() => ['sdk','apollo','livekit'].every(p => trace.status?.coverage[p]?.last_seen_ms), 'producer coverage missing')
    const on = await measure()
    if (client.state !== 'ready') {
      const error = client.error
      await client.release()
      await trace.stop()
      return {trace: await download(), error, off, on}
    }
    // Replay a neutral packet in the test-only room and wait for the authentic rejection.
    const previous = lastCommand!
    await sleep(60)
    await publish(previous)
    // Feedback is cumulative. A later accepted command can supersede the rejection.
    await sleep(250)
    await client.release()
    await trace.stop()
    return {trace: await download(), off, on}
  } finally {
    clearInterval(timer); trace.dispose(); cleanup.forEach(fn=>fn()); await room.disconnect(); await observer.disconnect()
    await releaseViewing(vehicle, lease.viewing_session_id, bearer)
  }
}
