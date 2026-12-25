import { CAMERA_TIMING } from '../lib/control-timing'
import { Camera, Expand, Gauge, Maximize, Minimize, PanelsTopLeft, Pause, Play, VideoOff } from 'lucide-react'
import React, { useEffect, useRef, useState } from 'react'
import { Battery } from '../components/VehicleStatus'
import VehicleCorridorOverlay from '../components/VehicleCorridorOverlay'
import type { ReceivedCorridor } from '../lib/vehicle-corridor'
import CameraHud from './CameraHud'
import type { CameraInstruments, MessageLatency } from '../lib/camera-state'
import { bindCameraFeed, type CameraFeedTrack, type CameraFrameStats } from '../lib/camera-feed'
import { frontCameras, isSingleFront, rearCamera, visibleCameras } from '../lib/camera-view'
import type { DrivingCamera, FrontCamera, StampedCamera } from '../lib/camera-view'

export type { FrontCamera } from '../lib/camera-view'
export { frontCameras }

type LatencySources = {
  camera: (name: StampedCamera, now: number) => MessageLatency | undefined
  control?: (now: number) => MessageLatency | undefined
}

function FeedLatency({ camera, control, rear }: LatencySources & { rear: boolean }) {
  // Refresh just this overlay between frames and ACKs, including during stalls.
  const [, refresh] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => refresh(n => n + 1), 100)
    return () => clearInterval(timer)
  }, [])
  const now = performance.now()
  const reading = (name: string, label: string, value?: MessageLatency) => {
    const ms = value && Math.floor(value.ageMs)
    return <div key={name} data-latency={name} data-overdue={value?.overdue}>
      <dt>{label}</dt>
      <dd>{ms === undefined ? '—' : ms > 9999 ? '>9999' : ms}{value?.overdue && <span className="sr-only">超时</span>}</dd>
    </div>
  }
  return <div className="feed-latency" role="group" aria-label="相机与控制延迟（毫秒）">
    <span aria-hidden="true">延迟 <br />ms</span>
    <dl>
      {frontCameras.map(front => {
        const { name, label } = rear && front.name === 'center' ? rearCamera : front
        return reading(name, label, camera(name, now))
      })}
      {reading('control', '控制', control?.(now))}
    </dl>
  </div>
}

function CameraSlot({ name, label, track, corridor, live, inactive, failure, demoPaused, requireFrameCallback, onFrame, onProgress, onStats, onSample, onPresented, latency }: {
  name: DrivingCamera; label: string; track?: CameraFeedTrack; live: boolean; inactive?: boolean; failure?: string; requireFrameCallback?: boolean
  latency?: LatencySources
  demoPaused?: boolean
  corridor?: ReceivedCorridor
  onFrame?: (name: DrivingCamera, live: boolean, track?: CameraFeedTrack) => void
  onProgress?: (name: DrivingCamera, track: CameraFeedTrack, visible: boolean) => void
  onPresented?: (name: DrivingCamera, track: CameraFeedTrack, count?: number, metadata?: VideoFrameCallbackMetadata, visible?: boolean) => void
  onSample?: (name: DrivingCamera, track: CameraFeedTrack, video: HTMLVideoElement, rtpTimestamp?: number) => void
  onStats?: (name: DrivingCamera, stats: CameraFrameStats) => void
}) {
  const video = useRef<HTMLVideoElement>(null)
  const presentedRef = useRef(onPresented)
  presentedRef.current = onPresented
  const sampleRef = useRef(onSample)
  sampleRef.current = onSample
  const onFrameRef = useRef(onFrame)
  const onStatsRef = useRef(onStats)
  const onProgressRef = useRef(onProgress)
  onFrameRef.current = onFrame
  onStatsRef.current = onStats
  const visibleRef = useRef(!inactive)
  visibleRef.current = !inactive
  onProgressRef.current = onProgress
  const [hasRendered, setHasRendered] = useState(false)
  useEffect(() => {
    setHasRendered(false)
    onFrameRef.current?.(name, false, track)
    if (!track || !video.current) return
    return bindCameraFeed(track, video.current, (value) => {
      if (value) setHasRendered(true)
      onFrameRef.current?.(name, value, track)
    }, {
      requireFrameCallback,
      maxResidenceMs: requireFrameCallback ? CAMERA_TIMING.maxResidenceMs : undefined,
      onPresented: (count, metadata) => presentedRef.current?.(name, track, count, metadata, visibleRef.current),
      onFrame: rtpTimestamp => {
        if (video.current) sampleRef.current?.(name, track, video.current, rtpTimestamp)
        onProgressRef.current?.(name, track, visibleRef.current)
      },
      onStats: stats => onStatsRef.current?.(name, stats),
    })
  }, [name, track, requireFrameCallback])
  const demo = demoPaused !== undefined
  const feedStatus = demoPaused ? '演示暂停' : live ? (demo ? '合成画面' : '正在出帧')
    : track ? '卡顿 / 等待出帧' : '等待视频'
  const unavailable = failure && (demo ? failure : `相机${failure} · 不可驾驶`)
  return <section data-camera={name} aria-hidden={inactive || undefined} className="relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded border border-slate-700 bg-black">
    <header className="feed-header">
      <span className="flex items-center gap-2"><Camera size={16} aria-hidden="true" />{label}</span>
      <span className={failure ? 'text-red-300' : live && !demo ? 'text-emerald-300' : 'text-amber-300'}>
        {failure ?? feedStatus}
      </span>
    </header>
    <div className="relative min-h-0 flex-1">
      <video muted playsInline aria-label={label + '视频'} ref={video} className={`h-full w-full object-contain ${hasRendered ? '' : 'opacity-0'}`} />
      {live && corridor && <VehicleCorridorOverlay corridor={corridor} video={video.current} />}
      {!live && !demoPaused && hasRendered && (
        <span className="frame-warning pointer-events-none absolute right-2 top-2 rounded border border-amber-500/70 bg-amber-950/85 px-2 py-1 text-xs text-amber-200">
          {unavailable || (requireFrameCallback ? '画面卡顿 · 暂停发令' : '画面卡顿（监看）')}
        </span>
      )}
      {!live && !hasRendered && (
        <p className={`feed-placeholder absolute inset-0 ${failure ? 'text-amber-200' : ''}`}>
          <VideoOff size={28} aria-hidden="true" />
          {unavailable || (track ? '等待首帧出画…' : '未接入该相机')}
        </p>
      )}
      {latency && <FeedLatency {...latency} rear={name === 'rear-center'} />}
    </div>
  </section>
}

