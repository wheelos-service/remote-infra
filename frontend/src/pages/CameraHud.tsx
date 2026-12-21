import { memo, useEffect, useRef, useState } from 'react'
import { MapPinOff } from 'lucide-react'
import type { FleetMap } from '../lib/fleet-map'
import type { OverviewVehicle } from '../lib/fleet-overview'
import type { CameraInstruments } from '../lib/camera-state'
import type { VehicleTelemetry } from '../lib/vehicles-api'
import { bevPoint, bevPose, type BevPose } from '../lib/vehicle-monitor'
import type { PedalReadings } from '../lib/vehicle-telemetry'
import { LaneGeometry } from './VehicleBev'

// Each 118° scale starts at the bottom and ends 2° short of 12 o'clock.
const pedalArc = 'M22.14 176.5 A113 113 0 0 1 116 7.07'
const tickMarks = Array.from({ length: 11 }, (_, i) => {
  const major = i % 5 === 0
  return <line key={i} transform={`rotate(${i * 11.8 - 120} 120 120)`}
    x1="120" y1="15" x2="120" y2={major ? 25 : 20} strokeWidth={major ? 2 : 1.5} opacity={major ? 1 : 0.65} />
})

function pedalLabel(value: number | null) {
  if (value === null) return '—'
  if (value > 0 && value < 1) return '<1%'
  if (value > 99 && value < 100) return '>99%'
  return Math.round(value) + '%'
}

function PedalGauge({ pedal, value }: { pedal: keyof PedalReadings; value: number | null }) {
  const brake = pedal === 'brake'
  const label = brake ? '制动' : '油门'
  const reading = pedalLabel(value)
  return <div className="hud-pedal" data-pedal={pedal} role={value === null ? 'group' : 'meter'}
    aria-label={value === null ? label + '未知' : label} aria-valuenow={value ?? undefined}
    aria-valuetext={value === null ? undefined : reading}>
    <svg aria-hidden="true" viewBox="0 0 240 240" fill="none" stroke="currentColor">
      <g transform={brake ? undefined : 'translate(240 0) scale(-1 1)'}>
        <path d={pedalArc} strokeWidth="8" opacity=".22" />
        {value !== null && value > 0 &&
          <path d={pedalArc} strokeWidth="8" pathLength="100" strokeDasharray={value + ' 100'} />}
        {tickMarks}
      </g>
    </svg>
    <span className="hud-pedal-value" aria-hidden="true">{label}<strong>{reading}</strong></span>
  </div>
}

function Speedometer({ speedKph, requested, actual, pedals }: {
  speedKph: number | null; requested?: string; actual: string; pedals?: PedalReadings
}) {
  const speed = speedKph !== null && Number.isFinite(speedKph) ? speedKph : null
  const mismatch = requested && actual !== '—' && requested !== actual
  const reading = speed === null ? '—' : speed.toFixed(1)
  return <div className="hud-dial" role="group" aria-label="车速与挡位、制动和油门">
    <PedalGauge pedal="brake" value={pedals?.brake ?? null} />
    <PedalGauge pedal="throttle" value={pedals?.throttle ?? null} />
    <div className="hud-gear" data-mismatch={Boolean(mismatch)}>
      <div aria-hidden="true"><span>请求</span><span>底盘</span></div>
      <span className="sr-only">远程请求挡位 {requested ?? '未知'}，底盘挡位 {actual === '—' ? '未知' : actual}</span>
      <strong aria-hidden="true">
        <span>{requested ?? '—'}</span>/<span>{actual}</span>
      </strong>
    </div>
    <div className="hud-speed">
      <strong data-long={reading.length > 4}>{reading}</strong>
      <span>km/h</span>
    </div>
  </div>
}

const mapRange = 80
const trailRange = 40

