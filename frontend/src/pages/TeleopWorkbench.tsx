import { VehicleId } from '../components/VehicleId'
import { cameraInstruments } from '../lib/camera-state'
import { ArrowLeft, ArrowUpRight, MapPinOff } from 'lucide-react'
import { Battery, Connection } from '../components/VehicleStatus'
import React from 'react'
import type { FleetMap } from '../lib/fleet-map'
import type { OverviewVehicle } from '../lib/fleet-overview'
import VehicleBev from './VehicleBev'
import ThreeCameraView from './ThreeCameraView'

export interface TeleopWorkbenchProps {
  vehicleId: string
  gear: 'P' | 'R' | 'N' | 'D' | '—'
  row: OverviewVehicle
  map?: FleetMap
  onBack: () => void
  onMonitor: () => void
  speedKph?: number
  batteryPercent?: number
  runModeLabel?: string
  locationLabel?: string
  authenticated?: boolean
  busy?: boolean
  cameraView?: React.ReactNode
  controlPanel?: React.ReactNode
  videoStatus?: string
  observeOnly?: boolean
}

const TeleopWorkbench: React.FC<TeleopWorkbenchProps> = ({
  vehicleId, gear, row, map, onBack, onMonitor, speedKph, batteryPercent,
  runModeLabel = '模式未知', locationLabel = '位置未知',
  authenticated = false, busy = false, cameraView, controlPanel, videoStatus, observeOnly = false,
}) => (
  <div className="driving" data-testid="remote-driving-workbench">
    <header className="page-title">
      <button type="button" disabled={busy} onClick={onBack} className="action"><ArrowLeft size={16} aria-hidden="true" />返回远程驾驶列表</button>
      <h1>{row.name || vehicleId} · 远程驾驶工作台</h1>
      <VehicleId id={vehicleId} />
      <Connection online={row.online} />
      <span>{row.control}</span>
      {!authenticated && <span className="text-amber-200">模拟数据 · {videoStatus ?? '视频未接入'} · 不可控制</span>}
      <button type="button" disabled={busy} onClick={onMonitor} className="action ml-auto">查看车辆监控<ArrowUpRight size={16} aria-hidden="true" /></button>
    </header>
    {!row.online && <p role="status" className="text-amber-300">
      {authenticated ? '车辆遥测离线，不能确认当前车辆状态。'
        : videoStatus ? '模拟上报暂停，当前状态已过期。' : '车辆离线，不能确认当前状态；视频未接入，控制不可用。'}
    </p>}
    <dl aria-label="远程驾驶就绪状态" className="readiness pane">
      {[
        ['遥测', row.online ? authenticated ? '已连接' : '模拟数据' : '离线 / 未知'], ['视频', videoStatus ?? '未接入'],
        ['控制权限', authenticated ? observeOnly ? '仅监看' : '可申请' : '未接入授权检查'],
        ['当前挡位', gear], ['控制', authenticated ? busy ? '控制会话进行中' : '未申请' : '不可用'],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
    {cameraView ?? <ThreeCameraView vehicleId={row.id} readings={cameraInstruments({ row, map }, performance.now())} />}
    <div className={authenticated ? 'live-instruments' : 'drive-instruments'}>
      {controlPanel}
      <section className="pane">
        <header className="pane-header flex-wrap">
          <h2>车辆状态</h2><span>{row.name || vehicleId} · {runModeLabel}</span>
        </header>
        <dl className="vehicle-readings">
          <div><dt>车速</dt><dd>{speedKph === undefined ? '未知' : <>{speedKph.toFixed(1)} <small>km/h</small></>}</dd></div>
          <div><dt>挡位</dt><dd>{gear}</dd></div>
          <div><dt>电量</dt><dd><Battery value={batteryPercent ?? null} /></dd></div>
          <div><dt>定位状态</dt><dd>{locationLabel}</dd></div>
        </dl>
        {!map && <p className="map-notice"><MapPinOff size={16} aria-hidden="true" />地图暂不可用</p>}
      </section>
      {map && <VehicleBev map={map} row={row} compact />}
    </div>
  </div>
)

export default TeleopWorkbench
