import { cameraInstruments } from '../lib/camera-state'
import { useEffect, useMemo, useState } from 'react'
import { useMockFleet } from '../app/MockFleetProvider'
import type { CameraFeedTrack } from '../lib/camera-feed'
import type { OverviewVehicle } from '../lib/fleet-overview'
import ThreeCameraView, { frontCameras, type FrontCamera } from './ThreeCameraView'

type Tracks = Partial<Record<FrontCamera, CameraFeedTrack>>

// Blob URLs keep the short clips seekable even on static servers without byte ranges.
async function clipSource(path: string, signal: AbortSignal) {
  if (location.protocol === 'file:') return path
  const response = await fetch(path, { signal })
  if (!response.ok) throw new Error('Demo clip unavailable')
  const data = await response.arrayBuffer()
  signal.throwIfAborted()
  return URL.createObjectURL(new Blob([data], { type: 'video/webm' }))
}

function yardClips(failed: (camera: FrontCamera) => void) {
  const videos = new Set<HTMLVideoElement>()
  const tracks: Tracks = {}
  let paused = false
  let time = 0
  function sync(video: HTMLVideoElement) {
    if (!video.readyState || video.error) return
    if (paused) video.pause()
    if (!video.seeking && Math.abs(video.currentTime - time) > (paused ? 0.05 : 0.2)) video.currentTime = time
    if (!paused && video.paused) void video.play().catch(() => {})
  }
  for (const { name } of frontCameras) {
    let request: AbortController
    tracks[name] = {
      attach(video) {
        videos.add(video)
        video.loop = true
        video.autoplay = false
        video.onloadedmetadata = () => sync(video)
        video.onerror = () => failed(name)
        request = new AbortController()
        const { signal } = request
        void clipSource('./demo/' + name + '.webm', signal).then(src => {
          if (signal.aborted) URL.revokeObjectURL(src)
          else video.src = src
        }).catch(() => { if (!signal.aborted) failed(name) })
        return video
      },
      detach(video) {
        request.abort()
        videos.delete(video)
        video.onloadedmetadata = video.onerror = null
        video.pause()
        if (video.src.startsWith('blob:')) URL.revokeObjectURL(video.src)
        video.removeAttribute('src')
        video.load()
        return [video]
      },
    }
  }
  return {
    tracks,
    update(seconds: number, stopped: boolean) {
      time = seconds
      paused = stopped
      videos.forEach(sync)
    },
  }
}

export default function MockCameraView({ row }: { row: OverviewVehicle }) {
  const { map, vehicles, yard, paused, setPaused } = useMockFleet()
  const entry = vehicles.entries.find(vehicle => vehicle.vehicle_id === row.id)
  const [frames, setFrames] = useState<Tracks>({})
  const [failures, setFailures] = useState<Partial<Record<FrontCamera, string>>>({})
  const [startFullscreen] = useState(() => new URLSearchParams(location.search).get('fullscreen') === '1')
  const enabled = Boolean(yard)
  const clips = useMemo(() => enabled ? yardClips(name => {
    setFailures(previous => ({ ...previous, [name]: '演示视频不可用' }))
  }) : undefined, [enabled])
  useEffect(() => {
    if (yard) clips?.update(yard.time, paused)
  }, [clips, yard, paused])
  return <ThreeCameraView vehicleId={row.id} readings={cameraInstruments({ row, map, entry }, performance.now())} tracks={clips?.tracks} frames={frames}
    failedCameras={failures} demo={yard && { startFullscreen, requestedGear: yard.requestedGear, paused, toggle: () => setPaused(!paused) }}
    onFrame={(name, live, track) => setFrames(previous => ({ ...previous, [name]: live ? track : undefined }))} />
}
