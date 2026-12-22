import type { ChassisMessage } from './vehicles-api'
import type { FleetMap } from './fleet-map'
import type { VehicleData } from './vehicle-data-api'
import { healthFreshness } from './vehicle-data-api'
import { directoryControl, directoryOnline, getSampleFreshness, readPedals, type PedalReadings, type ReceivedVehicle } from './vehicle-telemetry'
import { pendingAlertCount } from './vehicle-alerts'

export type DrivingMode = 'auto' | 'manual' | 'partial' | 'emergency' | 'unknown'
export type FleetHealth = 'fault' | 'degraded' | 'unknown' | 'ok'
export interface OverviewVehicle {
  id: string
  name: string
  online: boolean
  receiptAge: number | null
  mode: DrivingMode
  modeLabel: string
  health: FleetHealth
  healthLabel: string
  localizationFresh: boolean
  sourceAge: number | null
  position?: { x: number; y: number; heading?: number }
  locationReason: string
  speed: number | null
  pedals: PedalReadings
  battery: number | null
  gear: string
  control: string
  stream: string | null
  sequence: number | null
}

export function activeFaults(data: VehicleData | undefined): number {
  return pendingAlertCount(data)
}

export function chassisReadings(chassis?: ChassisMessage | null) {
  const rawMode = chassis?.driving_mode
  const mode: DrivingMode = rawMode === 'COMPLETE_AUTO_DRIVE' ? 'auto'
    : rawMode === 'COMPLETE_MANUAL' ? 'manual'
      : rawMode === 'AUTO_STEER_ONLY' || rawMode === 'AUTO_SPEED_ONLY' ? 'partial'
        : rawMode === 'EMERGENCY_MODE' ? 'emergency' : 'unknown'
  return {
    mode, modeLabel: mode === 'auto' ? '自动驾驶' : mode === 'manual' ? '人工驾驶'
      : mode === 'partial' ? '部分自动' : mode === 'emergency' ? '紧急模式' : '模式未知',
    speed: typeof chassis?.speed_mps === 'number' && Number.isFinite(chassis.speed_mps) ? chassis.speed_mps * 3.6 : null,
    pedals: readPedals(chassis),
    battery: chassis?.battery_soc_percentage ?? null,
    gear: chassis?.gear_location === 'GEAR_DRIVE' ? 'D'
      : chassis?.gear_location === 'GEAR_REVERSE' ? 'R' : chassis?.gear_location === 'GEAR_PARKING' ? 'P'
        : chassis?.gear_location === 'GEAR_NEUTRAL' ? 'N' : '—',
  }
}

export function overviewVehicle(entry: ReceivedVehicle, data: VehicleData | undefined, map: FleetMap | undefined, now: number): OverviewVehicle {
  const online = directoryOnline(entry, false, now)
  const chassisFresh = online && getSampleFreshness(entry.state?.chassis, entry, now).state === 'fresh'
  const localization = getSampleFreshness(entry.state?.localization, entry, now)
  const localizationFresh = online && localization.state === 'fresh'
  const chassis = entry.state?.chassis.message
  const readings = chassisReadings(chassisFresh ? chassis : undefined)
  const message = data?.health?.payload.sample.message
  const elapsed = Math.max(0, now - entry.receivedAtClientMs)
  const monitorFresh = Boolean(data && healthFreshness(data, elapsed).fresh)
  const checks = message ? [
    ...Object.values(message.components).flatMap((value) => value ? Object.values(value) : [null]),
    ...Object.values(message.hmi_modules), ...Object.values(message.other_components),
  ] : []
  const fault = chassisFresh && ((chassis?.error_code ?? 0) !== 0 || (chassis?.chassis_error_mask ?? 0) !== 0) ||
    readings.mode === 'emergency' || monitorFresh && (message?.require_emergency_stop === true ||
      checks.some((check) => check?.status === 'ERROR' || check?.status === 'FATAL'))
  const degraded = monitorFresh && checks.some((check) => check?.status === 'WARN')
  const incomplete = !online || !chassisFresh || !localizationFresh || !monitorFresh ||
    !message || message.components_truncated || !checks.length ||
    checks.some((check) => !check || check.status === null || check.status === 'UNKNOWN')
  const rawPosition = entry.state?.localization.message
  const position = rawPosition?.position
  const matches = Boolean(map && rawPosition?.frame_id === map.frame_id)
  const valid = map && matches && typeof position?.x === 'number' && typeof position.y === 'number' &&
    position.x >= map.bounds[0] && position.x <= map.bounds[2] &&
    position.y >= map.bounds[1] && position.y <= map.bounds[3]
  const health: FleetHealth = fault ? 'fault' : degraded ? 'degraded' : incomplete || !valid ? 'unknown' : 'ok'
  const control = directoryControl(entry, false, now)
  return {
    id: entry.vehicle_id, name: entry.name.trim() || entry.vehicle_id, online,
    receiptAge: entry.received_at_ms === null ? null : Math.max(0, entry.server_time_ms - entry.received_at_ms) + elapsed,
    ...readings,
    health, healthLabel: health === 'fault' ? '故障' : health === 'degraded' ? '警告'
      : health === 'unknown' ? '健康未知' : '已采集项正常',
    localizationFresh, sourceAge: localization.sourceAgeMs,
    position: valid ? { x: position.x!, y: position.y!, heading: rawPosition?.heading_rad ?? undefined } : undefined,
    locationReason: !map ? '组织地图未接入 · 不投影车辆位置' : !matches ? '坐标系不匹配 / 缺失' : !valid ? '定位缺失 / 超出地图范围'
      : !online ? '离线 · 最后已知位置' : !localizationFresh ? '定位过期 / 未知 · 非当前位置' : '定位新鲜',
    control: control.status === 'unknown' ? '远程占用未知' : control.status === 'free' ? '无远程会话'
      : control.is_self ? '本人远程占用' : '其他终端远程占用',
    stream: entry.state?.stream_id ?? null, sequence: entry.state?.sequence ?? null,
  }
}

