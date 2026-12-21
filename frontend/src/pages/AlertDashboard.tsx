import { useState } from 'react'
import { Bell, ChevronRight, CircleAlert, Clock, ListChecks, TriangleAlert, Truck } from 'lucide-react'
import { alertPeriodSummary, severityLabel, initialAlertFilters, type AlertFilters, type VehicleAlertGroup } from '../lib/vehicle-alerts'

interface Props {
  groups: VehicleAlertGroup[]
  now: number
  onOpen: (filters: AlertFilters) => void
}
const time = (value: number) => new Date(value).toLocaleString('zh-CN', { hour12: false })

export default function AlertDashboard({ groups, now, onOpen }: Props) {
  const [period, setPeriod] = useState('today')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const start = period === 'custom' ? new Date(from).getTime() : period === '7d' ? now - 7 * 86_400_000 : today.getTime()
  const end = period === 'custom' ? new Date(to).getTime() : now
  const valid = Number.isFinite(start) && Number.isFinite(end) && start <= end && end <= now
  const summary = valid ? alertPeriodSummary(groups, start, end) : null
  const pending = groups.reduce((count, group) => count + group.pending, 0)
  const affected = groups.filter((group) => group.pending > 0).length
  const critical = groups.filter((group) => group.alerts.some((alert) => alert.state !== 'recovered' &&
    (alert.severity === 'ERROR' || alert.severity === 'FATAL'))).length
  const queue = groups.filter(group => group.pending)
  return <div className="alert-dashboard" data-testid="alert-dashboard">
    <div className="metric-strip" aria-label="当前状态">
      {[
        { label: '告警车辆', value: affected, unit: '辆', severity: 'all' as const, icon: Truck, color: 'text-amber-200' },
        { label: '待恢复告警', value: pending, unit: '项', severity: 'all' as const, icon: Bell, color: 'text-amber-200' },
        { label: '严重告警车辆', value: critical, unit: '辆', severity: 'critical' as const, icon: TriangleAlert, color: 'text-rose-300' },
      ].map(({ label, value, unit, severity, icon: Icon, color }) =>
        <button key={label} type="button" data-testid={`metric-${label}`} onClick={() => onOpen({ ...initialAlertFilters, severity })}>
          <span className="metric-label"><Icon size={16} aria-hidden="true" />{label}</span>
          <span className={`metric-value ${value ? color : ''}`}>{value}</span><span className="metric-note">{unit}</span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>)}
      <div>
        <span className="metric-label"><ListChecks size={16} aria-hidden="true" />待验证处置</span>
        <p className="leading-8 text-slate-400">暂未接入</p>
      </div>
    </div>
    <div className="alert-summary">
      <section className="pane">
        <header className="pane-header flex-wrap">
          <h2><CircleAlert size={17} aria-hidden="true" />当前待恢复</h2><small>不随统计时段变化</small>
        </header>
        {queue.map(group => <button type="button" key={group.vehicleId} className="alert-row"
          onClick={() => onOpen({ ...initialAlertFilters, selectedVehicle: group.vehicleId })}>
          <strong>{group.vehicleId}</strong>
          <span>最高级别 <span data-severity={group.severity}>{severityLabel(group.severity)}</span> · 待恢复 {group.pending} 项</span>
          <span className="text-slate-400">{time(group.updatedAt)}</span>
          <span className="text-slate-300">{group.alerts.filter(item => item.state !== 'recovered').map(item => item.events.at(-1)?.message).join('；')}</span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>)}
        {!queue.length && <p className="p-6 text-slate-400">已加载记录中无待恢复告警</p>}
      </section>
      <section className="pane">
        <header className="pane-header">
          <h2><Clock size={17} aria-hidden="true" />时段统计</h2>
          <label className="text-xs text-slate-400">统计时段
            <select aria-label="看板统计时段" value={period} onChange={event => setPeriod(event.target.value)} className="ml-2 rounded border border-slate-700 bg-slate-950 p-2 text-slate-200">
              <option value="today">今日</option><option value="7d">近7天</option><option value="custom">自定义</option>
            </select>
          </label>
        </header>
        <div className="p-4">
          {period === 'custom' && <div className="mb-3 flex flex-wrap gap-3 text-xs text-slate-400">
            <label>开始 <input aria-label="统计开始时间" type="datetime-local" value={from} onChange={event => setFrom(event.target.value)} className="rounded border border-slate-700 bg-slate-950 p-2" /></label>
            <label>结束 <input aria-label="统计结束时间" type="datetime-local" value={to} onChange={event => setTo(event.target.value)} className="rounded border border-slate-700 bg-slate-950 p-2" /></label>
          </div>}
          <p className={valid ? 'text-xs text-slate-400' : 'text-amber-300'} role={valid ? undefined : 'alert'}>
            {valid ? `${time(start)} — ${time(end)} · ${Intl.DateTimeFormat().resolvedOptions().timeZone}` : '请选择有效的起止时间，结束时间不能晚于当前时间。'}
          </p>
          <dl className="period-stats">
            {[
              { label: '新增告警车辆', value: summary?.vehicles, unit: '辆' },
              { label: '新增告警', value: summary?.added, unit: '次' },
              { label: '设备恢复告警', value: summary?.recovered, unit: '次' },
            ].map(({ label, value, unit }) => <div key={label} data-testid={`period-${label}`}>
              <dt>{label}</dt><dd><strong>{value ?? '—'}</strong> {unit}</dd>
            </div>)}
            <div><dt>完成处置车次</dt><dd className="text-slate-400">暂未接入</dd></div>
          </dl>
        </div>
      </section>
    </div>
    <p className="text-xs text-slate-400">仅统计已加载记录，非完整日报。设备恢复不等于人工处置完成。</p>
  </div>
}
