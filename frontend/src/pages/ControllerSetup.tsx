import React, { useEffect, useState } from 'react'
import type { Pad } from '@livekit-infra/teleop-shared/gamepad-input'
import { useGamepadLayouts } from '../hooks/use-gamepad-layouts'
import {
  gamepadLayout, restoreDefaultLayout, saveVerifiedButtons, setupButtons, verifiedMapping,
  type GamepadLayouts,
} from '../lib/control-input-adapter'
import { controllerIdentity, inspectPad, sampleVerification, startVerification } from '../lib/controller-verification'

function readPads() {
  // Some browsers mutate the same Gamepad instance on each poll.
  return Array.from(navigator.getGamepads()).filter((pad): pad is Gamepad => Boolean(pad?.connected))
    .map(({ index, id, mapping, connected, axes, buttons }) => ({
      index, id, mapping, connected, axes: [...axes], buttons: buttons.map(({ pressed, touched, value }) => ({ pressed, touched, value })),
    }))
}

export function ControllerSetup({ onBack }: { onBack: () => void }) {
  const { layouts, failed } = useGamepadLayouts()
  const [pads, setPads] = useState<Pad[]>([])
  const [selected, setSelected] = useState('')
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    const poll = () => {
      try {
        const devices = readPads()
        setPads(devices)
        setUnavailable(false)
        setSelected(current => current || (devices.length ? controllerIdentity(devices[0]) : ''))
      } catch {
        setUnavailable(true)
        setPads([])
      }
    }
    const disconnect = () => setPads([])
    window.addEventListener('gamepaddisconnected', disconnect)
    poll()
    const timer = window.setInterval(poll, 40)
    return () => {
      clearInterval(timer)
      window.removeEventListener('gamepaddisconnected', disconnect)
    }
  }, [])
  const pad = pads.find(device => controllerIdentity(device) === selected)
  return <section className="mx-auto max-w-4xl space-y-5 p-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-xl font-semibold">手柄设置与验证</h1>
      <button type="button" className="action" onClick={onBack}>返回远程驾驶列表</button>
    </header>
    <p>可选检测，仅在本机读取输入，不发送车辆指令。退出时不会保存未提交的更改。</p>
    {failed && <p role="alert">无法加载 gamepad-layouts.json，请刷新重试。</p>}
    {unavailable ? <p role="alert">浏览器无法读取手柄，请检查 HTTPS 和手柄权限。</p> :
      <label className="flex flex-wrap items-center gap-3">检测手柄
        <select className="max-w-full rounded border border-slate-600 bg-slate-950 p-2"
          value={pad ? selected : ''} onChange={event => setSelected(event.target.value)}>
          {!pad && <option value="" disabled>请选择手柄</option>}
          {pads.map(device => <option key={device.index} value={controllerIdentity(device)}>#{device.index} · {device.id}</option>)}
        </select>
      </label>}
    {!unavailable && !pad && <p role="status">请连接手柄，按任意键后松开，再选择设备。断开后需重新检测。</p>}
    {pad && layouts && <VerificationPanel key={selected} pad={pad} layouts={layouts} />}
  </section>
}

function VerificationPanel({ pad, layouts }: { pad: Pad; layouts: GamepadLayouts }) {
  const base = layouts[0].mapping
  const [current, setCurrent] = useState(() => gamepadLayout(pad, layouts))
  const [check, setCheck] = useState(startVerification)
  const [finished, setFinished] = useState(false)
  const [notice, setNotice] = useState('')
  const identity = controllerIdentity(pad)
  const { pressed, axes, centered } = inspectPad(pad, base)
  useEffect(() => {
    if (finished) return
    const now = performance.now()
    if (document.hidden || !document.hasFocus()) {
      setCheck(startVerification())
      return
    }
    setCheck(previous => sampleVerification(previous, pad, base, now))
  }, [pad, base, finished])
  const step = setupButtons[check.buttons.length]
  const valid = verifiedMapping(pad, base, check.buttons)
  const elapsed = check.since ? check.last - check.since : 0
  const ready = valid && elapsed >= 3000 && centered && !pressed.length
  function commit(reset: boolean) {
    try {
      const live = readPads().find(device => controllerIdentity(device) === identity)
      if (!live || !document.hasFocus()) return setNotice('请检查手柄连接与页面焦点')
      const sample = inspectPad(live, base)
      if (!reset && (!ready || !sample.centered || sample.pressed.length || performance.now() - check.last >= 250)) {
        return setNotice('请重新回中并松开按钮')
      }
      const saved = reset ? restoreDefaultLayout(live) : saveVerifiedButtons(live, base, check.buttons)
      if (!saved) return setNotice('保存失败，请检查浏览器本地存储权限与映射')
      setCurrent(gamepadLayout(live, layouts))
      setFinished(true)
      setNotice(reset ? '已恢复默认配置' : '已保存到本浏览器。进入工作台后请确认映射。')
    } catch { setNotice('无法读取手柄，请重新连接') }
  }
  return <div className="space-y-4">
    <div className="pane space-y-3 p-4">
      <h2 className="font-semibold">实时输入 · {centered ? '摇杆已回中' : '摇杆未回中或轴不可用'}</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        {axes.map((value, i) => <div key={i}>
          <p>{i ? '前后' : '转向'}轴 {i ? base.axisY : base.axisX} · <span className="font-mono">{value?.toFixed(3) ?? '—'}</span></p>
          <div className="relative mt-2 h-2 rounded bg-slate-700" aria-hidden="true">
            <div className="absolute h-full bg-emerald-700" style={{ left: '42.5%', width: '15%' }} />
            {Number.isFinite(value) && <div className="absolute -top-1 h-4 w-1 bg-white" style={{ left: (value + 1) * 50 + '%' }} />}
          </div>
        </div>)}
      </div>
      <p>回中范围 ±0.15 · 按下按钮：{pressed.join(' + ') || '无'}</p>
    </div>
    <div className="pane space-y-4 p-4">
      {finished ? <h2 className="font-semibold">当前配置 · {current.label}</h2> : <>
        <h2 className="font-semibold">按键验证 · {check.buttons.length} / {setupButtons.length}</h2>
        <p role="status" className="text-lg text-sky-200">{!centered ? '请将摇杆回中' : pressed.length ? check.message || '请松开按钮' :
          step ? '请单按并松开 ' + step[1] + ' · ' + step[2] : '请松开所有按钮，保持摇杆回中 3 秒'}</p>
      </>}
      <ol className="grid gap-2 sm:grid-cols-5">
        {setupButtons.map(([key, name, action], i) => <li key={key} aria-current={!finished && i === check.buttons.length ? 'step' : undefined}
          className={'rounded-lg border p-3 ' + (!finished && i === check.buttons.length ? 'border-sky-400 bg-sky-950' : 'border-slate-700')}>
          {!finished && <strong className="text-xl">{name}</strong>}
          <p>{action}</p>
          <p className="mt-2 text-sm text-slate-300">当前 {current.mapping[key]}</p>
          {!finished && <p className="text-emerald-300">{check.buttons[i] === undefined ? '待检测' : '✓ 按钮 ' + check.buttons[i]}</p>}
        </li>)}
      </ol>
      {!finished && !step && <p>连续回中 {Math.min(3, elapsed / 1000).toFixed(1)} / 3 秒 · 最大偏移 {check.peak.toFixed(3)}</p>}
      {!finished && !step && !valid && <p role="alert">当前手柄不支持此配置，请检查轴和方向键数量。</p>}
      {!finished && <p>保存后 A 用于紧急制动。请核对按钮编号，轴和方向键沿用默认设置。相同型号的手柄可能共享配置。</p>}
      <div className="flex flex-wrap gap-3">
        {!finished && <button type="button" className="action" disabled={!ready} onClick={() => commit(false)}>保存配置</button>}
        <button type="button" className="action" onClick={() => { setCheck(startVerification()); setFinished(false); setNotice('') }}>重新检测</button>
        <button type="button" className="action" onClick={() => commit(true)}>恢复默认配置</button>
      </div>
      {notice && <p role="status">{notice}</p>}
    </div>
  </div>
}
