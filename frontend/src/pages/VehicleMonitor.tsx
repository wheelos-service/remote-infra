import { VehicleId } from '../components/VehicleId'
import { cameraInstruments } from '../lib/camera-state'
import React, { useState } from 'react'
import { ArrowLeft, ArrowUpRight, Camera, MapPinOff } from 'lucide-react'
import { Battery, Connection } from '../components/VehicleStatus'
import { DebugSection } from '../features/layout/DebugView'
import VehicleDirectory from '../components/VehicleDirectory'
import { useMockFleet } from '../app/MockFleetProvider'
import { overviewVehicle, type OverviewVehicle } from '../lib/fleet-overview'
import { groupVehicleAlerts, pendingAlertCount, severityLabel, type VehicleAlertGroup } from '../lib/vehicle-alerts'
import { vehicleHealthChecks, type MonitorListState } from '../lib/vehicle-monitor'
import type { ReceivedVehicle } from '../lib/vehicle-telemetry'
import type { VehicleData } from '../lib/vehicle-data-api'
import type { FleetMap } from '../lib/fleet-map'
import ThreeCameraView from './ThreeCameraView'
import MockCameraView from './MockCameraView'
import VehicleBev from './VehicleBev'

interface Props {
  selected: string
  mode: 'list' | 'detail'
  list: MonitorListState
  onListChange: (list: MonitorListState) => void
  onModeChange: (mode: 'list' | 'detail') => void
  onSelect: (id: string) => void
  onDrive: (id: string) => void
  onAlerts: (id: string) => void
}
const duration = (age: number | null) => age === null ? '未知' : `${(age / 1000).toFixed(1)} 秒前`
const time = (value: number) => new Date(value).toLocaleString('zh-CN', { hour12: false })
export default function VehicleMonitor({ selected, mode, list, onListChange, onModeChange, onSelect, onDrive, onAlerts }: Props) {
  const mock = useMockFleet()
  const map = mock.map
  if (!map) return null
  const now = performance.now()
  const rows = mock.vehicles.entries.map((entry) => overviewVehicle(entry, mock.data[entry.vehicle_id], map, now))
  const groups = groupVehicleAlerts(mock.data)
  const visible = rows.filter((row) => `${row.id} ${row.name}`.toLowerCase().includes(list.query.trim().toLowerCase()) &&
    (list.filter === 'all' || list.filter === 'offline' && !row.online || list.filter === 'alerts' && pendingAlertCount(mock.data[row.id]) > 0))
  const row = rows.find((value) => value.id === selected)
  const entry = mock.vehicles.entries.find((value) => value.vehicle_id === selected)
  const show = (id: string) => { onSelect(id); onModeChange('detail') }
  if (mode === 'detail' && (!row || !entry)) return <section role="alert" className="space-y-4 p-4">
    <p>车辆 {selected} 已不在当前车辆目录中，无法查看详情。</p>
    <button type="button" onClick={() => onModeChange('list')} className="text-sky-300">返回车辆列表</button>
  </section>
  if (mode === 'detail' && row && entry) return <VehicleMonitorDetail key={`${map.id}:${row.id}`} row={row} entry={entry} data={mock.data[row.id]}
    cameraView={<MockCameraView row={row} />}
    map={map} group={groups.find((value) => value.vehicleId === row.id)} onBack={() => onModeChange('list')} onDrive={() => onDrive(row.id)}
    onAlerts={() => onAlerts(row.id)} />
  return <VehicleMonitorList rows={rows} list={list} onListChange={onListChange} onSelect={show} onAlerts={onAlerts} groups={groups} visibleRows={visible} />
}

export function VehicleMonitorList({ rows, list, onListChange, onSelect: show, onAlerts, groups = [], visibleRows, authenticated = false, canObserve = true }: {
  rows: OverviewVehicle[]; list: MonitorListState; onListChange: Props['onListChange']; onSelect: Props['onSelect'];
  onAlerts: Props['onAlerts']; groups?: VehicleAlertGroup[]; visibleRows?: OverviewVehicle[]; authenticated?: boolean; canObserve?: boolean
}) {
  return <VehicleDirectory view="monitor" rows={rows} visibleRows={visibleRows} list={list} onListChange={onListChange}
    onSelect={show} onAlerts={onAlerts} groups={groups} authenticated={authenticated} canObserve={canObserve} />
}