export default function ThreeCameraView({
  vehicleId, readings, playbackEpoch, demo, tracks = {}, corridors = {}, frames = {}, failedCameras = {}, requireFrameCallback = false,
  onFrame, onProgress, onStats, onSample, onPresented, latency,
}: {
  vehicleId: string
  readings: CameraInstruments
  latency?: LatencySources
  playbackEpoch?: number
  demo?: { startFullscreen: boolean; paused: boolean; toggle: () => void; requestedGear: 'D' | 'R' }
  tracks?: Partial<Record<DrivingCamera, CameraFeedTrack>>
  corridors?: Partial<Record<FrontCamera, ReceivedCorridor>>
  frames?: Partial<Record<DrivingCamera, CameraFeedTrack>>
  failedCameras?: Partial<Record<DrivingCamera, string>>
  requireFrameCallback?: boolean
  onFrame?: (name: DrivingCamera, live: boolean, track?: CameraFeedTrack) => void
  onProgress?: (name: DrivingCamera, track: CameraFeedTrack, visible: boolean) => void
  onPresented?: (name: DrivingCamera, track: CameraFeedTrack, count?: number, metadata?: VideoFrameCallbackMetadata, visible?: boolean) => void
  onSample?: (name: DrivingCamera, track: CameraFeedTrack, video: HTMLVideoElement, rtpTimestamp?: number) => void
  onStats?: (name: DrivingCamera, stats: CameraFrameStats) => void
}) {
  const [focused, setFocused] = useState(false)
  const [fullscreen, setFullscreen] = useState(demo?.startFullscreen ?? false)
  const [tiled, setTiled] = useState(false)
  const wall = useRef<HTMLElement>(null)
  const fullscreenButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (demo?.startFullscreen) fullscreenButton.current?.focus({ preventScroll: true })
  }, [demo?.startFullscreen])
  const close = () => {
    setFullscreen(false)
    fullscreenButton.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!fullscreen) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', escape)
    const element = wall.current
    const dock = element?.closest('.driving')?.querySelector('.control-dock')
    const observer = new ResizeObserver(() => {
      if (dock) element?.style.setProperty('--dock-height', dock.getBoundingClientRect().height + 'px')
    })
    if (dock) observer.observe(dock)
    return () => {
      observer.disconnect()
      element?.style.removeProperty('--dock-height')
      window.removeEventListener('keydown', escape)
    }
  }, [fullscreen, requireFrameCallback])
  const singleFront = isSingleFront(tracks)
  const reversing = readings.row.id === vehicleId && readings.rearView && !demo
  const rear = Boolean(reversing && !singleFront)
  const primary = rear ? rearCamera.name : 'center'
  const slots = visibleCameras('front', tracks)
  const Title = fullscreen ? 'h1' : 'span'
  const instruments = fullscreen && !tiled
  const freshness = fullscreen && readings.row.id === vehicleId ? readings : undefined
  const row = freshness?.row
  const layout = instruments ? 'immersive' : singleFront ? 'single' : !fullscreen && focused ? 'focused' : 'triple'
  return <section ref={wall} className={fullscreen ? 'camera-wall fixed' : 'camera-wall'} aria-label={rear ? '倒车视频' : '前视视频'}>
    <header className="camera-toolbar">
      <Title className="camera-title">{readings.row.id === vehicleId && readings.row.name ? readings.row.name : vehicleId}<span> · {rear ? '后视主画面' : singleFront ? '单路前视画面' : '三路前视画面'}{Object.keys(corridors).length > 0 && ' · 轨迹为转向预测，非规划路径'}</span></Title>
      {reversing && <span role="status" className="text-amber-200">
        {readings.row.gear === 'R' ? '倒挡' : '挡位未知'}
        {singleFront || !tracks['rear-center'] ? ' · 后视不可用' : ''}
      </span>}
      {freshness && row && <div className="camera-status">
        {readings.map && <span className="text-amber-200">模拟数据 · 只读</span>}
        {!freshness.online ? <span className="text-amber-200">遥测离线</span>
          : !freshness.chassisFresh ? <span className="text-amber-200">底盘状态未知</span> : <>
          <span data-severity={row.mode === 'emergency' ? 'ERROR' : undefined}>{row.modeLabel}</span>
          {row.health === 'fault' && <span data-severity="ERROR">车辆故障</span>}
          <span><span className="sr-only">电量</span><Battery value={row.battery} /></span>
        </>}
      </div>}
      <div className="camera-actions">
        {demo && <button type="button" className="action" onClick={demo.toggle}>
          {demo.paused ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}
          {demo.paused ? '继续演示' : '暂停演示'}
        </button>}
        {fullscreen ? <button type="button" className="action" onClick={() => setTiled(value => !value)}>
          {tiled ? <Gauge size={16} aria-hidden="true" /> : <PanelsTopLeft size={16} aria-hidden="true" />}
          {tiled ? '主视角' : singleFront ? '隐藏仪表' : '平铺三路'}
        </button> : !singleFront && <button type="button" disabled={!tracks[primary]} onClick={() => setFocused(value => !value)} aria-pressed={focused} className="action">
          <Expand size={15} aria-hidden="true" />{focused ? '恢复三路布局' : '放大中间'}
        </button>}
        <button type="button" ref={fullscreenButton} onClick={() => {
          if (fullscreen) close()
          else { setTiled(false); setFullscreen(true) }
        }} className="action">
          {fullscreen ? <Minimize size={16} aria-hidden="true" /> : <Maximize size={16} aria-hidden="true" />}
          {fullscreen ? '退出全屏' : '全屏查看'}
        </button>
      </div>
    </header>
    <div className="video-grid" data-layout={layout}>
      {slots.map(camera => <div key={camera.name} data-slot={camera.name}>
        {/* Both center videos stay attached so a gear change preserves their frame history. */}
        {(camera.name === 'center' && (rear || tracks['rear-center']) ? [camera, rearCamera] : [camera]).map(feed => {
          const { name } = feed
          const inactive = camera.name === 'center' && name !== primary
          return <CameraSlot key={`${playbackEpoch}-${name}`} {...feed} inactive={inactive}
            track={tracks[name]} live={Boolean(tracks[name]) && frames[name] === tracks[name]}
            corridor={inactive || name === 'rear-center' ? undefined : corridors[name]}
            latency={name === primary ? latency : undefined}
            failure={failedCameras[name]} requireFrameCallback={requireFrameCallback} demoPaused={demo?.paused}
            onFrame={onFrame} onProgress={onProgress} onStats={onStats} onSample={onSample} onPresented={onPresented} />
        })}
      </div>)}
      {instruments && freshness && <CameraHud {...freshness} demoRequest={demo?.requestedGear} />}
    </div>
  </section>
}
