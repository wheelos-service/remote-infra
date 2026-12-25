import { VehicleId } from './VehicleId'
import { useEffect, useRef } from 'react'
import { ChevronRight, TriangleAlert, Video, VideoOff } from 'lucide-react'
import type { OverviewVehicle } from '../lib/fleet-overview'
import type { MonitorListState } from '../lib/vehicle-monitor'
import { severityLabel, type VehicleAlertGroup } from '../lib/vehicle-alerts'
import { Battery, Connection, VehicleSearch } from './VehicleStatus'

interface Props {
  rows: OverviewVehicle[]
  visibleRows?: OverviewVehicle[]
  list: MonitorListState
  onListChange: (list: MonitorListState) => void
  authenticated?: boolean
  canObserve?: boolean
}

type DirectoryProps = Props & (
  | { view: 'monitor'; onSelect: (id: string) => void; onAlerts: (id: string) => void; groups?: VehicleAlertGroup[] }
  | { view: 'drive'; onSetup: () => void; onEnter: (id: string) => void; demoVideo?: boolean }
)

export default function VehicleDirectory(props: DirectoryProps) {
  const { rows, visibleRows, list, onListChange, authenticated, canObserve = true } = props
  const driving = props.view === 'drive'
  const demo = driving && !authenticated && props.demoVideo
  const scroll = useRef<HTMLElement>(null)
  useEffect(() => { if (scroll.current) scroll.current.scrollTop = list.scrollTop }, [list.query, list.filter])
  const visible = visibleRows ?? rows.filter(row => `${row.id} ${row.name}`.toLowerCase().includes(list.query.trim().toLowerCase()) &&
    (list.filter === 'all' || list.filter === 'offline' && !row.online))
  const select = driving ? props.onEnter : props.onSelect
  const title = driving ? '远程驾驶' : '车辆监控'
  const columns = driving ? ['远程会话', '视频状态'] : ['运行状态', '告警', '电量', '最近更新']
  return <div className="directory" data-testid={driving ? 'remote-driving-list' : 'vehicle-monitor-list'}>
    <header className="page-title">
      <h1>{title}</h1>
      <span>共 {rows.length} 辆 · 在线 {rows.filter(row => row.online).length} 辆</span>
      {driving && <button type="button" className="action ml-auto" onClick={props.onSetup}>手柄设置与验证</button>}
      {driving && !authenticated && <span className="ml-auto text-amber-200">布局预览 · 非真实车辆</span>}
    </header>
    <div className="directory-tools">
      <VehicleSearch label={driving ? '搜索远程驾驶车辆' : '搜索监控车辆'} value={list.query}
        onChange={query => onListChange({ ...list, query, scrollTop: 0 })} />
      <div className="segments" role="group" aria-label="车辆列表筛选">
        {(['all', 'alerts', 'offline'] as const).map(filter => driving && filter === 'alerts' ? null :
          <button key={filter} type="button" aria-pressed={list.filter === filter} disabled={authenticated && filter === 'alerts'}
            onClick={() => onListChange({ ...list, filter, scrollTop: 0 })}>
            {filter === 'all' ? '全部' : filter === 'alerts' ? '有告警' : '离线'}
          </button>)}
      </div>
      <span className="ml-auto text-slate-400">显示 {visible.length} 辆</span>
    </div>
    <section ref={scroll} onScroll={event => {
      const scrollTop = event.currentTarget.scrollTop
      if (scrollTop !== list.scrollTop) onListChange({ ...list, scrollTop })
    }} className="pane directory-scroll" aria-label={title + '列表'}>
      <table className={`data-table responsive-table ${driving ? 'driving-list' : 'monitor-list'}`}>
        <thead><tr>
          {['车辆', '连接', '驾驶模式', ...columns].map(label => <th key={label} scope="col">{label}</th>)}
          <th scope="col" className="w-10"><span className="sr-only">操作</span></th>
        </tr></thead>
        <tbody>{visible.map(row => {
          const group = !driving && props.groups?.find(item => item.vehicleId === row.id)
          const alert = group && group.pending ? group : undefined
          return <tr key={row.id}>
            <th scope="row">
              <button type="button" className="row-action" disabled={!canObserve} onClick={() => select(row.id)}
                aria-label={driving ? `进入 ${row.name} 工作台` : `查看车辆 ${row.name}`}>
                <strong>{row.name}</strong>
              </button>
              <VehicleId id={row.id} />
            </th>
            <td className="connection-cell"><Connection online={row.online} /></td>
            <td className="mode-cell">{row.modeLabel}</td>
            {driving ? <>
              <td className="session-cell">{row.control}</td>
              <td className="video-cell text-slate-400"><span className="flex items-center gap-2">
                {demo ? <Video size={16} aria-hidden="true" /> : <VideoOff size={16} aria-hidden="true" />}
                {authenticated ? canObserve ? '未连接 · 选择后开始监看' : '当前角色无视频权限' : demo ? '本地合成' : '未接入'}</span></td>
            </> : <>
              <td className="motion-cell">{row.speed === null ? '状态未知' : Math.abs(row.speed) < 0.1 ? '停车' : '行驶'}
                <span className="ml-3 text-slate-400">{row.speed?.toFixed(1) ?? '—'} km/h</span>
              </td>
              <td className="alert-cell"><button type="button" aria-label={`查看 ${row.name} 告警`} onClick={() => props.onAlerts(row.id)}
                className="row-alert text-slate-400" data-severity={alert?.severity}>
                {alert && <TriangleAlert size={15} aria-hidden="true" />}
                {authenticated ? '未接入' : alert ? `待恢复 ${alert.pending} 项 · 最高${severityLabel(alert.severity)}` : '记录中无待恢复告警'}
              </button></td>
              <td className="battery-cell"><Battery value={row.battery} /></td>
              <td className="update-cell text-slate-400">{row.receiptAge === null ? '未知' : `${(row.receiptAge / 1000).toFixed(1)} 秒前`}</td>
            </>}
            <td className="arrow-cell"><ChevronRight size={16} aria-hidden="true" className="text-slate-500" /></td>
          </tr>
        })}</tbody>
      </table>
      {!visible.length && <p className="p-8 text-center text-slate-400" role="status">没有匹配车辆</p>}
    </section>
    {driving && !authenticated && <p className="text-xs text-slate-400">
      {demo ? '本地合成画面与遥测，仅供查看，无法控制车辆。' : '视频与控制未接入，远程会话状态不能证明车辆可控制。'}
    </p>}
  </div>
}
