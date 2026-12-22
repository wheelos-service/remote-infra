import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Layers, Map, Maximize, Minus, Plus } from 'lucide-react'
import type { FleetMap } from '../lib/fleet-map'
import { fitMap, markerColor, markerLabels, markerSize, screenPoint, type MapViewport, type OverviewVehicle } from '../lib/fleet-overview'

interface Props {
  map: FleetMap
  rows: OverviewVehicle[]
  selected: string
  focusPosition?: { x: number; y: number }
  onSelect: (id: string) => void
}

export default function DevFleetMap({ map, rows, selected, focusPosition, onSelect }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; view: MapViewport } | undefined>(undefined)
  const [size, setSize] = useState({ width: 900, height: 600 })
  const [camera, setCamera] = useState<MapViewport>()
  const lastFocus = useRef<Props['focusPosition']>(undefined)
  const [centers, setCenters] = useState(true)
  const [labels, setLabels] = useState(true)
  const [grid, setGrid] = useState(true)
  const [trail, setTrail] = useState<{ id: string; stream: string | null; sequence: number | null; points: { x: number; y: number }[] }>()
  const fitted = useMemo(() => fitMap(map.bounds, size.width, size.height), [map, size])
  const view = camera ? { ...camera, height: camera.width * size.height / size.width } : fitted
  useEffect(() => {
    if (!focusPosition || lastFocus.current === focusPosition) return
    lastFocus.current = focusPosition
    setCamera((previous) => {
      const width = Math.min(previous?.width ?? fitted.width, fitted.width / 3)
      return { ...focusPosition, width, height: width * fitted.height / fitted.width }
    })
  }, [focusPosition, fitted])
  useEffect(() => {
    const node = container.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
        setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const row = rows.find((value) => value.id === selected)
    setTrail((previous) => {
      const old = previous?.id === selected && previous.stream === row?.stream ? previous : undefined
      if (!row?.position || !row.online || !row.localizationFresh) return old
      if (old?.sequence === row.sequence) return old
      const point = { x: row.position.x, y: row.position.y }
      const last = old?.points.at(-1)
      const continuous = last && Math.hypot(last.x - point.x, last.y - point.y) < 30
      return { id: selected, stream: row.stream, sequence: row.sequence, points: [...(continuous ? old?.points ?? [] : []), point].slice(-60) }
    })
  }, [rows, selected])
  const projection = (position: { x: number; y: number }) => screenPoint(position, view, size.width, size.height)
  const curve = (points: [number, number][]) => points.map(([x, y]) => {
    const point = projection({ x, y })
    return `${point.x},${point.y}`
  }).join(' ')
  const projected = markerLabels(rows, view, size.width, size.height, selected)
    .filter(({ position }) => position.x >= -20 && position.x <= size.width + 20 && position.y >= -20 && position.y <= size.height + 20)
  // Use a 1/2/5 scale so the metre grid stays legible across viewports and zoom levels.
  const minStep = view.width * 45 / size.width
  const unit = 10 ** Math.floor(Math.log10(minStep))
  const scaleMeters = unit * (minStep <= unit ? 1 : minStep <= 2 * unit ? 2 : minStep <= 5 * unit ? 5 : 10)
  const scalePixels = scaleMeters * size.width / view.width
  const zoom = (factor: number) => {
    const width = Math.min(fitted.width * 2, Math.max(fitted.width / 25, view.width * factor))
    setCamera({ ...view, width, height: width * size.height / size.width })
  }
  return <section className="pane map-panel">
    <header className="pane-header">
      <h2><Map size={18} aria-hidden="true" />车辆分布</h2>
      <span className="map-version" title={map.version}>{map.version}</span>
      <span className="ml-auto whitespace-nowrap text-xs text-slate-400">有定位 {rows.filter(row => row.position).length} / {rows.length}</span>
    </header>
    <div className="map-body">
      <div ref={container} className="map-canvas"
        onPointerDown={(event) => {
          if (event.button !== 0 || (event.target instanceof Element && event.target.closest('[data-vehicle]'))) return
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { x: event.clientX, y: event.clientY, view }
        }}
        onPointerMove={(event) => {
          const start = drag.current
          if (!start) return
          setCamera({ ...start.view, x: start.view.x - (event.clientX - start.x) * start.view.width / size.width,
            y: start.view.y + (event.clientY - start.y) * start.view.height / size.height })
        }}
        onPointerUp={() => { drag.current = undefined }} onPointerCancel={() => { drag.current = undefined }}
        onLostPointerCapture={() => { drag.current = undefined }}>
        <svg aria-label="车辆位置地图" role="group" viewBox={`0 0 ${size.width} ${size.height}`} className="absolute inset-0 h-full w-full">
          <defs>
            <pattern id="fleet-grid" width={scalePixels} height={scalePixels} patternUnits="userSpaceOnUse"
              x={projection({ x: 0, y: 0 }).x % scalePixels} y={projection({ x: 0, y: 0 }).y % scalePixels}>
              <path d={`M ${scalePixels} 0 L 0 0 0 ${scalePixels}`} fill="none" stroke="var(--divider)" strokeWidth="1" />
              <path d="M 4 0 H 0 V 4" fill="none" stroke="var(--edge)" strokeOpacity="0.55" strokeWidth="1.5" />
            </pattern>
          </defs>
          {grid && <rect data-testid="map-grid" width="100%" height="100%" fill="url(#fleet-grid)" />}
          <g fill="none" pointerEvents="none">
            {map.lanes.map(lane => <polyline key={lane.id} points={curve(lane.center)} stroke="var(--road)" strokeWidth="8" strokeLinejoin="round" />)}
            {map.lanes.map((lane) => <g key={lane.id}>
              {lane.left.length > 1 && lane.right.length > 1 && <polygon
                points={curve([...lane.left, ...[...lane.right].reverse()])} fill="var(--road)" />}
              {[lane.left, lane.right].map((points, index) => <polyline key={index} points={curve(points)} stroke="var(--edge)" strokeOpacity="0.7" strokeWidth="1.2" />)}
              {centers && <polyline points={curve(lane.center)} stroke="var(--centerline)" strokeWidth="1" strokeDasharray="5 6" />}
            </g>)}
            {trail?.id === selected && trail.points.length > 1 && <polyline data-testid="selected-trail"
              points={trail.points.map((point) => { const p = projection(point); return `${p.x},${p.y}` }).join(' ')}
              stroke="var(--interactive)" strokeWidth="2" strokeOpacity="0.75" />}
          </g>
          {labels && projected.map(({ row, position, label }) => label && <line key={row.id}
            x1={position.x} y1={position.y} x2={Math.max(label.x, Math.min(position.x, label.x + markerSize.width))}
            y2={label.y + markerSize.height / 2}
            stroke={row.id === selected ? 'var(--interactive)' : markerColor(row)} strokeOpacity="0.75" />)}
          {projected.reverse().map(({ row, position, label }) => {
            const color = markerColor(row)
            const old = !row.online || !row.localizationFresh
            const chosen = row.id === selected
            return <g key={row.id} data-vehicle={row.id} role="button" tabIndex={0} aria-label={`选择 ${row.name}`} aria-pressed={chosen}
              className="vehicle-marker"
              onClick={() => onSelect(row.id)} onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(row.id) }
              }}>
              <title>{row.name} · {row.modeLabel} · {row.healthLabel} · {row.locationReason}</title>
              <g transform={`translate(${position.x} ${position.y})`}>
                <circle r="16" fill="transparent" />
                {chosen && <circle r="18" fill="var(--selection)" stroke="var(--interactive)" strokeWidth="2" />}
                <circle className="marker-outline" r={chosen ? 13 : 10} fill="var(--canvas)"
                  stroke={color} strokeWidth="1.5" strokeDasharray={old ? '3 3' : undefined} />
                {row.position?.heading === undefined ? <circle r="4" fill={color} /> :
                  <path d="M 7 0 L -6 -5 L -3 0 L -6 5 Z" fill={color}
                    transform={`rotate(${-row.position.heading * 180 / Math.PI}) scale(${chosen ? 1.35 : 1})`} />}
              </g>
              {labels && label && <g transform={`translate(${label.x} ${label.y})`}>
                <rect width={markerSize.width} height={markerSize.height} rx="4" fill={chosen ? 'var(--selection)' : 'var(--panel)'}
                  stroke={chosen ? 'var(--interactive)' : 'var(--line)'} />
                <circle cx="11" cy="13" r="3.5" fill={color} />
                <text x="21" y="17.5" fill={chosen ? 'var(--interactive)' : 'var(--ink)'} fontSize="12" fontWeight="600" className="font-mono">
                  {Array.from(row.name).length > 7 ? Array.from(row.name).slice(0, 6).join('') + '…' : row.name}
                </text>
                <text textAnchor="end" x={markerSize.width - 8} y="17.5" fill={old ? color : 'var(--secondary-text)'} fontSize="12">{old ? '旧位置' : row.gear}</text>
              </g>}
            </g>
          })}
        </svg>
      </div>
      <div className="map-toolbar">
        <details className="map-layers absolute left-3 top-3 rounded border border-slate-700 bg-slate-900 text-xs text-slate-300">
          <summary aria-label="地图设置" title="地图设置" className="flex cursor-pointer list-none items-center gap-2 p-2.5 [&::-webkit-details-marker]:hidden">
            <Layers className="h-4 w-4" aria-hidden="true" /><span>图层</span>
          </summary>
          <div className="flex min-w-[140px] flex-col gap-3 border-t border-slate-800 p-3">
            <label className="flex items-center gap-2"><input type="checkbox" checked={centers} onChange={(event) => setCenters(event.target.checked)} />中心线</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={labels} onChange={(event) => setLabels(event.target.checked)} />车辆标签</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={grid} onChange={(event) => setGrid(event.target.checked)} />网格</label>
          </div>
        </details>
        <div className="map-scale pointer-events-none absolute bottom-3 left-3 rounded bg-slate-950/80 p-1.5 text-xs text-slate-300">
          <div style={{ width: scalePixels }} className="mb-1 h-1 border-x border-b border-slate-300" />{scaleMeters} m
        </div>
        <div role="group" aria-label="地图操作" className="map-tools absolute bottom-3 right-3 flex flex-col overflow-hidden rounded border border-slate-700 bg-slate-900 text-slate-200">
          <button type="button" aria-label="放大地图" title="放大地图" onClick={() => zoom(1 / 1.5)} className="p-2.5 hover:bg-slate-800"><Plus className="h-4 w-4" aria-hidden="true" /></button>
          <button type="button" aria-label="缩小地图" title="缩小地图" onClick={() => zoom(1.5)} className="border-t border-slate-700 p-2.5 hover:bg-slate-800"><Minus className="h-4 w-4" aria-hidden="true" /></button>
          <button type="button" aria-label="适配全图" title="适配全图" onClick={() => setCamera(undefined)} className="border-t border-slate-700 p-2.5 hover:bg-slate-800"><Maximize className="h-4 w-4" aria-hidden="true" /></button>
        </div>
      </div>
    </div>
    <footer className="legend">
      <span><i style={{ background: 'var(--normal)' }} />已采集项正常</span>
      <span><i style={{ background: 'var(--fault)' }} />故障</span>
      <span><i style={{ background: 'var(--warning)' }} />质量异常 / 未知</span>
      <span><i />离线旧位置</span>
    </footer>
  </section>
}