// Only observed fixes in this stream and frame. Never infer a planned road from them.
function PositionTrail({ pose }: { pose: BevPose }) {
  const { x, y } = pose
  const [points, setPoints] = useState<{ x: number; y: number }[]>([])
  useEffect(() => {
    setPoints(previous => [...previous.slice(-29), { x, y }])
  }, [x, y])
  return <g className="position-trail" fill="var(--interactive)">
    {points.map((point, i) => {
      const pixel = bevPoint(point, pose, 240, 240, trailRange)
      return <circle key={i} cx={pixel.x} cy={pixel.y} r="2.8" opacity={0.35 + 0.65 * (i + 1) / points.length} />
    })}
  </g>
}

const MiniMap = memo(function MiniMap({ row, map, state, fresh }: {
  row: OverviewVehicle; map?: FleetMap; state?: VehicleTelemetry | null; fresh: boolean
}) {
  const previous = useRef<BevPose | undefined>(undefined)
  const location = state?.localization.message
  const { x, y } = location?.position ?? {}
  const heading = location?.heading_rad
  const pose = map ? bevPose(row, previous.current)
    : fresh && location?.frame_id?.trim() && typeof x === 'number' && typeof y === 'number' && typeof heading === 'number' &&
      [x, y, heading].every(Number.isFinite) ? { x, y, heading } : undefined
  useEffect(() => {
    if (map && fresh) previous.current = bevPose(row)
  }, [map, row, fresh])
  const caption = !fresh ? '定位过期' : map ? '车道参考' : '定位轨迹'
  return <div className="hud-map" role="group" aria-label="局部导航地图" data-stale={!fresh}>
    {pose ? <>
      <svg viewBox="0 0 240 240" role="img" aria-label={caption + ' · 车头向上'}>
        {!map && <g fill="currentColor">
          <circle cx="120" cy="120" r={10 * 240 / trailRange} fill="none" opacity=".4"
            stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 5" />
          <text x="120" y="78" textAnchor="middle" fontSize="14">10 m</text>
        </g>}
        <g transform={map ? 'translate(0 22)' : undefined} fill="none" opacity={fresh ? 1 : 0.45}>
          {map ? <LaneGeometry map={map} pose={pose} width={240} height={240} range={mapRange} />
            : <PositionTrail key={JSON.stringify([row.id, state?.stream_id, location?.frame_id])} pose={pose} />}
        </g>
        <g fill="none" stroke="currentColor" opacity=".45">
          <circle cx="120" cy="120" r="118" strokeWidth="2" />
          <circle cx="120" cy="120" r="113" strokeWidth="5" pathLength="360" strokeDasharray="1 14" />
        </g>
        <g transform={`translate(${120 - Math.cos(pose.heading) * 96} ${120 - Math.sin(pose.heading) * 96})`}>
          <circle r="13" fill="var(--canvas)" fillOpacity=".22" />
          <text y="5" textAnchor="middle" fontSize="14" fontWeight="600" fill="currentColor">+Y</text>
        </g>
        <path d="M120 123l13 33-13-6-13 6z" transform={map ? undefined : 'translate(0 -22)'}
          stroke="var(--canvas)" strokeWidth="2.5" strokeLinejoin="round"
          fill={fresh ? 'white' : 'var(--warning)'} />
      </svg>
      <span className="hud-map-caption" data-top={Math.sin(pose.heading) < -0.7}>
        {fresh ? caption : '最后位置 · 已过期'}
      </span>
    </> : <div className="hud-map-empty"><MapPinOff size={22} aria-hidden="true" />
      {fresh ? '位置或朝向未知' : '定位不可用'}
    </div>}
  </div>
})

export default function CameraHud({ row, map, state, chassisFresh, locationFresh, requestedGear, demoRequest }:
  CameraInstruments & { demoRequest?: 'D' | 'R' }) {
  return <div className="camera-hud">
    <MiniMap row={row} map={map} state={state} fresh={locationFresh} />
    <Speedometer speedKph={row.speed} actual={row.gear}
      requested={requestedGear ?? (map && chassisFresh ? demoRequest : undefined)} pedals={row.pedals} />
  </div>
}
