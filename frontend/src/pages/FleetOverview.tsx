import { VehicleId } from '../components/VehicleId'
import { useState } from 'react'
import { ArrowRight, CarFront, ChevronRight, CircleGauge, ListFilter, MapPinOff, Radio, ScanLine, TriangleAlert, Truck } from 'lucide-react'
import { Battery, Connection, VehicleSearch } from '../components/VehicleStatus'
import { useMockFleet } from '../app/MockFleetProvider'
import { fleetMetrics, markerColor, overviewVehicle, type OverviewVehicle } from '../lib/fleet-overview'
import { groupVehicleAlerts } from '../lib/vehicle-alerts'
import DevFleetMap from './DevFleetMap'
import type { FleetMap } from '../lib/fleet-map'
import type { ReceivedVehicle } from '../lib/vehicle-telemetry'
import type { VehicleData } from '../lib/vehicle-data-api'

interface Props {
  selected: string
  onSelect: (id: string, detail?: boolean) => void
  onAlerts: (vehicle?: string) => void
  initialFocus?: { x: number; y: number }
  query: string
  filter: 'all' | 'attention' | 'offline'
  onQuery: (query: string) => void
  onFilter: (filter: 'all' | 'attention' | 'offline') => void
}
const duration = (age: number | null) => age === null ? '未知' : `${(age / 1000).toFixed(1)} s`

export default function FleetOverview({ selected, onSelect, onAlerts, initialFocus, query, filter, onQuery, onFilter }: Props) {
  const mock = useMockFleet()
  return <FleetOverviewContent selected={selected} onSelect={onSelect} onAlerts={onAlerts} initialFocus={initialFocus}
    query={query} filter={filter} onQuery={onQuery} onFilter={onFilter} map={mock.map} entries={mock.vehicles.entries} data={mock.data} />
}

