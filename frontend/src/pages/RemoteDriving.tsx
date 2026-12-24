import { useState } from 'react'
import { ControllerSetup } from './ControllerSetup'
import VehicleDirectory from '../components/VehicleDirectory'
import { useMockFleet } from '../app/MockFleetProvider'
import { overviewVehicle, type OverviewVehicle } from '../lib/fleet-overview'
import type { MonitorListState } from '../lib/vehicle-monitor'
import TeleopWorkbench from './TeleopWorkbench'
import MockCameraView from './MockCameraView'

interface Props {
  vehicleId: string | null
  list: MonitorListState
  onListChange: (list: MonitorListState) => void
  onEnter: (id: string) => void
  onBack: () => void
  onMonitor: (id: string) => void
}

export default function RemoteDriving({ vehicleId, list, onListChange, onEnter, onBack, onMonitor }: Props) {
  const mock = useMockFleet()
  const map = mock.map
  if (!map) return null
  const rows = mock.vehicles.entries.map((entry) => overviewVehicle(entry, mock.data[entry.vehicle_id], map, performance.now()))
  if (vehicleId !== null) {
    const row = rows.find((value) => value.id === vehicleId)
    if (!row) return <section role="alert" className="space-y-4 p-4">
      <p>车辆 {vehicleId} 已不在当前车辆目录中，工作台不可用。</p>
      <button type="button" onClick={onBack} className="text-sky-300">返回远程驾驶列表</button>
    </section>
    return <TeleopWorkbench key={`${map.id}:${row.id}`} vehicleId={row.id} gear={row.gear === 'P' || row.gear === 'R' || row.gear === 'N' || row.gear === 'D' ? row.gear : '—'}
      speedKph={row.speed ?? undefined} batteryPercent={row.battery ?? undefined}
      videoStatus={mock.yard ? '本地合成' : undefined} cameraView={<MockCameraView row={row} />}
      runModeLabel={row.modeLabel} locationLabel={row.locationReason} row={row} map={map}
      onBack={onBack} onMonitor={() => onMonitor(row.id)} />
  }
  const visible = rows.filter((row) => `${row.id} ${row.name}`.toLowerCase().includes(list.query.trim().toLowerCase()) &&
    (list.filter !== 'offline' || !row.online))
  return <RemoteDrivingList rows={rows} visibleRows={visible} list={list} onListChange={onListChange} onEnter={onEnter}
    demoVideo={Boolean(mock.yard)} />
}

export function RemoteDrivingList({ rows, visibleRows, list, onListChange, onEnter, authenticated = false, canObserve = true, demoVideo }: {
  rows: OverviewVehicle[]; visibleRows?: OverviewVehicle[]; list: MonitorListState; onListChange: Props['onListChange'];
  onEnter: Props['onEnter']; authenticated?: boolean; canObserve?: boolean; demoVideo?: boolean
}) {
  const [setup, setSetup] = useState(false)
  if (setup) return <ControllerSetup onBack={() => setSetup(false)} />
  return <VehicleDirectory view="drive" onSetup={() => setSetup(true)} rows={rows} visibleRows={visibleRows} list={list} onListChange={onListChange}
    onEnter={onEnter} authenticated={authenticated} canObserve={canObserve} demoVideo={demoVideo} />
}
