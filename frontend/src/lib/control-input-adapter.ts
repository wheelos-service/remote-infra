import { z } from 'zod'
import type { ControlCommand as InputCommand } from '@livekit-infra/teleop-shared/input-command'
import { controlCommandSchema, type ControlCommand } from './control-protocol'

export { ControlInput, bindKeyboardInput } from '@livekit-infra/teleop-shared/control-input'
export { GamepadInput, bindGamepadInput } from '@livekit-infra/teleop-shared/gamepad-input'
export type { GamepadView, GamepadMapping } from '@livekit-infra/teleop-shared/gamepad-input'
import { validateMapping, type Pad, type GamepadMapping } from '@livekit-infra/teleop-shared/gamepad-input'

const index = z.number().int().nonnegative()
const optionalIndex = index.or(z.literal(-1))
const mappingSchema = z.object({
  axisX: optionalIndex, axisY: optionalIndex, invertX: z.boolean(), invertY: z.boolean(),
  emergencyButton: index, resetButton: index, takeoverButton: index,
  gearCycleButton: optionalIndex, requestControlButton: optionalIndex,
  upButton: optionalIndex, downButton: optionalIndex, leftButton: optionalIndex, rightButton: optionalIndex,
}).strict()
const layoutSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]+$/), label: z.string().trim().min(1), mapping: mappingSchema,
}).strict()
const configSchema = z.object({
  default: layoutSchema,
  profiles: z.array(layoutSchema.extend({ mapping: mappingSchema.partial() })),
}).strict()

export function parseGamepadLayouts(raw: unknown) {
  const config = configSchema.parse(raw)
  const ids = new Set<string>()
  return [config.default, ...config.profiles].map(({ id, label, mapping }) => {
    if (ids.has(id)) throw new Error('重复的手柄布局 ID')
    ids.add(id)
    const merged = { ...config.default.mapping, ...mapping }
    const buttons = Object.entries(merged).filter(([key, value]) => key.endsWith('Button') && value !== -1)
    if (new Set(buttons.map(([, value]) => value)).size !== buttons.length ||
        (merged.axisX >= 0 && merged.axisX === merged.axisY)) throw new Error('映射编号不能重复')
    // V2 does not support the legacy park or autonomous mode actions.
    const value: GamepadMapping = { ...merged, parkButton: -1, autoEnterButton: -1, autoExitButton: -1 }
    return { id, label, mapping: value }
  })
}
export type GamepadLayouts = ReturnType<typeof parseGamepadLayouts>

type PadIdentity = Pick<Gamepad, 'id' | 'mapping' | 'buttons' | 'axes'>
function layoutKey(pad: PadIdentity) {
  return 'teleop.faceButtons.' + JSON.stringify([pad.id, pad.mapping, pad.axes.length, pad.buttons.length])
}

export const setupButtons = [
  ['requestControlButton', 'RT', '申请 / 释放控制权'],
  ['takeoverButton', 'RB', '制动接管'],
  ['emergencyButton', 'A', '紧急制动'],
  ['resetButton', 'X', '解除紧急状态'],
  ['gearCycleButton', 'LT', '循环换挡'],
] as const

const bindingSchema = z.array(index).length(setupButtons.length)
export function verifiedMapping(pad: Pad, base: GamepadMapping, buttons: number[]) {
  const mapping = { ...base }
  if (!bindingSchema.safeParse(buttons).success) return
  setupButtons.forEach(([key], i) => { mapping[key] = buttons[i] })
  if (!validateMapping(mapping, pad)) return mapping
}

export function saveVerifiedButtons(pad: Pad, base: GamepadMapping, buttons: number[]) {
  if (!verifiedMapping(pad, base, buttons)) return false
  return rememberGamepadLayout(pad, 'v1:' + JSON.stringify(buttons))
}

export function restoreDefaultLayout(pad: Pad) {
  try {
    localStorage.removeItem(layoutKey(pad))
    return true
  } catch { return false }
}

export function gamepadLayout(pad: Pad, layouts: GamepadLayouts) {
  try {
    const saved = localStorage.getItem(layoutKey(pad))
    if (saved) {
      if (saved.startsWith('v1:')) {
        try {
          const mapping = verifiedMapping(pad, layouts[0].mapping, JSON.parse(saved.slice(3)))
          if (mapping) return { id: 'verified', label: '已保存', mapping }
        } catch { /* Treat malformed data like a removed profile. */ }
      }
      // A removed profile must not silently auto-confirm the default by reference.
      return layouts.find(layout => layout.id === saved) ?? { ...layouts[0], mapping: { ...layouts[0].mapping } }
    }
  } catch { /* Storage may be disabled. */ }
  return layouts[0]
}

export function rememberGamepadLayout(pad: PadIdentity, id: string) {
  try {
    localStorage.setItem(layoutKey(pad), id)
    return true
  } catch { return false }
}

const normalized = z.number().finite().min(-1).max(1)
const inputSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('low_level'), steering: normalized,
    throttle: normalized.min(0), brake: normalized.min(0),
    direction: z.union([z.literal(-1), z.literal(0), z.literal(1)]),
  }).strict(),
  z.object({
    mode: z.literal('high_level'),
    action: z.enum(['forward', 'reverse', 'left', 'right', 'stop', 'emergency_stop', 'gear_drive', 'gear_neutral', 'gear_reverse']),
  }).strict(),
]).refine((value) => value.mode !== 'low_level' || !(value.throttle && value.brake), 'Conflicting pedals')

// Reuse input intent, never the legacy v1 sender/session or actuator adapter.
export function toV2ControlCommand(input: InputCommand): ControlCommand {
  const command = inputSchema.parse(input)
  if (command.mode === 'low_level') return controlCommandSchema.parse({
    steering: Math.round(command.steering * 100), throttle: Math.round(command.throttle * 100),
    brake: Math.round(command.brake * 100), direction: command.direction,
    ...(Math.round(command.brake * 100) > 0 ? { service_brake: true } : {}),
  })
  const action = command.action
  if (action === 'gear_drive' || action === 'gear_neutral' || action === 'gear_reverse') {
    return { steering: 0, throttle: 0, brake: 20, direction: 0,
      gear_request: ({ gear_drive: 'D', gear_neutral: 'N', gear_reverse: 'R' } as const)[action] }
  }
  return controlCommandSchema.parse({
    steering: action === 'left' ? -100 : action === 'right' ? 100 : 0,
    throttle: action === 'forward' || action === 'reverse' ? 100 : 0,
    brake: action === 'emergency_stop' ? 100 : 0,
    direction: action === 'forward' ? 1 : action === 'reverse' ? -1 : 0,
  })
}
