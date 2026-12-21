import React, { useEffect, useState } from 'react'
import { DebugSection } from '../features/layout/DebugView'
import type { CameraFeedTrack } from '../lib/camera-feed'
import { cameras, isSupportedCamera, type DrivingCamera } from '../lib/camera-view'
import { formatBitrate, videoSample, type VideoSample } from '../lib/client-video-stats'
import { DashboardTrace } from '../lib/dashboard-trace'
import TraceDownload from './TraceDownload'

type Tracks = Partial<Record<DrivingCamera, CameraFeedTrack>>

function ReceiverStats({ track }: { track: CameraFeedTrack }) {
  const [sample, setSample] = useState<VideoSample>()
  useEffect(() => {
    let previous: VideoSample | undefined
    let disposed = false
    let pending = false
    const poll = async () => {
      if (pending) {
        setSample(undefined)
        return
      }
      pending = true
      try {
        previous = videoSample(await track.getRTCStatsReport?.(), previous)
      } catch {
        previous = undefined
      } finally {
        pending = false
        if (!disposed) setSample(previous)
      }
    }
    void poll()
    const timer = setInterval(poll, 1000)
    return () => { disposed = true; clearInterval(timer) }
  }, [track])
  return <dd className="flex flex-wrap justify-between gap-2">
    <span>{formatBitrate(sample?.bitrate)}</span><span>{sample?.resolution ?? '—'}</span>
  </dd>
}

// DebugSection mounts its portal children only while the drawer is open.
export function ClientVideoStats({ tracks }: { tracks: Tracks }) {
  return <DebugSection title="客户端视频 · 接收码率与分辨率">
    <dl>{cameras.map(({name, label}) => {
      const track = isSupportedCamera(name) && tracks[name]
      return track && <div key={name}><dt>{label}</dt><ReceiverStats key={track.sid} track={track} /></div>
    })}</dl>
    {!Object.keys(tracks).length && <p>等待视频轨道</p>}
  </DebugSection>
}

export function useDashboardTrace(vehicle: string, bearer: string, cameras: {connected: boolean; viewingSession: string}) {
  const [, refresh] = useState(0)
  // The parent is keyed by organization, operator and vehicle. Keep recording
  // through drawer toggles and access-token refreshes.
  const [trace] = useState(() => new DashboardTrace(vehicle, bearer, () => refresh(n => n + 1)))
  useEffect(() => trace.updateBearer(bearer), [trace, bearer])
  useEffect(() => { trace.attach(); return () => trace.dispose() }, [trace])
  useEffect(() => {
    if (trace.active && cameras.connected && trace.status?.participant !== 'observer-' + cameras.viewingSession) void trace.stop()
  }, [trace, trace.active, cameras.connected, cameras.viewingSession])
  return trace
}

const stopReasons: Record<string, string> = {
  operator: '已停止', lease_expired: '追踪租约已过期', viewing_ended: '监看已结束',
}

export function TraceControls({ trace, viewing }: { trace: DashboardTrace; viewing: string }) {
  const status = trace.status
  return <DebugSection title="端到端链路追踪">
    <p className="mb-2">连续录制，滚动保留最近约 32 MiB。停止后可准备下载。</p>
    <div className="flex flex-wrap gap-2">
      {status && !status.stop_ms
        ? <button type="button" className="action" disabled={trace.busy} onClick={() => void trace.stop()}>停止追踪</button>
        : <button type="button" className="action" disabled={!viewing || trace.preparingFile}
            onClick={() => void trace.start(viewing)}>开始追踪</button>}
      {status?.stop_ms && <TraceDownload trace={trace} />}
    </div>
    {status && <div className="mt-2">
      <p role="status">{status.stop_reason ? stopReasons[status.stop_reason] ?? status.stop_reason : '录制中'}
        {' · '}{Math.max(0, Math.floor(((status.stop_ms || status.gateway_ms) - status.start_ms) / 1000))} 秒</p>
      {Boolean(status.evicted_events) && <p>已滚动移除 {status.evicted_events} 条早期记录</p>}
      {Object.entries(status.coverage).map(([name, c]) => <div key={name} className="flex justify-between">
        <span>{name}</span><span>{c.last_seen_ms && (status.stop_ms || status.gateway_ms) - c.last_seen_ms < 8000 ? '已就绪' : '缺少覆盖'}
          {c.drops ? ' · 丢弃 ' + c.drops : ''}</span>
      </div>)}
    </div>}
    {trace.error && <p role="alert">{trace.error}</p>}
  </DebugSection>
}
