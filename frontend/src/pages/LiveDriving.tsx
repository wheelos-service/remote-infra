import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../app/AuthProvider'
import { useVehicles } from '../hooks/use-vehicles'
import { useDrivingCameras } from '../hooks/use-driving-cameras'
import { type CameraFeedTrack, type CameraFrameStats } from '../lib/camera-feed'
import { isSingleFront, type FrontCamera } from '../lib/camera-view'
import { TeleopDiagnosticsBuffer } from '../lib/teleop-diagnostics'
import { DashboardTrace } from '../lib/dashboard-trace'
import { DebugSection, TelemetryDebug } from '../features/layout/DebugView'
import TraceDownload from '../components/TraceDownload'
import ThreeCameraView from './ThreeCameraView'
import type { CameraInstruments, CameraState, ControlReadings } from '../lib/camera-state'
import { useCameraInstruments } from '../hooks/use-camera-instruments'
import { DrivingControlPanel } from './DrivingControlPanel'
import TeleopWorkbench from './TeleopWorkbench'
import { FleetOverviewContent } from './FleetOverview'
import { VehicleMonitorDetail, VehicleMonitorList } from './VehicleMonitor'
import { useVehicleData } from '../hooks/use-vehicle-data'
import { groupVehicleAlerts } from '../lib/vehicle-alerts'
import type { ReceivedVehicle } from '../lib/vehicle-telemetry'
import { RemoteDrivingList } from './RemoteDriving'
import { overviewVehicle, type OverviewVehicle } from '../lib/fleet-overview'
import type { MonitorListState } from '../lib/vehicle-monitor'
import { canControlVehicle, hasVehicleContext } from '../lib/organization-context'

import { useBenchCameras } from '../hooks/use-bench-cameras'

const stopReasons: Record<string, string> = {
  operator: '已停止', lease_expired: '追踪租约已过期', duration_limit: '已达到 10 分钟上限',
  size_limit: '已达到 32 MiB 上限', viewing_ended: '监看已结束',
}

function viewingStatus(cameras: ReturnType<typeof useDrivingCameras>) {
  const single = isSingleFront(cameras.tracks)
  const names = single ? ['front'] as const : ['left', 'center', 'right'] as const
  const count = names.filter(name => Boolean(cameras.tracks[name]) && cameras.frames[name] === cameras.tracks[name]).length
  const transport = cameras.error ? '监看已结束' : cameras.recovering ? '正在恢复连接'
    : cameras.signalRecovering ? '信令正在恢复' : cameras.connected ? '已连接' : '正在连接'
  return `${transport} · ${count}/${names.length} 路出帧${cameras.connected && count === 0 ? '（等待视频）' : ''}`
}

