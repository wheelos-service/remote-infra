import { cameraGroupForGear } from '@livekit-infra/teleop-shared/camera-view'
import { z } from 'zod'
import { chassisMessageSchema, vehicleTelemetrySchema, type VehicleTelemetry } from './vehicles-api'
import {
  directoryOnline, FRESH_SAMPLE_MAX_AGE_MS, getSampleFreshness, LIVE_SAMPLE_MAX_AGE_MS, readPedals,
  VEHICLE_ONLINE_MAX_AGE_MS, type PedalReadings, type ReceivedVehicle,
} from './vehicle-telemetry'
import { chassisReadings, type OverviewVehicle } from './fleet-overview'
import type { Gear } from './control-protocol'
import type { FleetMap } from './fleet-map'

// Project only measured telemetry. Auxiliary sources, control feedback and command
// fields are never inputs to the instruments. A bad pedal cannot erase the other.
const fields = chassisMessageSchema.shape
const measuredChassis = z.object({
  throttle_percentage: fields.throttle_percentage.catch(null),
  brake_percentage: fields.brake_percentage.catch(null),
  driving_mode: fields.driving_mode.catch(null),
  gear_location: fields.gear_location.catch(null),
  speed_mps: fields.speed_mps.catch(null),
  battery_soc_percentage: fields.battery_soc_percentage.catch(null),
  error_code: fields.error_code.catch(null),
  chassis_error_mask: fields.chassis_error_mask.catch(null),
})
const packet = z.object({
  schema_version: z.literal(2),
  type: z.literal('vehicle.state'),
  telemetry: vehicleTelemetrySchema.extend({
    chassis: vehicleTelemetrySchema.shape.chassis.extend({ message: measuredChassis.nullable() }),
  }),
})
const decoder = new TextDecoder('utf-8', { fatal: true })

export interface CameraState {
  telemetry: VehicleTelemetry
  receivedAt: number
}

// Expire the HUD independently of gear availability. This timestamp is only
// used for rendering and never feeds back into the controller.
export function displayChassisDeadline(source: number | undefined, age: number | undefined,
  published: number | undefined, serverNow: number, receivedAt: number): number {
  if (typeof source !== 'number' || typeof age !== 'number' || typeof published !== 'number' ||
      !Number.isFinite(source) || !Number.isFinite(age) || !Number.isFinite(published) ||
      serverNow < published || source > serverNow || age < 0) return 0
  const remaining = LIVE_SAMPLE_MAX_AGE_MS - Math.max(serverNow - source, serverNow - published + age)
  return remaining > 0 ? receivedAt + remaining : 0
}

export interface MessageLatency {
  ageMs: number
  overdue: boolean
}

export interface ControlReadings {
  messageLatency?: (now: number) => MessageLatency | undefined
  sourceTimeMs?: number
  validUntilMs: number
  actualGear?: Gear | 'P'
  requestedGear?: Gear
  speedKph?: number
  pedals?: PedalReadings
}

export interface CameraTelemetry {
  row: OverviewVehicle
  map?: FleetMap
  entry?: ReceivedVehicle
  camera?: CameraState
  session?: ControlReadings
}

export function decodeCameraState(body: Uint8Array, vehicleId: string, previous?: CameraState): CameraState | undefined {
  if (!body.length || body.length > 16_384) return
  try {
    const result = packet.safeParse(JSON.parse(decoder.decode(body)))
    if (!result.success) return
    const { telemetry } = result.data
    if (telemetry.vehicle_id !== vehicleId) return
    const last = previous?.telemetry
    if (last && (telemetry.published_at_ms < last.published_at_ms ||
      (telemetry.stream_id === last.stream_id && telemetry.sequence <= last.sequence))) return
    return { telemetry, receivedAt: performance.now() }
  } catch {
    return
  }
}

