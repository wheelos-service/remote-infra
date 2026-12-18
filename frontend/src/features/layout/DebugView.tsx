import { createContext, useContext, useEffect, useRef, useState, type PropsWithChildren, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { SquareTerminal, X } from 'lucide-react'
import type { ReceivedVehicle } from '../../lib/vehicle-telemetry'

const DebugTarget = createContext<HTMLDivElement | null | undefined>(undefined)

// Render diagnostics next to the active workspace without remounting its video or controls.
export function DebugSection({ title, children }: PropsWithChildren<{ title: string }>) {
  const target = useContext(DebugTarget)
  if (target === undefined) return <details><summary>调试视图 · {title}</summary>{children}</details>
  return target && createPortal(<section className="debug-section">
    <h3>{title}</h3>{children}
  </section>, target)
}

export function DebugView({ children, header, navigation }: PropsWithChildren<{ header: ReactNode; navigation?: ReactNode }>) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }
  useEffect(() => {
    if (!open) return
    if (panel.current && getComputedStyle(panel.current).position === 'static') {
      panel.current.scrollIntoView({ block: 'nearest' })
    }
    // Allow fullscreen cameras and menus elsewhere to handle their own Escape.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (event.target === trigger.current || event.target instanceof Element && event.target.closest('#debug-view')) close()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [open])
  return <DebugTarget.Provider value={target}>
    <header className="masthead">
      {header}
      <button type="button" aria-controls="debug-view" aria-expanded={open} aria-label="调试视图" title="调试视图"
        ref={trigger} className="icon-button" onClick={() => setOpen(!open)}>
        <SquareTerminal size={19} aria-hidden="true" />
      </button>
    </header>
    {navigation}
    <div className="workspace">
      <aside ref={panel} id="debug-view" aria-label="调试视图" hidden={!open}>
        <header className="pane-header">
          <h2><SquareTerminal size={17} aria-hidden="true" />调试视图</h2>
          <button type="button" className="icon-button" aria-label="关闭调试视图" onClick={close}><X size={18} aria-hidden="true" /></button>
        </header>
        {open && <div ref={setTarget} className="debug-sections" />}
      </aside>
      <main id="workspace" tabIndex={-1}>{children}</main>
    </div>
  </DebugTarget.Provider>
}

export function TelemetryDebug({ entries }: { entries: ReceivedVehicle[] }) {
  if (useContext(DebugTarget) === null) return null
  return <DebugSection title="遥测数据流">
    <dl>{entries.map(({ vehicle_id, state }) => <div key={vehicle_id}>
      <dt>{vehicle_id} · seq {state?.sequence ?? '—'}</dt>
      <dd>{state?.stream_id ?? '未收到遥测'}</dd>
    </div>)}</dl>
    {!entries.length && <p>无可用遥测</p>}
  </DebugSection>
}