export function fleetMetrics(rows: OverviewVehicle[], data: Record<string, VehicleData>) {
  return {
    total: rows.length, online: rows.filter((row) => row.online).length,
    auto: rows.filter((row) => row.mode === 'auto').length,
    manual: rows.filter((row) => row.mode === 'manual').length,
    unknown: rows.filter((row) => row.mode === 'unknown').length,
    faults: rows.reduce((count, row) => count + activeFaults(data[row.id]), 0),
    attention: rows.filter((row) => !row.online || row.health !== 'ok' || !row.localizationFresh).length,
  }
}

export function markerColor(row: OverviewVehicle) {
  return !row.online ? 'var(--quiet)' : row.health === 'fault' ? 'var(--fault)'
    : !row.localizationFresh || row.health !== 'ok' ? 'var(--warning)' : 'var(--normal)'
}

export interface MapViewport { x: number; y: number; width: number; height: number }
export function fitMap(bounds: FleetMap['bounds'], width: number, height: number): MapViewport {
  if (width <= 0 || height <= 0) throw new Error('Invalid map viewport')
  const [minX, minY, maxX, maxY] = bounds
  const scale = Math.max((maxX - minX) / width, (maxY - minY) / height) * 1.15
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, width: width * scale, height: height * scale }
}

export function screenPoint(position: { x: number; y: number }, view: MapViewport, width: number, height: number) {
  return { x: width / 2 + (position.x - view.x) * width / view.width, y: height / 2 - (position.y - view.y) * height / view.height }
}

export const markerSize = { width: 124, height: 26 } as const

// Keep labels separate without moving the actual vehicle position.
export function markerLabels(rows: OverviewVehicle[], view: MapViewport, width: number, height: number, selected: string) {
  const { width: w, height: h } = markerSize
  // The toolbar sits below the map in narrow panels (see .map-toolbar).
  const overlay = width >= 580
  const occupied: { x: number; y: number }[] = []
  const points = rows.filter(row => row.position).map(row => ({
    row, position: screenPoint(row.position!, view, width, height),
  })).sort((a, b) => Number(b.row.id === selected) - Number(a.row.id === selected) ||
    a.position.y - b.position.y || a.row.id.localeCompare(b.row.id))
  return points.map(({ row, position }) => {
    if (position.x < -20 || position.x > width + 20 || position.y < -20 || position.y > height + 20) {
      return { row, position, label: undefined }
    }
    // Work outwards from each anchor. Reserve room for the labels AND the other vehicle symbols.
    const offset = Math.min(48, Math.max(22, width / 2 - w - 6))
    const left = position.x - offset - w, right = position.x + offset
    const sides = position.x < width / 2 ? [left, right] : [right, left]
    const candidates = [0, -36, 36, -72, 72, -108, 108].flatMap(dy =>
      sides.map(x => ({ x, y: position.y - h / 2 + dy })))
    // On phones there may be no room at either side, even for the selected vehicle.
    const center = Math.max(5, Math.min(width - w - 5, position.x - w / 2))
    candidates.push({ x: center, y: position.y - 24 - h }, { x: center, y: position.y + 24 })
    const label = candidates.find(({ x, y }) =>
      x >= 5 && x + w + 5 <= width && y >= 5 && y + h + 5 <= height &&
      (!overlay || (x > 88 || y > 58) && (x + w < width - 56 || y + h < height - 132) &&
        (x > 145 || y + h < height - 54)) &&
      occupied.every(prev => Math.abs(x - prev.x) >= w + 8 || Math.abs(y - prev.y) >= h + 6) &&
      points.every(({ position: point }) =>
        Math.abs(x + w / 2 - point.x) >= w / 2 + 20 || Math.abs(y + h / 2 - point.y) >= h / 2 + 20))
    if (label) occupied.push(label)
    return { row, position, label }
  })
}
