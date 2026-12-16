import { Search, X } from 'lucide-react'

export function VehicleSearch({ label, value, onChange, placeholder = '搜索车辆编号或名称' }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string
}) {
  return <div className="vehicle-search">
    <Search size={16} aria-hidden="true" />
    <input type="search" aria-label={label} value={value} placeholder={placeholder} onChange={event => onChange(event.target.value)} />
    {value && <button type="button" aria-label={`清空${label}`} onClick={event => {
      event.currentTarget.parentElement?.querySelector('input')?.focus()
      onChange('')
    }}><X size={15} aria-hidden="true" /></button>}
  </div>
}

export function Connection({ online }: { online: boolean }) {
  return <span className={`connection ${online ? 'online' : ''}`}>{online ? '在线' : '离线'}</span>
}

export function Battery({ value }: { value: number | null }) {
  if (value === null) return <span className="text-slate-500">未知</span>
  return <span className={`charge ${value < 20 ? 'low' : ''}`}>
    <span aria-hidden="true"><span style={{ width: `${value}%` }} /></span>
    {value}%
  </span>
}
