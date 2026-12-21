import { useEffect, useState } from 'react'
import { cameraInstruments, type CameraTelemetry } from '../lib/camera-state'

export function useCameraInstruments(telemetry: CameraTelemetry) {
  const [, refresh] = useState(0)
  const view = cameraInstruments(telemetry, performance.now())
  // Losing gear feedback is not confirmation that the vehicle left reverse.
  const [lastReverseVehicle, setLastReverseVehicle] = useState<string>()
  const { expires, rearView } = view
  const vehicleId = telemetry.row.id
  useEffect(() => {
    if (rearView !== undefined || lastReverseVehicle !== vehicleId) {
      setLastReverseVehicle(rearView ? vehicleId : undefined)
    }
  }, [vehicleId, rearView, lastReverseVehicle])
  // Only schedule an extra render if a source can expire before the next packet.
  useEffect(() => {
    if (!Number.isFinite(expires)) return
    const timer = setTimeout(() => refresh(value => value + 1), Math.max(1, Math.ceil(expires - performance.now())))
    return () => clearTimeout(timer)
  }, [expires])
  return { ...view, rearView: rearView ?? (lastReverseVehicle === vehicleId) }
}