function LiveWorkbench({ vehicleId, bearer, onBusyChange, onClose, observeOnly, row: directoryRow, entry, onMonitor, controlDenied }: {
  vehicleId: string; bearer: string; onBusyChange: (busy: boolean) => void; onClose: () => void; observeOnly: boolean
  row: OverviewVehicle; entry?: ReceivedVehicle; onMonitor: () => void; controlDenied: boolean
}) {
  const [, refreshTrace] = useState(0)
  const trace = useMemo(() => new DashboardTrace(vehicleId, bearer, () => refreshTrace(n => n + 1)), [vehicleId])
  useEffect(() => trace.updateBearer(bearer), [trace, bearer])
  useEffect(() => { trace.attach(); return () => trace.dispose() }, [trace])
  const diagnostics = useRef(new TeleopDiagnosticsBuffer())
  const cameras = useDrivingCameras(vehicleId, bearer, true, diagnostics.current)
  useEffect(() => {
    if (trace.active && cameras.connected && trace.status?.participant !== 'observer-' + cameras.viewingSession) void trace.stop()
  }, [trace, cameras.connected, cameras.viewingSession])
  const bench = useBenchCameras(vehicleId, bearer, !observeOnly, cameras.connected, cameras.tracks, cameras.frames, diagnostics.current)
  const drivingEnabled = !observeOnly && bench.eligible
  const [busy, setBusy] = useState(false)
  const [readings, setReadings] = useState<ControlReadings>({ validUntilMs: 0 })
  const instruments = useCameraInstruments({
    row: directoryRow, entry, camera: cameras.cameraState, session: busy && drivingEnabled ? readings : undefined,
  })
  const { row } = instruments
  const gear = row.gear === 'P' || row.gear === 'N' || row.gear === 'D' || row.gear === 'R' ? row.gear : '—'
  const { reportFrame, reportProgress } = cameras
  const onStats = useCallback((name: FrontCamera, stats: CameraFrameStats) => {
    const extra = stats.lastResidenceMs !== undefined ? `res=${stats.lastResidenceMs}ms` : ''
    diagnostics.current.record('video', 'camera_stats',
      `${name}:ema=${stats.emaIntervalMs}ms,budget=${stats.stallBudgetMs}ms,max=${stats.maxIntervalMs}ms${extra ? `,${extra}` : ''}`)
  }, [])
  const onBusy = useCallback((value: boolean) => { setBusy(value); onBusyChange(value) }, [onBusyChange])
  const onIntent = useCallback(() => {}, [])
  const trackChanged = useCallback((camera: FrontCamera, live: boolean, track?: CameraFeedTrack) => {
    if (!live) { trace.clearFrame(camera); bench.invalidate(track) }
    reportFrame(camera, live, track)
  }, [bench.invalidate, reportFrame, trace])
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (busy) { event.preventDefault(); event.returnValue = '' }
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [busy])
  return <div className={drivingEnabled ? 'space-y-3 pb-28' : 'space-y-3'} data-testid="live-driving-workbench">
    {cameras.error && <p role="alert" className="text-xs text-red-300">{cameras.error}</p>}
    <TeleopWorkbench vehicleId={vehicleId} row={row} gear={gear}
      speedKph={row.speed ?? undefined} batteryPercent={row.battery ?? undefined}
      runModeLabel={row.modeLabel} locationLabel={row.locationReason} authenticated busy={busy} observeOnly={!drivingEnabled}
      onBack={onClose} onMonitor={onMonitor} videoStatus={viewingStatus(cameras)}
      cameraView={<ThreeCameraView playbackEpoch={cameras.playbackEpoch} vehicleId={vehicleId}
        readings={instruments}
        tracks={cameras.tracks} frames={cameras.frames} failedCameras={cameras.failedCameras} requireFrameCallback={drivingEnabled}
        onFrame={trackChanged} onProgress={reportProgress} onStats={onStats} onSample={drivingEnabled ? bench.sample : undefined}
        onPresented={(camera, track, count, metadata) => { bench.present(camera, track, count); trace.frame(camera, track, metadata) }} />}
      controlPanel={drivingEnabled
      ? <DrivingControlPanel vehicleId={vehicleId} bearer={bearer} videoReady={bench.ready} verifyVideo={bench.check} receiverReady={bench.receiverReady} requestBlocker={bench.requestBlocker} onBusyChange={onBusy} onReadingsChange={setReadings} onIntent={onIntent} diagnostics={diagnostics.current} trace={trace} />
      : <div className="observation-only">
          <button type="button" disabled aria-describedby="control-denied-reason"
            className="rounded border border-slate-700 px-3 py-2 opacity-40">申请控制权</button>
          <p id="control-denied-reason">{controlDenied ? '无此车辆的驾驶权限'
            : observeOnly ? '当前角色无驾驶权限' : '源视频新鲜度尚未验证，仅可监看'}</p>
        </div>} />
    {trace.active && <p role="status" className="text-xs text-amber-200">链路追踪录制中 · 在调试视图中停止</p>}
    <DebugSection title={`${vehicleId} · 链路追踪`}>
      <section aria-label="链路追踪" className="flex flex-wrap items-center gap-3 text-xs text-slate-200">
        <button type="button" className="action"
          disabled={!cameras.connected || trace.active || trace.busy || Boolean(trace.status && !trace.file)}
          onClick={() => void trace.start(cameras.viewingSession)}>开始追踪</button>
        <button type="button" className="action"
          disabled={!trace.status || !!trace.status.stop_ms || trace.busy}
          onClick={() => void trace.stop()}>停止追踪</button>
        <TraceDownload trace={trace} />
        {trace.status && <span role="status">{trace.status.stop_reason ? stopReasons[trace.status.stop_reason] ?? trace.status.stop_reason : '录制中'} · {Object.entries(trace.status.coverage).map(([name, c]) =>
          name + (c.last_seen_ms && (trace.status!.stop_ms || trace.status!.gateway_ms) - c.last_seen_ms < 8000 ? ' 已就绪' : ' 缺少覆盖') + (c.drops ? ' 丢弃 ' + c.drops : '')).join(' · ')}</span>}
        {trace.error && <span role="alert">{trace.error}</span>}
      </section>
    </DebugSection>
    <DebugSection title="近期链路日志">
      <DiagnosticLog buffer={diagnostics.current} />
    </DebugSection>
  </div>
}

