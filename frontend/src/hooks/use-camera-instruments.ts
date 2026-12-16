import { useEffect, useState } from 'react'
import { cameraInstruments, type CameraTelemetry } from '../lib/camera-state'

export function useCameraInstruments(telemetry: CameraTelemetry) {
  const [, refresh] = useState(0)
  const view = cameraInstruments(telemetry, performance.now())
  const { expires } = view
  // Only schedule an extra render if a source can expire before the next packet.
  useEffect(() => {
    if (!Number.isFinite(expires)) return
    const timer = setTimeout(() => refresh(value => value + 1), Math.max(1, Math.ceil(expires - performance.now())))
    return () => clearTimeout(timer)
  }, [expires])
  return view
}
