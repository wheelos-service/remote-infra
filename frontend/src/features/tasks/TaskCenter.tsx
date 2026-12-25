import { VehicleId } from '../../components/VehicleId'
import { useState } from 'react'
import { CircleCheck, CircleHelp, Clock, ClipboardList, Plus, X } from 'lucide-react'
import { useMockFleet } from '../../app/MockFleetProvider'
import { dashboardTasks } from '../../lib/dashboard-data'
import { DebugSection } from '../layout/DebugView'

const statusLabels = {
  unknown: '结果未知 · 对账中', pending: '等待设备结果', rejected: '已拒绝', completed: '查询已回答',
}

export default function TaskCenter({ vehicles }: { vehicles: { id: string; name: string }[] }) {
  const mock = useMockFleet()
  const [selectedTaskId, setSelectedTaskId] = useState<string>()
  const [creating, setCreating] = useState(false)
  const names = new Map(vehicles.map(vehicle => [vehicle.id, vehicle.name || vehicle.id]))
  const tasks = dashboardTasks(mock.data)
  const selected = tasks.find(task => task.id === selectedTaskId) ?? tasks[0]
  const count = (status: keyof typeof statusLabels) => tasks.filter(task => task.status === status).length
  return <div data-testid="task-center" className="task-center">
    <header className="page-title">
      <h1>任务管理</h1>
      <span className="text-amber-200">运营任务未接入</span>
      <button className="action primary ml-auto" type="button" aria-expanded={creating} aria-controls="new-task-form"
        onClick={() => setCreating(!creating)}>
        {creating ? <X size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
        {creating ? '收起新建任务' : '新建任务'}
      </button>
    </header>
    <div className="task-counts">
      <span><CircleHelp size={16} aria-hidden="true" className="text-amber-300" />查询结果未知 <strong>{count('unknown')}</strong></span>
      <span><Clock size={16} aria-hidden="true" />查询等待结果 <strong>{count('pending')}</strong></span>
      <span><CircleCheck size={16} aria-hidden="true" />查询成功 <strong>{count('completed')}</strong></span>
    </div>
    <div className={creating ? 'task-layout creating' : 'task-layout'}>
      <section className="pane">
        <header className="pane-header">
          <h2><ClipboardList size={17} aria-hidden="true" />任务列表 <small>{tasks.length} 条</small></h2>
          <small>只读查询记录</small>
        </header>
        <div className="task-entries">
          {tasks.map(task => <button type="button" key={task.id} className="queue-entry"
            aria-pressed={task.id === selected?.id} onClick={() => setSelectedTaskId(task.id)}>
            <span className="flex flex-wrap items-center gap-3">
              <strong className="text-sm">{names.get(task.vehicleId) ?? task.vehicleId}</strong>
              <span className={task.status === 'completed' ? 'text-emerald-300' : 'text-amber-200'}>{statusLabels[task.status]}</span>
              <span className="text-slate-400">优先级 · {task.priority}</span>
              <span className="ml-auto text-slate-400">计划开始 {task.plannedStart}</span>
            </span>
            <span className="mt-2 block text-slate-300">{task.name} · {task.id}</span>
          </button>)}
        </div>
        {selected ? <div className="p-5">
          <h2 className="mb-4 text-base font-semibold">任务详情</h2>
          <VehicleId id={selected.vehicleId} />
          <dl className="task-fields">
            {[
              ['车辆', names.get(selected.vehicleId) ?? selected.vehicleId], ['任务编号', selected.id], ['任务类型', selected.type],
              ['创建人', selected.createdBy], ['创建时间', selected.createdAt], ['计划开始', selected.plannedStart],
              ['原请求编号', selected.from], ['地图标识', selected.to],
            ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
          <p className="border-t border-slate-800 pt-4 text-slate-400">仅查询任务账本，不执行调度。查询成功或结果未知均不能证明车辆已完成运动任务。</p>
          <DebugSection title="账本查询">
            <dl><div><dt>{selected.id}</dt><dd>{selected.status} · {selected.from}</dd></div></dl>
          </DebugSection>
        </div> : <p className="p-6 text-slate-400">尚无任务记录，不代表已完成任何任务。</p>}
      </section>
      <section id="new-task-form" hidden={!creating} className="pane">
        <header className="pane-header"><h2>新建任务（演示表单）</h2></header>
        <div className="task-fields">
          <label>任务名称<input placeholder="例如：东侧路早高峰巡逻" /></label>
          <label>任务类型<select>
            {['巡逻任务', '物料运输', '应急支援', '自定义'].map(type => <option key={type}>{type}</option>)}
          </select></label>
          <label>指定车辆<select>
            {vehicles.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicle.name}</option>)}
          </select></label>
          <fieldset>
            <legend>优先级</legend>
            <div className="segments">{['高', '中', '低'].map(level => <label key={level}>
              <input type="radio" name="priority" defaultChecked={level === '中'} value={level} />{level}
            </label>)}</div>
          </fieldset>
          <label>起点位置<input placeholder="例如：物流中心 · 北仓" /></label>
          <label>终点位置<input placeholder="例如：生产车间 · 装载区" /></label>
          <label>计划开始时间<input placeholder="2026-10-23 09:30" /></label>
          <label>其他约束（选填）<input placeholder="最大速度 / 路线偏好 / 载重等" /></label>
          <label className="col-span-full">任务说明（可见给远程驾驶员和运维人员）
            <textarea rows={3} placeholder="补充任务背景、特殊安全要求和现场联系人信息等。" />
          </label>
          <p className="col-span-full">仅供预览，无法保存草稿或下发任务。</p>
          <div className="col-span-full flex justify-end gap-2">
            <button type="button" className="action" disabled>保存为草稿</button>
            <button type="button" className="action primary" disabled>下发任务</button>
          </div>
        </div>
      </section>
    </div>
  </div>
}
