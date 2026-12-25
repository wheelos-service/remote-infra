import { analogAxis, type Pad } from '@livekit-infra/teleop-shared/gamepad-input'
import { setupButtons, type GamepadMapping } from './control-input-adapter'

export function controllerIdentity(pad: Pad) {
  return JSON.stringify([pad.index, pad.id, pad.mapping, pad.axes.length, pad.buttons.length])
}

export function inspectPad(pad: Pad, mapping: GamepadMapping) {
  const pressed = pad.buttons.flatMap((button, index) => button.pressed ? [index] : [])
  const axes = [mapping.axisX, mapping.axisY].map(i => i < 0 ? 0 : pad.axes[i])
  const centered = axes.every(value => Number.isFinite(value) && analogAxis(value) === 0)
  return { pressed, axes, centered }
}

export function startVerification() {
  return { buttons: [] as number[], armed: false, message: '', since: 0, last: 0, peak: 0 }
}

export type Verification = ReturnType<typeof startVerification>

export function sampleVerification(previous: Verification, pad: Pad, mapping: GamepadMapping, now: number): Verification {
  const { pressed, centered, axes } = inspectPad(pad, mapping)
  const { buttons } = previous
  const next = { ...previous, armed: false, since: 0, last: now }
  const continuous = now - previous.last < 250
  if (!centered) return { ...next, message: '请将摇杆回中，检查轴值' }
  if (!pressed.length) {
    const since = continuous && previous.since ? previous.since : now
    const peak = Math.max(since === now ? 0 : previous.peak, ...axes.map(Math.abs))
    return { ...next, armed: true, since, peak, message: previous.message }
  }
  if (buttons.length === setupButtons.length) return { ...next, message: '请松开所有按钮' }
  if (pressed.length !== 1) return { ...next, message: '一次只能按一个按钮，请松开后重试' }
  if (!previous.armed || !continuous) return next
  const index = pressed[0]
  if (buttons.includes(index)) return { ...next, message: '该按钮已经使用，请松开后重试' }
  if ([mapping.upButton, mapping.downButton, mapping.leftButton, mapping.rightButton].includes(index)) {
    return { ...next, message: '该按钮已用于方向键，请松开后重试' }
  }
  return { ...next, buttons: [...buttons, index], message: '' }
}