function DiagnosticLog({ buffer }: { buffer: TeleopDiagnosticsBuffer }) {
  const [entries, setEntries] = useState(() => buffer.entries())
  useEffect(() => {
    const timer = setInterval(() => setEntries(buffer.entries()), 1000)
    return () => clearInterval(timer)
  }, [buffer])
  return entries.length ? <ol className="space-y-2 font-mono">
    {entries.slice().reverse().map(({ monotonic_ms, channel, event, detail }, index) =>
      <li key={index}><span className="text-slate-500">{monotonic_ms.toFixed(0)} ms</span> {channel} · {event} {detail}</li>)}
  </ol> : <p>等待链路事件</p>
}

function MonitorCameraFeed({ readings, bearer, onState, onStop }: {
  readings: CameraInstruments; bearer: string; onState: (state?: CameraState) => void; onStop: () => void
}) {
  const { row } = readings
  const cameras = useDrivingCameras(row.id, bearer, true)
  // Keep the viewing lease scoped to the mounted realtime tab.
  useEffect(() => { onState(cameras.cameraState) }, [cameras.cameraState, onState])
  useEffect(() => () => onState(undefined), [onState])
  const { reportFrame, reportProgress } = cameras
  return <div className="space-y-2 p-3">
    <div className="flex items-center justify-between text-xs">
      <span role="status">{viewingStatus(cameras)}</span>
      <button type="button" onClick={onStop} className="text-sky-200">{cameras.error ? '返回并重新申请' : '停止监看'}</button>
    </div>
    {cameras.error && <p role="alert" className="text-xs text-red-300">{cameras.error}</p>}
    <ThreeCameraView playbackEpoch={cameras.playbackEpoch} vehicleId={row.id} readings={readings}
      tracks={cameras.tracks} frames={cameras.frames} failedCameras={cameras.failedCameras} onFrame={reportFrame} onProgress={reportProgress} />
  </div>
}

function AuthorizedMonitorDetail({ entry, directoryFailed, bearer, onBack, onDrive, onAlerts }: {
  entry: ReceivedVehicle; directoryFailed: boolean; bearer: string; onBack: () => void; onDrive: () => void; onAlerts: () => void
}) {
  const data = useVehicleData(entry.vehicle_id, bearer, true)
  const [watching, setWatching] = useState(false)
  const [camera, setCamera] = useState<CameraState>()
  const readings = useCameraInstruments({
    row: overviewVehicle(entry, data.data, undefined, performance.now()), entry: directoryFailed ? undefined : entry, camera,
  })
  return <VehicleMonitorDetail row={readings.row} entry={entry} data={data.data} authenticated dataError={data.error} dataLoading={data.loading}
    group={data.data ? groupVehicleAlerts({ [entry.vehicle_id]: data.data })[0] : undefined}
    onBack={onBack} onDrive={onDrive} onAlerts={onAlerts}
    cameraView={watching ? <MonitorCameraFeed readings={readings} onState={setCamera} bearer={bearer} onStop={() => setWatching(false)} />
      : <div className="flex min-h-[300px] items-center justify-center">
        <button type="button" onClick={() => setWatching(true)} className="action primary">开始监看</button>
      </div>} />
}