// HTTP and RTC use separate stream IDs and sequence counters. Compare the
// vehicle's source times, retaining a newer missing sample as explicitly unknown.
export function cameraSample(camera: CameraState | undefined, entry: ReceivedVehicle | undefined,
  channel: 'chassis' | 'localization', now: number) {
  if (!camera || !entry || camera.telemetry.vehicle_id !== entry.vehicle_id) return
  const { telemetry, receivedAt } = camera
  const sample = telemetry[channel]
  const source = sample.source_timestamp_ms
  const published = telemetry.published_at_ms
  const directoryTime = entry.state?.[channel].source_timestamp_ms ?? entry.state?.published_at_ms ?? 0
  if ((source ?? published) < directoryTime) return

  // Estimate transport delay on the gateway clock, not the operator's wall clock.
  const elapsed = now - receivedAt
  const sincePublish = entry.server_time_ms + now - entry.receivedAtClientMs - published
  const age = Math.max(elapsed, sincePublish) + Math.max(sample.age_ms ?? Infinity, published - (source ?? 0))
  const fresh = elapsed >= 0 && sincePublish >= -LIVE_SAMPLE_MAX_AGE_MS && source !== null && source <= published &&
    sample.message !== null && age < LIVE_SAMPLE_MAX_AGE_MS
  return {
    telemetry, fresh, time: source ?? published, receiptAge: elapsed,
    expires: fresh ? now + LIVE_SAMPLE_MAX_AGE_MS - age : Infinity,
  }
}

function directorySample(entry: ReceivedVehicle | undefined, channel: 'chassis' | 'localization', now: number) {
  if (!entry) return { fresh: true, expires: Infinity }
  const sample = entry.state?.[channel]
  const age = getSampleFreshness(sample, entry, now)
  const fresh = age.state === 'fresh' && Boolean(sample?.message)
  // The directory's threshold is inclusive.
  return { fresh, expires: fresh ? now + FRESH_SAMPLE_MAX_AGE_MS - (age.sourceAgeMs ?? 0) + 1 : Infinity }
}

export function cameraInstruments({ row, map, entry, camera, session }: CameraTelemetry, now: number) {
  const online = entry ? entry.vehicle_id === row.id && directoryOnline(entry, false, now) : Boolean(map && row.online)
  const onlineUntil = online && entry && entry.received_at_ms !== null
    ? entry.receivedAtClientMs + VEHICLE_ONLINE_MAX_AGE_MS - (entry.server_time_ms - entry.received_at_ms) + 1 : Infinity
  const liveChassis = cameraSample(camera, entry, 'chassis', now)
  const liveLocation = cameraSample(camera, entry, 'localization', now)
  const chassis = liveChassis ?? directorySample(entry, 'chassis', now)
  const location = liveLocation ?? directorySample(entry, 'localization', now)
  const chassisFresh = online && chassis.fresh
  const locationFresh = online && location.fresh && (Boolean(liveLocation) || row.localizationFresh)

  // The compact readouts and the fullscreen display must agree on the same
  // measurement. A missing pedal stays unknown even if an older poll has it.
  const message = liveChassis?.telemetry.chassis.message
  const current = { ...row, online, receiptAge: liveChassis?.receiptAge ?? row.receiptAge }
  if (liveChassis || !chassisFresh) Object.assign(current, chassisReadings(chassisFresh ? message : null))
  if (chassisFresh && (message?.error_code || message?.chassis_error_mask || current.mode === 'emergency')) {
    current.health = 'fault'
    current.healthLabel = '故障'
  }
  const sampleTime = liveChassis?.time ?? entry?.state?.chassis.source_timestamp_ms ?? 0
  const useControl = session && (session.sourceTimeMs ?? 0) >= sampleTime
  const controlFresh = session && now < session.validUntilMs
  if (useControl) {
    const active = controlFresh ? session : undefined
    current.speed = active?.speedKph ?? null
    current.gear = active?.actualGear ?? '—'
    current.pedals = active?.pedals ?? readPedals()
  }
  // Scope the Gateway preference to its own snapshot. The request shown in
  // the HUD never participates in selecting the primary camera.
  let group
  if (useControl) {
    if (controlFresh) group = cameraGroupForGear(session.actualGear)
  } else if (chassisFresh && liveChassis) {
    group = cameraGroupForGear(message?.gear_location)
  } else if (chassisFresh && entry?.state) {
    const { chassis, published_at_ms } = entry.state
    if (chassis.age_ms !== null && chassis.source_timestamp_ms !== null && chassis.source_timestamp_ms <= published_at_ms) {
      group = entry.primary_camera ? (entry.primary_camera === 'camera-rear-center' ? 'rear' : 'front')
        : cameraGroupForGear(chassis.message?.gear_location)
    }
  }
  return {
    row: current, map, online, chassisFresh: chassisFresh && (!useControl || Boolean(controlFresh)), locationFresh,
    rearView: group === undefined ? undefined : group === 'rear',
    state: liveLocation?.telemetry ?? entry?.state, requestedGear: session?.requestedGear,
    expires: Math.min(onlineUntil, chassis.expires, location.expires, controlFresh ? session.validUntilMs : Infinity),
  }
}

export type CameraInstruments = ReturnType<typeof cameraInstruments>
