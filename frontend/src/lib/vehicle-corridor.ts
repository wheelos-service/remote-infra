import { z } from 'zod'

export const CORRIDOR_TOPIC = 'vehicle.corridor.v1'
const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/)
const positiveInteger = z.number().int().safe().positive()
const ttl = positiveInteger.max(500)
const routing = {
  schema_version: z.literal(1),
  vehicle_id: identifier,
  stream_id: identifier,
  camera_track: identifier,
  sequence: positiveInteger,
  ttl_ms: ttl,
}
const fragmentSchema = z.object({
  ...routing,
  type: z.literal('vehicle.corridor.fragment'),
  part: z.number().int().min(0).max(53),
  parts: positiveInteger.max(54),
  data: z.string().min(1).max(300).regex(/^[\x00-\x7f]+$/),
})
const envelope = { ...routing, type: z.literal('vehicle.corridor') }
const coordinate = z.number().int().min(-2147483648).max(2147483647)
const meshSchema = z.object({
  ...envelope,
  valid: z.literal(true),
  image_width: positiveInteger.max(8192),
  image_height: positiveInteger.max(8192),
  calibration_id: z.string().min(1).max(128),
  frame_time_us: positiveInteger,
  steering_time_us: positiveInteger,
  attitude_time_us: positiveInteger,
  max_distance_mm: positiveInteger.max(2147483647),
  vertices: z.array(z.tuple([coordinate, coordinate, coordinate.nonnegative()])).max(12288),
  triangles: z.array(z.tuple([
    z.number().int().min(0).max(3),
    z.number().int().nonnegative(), z.number().int().nonnegative(), z.number().int().nonnegative(),
  ])).max(4096),
}).superRefine((body, context) => {
  if (Math.abs(body.frame_time_us - body.steering_time_us) > 500000 ||
      Math.abs(body.frame_time_us - body.attitude_time_us) > 500000 ||
      body.vertices.some(point => point[2] > body.max_distance_mm + 1) ||
      body.triangles.some(face => face.slice(1).some(index => index >= body.vertices.length))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid corridor mesh or timestamps' })
  }
})
const clearSchema = z.object({ ...envelope, valid: z.literal(false) })

export interface ReceivedCorridor {
  body: z.infer<typeof meshSchema>
  expiresAtMs: number
}

interface Assembly {
  parts: number
  chunks: Map<number, string>
  expiresAtMs: number
}

interface TrackState {
  sequence: number
  assembly?: Assembly
  corridor?: ReceivedCorridor
}

export class CorridorReceiver {
  private stream = ''
  private retired = new Set<string>()
  private tracks = new Map<string, TrackState>()

  constructor(private vehicleId: string, private allowedTracks: readonly string[]) {}

  clear(): void {
    for (const state of this.tracks.values()) {
      state.assembly = undefined
      state.corridor = undefined
    }
  }

  accept(payload: Uint8Array, sender: string, topic: string | undefined, nowMs: number): boolean {
    if (sender !== `vehicle-${this.vehicleId}` || topic !== CORRIDOR_TOPIC ||
        !Number.isFinite(nowMs) || payload.byteLength > 1200) return false
    try {
      const parsed = fragmentSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)))
      if (!parsed.success) return false
      const fragment = parsed.data
      if (fragment.vehicle_id !== this.vehicleId || fragment.part >= fragment.parts ||
          !this.allowedTracks.includes(fragment.camera_track) || this.retired.has(fragment.stream_id)) return false
      if (fragment.stream_id !== this.stream) {
        if (this.retired.size >= 32) return false
        if (this.stream) this.retired.add(this.stream)
        this.stream = fragment.stream_id
        this.tracks.clear()
      }
      let state = this.tracks.get(fragment.camera_track)
      if (!state || fragment.sequence > state.sequence) {
        state = { sequence: fragment.sequence, corridor: state?.corridor, assembly: {
          parts: fragment.parts, chunks: new Map(),
          expiresAtMs: nowMs + fragment.ttl_ms,
        } }
        this.tracks.set(fragment.camera_track, state)
      }
      const assembly = state.assembly
      if (fragment.sequence !== state.sequence || !assembly ||
          assembly.parts !== fragment.parts || nowMs >= assembly.expiresAtMs) return false
      assembly.expiresAtMs = Math.min(assembly.expiresAtMs, nowMs + fragment.ttl_ms)
      const previous = assembly.chunks.get(fragment.part)
      if (previous !== undefined && previous !== fragment.data) {
        state.assembly = undefined
        return false
      }
      assembly.chunks.set(fragment.part, fragment.data)
      if (assembly.chunks.size !== assembly.parts) return true
      const text = Array.from({ length: assembly.parts }, (_, index) => assembly.chunks.get(index)!).join('')
      state.assembly = undefined
      if (text.length > 16000) return false
      const raw: unknown = JSON.parse(text)
      const result = meshSchema.safeParse(raw)
      const clear = result.success ? undefined : clearSchema.safeParse(raw)
      const body = result.success ? result.data : clear?.success ? clear.data : undefined
      if (!body || body.vehicle_id !== fragment.vehicle_id || body.stream_id !== fragment.stream_id ||
          body.camera_track !== fragment.camera_track || body.sequence !== fragment.sequence) return false
      state.corridor = result.success ? {
        body: result.data, expiresAtMs: Math.min(assembly.expiresAtMs, nowMs + body.ttl_ms),
      } : undefined
      return true
    } catch {
      return false
    }
  }

  snapshot(nowMs: number): Record<string, ReceivedCorridor> {
    const result: Record<string, ReceivedCorridor> = {}
    for (const [track, state] of this.tracks) {
      if (state.assembly && nowMs >= state.assembly.expiresAtMs) state.assembly = undefined
      if (state.corridor && nowMs >= state.corridor.expiresAtMs) state.corridor = undefined
      if (state.corridor) result[track] = state.corridor
    }
    return result
  }
}