export function AuthorizedVehicleContent({ section, selected = '', onSelect, onMonitor, onDrive, onAlerts, query = '', filter = 'all', onQuery, onFilter }: {
  section: 'drive' | 'monitor' | 'fleet'; selected?: string; onSelect: (id: string) => void
  onMonitor: (id: string) => void; onAlerts: (id?: string) => void; query?: string; filter?: 'all' | 'attention' | 'offline' | 'alerts'
  onDrive?: (id: string) => void
  onQuery: (value: string) => void; onFilter: (value: 'all' | 'attention' | 'offline' | 'alerts') => void
}) {
  const auth = useAuth()
  const vehicles = useVehicles(hasVehicleContext(auth.authorizationContext, auth.organizationId) ? auth.accessToken : undefined, auth.organizationId)
  const close = () => { if (!auth.controlBusy) onSelect('') }
  const organization = auth.organizations.find(org => org.org_id === auth.organizationId)
  const controlGranted = canControlVehicle(auth.authorizationContext, auth.organizationId, selected)
  const observeOnly = section !== 'drive' || !controlGranted
  const selectedAuthorized = selected && (auth.controlBusy || vehicles.entries.some(vehicle => vehicle.vehicle_id === selected))
  const rows = vehicles.entries.map(entry => overviewVehicle(entry, undefined, undefined, performance.now()))
  const retainedRow = useRef<OverviewVehicle | undefined>(undefined)
  const entry = vehicles.entries.find(value => value.vehicle_id === selected)
  const row = rows.find(value => value.id === selected)
  if (row) retainedRow.current = row
  const [scrollTop, setScrollTop] = useState(0)
  const list: MonitorListState = { query, filter: filter === 'attention' ? 'all' : filter, scrollTop }
  const onListChange = (value: MonitorListState) => { onQuery(value.query); onFilter(value.filter); setScrollTop(value.scrollTop) }
  return <section className="space-y-4 text-slate-100">
    <TelemetryDebug entries={vehicles.entries} />
    {vehicles.error && <p role="alert" className="text-red-300">{vehicles.error}</p>}
    {section === 'monitor' && selectedAuthorized && auth.accessToken && entry
      ? <AuthorizedMonitorDetail key={`${auth.organizationId}:${selected}`} entry={entry} directoryFailed={vehicles.requestFailed}
        bearer={auth.accessToken} onBack={close} onDrive={() => onDrive?.(selected)} onAlerts={() => onAlerts(selected)} />
      : selectedAuthorized && section === 'drive' && auth.accessToken && (row ?? retainedRow.current)
      ? <LiveWorkbench key={JSON.stringify([auth.organizationId, auth.operator?.Name, selected])} vehicleId={selected} bearer={auth.accessToken} onBusyChange={auth.setControlBusy}
        onClose={close} observeOnly={observeOnly} entry={vehicles.requestFailed ? undefined : entry} row={(row ?? retainedRow.current)!} onMonitor={() => onMonitor(selected)}
        controlDenied={section === 'drive' && organization?.role === 'remote_operator' && !controlGranted} />
      : <section className="space-y-3">
        {!auth.accessToken && <p className="text-xs text-slate-400">请先登录。</p>}
        {vehicles.status === 'loading' && <p className="text-xs">正在加载车辆目录…</p>}
        {section === 'fleet' ? <FleetOverviewContent entries={vehicles.entries} data={{}} authenticated selected={selected}
          onSelect={(id, detail) => detail ? onMonitor(id) : onSelect(id)} onAlerts={onAlerts} query={query}
          filter={filter === 'alerts' ? 'all' : filter} onQuery={onQuery} onFilter={onFilter} />
          : section === 'monitor' ? <VehicleMonitorList rows={rows} list={list} onListChange={onListChange}
            onSelect={onSelect} onAlerts={onAlerts} authenticated canObserve={!vehicles.requestFailed} />
          : <RemoteDrivingList rows={rows} list={list} onListChange={onListChange} onEnter={onSelect} authenticated
            canObserve={!vehicles.requestFailed} />}
        {vehicles.status === 'ready' && !vehicles.entries.length && <p className="text-xs">当前账号没有授权车辆。</p>}
      </section>}
  </section>
}
