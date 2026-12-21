// Loaded only into the isolated Playwright page, never from the application.
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useCameraInstruments } from '../src/hooks/use-camera-instruments'
import type { CameraFeedTrack } from '../src/lib/camera-feed'
import type { FleetMap } from '../src/lib/fleet-map'
import { overviewVehicle } from '../src/lib/fleet-overview'
import { createMockFleet } from '../src/lib/mock-fleet'
import type { ControlReadings } from '../src/lib/camera-state'
import { DrivingControlPanel } from '../src/pages/DrivingControlPanel'
import type { DrivingCamera } from '../src/lib/camera-view'
import ThreeCameraView from '../src/pages/ThreeCameraView'

const course: FleetMap = {
  schema_version: 1, id: 'test', version: '1', frame_id: 'map:test', units: 'meters', bounds: [0, 0, 100, 100],
  lanes: [{ id: 'test', center: [[40, 0], [40, 40], [44, 48], [54, 56], [58, 64], [58, 100]], left: [], right: [] }],
}
const entry = createMockFleet(course, 12_000, Date.now() - 12_000, performance.now()).entries[0]
const row = overviewVehicle(entry, undefined, course, performance.now())
const params = new URLSearchParams(location.search)
const pedals = params.has('braking') ? { throttle: 0, brake: 72 } : { throttle: 64, brake: 0 }

// Contrasting backgrounds and two converging lines make cropping and mirroring visible.
function paint(context: CanvasRenderingContext2D, name: DrivingCamera) {
  const x = name === 'left' ? 900 : name === 'right' ? 60 : 480
  context.fillStyle = '#dbe5ed'
  context.fillRect(0, 0, 960, 270)
  context.fillStyle = params.has('glare') ? '#f3f5f7' : '#596470'
  context.fillRect(0, 270, 960, 270)
  context.strokeStyle = 'white'
  context.lineWidth = 4
  context.beginPath()
  context.moveTo(x - 400, 540)
  context.lineTo(x, 270)
  context.lineTo(x + 400, 540)
  context.stroke()
}

function videoTrack(name: DrivingCamera): CameraFeedTrack {
  let timer: number
  let attaches = 0
  const canvas = document.createElement('canvas')
  canvas.width = 960
  canvas.height = 540
  const context = canvas.getContext('2d')!
  return {
    attach(video) {
      video.dataset.attaches = String(++attaches)
      video.srcObject = canvas.captureStream(15)
      timer = window.setInterval(() => paint(context, name), 80)
      return video
    },
    detach(video) {
      clearInterval(timer)
      for (const track of (video.srcObject as MediaStream).getTracks()) track.stop()
      video.srcObject = null
      return [video]
    },
  }
}

const tracks = params.has('single') ? { front: videoTrack('front') }
  : { left: videoTrack('left'), center: videoTrack('center'), right: videoTrack('right'),
      'rear-center': params.has('four') ? videoTrack('rear-center') : undefined }

const ignore = () => {}

function Fixture() {
  const [frames, setFrames] = useState<Partial<Record<DrivingCamera, CameraFeedTrack>>>({})
  const [actualGear, setActualGear] = useState<'D' | 'R'>('D')
  const [playbackEpoch, setPlaybackEpoch] = useState(0)
  const [readings, setReadings] = useState<ControlReadings>({ validUntilMs: 0 })
  const panel = params.has('control-fixture')
  const instruments = useCameraInstruments({ row, map: course, session: panel ? readings
    : { validUntilMs: Infinity, requestedGear: params.has('shift') ? 'R' : 'D', actualGear, speedKph: 14.4, pedals } })
  useEffect(() => {
    const reconnect = () => {
      setFrames({})
      setPlaybackEpoch(epoch => epoch + 1)
    }
    const shift = () => setActualGear(gear => gear === 'D' ? 'R' : 'D')
    window.addEventListener('replace-observer', reconnect)
    window.addEventListener('shift-chassis', shift)
    return () => {
      window.removeEventListener('replace-observer', reconnect)
      window.removeEventListener('shift-chassis', shift)
    }
  }, [])
  return <main id="workspace" className="driving">
    <h1>模拟视频测试</h1>
    <ThreeCameraView vehicleId={row.id} tracks={tracks} frames={frames} playbackEpoch={playbackEpoch}
      readings={instruments}
      onFrame={(name, live, track) => setFrames(current => ({ ...current, [name]: live ? track : undefined }))} />
    {panel && <DrivingControlPanel vehicleId={row.id} bearer="local-fixture"
      videoReady={Boolean(frames.left && frames.center && frames.right)} onReadingsChange={setReadings}
      onBusyChange={ignore} onIntent={ignore} />}
  </main>
}

createRoot(document.getElementById('app')!).render(<Fixture />)