interface DetailProps {
  row: OverviewVehicle
  entry: ReceivedVehicle
  data: VehicleData | undefined
  group: VehicleAlertGroup | undefined
  onBack: () => void
  onDrive: () => void
  onAlerts: () => void
  map?: FleetMap
  cameraView?: React.ReactNode
  authenticated?: boolean
  dataError?: string
  dataLoading?: boolean
}
export function VehicleMonitorDetail({ row, entry, data, group, onBack, onDrive, onAlerts, map, cameraView, authenticated = false, dataError, dataLoading }: DetailProps) {
  const [tab, setTab] = useState('realtime')
  const checks = vehicleHealthChecks(entry, data, performance.now())
  const pending = group?.pending ?? 0
  const profile = data?.profile
  const profileAge = profile ? Math.max(0, (data?.server_time_ms ?? 0) - profile.received_at_ms) + Math.max(0, performance.now() - entry.receivedAtClientMs) : null
  return <div className="monitor-detail" data-testid="vehicle-monitor-detail">
    <DebugSection title={`${row.name} · 检查明细`}>
      <dl>{checks.map(check => <div key={check.key}>
        <dt>{check.key} · {check.status}</dt><dd>{check.detail}</dd>
      </div>)}</dl>
    </DebugSection>
    <header className="page-title">
      <button type="button" onClick={onBack} className="action"><ArrowLeft size={16} aria-hidden="true" />返回车辆列表</button>
      <h1>{row.name}</h1>
      <VehicleId id={row.id} />
      <Connection online={row.online} />
      <span>{row.modeLabel}</span>
      <button type="button" onClick={onAlerts} className="ml-auto flex items-center gap-2 text-slate-400" data-severity={pending ? group?.severity : undefined}>
        {authenticated && !data ? '告警数据暂不可用' : `待恢复告警 ${pending}`}{pending && group ? ` · 最高${severityLabel(group.severity)}` : ''} · 查看告警
        <ArrowUpRight size={16} aria-hidden="true" />
      </button>
    </header>
    <nav aria-label="车辆详情页签" className="view-tabs">
      {([
        ['realtime', '实时'], ['health', '健康状态'], ['profile', '车辆信息'],
      ] as const).map(([value, label]) => <button key={value} type="button" aria-current={tab === value ? 'page' : undefined} onClick={() => setTab(value)}>{label}</button>)}
    </nav>
    {dataError && <p role="alert" className="text-red-300">{dataError}</p>}
    {dataLoading && <p role="status" className="text-slate-400">正在加载车辆数据…</p>}
    {tab === 'realtime' && <>
      <dl className="metric-strip vehicle-readings">
        <div><dt>速度</dt><dd>{row.speed?.toFixed(1) ?? '—'} <small>km/h</small></dd></div>
        <div><dt>挡位</dt><dd>{row.gear}</dd></div>
        <div><dt>电量</dt><dd><Battery value={row.battery} /></dd></div>
        <div><dt>定位状态</dt><dd className={!row.localizationFresh || !row.position || !row.online ? 'text-amber-300' : ''}>{row.locationReason}</dd></div>
        <div><dt>数据更新</dt><dd>{duration(row.receiptAge)}</dd></div>
      </dl>
      <div className="monitor-feeds">
        <section className="pane flex flex-col overflow-hidden">
          <header className="pane-header flex-wrap">
            <h2><Camera size={18} aria-hidden="true" />车载相机</h2>
            <button type="button" onClick={onDrive} className="action primary">进入远程驾驶<ArrowUpRight size={16} aria-hidden="true" /></button>
          </header>
          <div className="monitor-video">
            {cameraView ?? <ThreeCameraView vehicleId={row.id} readings={cameraInstruments({ row, map }, performance.now())} />}
          </div>
        </section>
        {map ? <VehicleBev key={`${map.id}:${row.id}`} map={map} row={row} />
          : <section className="pane flex flex-col">
            <header className="pane-header"><h2>BEV / 地图</h2></header>
            <div className="feed-placeholder"><MapPinOff size={28} aria-hidden="true" />地图暂不可用</div>
          </section>}
      </div>
    </>}
    {tab === 'health' && <section className="pane">
      <header className="pane-header flex-wrap"><h2>健康检查</h2>
        <small>设备上报 · 异常优先</small></header>
      <ul className="health-rows">{checks.map(check => <li key={check.key}>
        <strong>{check.label}</strong>
        <span className="text-slate-400" data-severity={check.status}>{check.status === 'OK' ? '已采集项正常' : check.status === 'UNKNOWN' ? '未知 / 不可确认' : severityLabel(check.status)}</span>
        <span>{check.key === 'chassis' && check.status === 'ERROR' ? '请检查底盘及紧急模式状态' : check.detail}</span>
        <span className="text-slate-400">数据更新 {duration(check.age)}</span>
      </li>)}</ul>
    </section>}
    {tab === 'profile' && <section className="pane p-5">
      <h2 className="text-sm font-medium">车辆信息</h2>
      <dl className="mt-4 grid grid-cols-1 gap-5 text-sm md:grid-cols-2">
        {[
          ['车辆名称', row.name], ['车型', profile?.payload.model ?? '未提供'],
          ['软件版本', profile?.payload.software_version ?? '未提供'], ['地图版本 / 标识', profile?.payload.map_id ?? '未提供'],
          ['资料更新', profile ? `${time(profile.received_at_ms)} · ${duration(profileAge)}` : '未提供'],
        ].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-slate-500">{label}</dt><dd className="mt-2 break-words text-slate-200">{value}</dd></div>)}
      </dl>
      <p className="mt-5 border-t border-slate-800 pt-3 text-xs text-slate-500">硬件配置和维护资料尚未接入。配置资料不代表设备当前健康状态。</p>
    </section>}
  </div>
}