export function FleetOverviewContent({ selected, onSelect, onAlerts, initialFocus, query, filter, onQuery, onFilter, map, entries, data, authenticated = false }: Props & {
  map?: FleetMap; entries: ReceivedVehicle[]; data: Record<string, VehicleData>; authenticated?: boolean
}) {
  const [focusPosition, setFocusPosition] = useState(initialFocus)
  const now = performance.now()
  const rows = entries.map((entry) => overviewVehicle(entry, data[entry.vehicle_id], map, now))
  const metrics = fleetMetrics(rows, data)
  const affected = groupVehicleAlerts(data).filter((group) => group.pending > 0).length
  const target = rows.find((row) => row.id === selected)
  const visible = rows.filter((row) => {
    const match = `${row.id} ${row.name}`.toLowerCase().includes(query.trim().toLowerCase())
    return match && (filter === 'all' || filter === 'offline' && !row.online ||
      filter === 'attention' && (!row.online || row.health !== 'ok' || !row.localizationFresh))
  }).sort((a, b) => {
    const score = (row: OverviewVehicle) => row.health === 'fault' ? 0 : !row.online ? 1 : row.health !== 'ok' ? 2 : 3
    return score(a) - score(b) || a.id.localeCompare(b.id)
  })
  const offline = metrics.total - metrics.online
  const summary = [
    { label: '在线车辆', value: metrics.online, detail: `离线 ${offline} 辆`, icon: Radio, color: 'var(--online)' },
    { label: '自动驾驶', value: metrics.auto, detail: '含停车车辆', icon: ScanLine },
    { label: '人工驾驶', value: metrics.manual, detail: `模式未知 ${metrics.unknown} 辆`, icon: CarFront },
    { label: '待恢复告警', value: authenticated ? '未接入' : metrics.faults, icon: TriangleAlert,
      detail: authenticated ? '告警处置暂不可用' : `影响 ${affected} 辆 · 近期记录`,
      color: !authenticated && metrics.faults ? 'var(--fault)' : undefined, action: () => onAlerts() },
  ]
  return <div className="fleet" data-testid="fleet-overview">
    <div className="metric-strip fleet-metrics">
      <div><h1>车队总览</h1><p>共 {metrics.total} 辆车</p></div>
      {summary.map(({ label, value, detail, icon: Icon, color, action }) => {
        const content = <>
          <span className="metric-label"><Icon size={16} aria-hidden="true" style={{ color }} />{label}</span>
          <span className="metric-value" style={{ color }}>{value}</span>
          <span className="metric-note">{detail}</span>
        </>
        return action ? <button key={label} type="button" aria-label="查看待恢复告警" onClick={action}
          title={authenticated ? detail : '查看待恢复告警，仅统计近期已加载记录'}>{content}<ChevronRight size={18} aria-hidden="true" /></button>
          : <div key={label}>{content}</div>
      })}
    </div>
    <div className="fleet-workspace">
      {map && <DevFleetMap key={map.id} map={map} rows={visible} selected={selected} focusPosition={focusPosition} onSelect={id => onSelect(id)} />}
      <section className="pane fleet-directory">
        <header className="pane-header">
          <h2><Truck size={18} aria-hidden="true" />车辆列表 <small>{visible.length} / {metrics.total}</small></h2>
          <span className="order-note"><ListFilter size={15} aria-hidden="true" />异常优先</span>
        </header>
        <div className="fleet-tools">
          <VehicleSearch label="筛选车队车辆" value={query} onChange={onQuery} />
          <div className="segments" role="group" aria-label="车队筛选">
            {(['all', 'attention', 'offline'] as const).map(value => <button key={value} type="button" aria-pressed={filter === value} onClick={() => onFilter(value)}>
              {value === 'all' ? '全部' : value === 'attention' ? `需关注 ${metrics.attention}` : `离线 ${offline}`}
            </button>)}
          </div>
        </div>
        {!map && <p className="map-notice"><MapPinOff size={16} aria-hidden="true" />组织地图未接入，仅显示授权车辆数据。</p>}
        <div className="fleet-rows">
          <div className="row-head" aria-hidden="true">
            <span>车辆名称</span><span className="expanded-column">连接</span>
            <span>驾驶模式</span><span>健康状态</span>
            <span className="expanded-column">远程会话</span>
            <span className="expanded-column">挡位</span>
            <span className="speed">车速 <small>km/h</small></span>
            <span className="expanded-column age">最近上报</span><span className="energy">电量</span>
          </div>
          {visible.map(row => <button key={row.id} type="button" aria-label={`选中 ${row.name}`} aria-pressed={selected === row.id}
            aria-describedby={`state-${row.id}`} className="vehicle-row"
            title={`${row.name} · ${row.online ? '在线' : '离线'} · ${duration(row.receiptAge)} · ${row.locationReason}`}
            onClick={() => { onSelect(row.id); setFocusPosition(row.position ? { x: row.position.x, y: row.position.y } : undefined) }}>
            <span className="unit-name">
              <span className={`signal ${row.online ? 'online' : ''}`} /><strong>{row.name}</strong>
            </span>
            <span className="expanded-column"><Connection online={row.online} /></span>
            <span>
              {!row.online && <span className="compact-offline">离线</span>}
              <span className={row.online ? '' : 'expanded-column'}>{row.modeLabel}</span>
            </span>
            <span style={{ color: markerColor(row) }}>
              {row.healthLabel}
              {row.online && !row.localizationFresh && <small className="block text-xs">定位过期或未知</small>}
            </span>
            <span className="expanded-column">{row.control}</span>
            <span className="expanded-column">{row.gear}</span>
            <span className="speed">{row.speed?.toFixed(1) ?? '—'}</span>
            <span className="expanded-column age">{duration(row.receiptAge)}</span>
            <span className="energy"><Battery value={row.battery} /></span>
            <span className="sr-only" id={`state-${row.id}`}>{row.online ? '在线' : '离线'} · {row.modeLabel} · {row.healthLabel} · {row.locationReason} · 挡位 {row.gear} · {row.speed?.toFixed(1) ?? '—'} km/h · 电量 {row.battery === null ? '未知' : `${row.battery}%`}</span>
          </button>)}
          {!visible.length && <p className="p-8 text-center text-slate-400" role="status">没有匹配车辆</p>}
        </div>
        <footer className="selection">
          {target ? <>
            <div className="selection-head">
              <h3><CarFront size={18} aria-hidden="true" />{target.name}</h3>
              <VehicleId id={target.id} />
              <Connection online={target.online} />
              <span>{target.modeLabel}</span>
              <span className="ml-auto">{target.control}</span>
            </div>
            {!visible.includes(target) && <p role="status" className="text-amber-300">选中车辆不在当前筛选结果中</p>}
            <dl className="selection-data">
              <div><dt><CircleGauge size={15} aria-hidden="true" />车速</dt><dd>{target.speed?.toFixed(1) ?? '—'} <small>km/h</small></dd></div>
              <div><dt>挡位</dt><dd>{target.gear}</dd></div>
              <div><dt>电量</dt><dd><Battery value={target.battery} /></dd></div>
              <div><dt>最近上报</dt><dd>{duration(target.receiptAge)}</dd></div>
            </dl>
            <div className="selection-actions">
              <div className={target.position && target.localizationFresh && target.online ? '' : 'text-amber-300'}>
                {target.locationReason}
                <span className="block text-slate-500">{target.sourceAge === null ? '定位更新时间未知' : `定位更新于 ${duration(target.sourceAge)} 前`}</span>
              </div>
              <button type="button" className="action" onClick={() => onAlerts(target.id)}>查看告警</button>
              <button type="button" className="action primary" onClick={() => onSelect(target.id, true)}>查看车辆详情<ArrowRight size={15} aria-hidden="true" /></button>
            </div>
          </> : <p className="text-slate-400" role="status">{selected ? `车辆 ${selected} 不在当前目录中` : '选择车辆查看当前状态与详情'}</p>}
        </footer>
      </section>
    </div>
  </div>
}
