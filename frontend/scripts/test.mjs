import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as esbuild from 'esbuild'
import { webcrypto } from 'node:crypto'
import { createRequire } from 'node:module'
import { convertMap, parseMapText } from './prepare-maps.mjs'
globalThis.crypto ??= webcrypto

globalThis.window = {
  location: { hostname: 'localhost', origin: 'https://localhost', search: '' },
  __LIVEKIT_INFRA_CONFIG__: undefined,
}

const { outputFiles } = await esbuild.build({
  entryPoints: [
    { in: 'src/lib/vehicles-api.ts', out: 'vehicles-api' },
    { in: 'src/lib/vehicle-telemetry.ts', out: 'vehicle-telemetry' },
    { in: 'src/lib/viewing-api.ts', out: 'viewing-api' },
    { in: 'src/lib/viewing-lifecycle.ts', out: 'viewing-lifecycle' },
    { in: 'src/lib/vehicle-operations-api.ts', out: 'vehicle-operations-api' },
    { in: 'src/lib/vehicle-data-api.ts', out: 'vehicle-data-api' },
    { in: 'src/lib/preview-vehicles.ts', out: 'preview-vehicles' },
    { in: 'src/lib/control-protocol.ts', out: 'control-protocol' },
    { in: 'src/lib/control-session-client.ts', out: 'control-session-client' },
    { in: 'src/lib/control-safety.ts', out: 'control-safety' },
    { in: 'src/lib/control-timing.ts', out: 'control-timing' },
    { in: 'src/lib/teleop-diagnostics.ts', out: 'teleop-diagnostics' },
    { in: 'src/lib/control-input-adapter.ts', out: 'control-input-adapter' },
    { in: 'src/lib/controller-verification.ts', out: 'controller-verification' },
    { in: 'src/lib/camera-view.ts', out: 'camera-view' },
    { in: 'src/lib/bench-camera.ts', out: 'bench-camera' },
    { in: 'src/lib/camera-feed.ts', out: 'camera-feed' },
    { in: 'src/lib/camera-state.ts', out: 'camera-state' },
    { in: 'src/lib/vehicle-corridor.ts', out: 'vehicle-corridor' },
    { in: 'src/lib/fleet-map.ts', out: 'fleet-map' },
    { in: 'src/lib/mock-fleet.ts', out: 'mock-fleet' },
    { in: 'src/lib/dashboard-trace.ts', out: 'dashboard-trace' },
    { in: 'src/lib/client-video-stats.ts', out: 'client-video-stats' },
    { in: 'src/lib/teleop-config.ts', out: 'teleop-config' },
    { in: 'src/lib/dashboard-data.ts', out: 'dashboard-data' },
    { in: 'src/lib/fleet-overview.ts', out: 'fleet-overview' },
    { in: 'src/lib/vehicle-alerts.ts', out: 'vehicle-alerts' },
    { in: 'src/lib/vehicle-monitor.ts', out: 'vehicle-monitor' },
    { in: 'src/lib/operations-navigation.ts', out: 'operations-navigation' },
  ],
  outdir: 'test-build',
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
})

async function loadBundle(name) {
  const file = outputFiles.find(({ path }) => path.endsWith(`${name}.js`))
  assert.ok(file, `missing ${name} test bundle`)
  return import(`data:text/javascript;base64,${Buffer.from(file.contents).toString('base64')}`)
}

const api = await loadBundle('vehicles-api')
const telemetry = await loadBundle('vehicle-telemetry')
const viewing = await loadBundle('viewing-api')
const { ViewingLifecycle } = await loadBundle('viewing-lifecycle')
const operations = await loadBundle('vehicle-operations-api')
const dataAPI = await loadBundle('vehicle-data-api')
const preview = await loadBundle('preview-vehicles')
const controlProtocol = await loadBundle('control-protocol')
const controlSession = await loadBundle('control-session-client')
const { ControlSessionClient, isControlReady } = controlSession
const controlSafety = await loadBundle('control-safety')
const { CONTROL_TIMING } = await loadBundle('control-timing')
const controlInput = await loadBundle('control-input-adapter')
const layoutConfig = JSON.parse(readFileSync(new URL('../public/gamepad-layouts.json', import.meta.url), 'utf8'))
const layouts = controlInput.parseGamepadLayouts(layoutConfig)
const v2GamepadMapping = layouts[0].mapping
const cameraView = await loadBundle('camera-view')
const cameraFeed = await loadBundle('camera-feed')
const { cameraInstruments, cameraSample, decodeCameraState, displayChassisDeadline } = await loadBundle('camera-state')
const { CorridorReceiver, CORRIDOR_TOPIC } = await loadBundle('vehicle-corridor')
const fleetMap = await loadBundle('fleet-map')
const mockFleet = await loadBundle('mock-fleet')
const dashboard = await loadBundle('dashboard-data')
const fleetOverview = await loadBundle('fleet-overview')
const vehicleAlerts = await loadBundle('vehicle-alerts')
const vehicleMonitor = await loadBundle('vehicle-monitor')
const navigation = await loadBundle('operations-navigation')

const authBundle = await esbuild.build({
  entryPoints: ['src/app/AuthProvider.tsx'],
  bundle: true, format: 'cjs', platform: 'node', write: false,
})
const authModule = { exports: {} }
new Function('require', 'module', 'exports', authBundle.outputFiles[0].text)(
  createRequire(import.meta.url), authModule, authModule.exports,
)
const { authCallbackRoute, restoreAuthenticatedRoute } = authModule.exports

function corridorBody(overrides = {}) {
  return {
    type: 'vehicle.corridor', schema_version: 1, vehicle_id: 'car-one',
    stream_id: 'stream-one', camera_track: 'camera-center', sequence: 1,
    ttl_ms: 200, valid: true, image_width: 640, image_height: 480,
    calibration_id: 'test-calibration', frame_time_us: 1000000,
    steering_time_us: 1000000, attitude_time_us: 1000000, max_distance_mm: 8000,
    vertices: [[0, 0, 0], [4096, 0, 1000], [2048, 4096, 2000]],
    triangles: [[0, 0, 1, 2]], ...overrides,
  }
}

function corridorFragments(body) {
  const text = JSON.stringify(body)
  const parts = Math.ceil(text.length / 300)
  return Array.from({ length: parts }, (_, part) => ({
    type: 'vehicle.corridor.fragment', schema_version: 1,
    vehicle_id: body.vehicle_id, stream_id: body.stream_id, camera_track: body.camera_track,
    sequence: body.sequence, ttl_ms: body.ttl_ms, part, parts,
    data: text.slice(part * 300, (part + 1) * 300),
  }))
}

const corridorBytes = value => new TextEncoder().encode(JSON.stringify(value))
const receiveCorridor = (receiver, body, now = 0) => corridorFragments(body)
  .map(fragment => receiver.accept(corridorBytes(fragment), 'vehicle-car-one', CORRIDOR_TOPIC, now))

test('corridor data channel authenticates routing and reassembles reordered, duplicated fragments', () => {
  const receiver = new CorridorReceiver('car-one', ['camera-center'])
  const fragments = corridorFragments(corridorBody())
  const packet = corridorBytes(fragments[0])
  assert.equal(receiver.accept(packet, 'vehicle-other', CORRIDOR_TOPIC, 0), false)
  assert.equal(receiver.accept(packet, 'vehicle-car-one', 'vehicle.state', 0), false)
  assert.deepEqual(receiver.snapshot(0), {})
  assert.equal(receiver.accept(packet, 'vehicle-car-one', CORRIDOR_TOPIC, 0), true)
  assert.equal(receiver.accept(packet, 'vehicle-car-one', CORRIDOR_TOPIC, 50), true)
  for (const fragment of fragments.slice(1).reverse()) {
    assert.equal(receiver.accept(corridorBytes(fragment), 'vehicle-car-one', CORRIDOR_TOPIC, 50), true)
  }
  assert.deepEqual(receiver.snapshot(50)['camera-center'].body, corridorBody())
  assert.equal(receiver.snapshot(50)['camera-center'].expiresAtMs, 200)
  assert.deepEqual(receiver.snapshot(200), {})
  assert.equal(receiver.accept(packet, 'vehicle-car-one', CORRIDOR_TOPIC, 201), false)
})

test('corridor snapshots reject invalid geometry, routing, oversized payloads and corrupt fragments', () => {
  for (const overrides of [
    { vehicle_id: 'other' }, { camera_track: 'camera-right' }, { image_width: 0 },
    { triangles: [[0, 0, 1, 9]] }, { vertices: [[0, 0, -1]] },
    { vertices: [[0, Infinity, 0]] }, { frame_time_us: 1600000 }, { ttl_ms: 501 },
    { sequence: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    const receiver = new CorridorReceiver('car-one', ['camera-center'])
    receiveCorridor(receiver, corridorBody(overrides))
    assert.deepEqual(receiver.snapshot(0), {}, JSON.stringify(overrides))
  }
  const receiver = new CorridorReceiver('car-one', ['camera-center'])
  assert.equal(receiver.accept(new Uint8Array(1201), 'vehicle-car-one', CORRIDOR_TOPIC, 0), false)
  assert.equal(receiver.accept(new Uint8Array([255]), 'vehicle-car-one', CORRIDOR_TOPIC, 0), false)
  const fragments = corridorFragments(corridorBody())
  const accept = value => receiver.accept(corridorBytes(value), 'vehicle-car-one', CORRIDOR_TOPIC, 0)
  assert.equal(accept({ ...fragments[0], parts: 55 }), false)
  assert.equal(accept({ ...fragments[0], data: '非 ASCII' }), false)
  assert.equal(accept(fragments[0]), true)
  assert.equal(accept({ ...fragments[0], data: 'conflicting duplicate' }), false)
  for (const fragment of fragments.slice(1)) assert.equal(accept(fragment), false)
  assert.deepEqual(receiver.snapshot(0), {})
})

test('corridor clears and newer snapshots supersede old sequences without reviving expired partial meshes', () => {
  const receiver = new CorridorReceiver('car-one', ['camera-center', 'camera-left'])
  receiveCorridor(receiver, corridorBody())
  receiveCorridor(receiver, corridorBody({ sequence: 2, valid: false }), 10)
  assert.deepEqual(receiver.snapshot(10), {})
  receiveCorridor(receiver, corridorBody(), 20)
  assert.deepEqual(receiver.snapshot(20), {})
  const fragments = corridorFragments(corridorBody({ sequence: 3 }))
  receiver.accept(corridorBytes(fragments[0]), 'vehicle-car-one', CORRIDOR_TOPIC, 20)
  receiver.snapshot(220)
  for (const fragment of fragments.slice(1)) {
    assert.equal(receiver.accept(corridorBytes(fragment), 'vehicle-car-one', CORRIDOR_TOPIC, 221), false)
  }
  assert.deepEqual(receiver.snapshot(221), {})
  receiveCorridor(receiver, corridorBody({ sequence: 4 }), 230)
  receiveCorridor(receiver, corridorBody({ camera_track: 'camera-left', sequence: 5 }), 230)
  assert.equal(Object.keys(receiver.snapshot(230)).length, 2)
  receiveCorridor(receiver, corridorBody({ stream_id: 'stream-two' }), 240)
  assert.deepEqual(Object.keys(receiver.snapshot(240)), ['camera-center'])
  receiveCorridor(receiver, corridorBody({ sequence: 6 }), 250)
  assert.equal(receiver.snapshot(250)['camera-center'].body.stream_id, 'stream-two')
})

test('corridor envelope must match the reassembled snapshot', () => {
  const receiver = new CorridorReceiver('car-one', ['camera-center'])
  for (const fragment of corridorFragments(corridorBody())) {
    receiver.accept(corridorBytes({ ...fragment, sequence: 2 }), 'vehicle-car-one', CORRIDOR_TOPIC, 0)
  }
  assert.deepEqual(receiver.snapshot(0), {})
})

const overlayBundle = await esbuild.build({
  stdin: {
    contents: `export { default } from './src/components/VehicleCorridorOverlay';
      export { default as ThreeCameraView } from './src/pages/ThreeCameraView';`,
    resolveDir: process.cwd(), loader: 'tsx',
  },
  external: ['react'], jsx: 'automatic',
  bundle: true, format: 'cjs', platform: 'node', write: false,
})
const overlayModule = { exports: {} }
new Function('require', 'module', 'exports', overlayBundle.outputFiles[0].text)(
  createRequire(import.meta.url), overlayModule, overlayModule.exports,
)

test('corridor overlay preserves image aspect ratio and hides expired or mismatched video geometry', () => {
  const require = createRequire(import.meta.url)
  const { renderToStaticMarkup } = require('react-dom/server')
  const React = require('react')
  const Overlay = overlayModule.exports.default
  const render = (corridor, video) => renderToStaticMarkup(React.createElement(Overlay, { corridor, video }))
  const corridor = { body: corridorBody(), expiresAtMs: performance.now() + 10000 }
  const video = { videoWidth: 640, videoHeight: 480 }
  const markup = render(corridor, video)
  assert.match(markup, /viewBox="0 0 640 480"/)
  assert.match(markup, /preserveAspectRatio="xMidYMid meet"/)
  assert.match(markup, /points="0,0 640,0 320,480"/)
  assert.equal(render({ ...corridor, expiresAtMs: 0 }, video), '')
  assert.equal(render(corridor, { videoWidth: 320, videoHeight: 240 }), '')
  assert.equal(render(corridor, null), '')
})

test('single-camera corridor monitoring keeps its own slot without changing the three-camera driving gate', () => {
  const require = createRequire(import.meta.url)
  const { renderToStaticMarkup } = require('react-dom/server')
  const React = require('react')
  const view = tracks => renderToStaticMarkup(React.createElement(overlayModule.exports.ThreeCameraView, {
    vehicleId: 'car-one', tracks, readings: { row: { id: 'car-one' } },
  }))
  const single = view({ front: {} })
  assert.match(single, /data-camera="front"/)
  assert.doesNotMatch(single, /data-camera="center"/)
  const three = view({ left: {}, center: {}, right: {} })
  for (const name of ['left', 'center', 'right']) assert.match(three, new RegExp(`data-camera="${name}"`))
  assert.equal(cameraFeed.threeCamerasReady({ front: true }), false)
  const receiver = new CorridorReceiver('car-one', ['camera0'])
  receiveCorridor(receiver, corridorBody({ camera_track: 'camera0' }))
  assert.equal(cameraView.trackCameraName(Object.keys(receiver.snapshot(0))[0]), 'front')
})

test('callback restoration notifies HashRouter after replacing browser history', () => {
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  const previousEvent = globalThis.PopStateEvent
  try {
    const calls = []
    globalThis.PopStateEvent = class { constructor(type) { this.type = type } }
    globalThis.document = { title: 'Platform' }
    globalThis.window = {
      location: { origin: 'https://platform.test.invalid', pathname: '/' },
      history: { replaceState: (...args) => calls.push(args) },
      dispatchEvent: event => calls.push(event.type),
    }
    restoreAuthenticatedRoute('/?page=drive')
    assert.deepEqual(calls, [[{}, 'Platform', 'https://platform.test.invalid/#/?page=drive'], 'popstate'])
  } finally {
    globalThis.window = previousWindow
    globalThis.document = previousDocument
    globalThis.PopStateEvent = previousEvent
  }
})

test('root OAuth callbacks safely restore unified platform routes', () => {
  assert.equal(authCallbackRoute('?code=one-time&state=state', '/admin'), '/admin')
  assert.equal(authCallbackRoute('?code=one-time&state=state', '/teleop'), '/')
  assert.equal(authCallbackRoute('?error=access_denied', '/teleop'), '/')
  assert.equal(authCallbackRoute('?code=one-time&state=state', '/?page=monitor&vehicle=car-one'), '/?page=monitor&vehicle=car-one')
  for (const route of [null, '/', '//outside.invalid', 'https://outside.invalid']) {
    assert.equal(authCallbackRoute('?code=one-time&state=state', route), '/')
  }
  assert.equal(authCallbackRoute('?preview=1', '/admin'), undefined)
  assert.equal(authCallbackRoute('', '/teleop'), undefined)
})

test('teleopConfig defaults to throttle mode and 5 m/s limit', async () => {
  const { teleopConfig } = await loadBundle('teleop-config')
  assert.equal(teleopConfig.controlLongitudinalMode, 'throttle')
  assert.equal(teleopConfig.maxRemoteSpeedMps, 5)
})

test('operations navigation round-trips vehicle/filter context and rejects invalid routes', () => {
  const state = { ...navigation.defaultNavigation, page: 'alerts', vehicle: 'sim-004',
    alertSection: 'work', query: '告警 & event=1', state: 'all', selectedVehicle: 'sim-004',
    monitorQuery: '车 & 004', driveVehicle: 'sim-007', fromAlerts: 'yes' }
  const search = navigation.navigationSearch(state)
  assert.deepEqual(navigation.readNavigation(search).data, state)
  assert.equal(navigation.readNavigation('page=unknown').success, false)
  assert.equal(navigation.readNavigation('page=drive&driveFilter=alerts').success, false)
  assert.equal(navigation.readNavigation('severity=INVALID').success, false)
  assert.equal(navigation.navigationSearch(navigation.defaultNavigation), '')
  assert.equal(navigation.readNavigation('page=drive&driveVehicle=missing').data.driveVehicle, 'missing')
})

const mapText = `header { version: "fixture-v1" }
lane {
  id { id: "lane-1" }
  central_curve { segment { line_segment { point { x: 100 y: 200 } point { x: 110 y: 200 } point { x: 110 y: 220 } } } }
  left_boundary { curve { segment { line_segment { point { x: 100 y: 202 } point { x: 112 y: 220 } } } } }
  right_boundary { curve { segment { line_segment { point { x: 100 y: 198 } point { x: 108 y: 220 } } } } }
}`
const demoMap = fleetMap.fleetMapSchema.parse(convertMap(mapText, 'fixture-map'))

test('control readiness requires both a ready session and live media', () => {
  assert.equal(isControlReady('ready', true), true)
  assert.equal(isControlReady('ready', false), false)
  assert.equal(isControlReady('connecting', true), false)
  assert.equal(isControlReady(undefined, true), false)
})

test('control interruption events select one centralized safety strategy', () => {
  assert.equal(controlSafety.controlSafetyDecision('window_blur').strategy, 'disarm')
  assert.equal(controlSafety.controlSafetyDecision('page_hidden').strategy, 'disarm')
  assert.equal(controlSafety.controlSafetyDecision('page_hidden').escalateAfterMs, CONTROL_TIMING.pageHiddenGraceMs)
  assert.equal(controlSafety.controlSafetyDecision('page_hidden').recovery, 'recenter')
  assert.equal(controlSafety.controlSafetyDecision('page_visible').strategy, 'observe')
  assert.equal(controlSafety.controlSafetyDecision('page_unload').strategy, 'release')
  assert.equal(controlSafety.controlSafetyDecision('rtc_reconnecting').strategy, 'disarm')
  assert.equal(controlSafety.controlSafetyDecision('rtc_reconnecting').retainSession, true)
  assert.equal(controlSafety.controlSafetyDecision('rtc_reconnected').strategy, 'observe')
  assert.equal(controlSafety.controlSafetyDecision('rtc_reconnected').retainSession, true)
  for (const event of ['media_lost', 'rtc_disconnected', 'feedback_timeout', 'control_fault']) {
    assert.equal(controlSafety.controlSafetyDecision(event).strategy, 'fault')
  }
  const actions = []
  controlSafety.applyControlSafetyStrategy('page_unload', {
    disarm: () => actions.push('disarm'),
    observe: () => actions.push('observe'),
    release: () => actions.push('release'),
    fault: () => actions.push('fault'),
  })
  assert.deepEqual(actions, ['release'])
})

test('legacy simulation query does not select the vehicle control backend', async () => {
  const search = window.location.search
  try {
    window.location.search = '?preview=1&fleet=1&dev=1&control=simulation'
    const { teleopConfig } = await loadBundle('teleop-config')
    assert.ok(teleopConfig.gatewayUrl.startsWith('https://'))
    assert.ok(teleopConfig.livekitUrl.startsWith('wss://'))
    assert.equal(teleopConfig.simulationControl, undefined)
  } finally { window.location.search = search }
})

test('Apollo map conversion keeps absolute sampled geometry, frame and separate lane boundaries', () => {
  assert.equal(parseMapText('header { version: "\\351\\235\\222" }').header[0].version[0], '青')
  assert.deepEqual(demoMap.bounds, [100, 198, 112, 220])
  assert.equal(demoMap.frame_id, 'map:fixture-map')
  assert.deepEqual(demoMap.lanes[0].center, [[100, 200], [110, 200], [110, 220]])
  assert.equal(demoMap.lanes[0].left.length, 2)
  assert.throws(() => convertMap('header { version: "empty" }', 'empty'))
  assert.throws(() => convertMap(mapText, '../escape'))
  assert.throws(() => parseMapText('lane { id { id: "unclosed" }'))
  assert.throws(() => parseMapText('lane { } }'))
  assert.throws(() => convertMap(mapText.replace('x: 100', 'x: NaN'), 'invalid'))
  assert.throws(() => fleetMap.fleetMapSchema.parse({ ...demoMap, frame_id: 'guessed-utm' }))
  assert.throws(() => fleetMap.fleetMapSchema.parse({ ...demoMap, bounds: [0, 0, 1, 1] }))
})

test('lane sampling follows arc length and rejects zero-length routes and invalid distances', () => {
  assert.deepEqual(fleetMap.lanePosition(demoMap.lanes[0].center, 15), { x: 110, y: 205, heading: Math.PI / 2 })
  assert.deepEqual(fleetMap.lanePosition(demoMap.lanes[0].center, 35), { x: 105, y: 200, heading: 0 })
  for (const distance of [NaN, Infinity, -1]) assert.throws(() => fleetMap.lanePosition(demoMap.lanes[0].center, distance))
  assert.throws(() => fleetMap.lanePosition([[1, 1], [1, 1]], 0))
})

test('yard preview follows the clips through acceleration, braking, a pending shift and reverse', () => {
  const { yardMap, yardSample } = mockFleet
  fleetMap.fleetMapSchema.parse(yardMap)
  const started = 1_793_333_000_000
  function at(ms) {
    const sample = yardSample(ms)
    const fleet = mockFleet.createMockFleet(yardMap, ms, started, ms, sample)
    assert.equal(fleet.entries.length, 1)
    const row = fleetOverview.overviewVehicle(fleet.entries[0], undefined, yardMap, ms)
    assert.equal(row.gear, sample.actualGear)
    assert.equal(row.speed, sample.speed * 3.6)
    assert.deepEqual(row.position, sample.position)
    return { ...row, request: sample.requestedGear }
  }
  const start = at(0)
  assert.deepEqual(start.pedals, { throttle: 64, brake: 0 })
  assert.equal(at(3500).speed, 14.4)
  assert.deepEqual(at(6900).pedals, { throttle: 0, brake: 72 })
  const shift = at(7600)
  assert.equal(shift.speed, 0)
  assert.equal(shift.gear, 'D')
  assert.equal(shift.request, 'R')
  assert.deepEqual(shift.position, at(8000).position)
  const reverse = at(11500)
  assert.equal(reverse.request, 'R')
  assert.equal(reverse.gear, 'R')
  assert.equal(reverse.speed, -14.4)
  assert.ok(reverse.position.y < shift.position.y)
  assert.deepEqual(yardSample(16000), yardSample(0))
})

test('dynamic fleet uses actual map coordinates with independent fresh, stale, offline and restarted streams', () => {
  const started = 1_793_333_000_000
  const before = mockFleet.createMockFleet(demoMap, 0, started, 0)
  const after = mockFleet.createMockFleet(demoMap, 31_000, started, 31_000)
  assert.equal(after.entries.length, 8)
  assert.equal(new Set(after.entries.map((entry) => entry.vehicle_id)).size, 8)
  for (const entry of after.entries) {
    const { receivedAtClientMs, receivedAtWallMs, ...wire } = entry
    api.vehicleEntrySchema.parse(wire)
    assert.equal(entry.state.localization.message.frame_id, demoMap.frame_id)
    const { x, y } = entry.state.localization.message.position
    assert.ok(x >= demoMap.bounds[0] && x <= demoMap.bounds[2])
    assert.ok(y >= demoMap.bounds[1] && y <= demoMap.bounds[3])
  }
  assert.notDeepEqual(before.entries[0].state.localization.message.position, after.entries[0].state.localization.message.position)
  assert.deepEqual(before.entries[1].state.localization.message.position, after.entries[1].state.localization.message.position)
  assert.deepEqual(before.entries[4].state.localization.message.position, after.entries[4].state.localization.message.position)
  assert.equal(telemetry.getSampleFreshness(after.entries[4].state.localization, after.entries[4], 31_000).state, 'stale')
  assert.equal(telemetry.getSampleFreshness(after.entries[4].state.chassis, after.entries[4], 31_000).state, 'fresh')
  assert.equal(telemetry.directoryOnline(after.entries[6], false, 31_000), false)
  assert.deepEqual(before.entries[6].state, after.entries[6].state)
  assert.notEqual(before.entries[7].state.stream_id, after.entries[7].state.stream_id)
  assert.equal(after.entries[7].state.sequence, 3)
  assert.equal(telemetry.getSampleFreshness(after.entries[0].state.chassis, after.entries[0], 37_000).state, 'stale')
  assert.equal(telemetry.directoryOnline(after.entries[0], false, 42_000), false)
  assert.notEqual(mockFleet.createMockFleet(demoMap, 0, started + 1, 0).entries[0].state.stream_id, before.entries[0].state.stream_id)
})

test('mock Monitor recovery and unknown tasks pass actual data contracts without management authority', () => {
  const started = 1_793_333_000_000
  const failure = mockFleet.createMockVehicleData('sim-006', demoMap, 10_000, started)
  const recovery = mockFleet.createMockVehicleData('sim-006', demoMap, 20_000, started)
  assert.equal(failure.health.payload.sample.message.hmi_modules.monitor.status, 'ERROR')
  assert.deepEqual(recovery.events.map((event) => event.transition), ['raised', 'recovered'])
  assert.equal(recovery.events[0].event_id, failure.events[0].event_id)
  assert.equal(recovery.health.payload.sample.message.hmi_modules.monitor.status, 'OK')
  const unknown = mockFleet.createMockVehicleData('sim-008', demoMap, 31_000, started)
  assert.equal(unknown.tasks[0].result.status, 'unknown')
  assert.equal(unknown.can_manage, false)
  assert.equal(unknown.profile.payload.map_id, demoMap.id)
  assert.equal(dataAPI.healthFreshness(unknown, 0).fresh, true)
  assert.equal(dataAPI.healthFreshness(mockFleet.createMockVehicleData('sim-007', demoMap, 31_000, started), 0).fresh, false)
  dataAPI.vehicleDataSchema.parse(unknown)
  assert.throws(() => mockFleet.createMockVehicleData('real-car', demoMap, 0, started))
})

test('backup dashboard adapter distinguishes parked, faulty, stale and offline vehicles without invented metrics', () => {
  const started = 1_793_333_000_000
  const fleet = mockFleet.createMockFleet(demoMap, 1000, started, 1000)
  const summaries = fleet.entries.map((entry) => dashboard.dashboardVehicle(entry,
    mockFleet.createMockVehicleData(entry.vehicle_id, demoMap, 1000, started), demoMap, 1000))
  assert.equal(summaries[0].speedKmh, 7.2)
  assert.equal(summaries[1].status, 'IDLE')
  assert.equal(summaries[1].gear, 'P')
  assert.equal(summaries[2].gear, 'R')
  assert.equal(summaries[3].batteryPercent, 12)
  assert.equal(summaries[3].status, 'ALARM')
  assert.match(summaries[4].localizationLabel, /过期/)
  assert.equal(summaries[6].status, 'OFFLINE')
  assert.equal(summaries[6].speedKmh, null)
  assert.equal(summaries[6].batteryPercent, undefined)
  assert.equal(summaries[6].gear, '—')
  assert.match(summaries[0].locationLabel, /fixture-v1/)
  assert.deepEqual(dashboard.mapPercent(demoMap, 100, 198), { left: '5%', top: '95%' })
  const brokenFrame = structuredClone(fleet.entries[0])
  brokenFrame.state.localization.message.frame_id = 'different-map'
  assert.equal(dashboard.dashboardVehicle(brokenFrame, undefined, demoMap, 1000).position, undefined)
  const stopped = dashboard.dashboardVehicle(fleet.entries[0], undefined, demoMap, 13_000)
  assert.equal(stopped.status, 'OFFLINE')
  assert.equal(stopped.speedKmh, null)
})

test('backup alert/task adapters preserve recovery and unknown outcomes and handle empty snapshots', () => {
  const started = 1_793_333_000_000
  const failure = { 'sim-006': mockFleet.createMockVehicleData('sim-006', demoMap, 1000, started) }
  const recovery = { 'sim-006': mockFleet.createMockVehicleData('sim-006', demoMap, 21_000, started) }
  assert.equal(dashboard.dashboardAlerts(failure)[0].status, 'open')
  assert.equal(dashboard.dashboardAlerts(recovery)[0].status, 'closed')
  assert.equal(dashboard.dashboardAlerts(recovery)[0].id, dashboard.dashboardAlerts(failure)[0].id)
  const task = dashboard.dashboardTasks({ 'sim-008': mockFleet.createMockVehicleData('sim-008', demoMap, 1000, started) })[0]
  assert.equal(task.status, 'unknown')
  assert.equal(task.vehicleId, 'sim-008')
  assert.match(dashboard.dashboardDetails(recovery['sim-006']).diagnosis, /OK/)
  assert.match(dashboard.dashboardDetails(undefined).diagnosis, /不能推断健康/)
  assert.deepEqual(dashboard.dashboardAlerts({}), [])
  assert.deepEqual(dashboard.dashboardTasks({}), [])
})

test('chassis pedals distinguish zero, missing and out-of-range values independently', () => {
  const read = (throttle, brake) => telemetry.readPedals({ throttle_percentage: throttle, brake_percentage: brake })
  assert.deepEqual(read(0, 100), { throttle: 0, brake: 100 })
  assert.deepEqual(read(100, 0), { throttle: 100, brake: 0 })
  assert.deepEqual(read(21.25, 4.5), { throttle: 21.25, brake: 4.5 })
  for (const missing of [undefined, null, NaN, Infinity, -1, 100.01, '0']) {
    assert.deepEqual(read(missing, 0), { throttle: null, brake: 0 })
    assert.deepEqual(read(37, missing), { throttle: 37, brake: null })
  }
  const vehicle = mockFleet.createMockFleet(demoMap, 1000, 1_793_333_000_000, 1000).entries[0]
  const pedalsAt = now => fleetOverview.overviewVehicle(vehicle, undefined, demoMap, now).pedals
  assert.deepEqual(pedalsAt(1000), { throttle: 10, brake: 0 })
  assert.deepEqual(pedalsAt(7000), { throttle: null, brake: null })
})

test('HUD expiry includes transport and source age without depending on a control session', () => {
  assert.equal(displayChassisDeadline(1000, 0, 1000, 1000, 20), 520)
  assert.equal(displayChassisDeadline(900, 50, 1000, 1100, 20), 320)
  assert.equal(displayChassisDeadline(975, 175, 1000, 1100, 20), 245)
  assert.equal(displayChassisDeadline(501, 0, 1000, 1000, 20), 21)
  assert.equal(displayChassisDeadline(500, 0, 1000, 1000, 20), 0)
  for (const bad of [null, undefined, Infinity, NaN, '1000']) {
    assert.equal(displayChassisDeadline(bad, 0, 1000, 1000, 20), 0)
    assert.equal(displayChassisDeadline(1000, bad, 1000, 1000, 20), 0)
    assert.equal(displayChassisDeadline(1000, 0, bad, 1000, 20), 0)
  }
  assert.equal(displayChassisDeadline(1001, 0, 1000, 1000, 20), 0)
  assert.equal(displayChassisDeadline(1000, 0, 1001, 1000, 20), 0)
  assert.equal(displayChassisDeadline(1000, -1, 1000, 1000, 20), 0)
})

test('RTC camera state reads measured chassis percentages independently of gear and desired commands', () => {
  const entry = mockFleet.createMockFleet(demoMap, 0, 1_793_333_000_000, 0).entries[0]
  const packet = { schema_version: 2, type: 'vehicle.state', telemetry: entry.state, sources_omitted: true }
  const decode = (value, previous) => decodeCameraState(new TextEncoder().encode(JSON.stringify(value)), entry.vehicle_id, previous)
  const message = {
    speed_mps: 5, gear_location: null, throttle_percentage: 26.5, brake_percentage: 0,
    throttle_percentage_cmd: 95, brake_percentage_cmd: 81, throttle: 100, brake: 90,
    steering_percentage: 105, battery_soc_percentage: -1,
  }
  entry.state.chassis.message = message
  const sample = decode(packet)
  const readings = () => fleetOverview.chassisReadings(decode(packet).telemetry.chassis.message)
  assert.equal(readings().gear, '—')
  assert.equal(readings().speed, 18)
  assert.equal(readings().battery, null)
  assert.deepEqual(readings().pedals, { throttle: 26.5, brake: 0 })
  assert.equal(sample.telemetry.chassis.message.throttle_percentage_cmd, undefined)
  delete message.throttle_percentage
  message.brake_percentage = 39.25
  assert.deepEqual(readings().pedals, { throttle: null, brake: 39.25 })
  message.throttle_percentage = 100
  message.brake_percentage = 101
  assert.deepEqual(readings().pedals, { throttle: 100, brake: null })
  assert.equal(decode(packet, sample), undefined, 'duplicate does not refresh age')
  entry.state.sequence++
  assert.ok(decode(packet, sample))
  entry.state.published_at_ms--
  assert.equal(decode(packet, sample), undefined)
  assert.equal(decode({ ...packet, type: 'vehicle.control.feedback.v2' }), undefined)
  assert.equal(decode({ ...packet, schema_version: 3 }), undefined)
  assert.equal(decode({ ...packet, telemetry: { ...entry.state, vehicle_id: 'other' } }), undefined)
  assert.equal(decodeCameraState(new Uint8Array(16385), entry.vehicle_id), undefined)
  assert.equal(decodeCameraState(Uint8Array.of(0xff, 0xfe), entry.vehicle_id), undefined)
})

test('the camera clock expires each sample separately and compares source times across transports', () => {
  const t = 1_793_333_000_000
  const entry = mockFleet.createMockFleet(demoMap, 0, t, 0).entries[0]
  const rtc = mockFleet.createMockFleet(demoMap, 100, t, 100).entries[0].state
  rtc.stream_id = 'room-stream'
  rtc.localization.age_ms = 480
  const camera = { receivedAt: 105, telemetry: rtc }
  assert.equal(cameraSample(camera, entry, 'chassis', 130).fresh, true)
  assert.equal(cameraSample(camera, entry, 'localization', 130).fresh, false)
  assert.equal(cameraSample(camera, entry, 'chassis', 600).fresh, false, 'delivery delay counts')
  assert.equal(cameraSample(camera, undefined, 'chassis', 140), undefined)
  assert.equal(cameraSample(camera, { ...entry, vehicle_id: 'different' }, 'chassis', 140), undefined)
  entry.state.chassis.source_timestamp_ms = t + 150
  assert.equal(cameraSample(camera, entry, 'chassis', 160), undefined, 'newer directory sample wins')
  entry.state.chassis.source_timestamp_ms = t
  rtc.chassis.source_timestamp_ms = null
  assert.equal(cameraSample(camera, entry, 'chassis', 160).fresh, false)
  rtc.chassis.source_timestamp_ms = t + 101
  assert.equal(cameraSample(camera, entry, 'chassis', 160).fresh, false)
})

test('the workbench expires directory readings even when the next poll is blocked', () => {
  const entry = mockFleet.createMockFleet(demoMap, 0, 1_793_333_000_000, 0).entries[0]
  entry.state.chassis.age_ms = 1000
  const row = fleetOverview.overviewVehicle(entry, undefined, undefined, 0)
  const at = now => cameraInstruments({ row, entry }, now)
  assert.equal(at(0).expires, 4001)
  assert.equal(at(4000).row.speed, 7.2)
  assert.equal(at(4001).row.speed, null)
  assert.equal(at(4001).expires, 5001)
  assert.equal(at(5001).locationFresh, false)
  assert.equal(at(5001).expires, 10001)
  assert.equal(at(10001).online, false)
  assert.equal(at(10001).expires, Infinity)
})

test('a directory camera preference expires with its chassis and cannot contradict the measurement', () => {
  const entry = mockFleet.createMockFleet(demoMap, 0, 1_793_333_000_000, 0).entries[0]
  entry.state.chassis.message.gear_location = 'GEAR_REVERSE'
  const row = fleetOverview.overviewVehicle(entry, undefined, undefined, 0)
  const view = now => cameraInstruments({ entry, row }, now).rearView
  assert.equal(view(0), true, 'older Gateway without preference')
  const { receivedAtClientMs, receivedAtWallMs, ...wire } = entry
  assert.equal(api.vehicleEntrySchema.safeParse({ ...wire, primary_camera: 'camera-center' }).success, false)
  entry.primary_camera = 'camera-rear-center'
  assert.equal(view(0), true)
  assert.equal(view(5001), undefined)
  entry.state.chassis.age_ms = null
  assert.equal(view(0), undefined)
})

test('the dial follows the newest chassis sample across rooms and keeps the local request independent', () => {
  const t = 1_793_333_000_000
  const entry = mockFleet.createMockFleet(demoMap, 0, t, 0).entries[0]
  const row = fleetOverview.overviewVehicle(entry, undefined, undefined, 0)
  const telemetry = mockFleet.createMockFleet(demoMap, 200, t, 200).entries[0].state
  telemetry.chassis.message = { speed_mps: 5, gear_location: 'GEAR_DRIVE', brake_percentage: 64 }
  const camera = { receivedAt: 220, telemetry }
  const session = {
    sourceTimeMs: t + 100, validUntilMs: 600, requestedGear: 'R', actualGear: 'N', speedKph: 4,
    pedals: { throttle: 88, brake: 0 },
  }
  const at = now => cameraInstruments({ row, entry, camera, session }, now)
  assert.equal(at(300).requestedGear, 'R')
  assert.equal(at(300).row.gear, 'D')
  assert.equal(at(300).rearView, false)
  telemetry.chassis.message.gear_location = 'GEAR_REVERSE'
  assert.equal(at(300).rearView, true)
  assert.equal(at(300).row.speed, 18)
  assert.deepEqual(at(300).row.pedals, { throttle: null, brake: 64 })
  session.sourceTimeMs = t + 310
  session.validUntilMs = 810
  assert.equal(at(330).row.gear, 'N')
  assert.equal(at(330).rearView, false)
  session.actualGear = 'R'
  assert.equal(at(330).rearView, true)
  assert.equal(at(810).rearView, undefined)
  assert.deepEqual(at(330).row.pedals, session.pedals)
  assert.equal(at(810).row.speed, null)
  assert.deepEqual(at(810).row.pedals, { throttle: null, brake: null }, 'no stale measurements or earlier directory values')
  assert.equal(at(810).requestedGear, 'R', 'the operator request is not a measurement')
  assert.equal(cameraInstruments({ row, entry, session }, 810).chassisFresh, false)
})

test('overview counts driving mode independently of motion, health and remote control occupancy', () => {
  const start = 1_793_333_000_000
  const fleet = mockFleet.createMockFleet(demoMap, 1000, start, 1000)
  const data = Object.fromEntries(fleet.entries.map((entry) => [entry.vehicle_id,
    mockFleet.createMockVehicleData(entry.vehicle_id, demoMap, 1000, start)]))
  const rows = fleet.entries.map((entry) => fleetOverview.overviewVehicle(entry, data[entry.vehicle_id], demoMap, 1000))
  assert.equal(rows[1].mode, 'auto', 'stopped auto remains autonomous mode')
  assert.equal(rows[3].mode, 'auto', 'fault does not rewrite driving mode')
  assert.equal(rows[3].health, 'fault')
  assert.equal(rows[4].health, 'unknown', 'stale source is not an authoritative fault')
  assert.equal(rows[6].mode, 'unknown')
  assert.equal(rows[6].speed, null)
  assert.deepEqual(fleetOverview.fleetMetrics(rows, data), { total: 8, online: 7, auto: 7, manual: 0, unknown: 1, faults: 3, attention: 4 })
  const manual = structuredClone(fleet.entries[0])
  manual.state.chassis.message.driving_mode = 'COMPLETE_MANUAL'
  manual.control = { status: 'free', is_self: false }
  const row = fleetOverview.overviewVehicle(manual, data[manual.vehicle_id], demoMap, 1000)
  assert.equal(row.mode, 'manual')
  assert.equal(row.control, '无远程会话')
  manual.state.chassis.message.driving_mode = 'AUTO_STEER_ONLY'
  manual.control = { status: 'occupied', is_self: true }
  assert.equal(fleetOverview.overviewVehicle(manual, data[manual.vehicle_id], demoMap, 1000).mode, 'partial')
  manual.state.chassis.source_timestamp_ms = start - 10_000
  assert.equal(fleetOverview.overviewVehicle(manual, data[manual.vehicle_id], demoMap, 1000).mode, 'unknown')
  assert.equal(fleetOverview.overviewVehicle(manual, data[manual.vehicle_id], demoMap, 1000).online, true)
})

test('overview evaluates all Monitor checks, unknowns, map mismatch and retained fault recovery separately', () => {
  const start = 1_793_333_000_000
  const entry = mockFleet.createMockFleet(demoMap, 1000, start, 1000).entries[0]
  const data = mockFleet.createMockVehicleData(entry.vehicle_id, demoMap, 1000, start)
  data.health.payload.sample.message.require_emergency_stop = false
  data.health.payload.sample.message.hmi_modules.monitor.status = 'ERROR'
  assert.equal(fleetOverview.overviewVehicle(entry, data, demoMap, 1000).health, 'fault')
  data.health.payload.sample.message.hmi_modules.monitor.status = 'WARN'
  assert.equal(fleetOverview.overviewVehicle(entry, data, demoMap, 1000).health, 'degraded')
  data.health.payload.sample.message.hmi_modules.monitor.status = 'OK'
  data.health.payload.sample.message.components_truncated = true
  assert.equal(fleetOverview.overviewVehicle(entry, data, demoMap, 1000).health, 'unknown')
  data.health.payload.sample.message.components_truncated = false
  assert.equal(fleetOverview.overviewVehicle(entry, data, demoMap, 1000).health, 'ok')
  entry.state.localization.message.frame_id = 'wrong-map'
  assert.equal(fleetOverview.overviewVehicle(entry, data, demoMap, 1000).position, undefined)
  assert.equal(fleetOverview.overviewVehicle(entry, data, demoMap, 1000).health, 'unknown')
  entry.state.localization.message.frame_id = demoMap.frame_id
  entry.state.localization.message.position.x = demoMap.bounds[2] + 1
  assert.equal(fleetOverview.overviewVehicle(entry, data, demoMap, 1000).health, 'unknown')
  const recovered = mockFleet.createMockVehicleData('sim-006', demoMap, 21_000, start)
  assert.equal(fleetOverview.activeFaults(recovered), 0)
  assert.equal(fleetOverview.activeFaults(mockFleet.createMockVehicleData('sim-006', demoMap, 1000, start)), 1)
  assert.equal(fleetOverview.activeFaults(undefined), 0)
  const fault = mockFleet.createMockVehicleData('sim-004', demoMap, 1000, start)
  fault.events.push({ ...fault.events[0], event_id: 'changed', transition: 'changed', severity: 'FATAL', occurred_at_ms: start + 500 })
  assert.equal(fleetOverview.activeFaults(fault), 2)
})

test('vehicle alerts group fault occurrences, preserve recovery evidence and do not treat acknowledgement as recovery', () => {
  const start = 1_793_333_000_000
  const data = mockFleet.createMockVehicleData('sim-006', demoMap, 21_000, start)
  const raised = data.events[0], recovery = data.events[1]
  data.events = [recovery, { ...raised, event_id: 'changed', transition: 'changed', occurred_at_ms: start + 1000 }, raised, raised]
  let items = vehicleAlerts.vehicleAlerts(data)
  assert.equal(items.length, 1)
  assert.equal(items[0].events.length, 3, 'deduplicate exact event IDs')
  assert.equal(items[0].state, 'recovered')
  assert.equal(items[0].startedAt, start)
  assert.equal(items[0].recoveredAt, start + 20_000)
  data.events.push({ ...raised, event_id: 'raised-again', occurred_at_ms: start + 30_000 })
  items = vehicleAlerts.vehicleAlerts(data)
  assert.equal(items.length, 2, 'recurrence creates a new occurrence')
  assert.equal(items[0].state, 'active')
  assert.notEqual(items[0].id, items[1].id)
  data.acknowledgements = [{ event_id: 'raised-again', operator_id: 'observer', acknowledged_at_ms: start + 31_000 }]
  assert.equal(vehicleAlerts.pendingAlertCount(data), 1)
  assert.equal(fleetOverview.activeFaults(data), 1, 'overview and event center share the same model')
  data.events = [{ ...raised, event_id: 'orphan-change', transition: 'changed' }]
  assert.equal(vehicleAlerts.vehicleAlerts(data)[0].historyIncomplete, true)
  assert.equal(vehicleAlerts.pendingAlertCount(data), 1)
  data.events = [recovery]
  assert.equal(vehicleAlerts.vehicleAlerts(data)[0].severity, 'UNKNOWN', 'no invented historical severity')
  assert.equal(vehicleAlerts.pendingAlertCount(data), 0)
  data.events = [raised, { ...recovery, occurred_at_ms: start }]
  assert.equal(vehicleAlerts.vehicleAlerts(data)[0].state, 'unknown', 'conflicting equal timestamps have no authoritative ordering')
  assert.equal(vehicleAlerts.pendingAlertCount(data), 1, 'ambiguous recovery does not erase pending fault')
  data.events[0].vehicle_id = 'wrong-car'
  assert.throws(() => vehicleAlerts.vehicleAlerts(data), /身份不一致/)
})

test('vehicle alert grouping shows multiple faults per car and keeps totals independent of filters', () => {
  const start = 1_793_333_000_000
  const records = Object.fromEntries(['sim-004', 'sim-006'].map((id) =>
    [id, mockFleet.createMockVehicleData(id, demoMap, 6000, start)]))
  const groups = vehicleAlerts.groupVehicleAlerts(records, { 'sim-004': '港区巡检车' })
  assert.equal(groups.length, 2)
  assert.equal(groups[0].pending, 2)
  assert.equal(groups[0].alerts.length, 2, 'changed event does not inflate fault count')
  assert.equal(groups[0].alerts[0].severity, 'ERROR', 'show severe vehicle faults ahead of warnings')
  assert.equal(groups[0].alerts.find((item) => item.faultKey === 'hmi_modules/monitor').events.length, 2)
  const filters = { ...vehicleAlerts.initialAlertFilters, query: '港区' }
  assert.deepEqual(vehicleAlerts.filterVehicleAlerts(groups, filters, start + 6000).map((group) => group.vehicleId), ['sim-004'])
  filters.query = 'MOCK-3-CHANGED'
  const matches = vehicleAlerts.filterVehicleAlerts(groups, filters, start + 6000)
  assert.equal(matches.length, 1)
  assert.equal(matches[0].alerts.length, 1)
  assert.equal(matches[0].pending, 2, 'vehicle-wide count remains visible under event search')
  filters.vehicle = 'sim-006'
  assert.deepEqual(vehicleAlerts.filterVehicleAlerts(groups, filters, start + 6000), [])
  assert.equal(groups.reduce((sum, group) => sum + group.pending, 0), 3)
  assert.equal(vehicleAlerts.filterVehicleAlerts(groups, { ...vehicleAlerts.initialAlertFilters, severity: 'critical' }, start + 6000)
    .reduce((sum, group) => sum + group.alerts.length, 0), 2)
})

test('alert filters use event timestamps for 24h changes and allow searching recovered event history', () => {
  const start = 1_793_333_000_000
  const data = mockFleet.createMockVehicleData('sim-006', demoMap, 21_000, start)
  const groups = vehicleAlerts.groupVehicleAlerts({ [data.vehicle_id]: data })
  const filters = { ...vehicleAlerts.initialAlertFilters, query: 'mock-5-recovered' }
  assert.deepEqual(vehicleAlerts.filterVehicleAlerts(groups, filters, start + 21_000), [])
  filters.state = 'all'
  assert.equal(vehicleAlerts.filterVehicleAlerts(groups, filters, start + 21_000)[0].alerts[0].state, 'recovered')
  filters.period = '24h'
  assert.equal(vehicleAlerts.filterVehicleAlerts(groups, filters, start + 86_400_000 + 20_000).length, 1, 'inclusive boundary')
  assert.equal(vehicleAlerts.filterVehicleAlerts(groups, filters, start + 86_400_000 + 20_001).length, 0)
  assert.equal(vehicleAlerts.filterVehicleAlerts(groups, filters, start - 1).length, 0, 'future events are not in the past 24h')
  filters.period = 'retained'
  filters.severity = 'WARN'
  assert.equal(vehicleAlerts.filterVehicleAlerts(groups, filters, start + 21_000).length, 0)
  assert.equal(vehicleAlerts.pendingAlertCount(undefined), 0)
})

test('dashboard period summary counts occurrences by actual raised/recovered timestamps, not changed records or vehicle closures', () => {
  const start = 1_793_333_000_000
  const fault = mockFleet.createMockVehicleData('sim-004', demoMap, 6000, start)
  const recovered = mockFleet.createMockVehicleData('sim-006', demoMap, 21_000, start)
  const groups = vehicleAlerts.groupVehicleAlerts({ [fault.vehicle_id]: fault, [recovered.vehicle_id]: recovered })
  assert.deepEqual(vehicleAlerts.alertPeriodSummary(groups, start, start + 21_000), { vehicles: 2, added: 3, recovered: 1 })
  assert.deepEqual(vehicleAlerts.alertPeriodSummary(groups, start + 1, start + 21_000), { vehicles: 0, added: 0, recovered: 1 },
    'changed event does not become an added alarm; recovery belongs to its own time')
  assert.deepEqual(vehicleAlerts.alertPeriodSummary(groups, start + 20_000, start + 20_000), { vehicles: 0, added: 0, recovered: 1 })
  recovered.events = [recovered.events[1]]
  assert.deepEqual(vehicleAlerts.alertPeriodSummary(vehicleAlerts.groupVehicleAlerts({ recovered }), start, start + 21_000),
    { vehicles: 0, added: 0, recovered: 1 }, 'missing start does not invent a raised alarm')
  for (const [from, to] of [[NaN, start], [start, Infinity], [start + 1, start]]) {
    assert.throws(() => vehicleAlerts.alertPeriodSummary(groups, from, to), /时间范围/)
  }
})

test('full vehicle timeline combines all fault keys and acknowledgements at their own times without cross-vehicle records', () => {
  const start = 1_793_333_000_000
  const data = mockFleet.createMockVehicleData('sim-004', demoMap, 6000, start)
  const ack = { event_id: 'mock-3-battery-raised', operator_id: 'test-operator', acknowledged_at_ms: start + 2000 }
  data.acknowledgements = [ack, ack, { ...ack, event_id: 'not-loaded' }]
  const items = vehicleAlerts.vehicleTimeline(data)
  assert.equal(items.length, 4)
  assert.equal(new Set(items.map((item) => item.event.fault_key)).size, 2, 'timeline spans the whole vehicle, not one selected alarm')
  assert.equal(items[2].kind, 'human')
  assert.equal(items[2].at, start + 2000)
  assert.equal(items[2].operator, 'test-operator')
  assert.equal(items[3].event.transition, 'changed')
  assert.ok(items.every((item) => item.event.vehicle_id === data.vehicle_id))
  assert.deepEqual(vehicleAlerts.vehicleTimeline(undefined), [])
  const recovered = mockFleet.createMockVehicleData('sim-006', demoMap, 21_000, start)
  assert.equal(vehicleAlerts.vehicleTimeline(recovered).at(-1).event.transition, 'recovered')
})

test('developer map preserves metric aspect ratio and prioritizes selected labels without moving anchors', () => {
  const view = fleetOverview.fitMap([100, 200, 300, 240], 800, 400)
  const origin = fleetOverview.screenPoint({ x: 100, y: 200 }, view, 800, 400)
  const east = fleetOverview.screenPoint({ x: 110, y: 200 }, view, 800, 400)
  const north = fleetOverview.screenPoint({ x: 100, y: 210 }, view, 800, 400)
  assert.ok(Math.abs((east.x - origin.x) - (origin.y - north.y)) < 1e-8)
  assert.throws(() => fleetOverview.fitMap([0, 0, 1, 1], 0, 400))
  const start = 1_793_333_000_000
  const fleet = mockFleet.createMockFleet(demoMap, 1000, start, 1000)
  const rows = fleet.entries.map((entry) => ({ ...fleetOverview.overviewVehicle(entry, undefined, demoMap, 1000), position: { x: 200, y: 220, heading: 0 } }))
  const labels = fleetOverview.markerLabels(rows, view, 800, 400, 'sim-008')
  assert.equal(labels[0].row.id, 'sim-008')
  assert.ok(labels[0].label)
  assert.deepEqual(labels[0].position, labels[1].position)
  assert.equal(fleetOverview.markerLabels([{ ...rows[0], position: { x: 1e9, y: 1e9 } }], view, 800, 400, 'sim-001')[0].label, undefined)
  const shown = labels.filter((value) => value.label)
  for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) {
    assert.ok(Math.abs(shown[i].label.x - shown[j].label.x) >= fleetOverview.markerSize.width ||
      Math.abs(shown[i].label.y - shown[j].label.y) >= fleetOverview.markerSize.height)
  }
  for (const width of [280, 320, 390, 800]) {
    const center = fleetOverview.markerLabels(rows, view, width, 300, 'sim-007')[0]
    assert.equal(center.row.id, 'sim-007')
    assert.deepEqual(center.position, { x: width / 2, y: 150 })
    assert.ok(center.label.x >= 0 && center.label.x + fleetOverview.markerSize.width <= width)
    assert.ok(Math.abs(center.label.x + fleetOverview.markerSize.width / 2 - center.position.x) >= fleetOverview.markerSize.width / 2 + 20 ||
      Math.abs(center.label.y + fleetOverview.markerSize.height / 2 - center.position.y) >= fleetOverview.markerSize.height / 2 + 20)
  }
})

test('local BEV projects metric positions heading-up without aspect distortion and freezes old locations', () => {
  const pose = { x: 100, y: 200, heading: 0 }
  assert.deepEqual(vehicleMonitor.bevPoint({ x: 100, y: 200 }, pose, 800, 400, 40), { x: 400, y: 200 })
  assert.deepEqual(vehicleMonitor.bevPoint({ x: 110, y: 200 }, pose, 800, 400, 40), { x: 400, y: 100 }, 'east-facing vehicle sees east ahead')
  assert.deepEqual(vehicleMonitor.bevPoint({ x: 100, y: 210 }, pose, 800, 400, 40), { x: 300, y: 200 }, 'north is left of east-facing car')
  const north = vehicleMonitor.bevPoint({ x: 100, y: 210 }, { ...pose, heading: Math.PI / 2 }, 800, 400, 40)
  assert.ok(Math.abs(north.x - 400) < 1e-8 && Math.abs(north.y - 100) < 1e-8)
  const reverse = vehicleMonitor.bevPoint({ x: 110, y: 200 }, { ...pose, heading: Math.PI }, 800, 400, 40)
  assert.ok(Math.abs(reverse.y - 300) < 1e-8, 'projection follows body heading, not travel direction')
  for (const range of [0, -1, NaN, Infinity]) assert.throws(() => vehicleMonitor.bevPoint(pose, pose, 800, 400, range))
  const start = 1_793_333_000_000
  const entry = mockFleet.createMockFleet(demoMap, 1000, start, 1000).entries[0]
  const row = fleetOverview.overviewVehicle(entry, undefined, demoMap, 1000)
  const fresh = vehicleMonitor.bevPose(row)
  assert.ok(fresh)
  const stale = { ...row, localizationFresh: false, position: { x: 200, y: 220, heading: 1 } }
  assert.deepEqual(vehicleMonitor.bevPose(stale, fresh), fresh, 'stale updates never move the camera')
  assert.deepEqual(vehicleMonitor.bevPose({ ...stale, online: false }, fresh), fresh)
  assert.deepEqual(vehicleMonitor.bevPose(stale), stale.position, 'initial old snapshot can be shown explicitly as old')
  assert.equal(vehicleMonitor.bevPose({ ...stale, position: undefined }, fresh), undefined, 'invalid frame/bounds cannot reuse stale geometry')
  assert.equal(vehicleMonitor.bevPose({ ...row, position: { x: 100, y: 200 } }, fresh), undefined, 'missing heading is not guessed')
})

test('passive vehicle diagnosis prioritizes faults and treats missing, stale and partial data as unknown', () => {
  const start = 1_793_333_000_000
  const entry = mockFleet.createMockFleet(demoMap, 6000, start, 6000).entries[3]
  const data = mockFleet.createMockVehicleData(entry.vehicle_id, demoMap, 6000, start)
  let checks = vehicleMonitor.vehicleHealthChecks(entry, data, 6000)
  assert.equal(checks[0].status, 'FATAL')
  assert.equal(checks.find((check) => check.key === 'chassis').status, 'ERROR')
  assert.equal(checks.find((check) => check.key === '其他检查/battery').status, 'WARN')
  checks = vehicleMonitor.vehicleHealthChecks(entry, data, 20_000)
  assert.ok(checks.every((check) => check.status === 'UNKNOWN'), 'stale values cannot remain healthy or current faults')
  delete entry.state.chassis.message.error_code
  delete entry.state.chassis.message.chassis_error_mask
  assert.equal(vehicleMonitor.vehicleHealthChecks(entry, undefined, 6000).find((check) => check.key === 'chassis').status, 'UNKNOWN')
  entry.state.chassis.message.driving_mode = 'EMERGENCY_MODE'
  assert.equal(vehicleMonitor.vehicleHealthChecks(entry, undefined, 6000).find((check) => check.key === 'chassis').status, 'ERROR')
  data.health.payload.sample.message.components_truncated = true
  assert.ok(vehicleMonitor.vehicleHealthChecks(entry, data, 6000).filter((check) =>
    check.key.startsWith('模块/') || check.key.startsWith('其他检查/')).every((check) => check.status === 'UNKNOWN'))
})

test('shared input converts normalized intent to v2 integers without enabling legacy actions', () => {
  const convert = controlInput.toV2ControlCommand
  assert.deepEqual(convert({ mode: 'low_level', steering: -0.5, throttle: 0.125, brake: 0, direction: -1 }),
    { steering: -50, throttle: 13, brake: 0, direction: -1 })
  assert.deepEqual(convert({ mode: 'high_level', action: 'stop' }),
    { steering: 0, throttle: 0, brake: 0, direction: 0 })
  assert.deepEqual(convert({ mode: 'high_level', action: 'emergency_stop' }),
    { steering: 0, throttle: 0, brake: 100, direction: 0 })
  assert.equal(convert({ mode: 'high_level', action: 'reverse' }).direction, -1)
  assert.equal(convert({ mode: 'high_level', action: 'left' }).throttle, 0)
  for (const action of ['gear_park', 'auto_enter', 'auto_exit']) {
    assert.throws(() => convert({ mode: 'high_level', action }))
  }
  for (const value of [NaN, Infinity, 1.01]) {
    assert.throws(() => convert({ mode: 'low_level', steering: value, throttle: 0, brake: 0, direction: 0 }))
  }
  assert.throws(() => convert({ mode: 'low_level', steering: 0, throttle: 0.5, brake: 0.5, direction: 1 }))
  assert.throws(() => convert({ mode: 'low_level', steering: 0, throttle: 0.0001, brake: 0.0001, direction: 1 }))
  assert.equal(v2GamepadMapping.autoEnterButton, -1)
  assert.equal(v2GamepadMapping.gearCycleButton, 6)
  assert.equal(v2GamepadMapping.requestControlButton, 7)
})

test('v2 input capability gate stops held movement instead of passing gear or mode through', async () => {
  const sent = [], states = []
  const input = new controlInput.ControlInput({
    allowVehicleActions: false, send: async (intent) => { sent.push(controlInput.toV2ControlCommand(intent)) },
    onChange: (value) => states.push(value), onError: (error) => { throw error },
  })
  try {
    input.setAvailable(true)
    input.setKeyboardEnabled(true)
    await flush()
    input.keyDown('KeyW')
    await flush()
    input.keyDown('KeyE')
    await flush()
    assert.deepEqual(sent.at(-1), { steering: 0, throttle: 0, brake: 0, direction: 0 })
    assert.equal(input.isKeyboardEnabled, false)
    assert.match(states.at(-1).message, /未开放/)
    const count = sent.length
    input.keyDown('KeyW', true)
    assert.equal(sent.length, count)
  } finally { input.setAvailable(false) }
})

test('shared gamepad uses the v2 adapter and centering neutralizes propulsion', async () => {
  const sent = []
  const input = new controlInput.ControlInput({
    allowVehicleActions: false, send: async (value) => { sent.push(controlInput.toV2ControlCommand(value)) },
    onChange: () => {}, onError: (error) => { throw error },
  })
  const monitor = new controlInput.GamepadInput(input, () => {}, () => 1)
  const pad = {
    index: 0, id: 'standard-test-pad', mapping: 'standard', connected: true,
    axes: [0, 0, 0, 0], buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
  }
  try {
    input.setAvailable(true)
    monitor.setMapping(v2GamepadMapping)
    monitor.poll([pad], true)
    monitor.confirmMapping(true)
    monitor.poll([pad], true)
    pad.axes[0] = 0.575
    pad.axes[3] = -0.575
    monitor.poll([pad], true)
    await flush()
    assert.deepEqual(sent.at(-1), { steering: 50, throttle: 50, brake: 0, direction: 1 })
    pad.axes.fill(0)
    monitor.poll([pad], true)
    await flush()
    assert.deepEqual(sent.at(-1), { steering: 0, throttle: 0, brake: 0, direction: 0 })
  } finally { input.setAvailable(false) }
})

test('camera grouping preserves pending direction, manual override and single-track compatibility', () => {
  const view = new cameraView.CameraView()
  view.gear('GEAR_DRIVE')
  view.command({ mode: 'high_level', action: 'reverse' })
  view.gear('GEAR_DRIVE')
  assert.equal(view.group, 'front')
  assert.match(view.status, /请求中/)
  view.command({ mode: 'high_level', action: 'stop' })
  view.gear(undefined)
  assert.equal(view.group, 'front')
  view.setMode('front')
  view.gear('GEAR_REVERSE')
  assert.equal(view.group, 'front')
  view.setMode('auto')
  assert.equal(view.group, 'rear')
  view.clearIntent()
  view.gear('GEAR_DRIVE')
  assert.equal(view.group, 'front')
  assert.deepEqual(cameraView.visibleCameras('front', { front: true }).map(value => value.name), ['front'])
  assert.deepEqual(cameraView.visibleCameras('front', { front: true, center: true }).map(value => value.name),
    ['left', 'center', 'right'])
  assert.deepEqual(cameraView.visibleCameras('rear', { front: true }).map(value => value.name),
    ['front'])
  assert.deepEqual(cameraView.visibleCameras('rear', { center: true, 'rear-center': true }).map(value => value.name),
    ['left', 'rear-center', 'right'])
  assert.equal(cameraView.trackCameraName('camera-rear-center'), 'rear-center')
  assert.equal(cameraView.trackCameraName('camera0'), 'front')
  assert.equal(cameraView.trackCameraName('unknown'), undefined)
})

test('Data contracts preserve unknown health, enforce vehicle identity and bounded counters', () => {
  const data = dataAPI.createPreviewData('car-test')
  assert.equal(data.can_manage, false)
  assert.equal(data.health.payload.sample.message.require_emergency_stop, null)
  assert.equal(dataAPI.healthFreshness(data, 0).fresh, true)
  assert.equal(dataAPI.healthFreshness(data, 4000).fresh, false)
  const unknown = structuredClone(data)
  unknown.health.payload.sample.source_timestamp_ms = null
  assert.equal(dataAPI.healthFreshness(unknown, 0).fresh, false)
  const truncated = structuredClone(data)
  truncated.health.payload.sample.message.components_truncated = true
  assert.equal(dataAPI.healthFreshness(truncated, 0).fresh, false)
  const future = structuredClone(data)
  future.health.payload.published_at_ms += 1000
  assert.equal(dataAPI.healthFreshness(future, 0).fresh, false)
  const mismatched = structuredClone(data)
  mismatched.events[0].vehicle_id = 'another-car'
  assert.equal(dataAPI.vehicleDataSchema.safeParse(mismatched).success, false)
  assert.equal(dataAPI.vehicleDataSchema.safeParse({ ...data, arbitrary: true }).success, false)
  const event = data.events[0]
  assert.equal(dataAPI.dataEventSchema.safeParse({ ...event, transition: 'recovered' }).success, false)
  const diagnostics = {
    schema_version: 1, type: 'vehicle_data_diagnostics', vehicle_id: 'car-test', stream_id: 'boot',
    sequence: 1, published_at_ms: 1000, store: {
      capacity: 100, outbox_retained: 80, outbox_pending: 2, inbox_retained: 10, inbox_pending: 1, faults_retained: 0,
    },
  }
  assert.equal(dataAPI.diagnosticsSchema.safeParse(diagnostics).success, true)
  diagnostics.store.outbox_pending = 81
  assert.equal(dataAPI.diagnosticsSchema.safeParse(diagnostics).success, false)
})

test('Data query generation preserves typed boundaries and unknown status', () => {
  const task = dataAPI.newDataQuery('car-test', 'map', 'target-epoch', 'target-id', 1000)
  assert.equal(task.operation, 'query')
  assert.equal(task.expires_at_ms, 61000)
  assert.notEqual(task.request_id, dataAPI.newDataQuery('car-test', 'map', 'target-epoch', 'target-id', 1000).request_id)
  assert.equal(dataAPI.dataTaskSchema.safeParse({ ...task, operation: 'safety_reset' }).success, false)
  assert.equal(dataAPI.dataTaskSchema.safeParse({ ...task, expires_at_ms: 1000 }).success, false)
  assert.throws(() => dataAPI.newDataQuery('car-test', 'map', 'bad/epoch', 'target', 1000))
  const report = { request_id: task.request_id, report_sequence: 3, status: 'unknown', reason: 'query pending', mission_result: null }
  assert.equal(dataAPI.taskReportSchema.parse(report).status, 'unknown')
})

test('Data HTTP mutations use exact persistence codes, preserve retries and expose permission failures', async () => {
  const original = globalThis.fetch
  const calls = []
  const task = dataAPI.newDataQuery('car-test', 'map', 'epoch', 'request')
  try {
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options })
      return new Response(null, { status: 202 })
    }
    await dataAPI.submitDataQuery(task, 'test-bearer')
    await dataAPI.submitDataQuery(task, 'test-bearer')
    assert.equal(calls[0].options.body, calls[1].options.body)
    assert.ok(calls[0].url.endsWith('/api/vehicles/car-test/data/tasks'))
    assert.equal(calls[0].options.headers.Authorization, 'Bearer test-bearer')
    globalThis.fetch = async () => new Response(null, { status: 204 })
    await dataAPI.acknowledgeDataEvent('car-test', 'event-1', 'test-bearer')
    await assert.rejects(() => dataAPI.submitDataQuery(task, 'test-bearer'), /持久化确认/)
    globalThis.fetch = async () => new Response('denied', { status: 403 })
    await assert.rejects(() => dataAPI.acknowledgeDataEvent('car-test', 'event-1', 'test-bearer'),
      (error) => error.status === 403)
    globalThis.fetch = async () => new Response('full', { status: 507 })
    await assert.rejects(() => dataAPI.submitDataQuery(task, 'test-bearer'), /容量已满/)
    globalThis.fetch = async () => { throw new Error('disconnected') }
    await assert.rejects(() => dataAPI.submitDataQuery(task, 'test-bearer'), /结果未知/)
    await assert.rejects(() => dataAPI.submitDataQuery({ ...task, operation: 'simulate_wait',
      parameters: { duration_ms: 1, target_request_id: null, target_client_epoch: null } }, 'test-bearer'), /只读/)
  } finally { globalThis.fetch = original }
})

test('Data fetching rejects wrong-vehicle payloads and propagates cancellation', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => Response.json(dataAPI.createPreviewData('wrong-car'))
    await assert.rejects(() => dataAPI.fetchVehicleData('car-test', 'test-bearer'), /身份不匹配/)
    globalThis.fetch = async () => new Response('{broken', { status: 200 })
    await assert.rejects(() => dataAPI.fetchVehicleData('car-test', 'test-bearer'), /JSON/)
    const controller = new AbortController()
    globalThis.fetch = async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      controller.abort()
    })

    await assert.rejects(() => dataAPI.fetchVehicleData('car-test', 'test-bearer', controller.signal),
      (error) => error.name === 'AbortError')
  } finally { globalThis.fetch = original }
})

test('Data export follows bounded cursors and never downloads mixed vehicles or incomplete pages', async () => {
  const original = globalThis.fetch
  const event = dataAPI.createPreviewData('car-test').events[0]
  const calls = []
  try {
    globalThis.fetch = async (url) => {
      calls.push(url)
      const after = new URL(url).searchParams.get('after')
      return Response.json({
        vehicle_id: 'car-test', kind: 'events', through: 2, next: after === '0' ? 1 : 2,
        has_more: after === '0',
        records: [{ cursor: after === '0' ? 1 : 2, payload: { ...event, event_id: `event-${after}` }, acknowledgement: null }],
      })

    }
    const output = await dataAPI.exportDataRecords('car-test', 'events', 'test-bearer')
    assert.equal(output.split('\n').length, 2)
    assert.ok(calls[1].endsWith('kind=events&after=1&through=2'))
    globalThis.fetch = async () => Response.json({ vehicle_id: 'car-test', kind: 'events', through: 2,
      next: 0, has_more: true, records: [] })
    await assert.rejects(() => dataAPI.exportDataRecords('car-test', 'events', 'test-bearer'), /游标/)
    globalThis.fetch = async () => Response.json({ vehicle_id: 'car-test', kind: 'events', through: 1,
      next: 1, has_more: false, records: [{ cursor: 1, payload: { ...event, vehicle_id: 'another' }, acknowledgement: null }] })
    await assert.rejects(() => dataAPI.exportDataRecords('car-test', 'events', 'test-bearer'), /身份/)
  } finally { globalThis.fetch = original }
})

test('Data requests bound stalled response bodies and preserve unknown mutation outcomes', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const original = globalThis.fetch
  let signal
  globalThis.fetch = async (_url, options) => {
    signal = options.signal
    return { ok: true, status: 202, text: () => new Promise(() => {}) }
  }
  try {
    const task = dataAPI.newDataQuery('car-test', 'map', 'epoch', 'target')
    const rejection = assert.rejects(() => dataAPI.submitDataQuery(task, 'test-bearer'), /结果未知/)
    await flush()
    context.mock.timers.tick(8000)
    await rejection
    assert.equal(signal.aborted, true)
  } finally { globalThis.fetch = original; context.mock.timers.reset() }
})

test('Data preview renders Monitor and task panels with every mutation disabled and no requests', async () => {
  const { outputFiles } = await esbuild.build({
    stdin: {
      contents: `import React from 'react'; import {renderToStaticMarkup} from 'react-dom/server';
        import Panel from './src/pages/VehicleDataPanel';
        import {MockFleetProvider} from './src/app/MockFleetProvider';
        export const render = (mode) => renderToStaticMarkup(<MockFleetProvider><Panel vehicleId="car-test" preview mode={mode} /></MockFleetProvider>);`,
      resolveDir: process.cwd(), loader: 'tsx',
    },
    bundle: true, format: 'cjs', platform: 'node', write: false, jsx: 'automatic',
  })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', outputFiles[0].text)(createRequire(import.meta.url), module, module.exports)
  const original = globalThis.fetch
  let requests = 0
  try {
    globalThis.fetch = async () => { ++requests; throw new Error('preview must not request') }
    for (const mode of ['details', 'alerts', 'tasks']) {
      const html = module.exports.render(mode)
      assert.match(html, /固定预览/)
      assert.match(html, /Monitor/)
      for (const [button] of html.matchAll(/<button\b[^>]*>/g)) assert.match(button, /disabled/)
      if (mode === 'tasks') assert.match(html, /只读查询/)
    }
    assert.equal(requests, 0)
  } finally { globalThis.fetch = original }
})

test('v2 canonical signing rejects float and conflicting pedal commands', () => {
  const payload = {
    version: 2, type: 'control', vehicle_id: 'car-test', session_id: 'session-test',
    client_instance_id: 'browser-test', receiver_instance_id: 'a'.repeat(32),
    revision: 1, sequence: 1, timestamp_ms: 1700000000000,
    command: { steering: -100, throttle: 100, brake: 0, direction: -1 },
  }
  assert.equal(new TextDecoder().decode(controlProtocol.controlSignBytes(payload)),
    `[2,"control","car-test","session-test","browser-test","${'a'.repeat(32)}",1,1,1700000000000,-100,100,0,-1]`)
  const reset = { ...controlProtocol.neutralCommand, guardian_reset: true }
  assert.match(new TextDecoder().decode(controlProtocol.controlSignBytes({ ...payload, command: reset })), /,0,0,0,0,"guardian_reset"\]$/)
  for (const extra of [{ steering: 1 }, { throttle: 1 }, { direction: 1 }, { brake: 1 },
    { gear_request: 'D', brake: 20 }, { service_brake: true, brake: 10 }, { guardian_reset: false }]) {
    assert.throws(() => controlProtocol.controlSignBytes({ ...payload, command: { ...reset, ...extra } }))
  }
  assert.throws(() => controlProtocol.controlSignBytes({ ...payload, command: { ...payload.command, throttle: 0.1 } }))
  assert.throws(() => controlProtocol.controlSignBytes({ ...payload, command: { ...payload.command, throttle: 101 } }))
  assert.throws(() => controlProtocol.controlSignBytes({ ...payload, command: { ...payload.command, brake: 1 } }))
})

function controllerFixture(renewAfter = 10000, releaseFailures = 0, timingPolicy) {
  let instanceId
  let sequence = 0
  const calls = [], publishedCommands = []
  const session = {
    session_id: 'e0dfe6c0-63ee-416d-81b1-689bf10c785d', vehicle_id: 'car-test',
    protocol_version: 2, sender_identity: 'control-e0dfe6c0-63ee-416d-81b1-689bf10c785d',
    status: 'ACTIVE',
  }

  const connection = {
    connect: async () => { calls.push('connect') },
    publish: async (body) => {
      const payload = JSON.parse(new TextDecoder().decode(body))
      sequence = payload.sequence
      publishedCommands.push(payload.command)
      calls.push('publish')
    },
    disconnect: async () => { calls.push('disconnect') },
  }
  const request = async (url, options) => {
    if (url.endsWith('/acquire')) {
      instanceId = JSON.parse(options.body).client_instance_id
      return Response.json({ session: { ...session, client_instance_id: instanceId }, token: 'test-token', renew_after_ms: renewAfter, timing_policy: timingPolicy })
    }
    if (url.endsWith('/release')) {
      calls.push('release')
      if (releaseFailures > 0) { releaseFailures--; return new Response('', { status: 400 }) }
      return Response.json({ state: 'PENDING' }, { status: 202 })
    }
    if (url.endsWith('/handover')) {
      calls.push('handover')
      return Response.json({ vehicle_id: 'car-test', session_id: session.session_id, state: 'CONFIRMED', vehicle_handover_confirmed: true })
    }
    throw new Error('Unexpected request')
  }
  const controller = new ControlSessionClient('car-test', 'http://localhost', 'test-bearer', connection, () => {}, request)
  const feedback = () => ({
    version: 2, type: 'control.feedback', vehicle_id: 'car-test', session_id: session.session_id,
    receiver_instance_id: 'a'.repeat(32), revision: 1, accepted_sequence: sequence,
    status: 'READY', reason: 'awaiting_command', last_rejection: '', simulation: true, command: null,
  })
  const accept = (data = feedback(), sender = 'vehicle-car-test') =>
    controller.acceptFeedback(sender, true, new TextEncoder().encode(JSON.stringify(data)))
  return { controller, connection, calls, publishedCommands, feedback, accept, request }
}

test('neutral release waits for an all-zero revision after in-flight motion', async () => {
  const f = controllerFixture()
  const publish = f.connection.publish
  let releaseMotion, motionStarted = false
  f.connection.publish = async body => {
    if (!motionStarted) {
      motionStarted = true
      await new Promise(resolve => { releaseMotion = resolve })
    }
    await publish(body)
  }
  try {
    await f.controller.acquire()
    f.accept()
    f.controller.setCommand({ steering: 40, throttle: 80, brake: 0, direction: 1 })
    const motion = f.controller.tick()
    while (!motionStarted) await new Promise(resolve => setImmediate(resolve))
    const neutralizing = f.controller.neutralizeAndPublish(CONTROL_TIMING.neutralizeBudgetMs)
    releaseMotion()
    await motion
    await neutralizing
    assert.deepEqual(f.publishedCommands.at(-1), { steering: 0, throttle: 0, brake: 0, direction: 0 })
  } finally { await f.controller.release() }
})

test('neutralization preserves an explicit emergency command', async () => {
  const f = controllerFixture()
  try {
    await f.controller.acquire()
    f.accept()
    f.controller.setCommand({ steering: 0, throttle: 0, brake: 100, direction: 0 })
    await f.controller.neutralizeAndPublish(CONTROL_TIMING.neutralizeBudgetMs)
    assert.deepEqual(f.publishedCommands.at(-1), { steering: 0, throttle: 0, brake: 100, direction: 0 })
  } finally { await f.controller.release() }
})

test('simulation and Cyber feedback use the same signed control lifecycle', async () => {
  // Include the deployed Cyber service's APPLIED response as well as ACCEPTED.
  for (const [simulation, status] of [[true, 'APPLIED'], [false, 'APPLIED'], [false, 'ACCEPTED']]) {
    const f = controllerFixture()
    try {
      await f.controller.acquire()
      f.accept({ ...f.feedback(), simulation })
      assert.equal(f.controller.state, 'ready')
      f.controller.setCommand({ steering: 100, throttle: 100, brake: 0, direction: 1 })
      await f.controller.tick()
      assert.ok(f.calls.includes('publish'))
      f.accept({ ...f.feedback(), simulation, status })
      assert.equal(f.controller.state, 'ready')
      assert.equal(f.controller.error, '')
      f.accept({ ...f.feedback(), simulation, status: 'LOCKED', last_rejection: 'stale_command' })
      assert.equal(f.controller.state, 'locked')
      f.accept({ ...f.feedback(), simulation })
      assert.equal(f.controller.state, 'locked')
    } finally { await f.controller.release() }
    assert.equal(f.controller.state, 'closed')
  }
})

test('Cyber feedback remains bound, strictly validated, and cannot switch backend mid-session', async () => {
  for (const invalid of [
    { simulation: 'false' }, { status: 'UNKNOWN' }, { extra: true },
    { command: { steering: 0, throttle: 100, brake: 100, direction: 1 } },
  ]) {
    const f = controllerFixture()
    try {
      await f.controller.acquire()
      f.accept({ ...f.feedback(), simulation: false }, 'vehicle-other')
      assert.equal(f.controller.state, 'connecting')
      f.accept({ ...f.feedback(), simulation: false, ...invalid })
      assert.equal(f.controller.state, 'locked')
      assert.equal(f.controller.error, 'Invalid vehicle control feedback')
    } finally { await f.controller.release() }
  }
  const f = controllerFixture()
  try {
    await f.controller.acquire()
    f.accept()
    f.accept({ ...f.feedback(), simulation: false })
    assert.equal(f.controller.state, 'locked')
    assert.match(f.controller.error, /Receiver changed/)
  } finally { await f.controller.release() }
})

test('default control HTTP transport does not bind browser fetch to the controller', async context => {
  const f = controllerFixture()
  let controller
  context.mock.method(globalThis, 'fetch', function (...args) {
    assert.notEqual(this, controller, 'native browser fetch rejects a controller receiver')
    return f.request(...args)
  })
  controller = new ControlSessionClient('car-test', 'http://localhost', 'test', f.connection, () => {})
  try {
    await controller.acquire()
    assert.equal(controller.state, 'connecting')
  } finally { await controller.release() }
})

test('acquire conflicts explain the fence and allow only an explicit retry without releasing another session', async () => {
  for (const [reason, detail] of [
    ['control lease is already held', /控制权已被占用/],
    ['previous vehicle handover is not confirmed', /上一次车辆交接尚未确认/],
    ['unexpected proxy response with private data', /^Control API: HTTP 409$/],
  ]) {
    const f = controllerFixture()
    let conflict = true
    let requests = 0
    const controller = new ControlSessionClient('car-test', 'http://localhost', 'test', f.connection, () => {},
      async (...args) => {
        requests++
        if (conflict) return new Response(reason, { status: 409 })
        return f.request(...args)
      })
    try {
      await assert.rejects(controller.acquire(), /HTTP 409/)
      assert.equal(controller.state, 'idle')
      assert.match(controller.error, detail)
      await controller.tick()
      assert.equal(requests, 1, 'conflicts must not trigger automatic retries')
      assert.deepEqual(f.calls, [], 'a rejected acquire owns no RTC connection or lease')
      conflict = false
      await controller.acquire()
      assert.equal(controller.state, 'connecting')
      assert.equal(controller.error, '')
      assert.deepEqual(f.calls, ['connect'])
    } finally { await controller.release() }
  }
})

test('a late acquire conflict cannot undo a camera safety lock', async () => {
  const f = controllerFixture()
  let rejectAcquire
  const controller = new ControlSessionClient('car-test', 'http://localhost', 'test', f.connection, () => {},
    () => new Promise(resolve => { rejectAcquire = resolve }))
  const acquiring = controller.acquire()
  const rejected = assert.rejects(acquiring, /HTTP 409/)
  while (!rejectAcquire) await new Promise(resolve => setImmediate(resolve))
  controller.setMediaReady(false)
  rejectAcquire(new Response('control lease is already held', { status: 409 }))
  await rejected
  assert.equal(controller.state, 'locked')
  controller.setMediaReady(true)
  assert.equal(controller.state, 'locked')
  assert.deepEqual(f.calls, [])
  await controller.release()
})

test('camera feed readiness needs three advancing decoded streams and clears on stall and detach', (context) => {
  let now = 1000
  context.mock.method(performance, 'now', () => now)
  context.mock.timers.enable({ apis: ['setInterval'] })
  const listeners = new Map()
  let callback, cancelled, attached = false
  const video = {
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name),
    requestVideoFrameCallback: fn => { callback = fn; return 7 },
    cancelVideoFrameCallback: id => { cancelled = id },
  }
  const frames = {}
  const stop = cameraFeed.bindCameraFeed({
    attach: () => { attached = true },
    detach: () => { attached = false },
  }, video, live => { frames.center = live })
  try {
    assert.equal(attached, true)
    assert.equal(cameraFeed.threeCamerasReady(frames), false, 'track arrival is not frame readiness')
    callback()
    frames.left = frames.right = true
    assert.equal(cameraFeed.threeCamerasReady(frames), true)
    assert.equal(listeners.has('waiting'), false, 'transient waiting must use stallBudgetMs rather than immediate stall')
    listeners.get('ended')()
    assert.equal(cameraFeed.threeCamerasReady(frames), false)
    callback()
    now += cameraFeed.CAMERA_FRAME_TIMEOUT_MS
    context.mock.timers.tick(100)
    assert.equal(cameraFeed.threeCamerasReady(frames), false)
    callback()
    assert.equal(cameraFeed.threeCamerasReady(frames), true)
    stop()
    assert.equal(cameraFeed.threeCamerasReady(frames), false)
    assert.equal(cancelled, 7)
    assert.equal(attached, false)
    assert.equal(listeners.size, 0)
    callback()
    assert.equal(cameraFeed.threeCamerasReady(frames), false, 'late callback cannot restore detached feed')
  } finally { stop(); context.mock.timers.reset() }
})

test('bindCameraFeed requires frame callback when requested and ignores frozen rtpTimestamp metadata', async (context) => {
  let now = 1000
  context.mock.method(performance, 'now', () => now)
  context.mock.timers.enable({ apis: ['setInterval'] })
  const listeners = new Map()
  const videoNoCallback = {
    readyState: 4,
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name),
  }
  const fallbackStates = []
  const stopNoCb = cameraFeed.bindCameraFeed({ attach: () => {}, detach: () => {} }, videoNoCallback,
    live => fallbackStates.push(live), { requireFrameCallback: true })
  try {
    listeners.get('timeupdate')?.()
    assert.deepEqual(fallbackStates, [])
  } finally { stopNoCb() }

  let callback
  const videoWithMeta = {
    addEventListener: () => {},
    removeEventListener: () => {},
    requestVideoFrameCallback: fn => { callback = fn; return 1 },
    cancelVideoFrameCallback: () => {},
  }
  const metaStates = []
  const stopMeta = cameraFeed.bindCameraFeed({ attach: () => {}, detach: () => {} }, videoWithMeta,
    live => metaStates.push(live), { requireFrameCallback: true })
  try {
    callback(now, { rtpTimestamp: 100, presentedFrames: 1 })
    assert.deepEqual(metaStates, [true])
    now += cameraFeed.CAMERA_FRAME_TIMEOUT_MS - 100
    callback(now, { rtpTimestamp: 100, presentedFrames: 1 })
    now += 150
    context.mock.timers.tick(100)
    assert.deepEqual(metaStates, [true, false], 'frozen rtpTimestamp must not extend frame liveness')
    callback(now, { rtpTimestamp: 101, presentedFrames: 2 })
    assert.deepEqual(metaStates, [true, false, true])
  } finally { stopMeta(); context.mock.timers.reset() }
})

test('bindCameraFeed adapts stall budget from measured frame interval EMA and emits stats', (context) => {
  let now = 1000
  context.mock.method(performance, 'now', () => now)
  context.mock.timers.enable({ apis: ['setInterval'] })
  let callback
  const video = {
    addEventListener: () => {},
    removeEventListener: () => {},
    requestVideoFrameCallback: fn => { callback = fn; return 1 },
    cancelVideoFrameCallback: () => {},
  }
  const states = []
  const statsLog = []
  const stop = cameraFeed.bindCameraFeed({ attach: () => {}, detach: () => {} }, video,
    live => states.push(live), { requireFrameCallback: true, onStats: s => statsLog.push(s) })
  try {
    assert.equal(cameraFeed.adaptiveFrameStallMs(33, 2), cameraFeed.CAMERA_FRAME_TIMEOUT_MS)
    assert.equal(cameraFeed.adaptiveFrameStallMs(33, 5), 900)
    assert.equal(cameraFeed.adaptiveFrameStallMs(120, 5), 900)
    assert.equal(cameraFeed.adaptiveFrameStallMs(200, 5), 1200)
    assert.equal(cameraFeed.adaptiveFrameStallMs(500, 5), cameraFeed.CAMERA_FRAME_TIMEOUT_MS)

    callback(now, { rtpTimestamp: 1 })
    for (let i = 2; i <= 5; i++) {
      now += 200
      callback(now, { rtpTimestamp: i })
    }
    now += 1250
    context.mock.timers.tick(100)
    assert.deepEqual(states, [true, false], '5fps stream with 200ms EMA should detect stall around 1200ms instead of waiting 1500ms')
    assert.ok(statsLog.length >= 1 && statsLog.at(-1).stallBudgetMs === 1200 && statsLog.at(-1).emaIntervalMs === 200)
  } finally { stop(); context.mock.timers.reset() }
})

test('bindCameraFeed reports advancing frames and rejects excessive local residence', (context) => {
  let now = 2_000
  context.mock.method(performance, 'now', () => now)
  context.mock.timers.enable({ apis: ['setInterval'] })
  let callback
  const video = {
    addEventListener: () => {},
    removeEventListener: () => {},
    requestVideoFrameCallback: fn => { callback = fn; return 1 },
    cancelVideoFrameCallback: () => {},
  }
  const states = []
  const statsLog = []
  const progress = []
  const stop = cameraFeed.bindCameraFeed({ attach: () => {}, detach: () => {} }, video,
    live => states.push(live), {
      requireFrameCallback: true,
      maxResidenceMs: 400,
      onFrame: timestamp => progress.push(timestamp),
      onStats: s => statsLog.push(s),
    })
  try {
    callback(now, { rtpTimestamp: 1, receiveTime: now - 50, presentationTime: now })
    assert.deepEqual(states, [true])
    callback(now, { rtpTimestamp: 2, receiveTime: now - 50, presentationTime: now })
    callback(now, { rtpTimestamp: 2, receiveTime: now - 50, presentationTime: now })
    assert.deepEqual(progress, [1, 2], 'unchanged RTP timestamps do not signal recovery progress')

    now += 1500
    callback(now, { rtpTimestamp: 3, receiveTime: now - 450, presentationTime: now - 100 })
    context.mock.timers.tick(100)
    assert.deepEqual(states, [true, false])
    assert.equal(statsLog.at(-1).lastResidenceMs, 450)
    assert.deepEqual(progress, [1, 2], 'late callbacks cannot signal recovery progress')

    callback(now, { rtpTimestamp: 4, receiveTime: now - 40, presentationTime: now })
    assert.deepEqual(states, [true, false, true])
    assert.deepEqual(progress, [1, 2, 4])
  } finally { stop(); context.mock.restoreAll(); context.mock.timers.reset() }
})

test('camera hook separates transport and fresh frames and ignores old Room events', async () => {
  const harness = { states: [], effects: [], rooms: [], current: true }
  globalThis.__videoHookHarness = harness
  const originalAdd = window.addEventListener
  const originalRemove = window.removeEventListener
  window.addEventListener = () => {}
  window.removeEventListener = () => {}
  const tracks = Object.fromEntries(['left', 'center', 'right'].map(name => [name, { kind: 'video' }]))
  const participant = { identity: 'vehicle-car-test', trackPublications: new Map() }
  for (const [name, track] of Object.entries(tracks)) {
    const pub = { trackName: `camera-${name}`, trackSid: name, track, isMuted: false, setSubscribed() {} }
    participant.trackPublications.set(name, pub)
  }
  harness.participant = participant
  const bundle = await esbuild.build({
    entryPoints: ['src/hooks/use-driving-cameras.ts'], bundle: true, format: 'esm', platform: 'node', write: false,
    plugins: [{
      name: 'video-hook-fakes',
      setup(build) {
        build.onResolve({ filter: /^(react|livekit-client)$|\/viewing-lifecycle$/ }, args =>
          ({ path: args.path, namespace: 'video-test' }))
        build.onLoad({ filter: /.*/, namespace: 'video-test' }, args => {
          if (args.path === 'react') return { contents: `
            export const useCallback = fn => fn
            export const useRef = value => ({ current: value })
            export const useState = value => {
              const h = globalThis.__videoHookHarness, i = h.states.length
              h.states.push(value)
              return [value, next => { h.states[i] = typeof next === 'function' ? next(h.states[i]) : next }]
            }
            export const useEffect = fn => { globalThis.__videoHookHarness.effects.push(fn) }
          `, loader: 'js' }
          if (args.path === 'livekit-client') return { contents: `
            export const DataPacket_Kind = { RELIABLE: 0, LOSSY: 1 }
            export const Track = { Kind: { Video: 'video' } }
            export const DisconnectReason = { CLIENT_INITIATED: 1, DUPLICATE_IDENTITY: 2,
              PARTICIPANT_REMOVED: 4, ROOM_DELETED: 5, ROOM_CLOSED: 10 }
            export const RoomEvent = Object.fromEntries(
              ['TrackPublished','TrackSubscribed','TrackUnsubscribed','TrackMuted','TrackUnmuted',
               'DataReceived','ParticipantDisconnected','TrackSubscriptionFailed','Reconnecting','SignalReconnecting','Reconnected','Disconnected'].map(v => [v, v]))
            export class Room {
              constructor() {
                this.handlers = {}
                const participant = globalThis.__videoHookHarness.participant
                this.remoteParticipants = new Map([[participant.identity, participant]])
                globalThis.__videoHookHarness.rooms.push(this)
              }
              on(event, handler) { this.handlers[event] = handler }
              emit(event, ...args) { this.handlers[event]?.(...args) }
              async connect() {}
              disconnect() {}
              removeAllListeners() { this.handlers = {} }
            }
          `, loader: 'js' }
          return { contents: `
            export class ViewingLifecycle {
              constructor(options) { this.options = options; globalThis.__videoHookHarness.lifecycle = this }
              get active() { return globalThis.__videoHookHarness.current }
              async start() {
                const h = globalThis.__videoHookHarness
                this.observer = this.options.createObserver('token', {
                  current: () => h.current,
                  reconnecting: () => { if (h.current) { this.connected = false; this.options.onRecovering() } },
                  reconnected: () => { if (h.current) { this.connected = true; this.options.onConnected('viewing-session') } },
                  disconnected: terminal => { h.terminal = terminal },
                })
                await this.observer.connect()
                this.connected = true
                this.options.onConnected('viewing-session')
              }
              frameRendered() { globalThis.__videoHookHarness.progress = (globalThis.__videoHookHarness.progress || 0) + 1 }
              stop() {}
              fail() {}
            }
          `, loader: 'js' }
        })
      },
    }],
  })
  let cleanup
  try {
    const module = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`)
    const cameras = module.useDrivingCameras('car-test', 'test-bearer', true)
    cleanup = harness.effects[0]()
    await new Promise(resolve => setImmediate(resolve))
    const room = harness.rooms[0]
    assert.equal(harness.states[3], true)
    assert.equal(harness.states[9], 'viewing-session')
    const state = mockFleet.createMockFleet(demoMap, 0, Date.now(), 0).entries[0].state
    state.vehicle_id = 'car-test'
    const body = new TextEncoder().encode(JSON.stringify({ type: 'vehicle.state', schema_version: 2, telemetry: state }))
    const send = (sender = participant, kind = 0, topic = 'vehicle.state') => room.emit('DataReceived', body, sender, kind, topic)
    send({ ...participant, identity: 'vehicle-other' })
    send({ ...participant })
    send(participant, 1)
    send(participant, 0, 'vehicle.control.feedback.v2')
    assert.equal(harness.states[8], undefined)
    send()
    const initialState = harness.states[8]
    assert.equal(initialState.telemetry.chassis.message.throttle_percentage, 10)
    send()
    assert.equal(harness.states[8], initialState)
    room.emit('ParticipantDisconnected', participant)
    assert.equal(harness.states[8], undefined)
    send()
    assert.ok(harness.states[8])
    const corridors = () => harness.states[10]
    const sendCorridor = (sequence, sender = participant) => {
      for (const fragment of corridorFragments(corridorBody({ vehicle_id: 'car-test', sequence }))) {
        room.emit('DataReceived', corridorBytes(fragment), sender, 1, CORRIDOR_TOPIC)
      }
    }
    sendCorridor(1, { ...participant })
    assert.deepEqual(corridors(), {}, 'only the current vehicle participant may publish corridors')
    sendCorridor(1)
    assert.equal(corridors().center.body.sequence, 1)
    assert.equal(harness.states[8].telemetry.chassis.message.throttle_percentage, 10)
    assert.deepEqual(harness.states[2], {}, 'corridor data cannot mark a camera live')
    cameras.reportProgress('left', tracks.left)
    assert.equal(harness.states[2].left, tracks.left)
    room.emit('SignalReconnecting')
    assert.equal(harness.states[5], true)
    assert.equal(harness.states[3], true, 'signal-only interruption keeps media connected')
    room.emit('Reconnecting')
    send()
    assert.equal(harness.states[8], undefined, 'reconnecting must clear and ignore measurements')
    assert.equal(harness.states[3], false)
    assert.deepEqual(harness.states[2], {})
    assert.deepEqual(corridors(), {}, 'reconnecting clears corridor overlays')
    sendCorridor(1)
    assert.deepEqual(corridors(), {}, 'corridors are ignored while reconnecting')
    for (const [name, track] of Object.entries(tracks)) cameras.reportProgress(name, track)
    room.emit('Reconnected')
    assert.equal(harness.states[3], true, 'transport can recover before camera frames')
    assert.deepEqual(harness.states[2], {}, 'in-reconnect frames do not count')
    sendCorridor(1)
    assert.deepEqual(corridors(), {}, 'previous sequence cannot reappear after reconnect')
    sendCorridor(2)
    assert.equal(corridors().center.body.sequence, 2, 'new corridor resumes after reconnect')
    room.emit('ParticipantDisconnected', participant)
    assert.deepEqual(corridors(), {}, 'publisher departure clears its overlays')
    cameras.reportProgress('left', tracks.left)
    assert.deepEqual(harness.states[2], { left: tracks.left })
    cameras.reportProgress('center', {})
    assert.deepEqual(harness.states[2], { left: tracks.left }, 'old track cannot restore frames')
    room.emit('Disconnected', 4)
    assert.equal(harness.terminal, true, 'server removal is terminal')
    room.emit('Reconnecting')
    harness.current = false
    room.emit('Reconnected')
    send()
    assert.equal(harness.states[8], undefined)
    sendCorridor(3)
    assert.deepEqual(corridors(), {}, 'retired Room cannot restore corridor overlays')
    for (const [name, track] of Object.entries(tracks)) cameras.reportProgress(name, track)
    assert.deepEqual(harness.states[2], {}, 'stale Room events cannot restore frames')
  } finally {
    cleanup?.()
    window.addEventListener = originalAdd
    window.removeEventListener = originalRemove
    delete globalThis.__videoHookHarness
  }
})

test('control and frame deadlines follow a custom build of timing.json', async () => {
  const config = structuredClone(createRequire(import.meta.url)('../../teleop-gateway/internal/gateway/timing.json'))
  config.control.ack_budget_ms = 850
  config.camera.maxCaptureAgeMs = 700
  config.camera.maxStallMs = 1100
  const { outputFiles } = await esbuild.build({
    stdin: {
      contents: `export * from './control-timing'; export * from './bench-camera'; export * from './camera-feed'`,
      resolveDir: new URL('../src/lib/', import.meta.url).pathname,
    },
    bundle: true, format: 'esm', write: false,
    plugins: [{
      name: 'test-timing',
      setup(build) {
        build.onLoad({ filter: /\/timing\.json$/ }, () => ({ contents: JSON.stringify(config), loader: 'json' }))
      },
    }],
  })
  const custom = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
  assert.equal(custom.resolveControlTiming().ackBudgetMs, 850)
  assert.equal(custom.resolveControlTiming({ ack_budget_ms: 600 }).ackBudgetMs, 600)
  assert.equal(custom.adaptiveFrameStallMs(500, 5), 1100)
  const clock = { started: 0, received: 0, elapsed_ms: 1000 }
  assert.equal(custom.captureDeadline(clock, 302, 0), 0)
  assert.ok(custom.captureDeadline(clock, 303, 0) > 0)
})

test('CONTROL_TIMING obeys strict ordering and resolveControlTiming clamps server timing_policy', async () => {
  const { resolveControlTiming } = await loadBundle('control-timing')
  assert.deepEqual(resolveControlTiming(), {
    tickMs: 50,
    ackBudgetMs: 1500,
    feedbackTimeoutMs: 1500,
    rtcReconnectGraceMs: 1200,
    mediaPauseGraceMs: 5000,
  })
  assert.equal(CONTROL_TIMING.sendBudgetMs, 255)
  assert.equal(CONTROL_TIMING.initialFeedbackTimeoutMs, 5000)
  const legacy = resolveControlTiming({ ack_budget_ms: 600, feedback_timeout_ms: 1000 })
  assert.equal(legacy.ackBudgetMs, 600)
  assert.equal(legacy.feedbackTimeoutMs, 1000)
  assert.ok(CONTROL_TIMING.tickMs < 300)
  assert.ok(300 < CONTROL_TIMING.rtcReconnectGraceMs)
  assert.ok(CONTROL_TIMING.rtcReconnectGraceMs < 1500)
  assert.ok(1500 < CONTROL_TIMING.mediaPauseGraceMs)

  const custom = resolveControlTiming({
    control_tick_ms: 40,
    watchdog_pause_ms: 250,
    watchdog_lock_ms: 1400,
    rtc_reconnect_grace_ms: 1100,
    media_pause_grace_ms: 4000,
    ack_budget_ms: 500,
    feedback_timeout_ms: 900,
  })
  assert.deepEqual(custom, {
    tickMs: 40,
    ackBudgetMs: 500,
    feedbackTimeoutMs: 900,
    rtcReconnectGraceMs: 1100,
    mediaPauseGraceMs: 4000,
  })
  const clamped = resolveControlTiming({
    control_tick_ms: 5,
    watchdog_pause_ms: 5000,
    watchdog_lock_ms: 99999,
    rtc_reconnect_grace_ms: 99999,
    media_pause_grace_ms: 99999,
  })
  assert.equal(clamped.tickMs, 20)
  assert.equal(clamped.mediaPauseGraceMs, 10_000)
  assert.ok(clamped.rtcReconnectGraceMs < 3000)
})

test('video loss fences v2 control and restored frames cannot rearm the session', async () => {
  const blocked = controllerFixture()
  blocked.controller.setMediaReady(false)
  await assert.rejects(blocked.controller.acquire(), /camera feeds/)
  assert.deepEqual(blocked.calls, [])
  const f = controllerFixture()
  await f.controller.acquire()
  f.accept()
  f.controller.setCommand({ steering: 0, throttle: 100, brake: 0, direction: 1 })
  f.controller.setMediaReady(false)
  assert.equal(f.controller.state, 'locked')
  await f.controller.tick()
  assert.equal(f.calls.includes('publish'), false)
  f.controller.setMediaReady(true)
  f.accept()
  assert.equal(f.controller.state, 'locked')
  assert.throws(() => f.controller.setCommand(controlProtocol.neutralCommand))
  await f.controller.release()
})

test('video loss during connection cannot be overwritten by late RTC completion', async () => {
  const f = controllerFixture()
  let complete
  f.connection.connect = () => new Promise(resolve => { complete = resolve })
  const acquiring = f.controller.acquire()
  while (!complete) await new Promise(resolve => setImmediate(resolve))
  f.controller.setMediaReady(false)
  complete()
  await acquiring
  assert.equal(f.controller.state, 'locked')
  f.controller.setMediaReady(true)
  f.accept()
  assert.equal(f.controller.state, 'locked')
  await f.controller.release()
})

test('controller requires bound feedback, signs commands, and fences switching through release', async () => {
  const f = controllerFixture()
  await f.controller.acquire()
  try {
    assert.throws(() => f.controller.setCommand(controlProtocol.neutralCommand))
    f.accept(f.feedback(), 'vehicle-another')
    assert.equal(f.controller.state, 'connecting')
    f.accept()
    assert.equal(f.controller.state, 'ready')
    f.controller.setCommand({ steering: 0, throttle: 100, brake: 0, direction: 1 })
    await f.controller.tick()
    assert.ok(f.calls.includes('publish'))
    f.accept({ ...f.feedback(), receiver_instance_id: 'b'.repeat(32) })
    assert.equal(f.controller.state, 'locked')
    f.accept()
    assert.equal(f.controller.state, 'locked', 'feedback must not silently rearm')
    await f.controller.release()
    assert.equal(f.controller.state, 'closed')
    assert.ok(f.calls.indexOf('disconnect') < f.calls.indexOf('release'))
    assert.ok(f.calls.indexOf('release') < f.calls.indexOf('handover'))
  } finally { await f.controller.release() }
})

test('offline release stays pending until the receiver finishes handover', async () => {
  const f = controllerFixture()
  let offline = false
  const client = new ControlSessionClient('car-test', 'http://localhost', 'test-bearer', f.connection, () => {},
    async (url, options) => {
      if (offline) throw new TypeError('offline')
      return f.request(url, options)
    })
  await client.acquire()
  offline = true
  client.fail('Control RTC reconnection timed out', 'authority_or_feedback_timeout')
  await assert.rejects(client.release())
  assert.equal(client.state, 'pending')
  await assert.rejects(client.refreshHandover())
  offline = false
  assert.equal(await client.refreshHandover(), true)
  assert.equal(client.state, 'closed')
  assert.equal(f.calls.filter(call => call === 'connect').length, 1)
  assert.equal(f.calls.includes('release'), false)
})

test('a browser left pending observes a later vehicle confirmation without issuing another release', async () => {
  const f = controllerFixture()
  let handoverResponse = () => new Response('', { status: 503 })
  let releaseCount = 0
  const client = new ControlSessionClient('car-test', 'http://localhost', 'test-bearer', f.connection, () => {},
    async (url, options) => {
      if (url.endsWith('/handover')) return handoverResponse()
      if (url.endsWith('/release')) releaseCount++
      return f.request(url, options)
    })
  await client.acquire()
  await assert.rejects(client.release())
  assert.equal(client.state, 'pending')
  const result = { vehicle_id: 'car-test', session_id: f.feedback().session_id, state: 'PENDING', vehicle_handover_confirmed: false }
  handoverResponse = () => Response.json(result)
  assert.equal(await client.refreshHandover(), false)
  result.state = 'CONFIRMED'
  result.vehicle_handover_confirmed = true
  result.session_id = 'different-session'
  assert.equal(await client.refreshHandover(), false)
  result.session_id = f.feedback().session_id
  assert.equal(await client.refreshHandover(), true)
  assert.equal(client.state, 'closed')
  assert.equal(client.cleanupError, '')
  assert.equal(releaseCount, 1)
})

test('stalled RTC disconnect still releases control through Gateway', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const f = controllerFixture()
  await f.controller.acquire()
  f.accept()
  f.connection.disconnect = () => new Promise(() => {})
  const releasing = f.controller.release()
  await new Promise(resolve => setImmediate(resolve))
  context.mock.timers.tick(CONTROL_TIMING.rtcDisconnectBudgetMs)
  await releasing
  assert.ok(f.calls.includes('release'))
  assert.match(f.controller.cleanupError, /disconnect failed/)
  assert.equal(f.controller.state, 'closed')
  context.mock.timers.reset()
})

test('release during in-flight connection cannot leave a connected controller behind', async () => {
  const f = controllerFixture()
  let connected
  const waiting = new Promise((resolve) => { connected = resolve })
  f.connection.connect = async () => { await waiting; f.calls.push('late-connect') }
  const acquiring = f.controller.acquire()
  while (f.controller.state !== 'connecting') await new Promise((resolve) => setTimeout(resolve, 1))
  await f.controller.release()
  connected()
  await acquiring
  assert.equal(f.calls.at(-1), 'disconnect')
  assert.equal(f.controller.state, 'closed')
})

test('stale feedback and stalled publication latch control off without queuing commands', async (context) => {
  let now = 1000
  context.mock.method(performance, 'now', () => now)
  const f = controllerFixture()
  await f.controller.acquire()
  f.accept()
  let finish
  let publishing = false
  f.connection.publish = async () => {
    publishing = true
    await new Promise((resolve) => { finish = resolve })
  }
  const sending = f.controller.tick()
  while (!publishing) await new Promise((resolve) => setImmediate(resolve))
  now += 300
  await f.controller.tick()
  assert.equal(f.controller.state, 'locked')
  assert.match(f.controller.error, /stalled/)
  finish()
  await sending
  f.accept()
  assert.equal(f.controller.state, 'locked')
  await f.controller.release()
  const second = controllerFixture()
  await second.controller.acquire()
  second.accept()
  now += CONTROL_TIMING.feedbackTimeoutMs + 1
  await second.controller.tick()
  assert.equal(second.controller.state, 'locked')
  assert.match(second.controller.error, /feedback timed out/)
  await second.controller.release()
})

test('control acquire timeout covers stalled response bodies', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let requested = false
  const controller = new ControlSessionClient('car-test', 'http://localhost', 'test', {
    connect: async () => {}, publish: async () => {}, disconnect: async () => {},
  }, () => {}, async () => {
    requested = true
    return { ok: true, status: 200, json: () => new Promise(() => {}) }
  })
  try {
    const acquiring = controller.acquire()
    const rejection = assert.rejects(acquiring, /timed out/)
    while (!requested) await new Promise((resolve) => setImmediate(resolve))
    context.mock.timers.tick(CONTROL_TIMING.apiTimeoutMs)
    await rejection
    assert.equal(controller.state, 'locked')
    await controller.release()
    assert.equal(controller.state, 'closed', 'failed acquire must not strand the local target')
  } finally { context.mock.timers.reset() }
})

test('centering the stick while signing prevents publication of stale throttle', async (context) => {
  const f = controllerFixture()
  await f.controller.acquire()
  f.accept()
  const sign = crypto.subtle.sign.bind(crypto.subtle)
  let signing = false
  let finish
  context.mock.method(crypto.subtle, 'sign', async (...args) => {
    const signature = await sign(...args)
    signing = true
    await new Promise((resolve) => { finish = resolve })
    return signature
  })
  f.controller.setCommand({ steering: 0, throttle: 100, brake: 0, direction: 1 })
  const sending = f.controller.tick()
  while (!signing) await new Promise((resolve) => setImmediate(resolve))
  f.controller.setCommand(controlProtocol.neutralCommand)
  finish()
  await sending
  assert.equal(f.calls.includes('publish'), false)
  await f.controller.release()
})

test('repeated identical input samples do not cancel an in-flight signature', async context => {
  const f = controllerFixture()
  await f.controller.acquire()
  f.accept()
  const sign = crypto.subtle.sign.bind(crypto.subtle)
  let signing = false, finish
  context.mock.method(crypto.subtle, 'sign', async (...args) => {
    const signature = await sign(...args)
    signing = true
    await new Promise(resolve => { finish = resolve })
    return signature
  })
  const command = { steering: 0, throttle: 100, brake: 0, direction: 1 }
  f.controller.setCommand(command)
  const sending = f.controller.tick()
  while (!signing) await new Promise(resolve => setImmediate(resolve))
  f.controller.setCommand({ ...command })
  finish()
  await sending
  assert.equal(f.calls.includes('publish'), true)
  await f.controller.release()
})

test('sign completion enforces the exact send deadline without an intervening tick', async context => {
  let now = 1000
  context.mock.method(performance, 'now', () => now)
  const sign = crypto.subtle.sign.bind(crypto.subtle)
  let delay = 0
  context.mock.method(crypto.subtle, 'sign', async (...args) => {
    const signature = await sign(...args)
    now += delay
    return signature
  })
  for (delay of [CONTROL_TIMING.sendBudgetMs - 1, CONTROL_TIMING.sendBudgetMs, CONTROL_TIMING.sendBudgetMs + 50]) {
    const f = controllerFixture()
    try {
      await f.controller.acquire()
      f.accept()
      await f.controller.tick()
      assert.equal(f.calls.includes('publish'), delay < CONTROL_TIMING.sendBudgetMs)
      assert.equal(f.controller.state, delay < CONTROL_TIMING.sendBudgetMs ? 'ready' : 'locked')
      if (delay >= CONTROL_TIMING.sendBudgetMs) {
        assert.match(f.controller.error, /stalled/)
        assert.ok(f.calls.includes('disconnect'))
      }
    } finally { await f.controller.release() }
  }
})

test('sign completion checks lease and feedback deadlines before enqueue', async context => {
  let now = 1000, delay = 0
  context.mock.method(performance, 'now', () => now)
  const sign = crypto.subtle.sign.bind(crypto.subtle)
  context.mock.method(crypto.subtle, 'sign', async (...args) => {
    const signature = await sign(...args)
    now += delay
    return signature
  })
  for (const [renewAfter, elapsed] of [[200, 400], [10000, CONTROL_TIMING.feedbackTimeoutMs + 1]]) {
    const f = controllerFixture(renewAfter)
    try {
      await f.controller.acquire()
      f.accept()
      delay = elapsed
      await f.controller.tick()
      assert.equal(f.calls.includes('publish'), false)
      assert.match(f.controller.error, /lease or vehicle feedback timed out/)
    } finally { await f.controller.release() }
  }
})

test('late publication completion locks and disconnects before a timer gets to run', async context => {
  let now = 1000
  context.mock.method(performance, 'now', () => now)
  const f = controllerFixture()
  const publish = f.connection.publish
  f.connection.publish = async body => { await publish(body); now += CONTROL_TIMING.sendBudgetMs }
  try {
    await f.controller.acquire()
    f.accept()
    await f.controller.tick()
    assert.equal(f.controller.state, 'locked')
    assert.match(f.controller.error, /stalled/)
    assert.equal(f.calls.filter(call => call === 'publish').length, 1)
    assert.ok(f.calls.includes('disconnect'))
  } finally { await f.controller.release() }
})

test('superseded signatures leave unique sequence gaps without creating ACK debt', async context => {
  const f = controllerFixture()
  const sign = crypto.subtle.sign.bind(crypto.subtle)
  let supersede = true, throttle = 0
  context.mock.method(crypto.subtle, 'sign', async (...args) => {
    const signature = await sign(...args)
    if (supersede) {
      throttle = throttle ? 0 : 1
      f.controller.setCommand({ steering: 0, throttle, brake: 0, direction: 1 })
    }
    return signature
  })
  try {
    await f.controller.acquire()
    f.accept()
    for (let i = 0; i < 7; i++) await f.controller.tick()
    assert.equal(f.calls.includes('publish'), false)
    f.accept()
    assert.equal(f.controller.state, 'ready')
    supersede = false
    await f.controller.tick()
    assert.equal(f.feedback().accepted_sequence, 8)
    f.accept()
    assert.equal(f.controller.state, 'ready')
    assert.equal(f.controller.diagnostics.filter(event => event.event === 'superseded').length, 7)
    assert.equal(f.controller.diagnostics.at(-1).pending_commands, 0)
  } finally { await f.controller.release() }
})

test('feedback cannot acknowledge a signature that was never dispatched', async context => {
  const f = controllerFixture()
  const sign = crypto.subtle.sign.bind(crypto.subtle)
  context.mock.method(crypto.subtle, 'sign', async (...args) => {
    const signature = await sign(...args)
    f.controller.setCommand({ steering: 1, throttle: 0, brake: 0, direction: 0 })
    return signature
  })
  try {
    await f.controller.acquire()
    f.accept()
    await f.controller.tick()
    f.accept({ ...f.feedback(), accepted_sequence: 1 })
    assert.equal(f.controller.state, 'locked')
    assert.equal(f.controller.error, 'Unexpected control acknowledgement')
  } finally { await f.controller.release() }
})

function latencyClock(t) {
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  t.mock.timers.enable({ apis: ['setInterval'] })
  return ms => { now += ms }
}

test('the oldest unacknowledged command reaches its deadline at 1500 ms despite fresh feedback', async t => {
  const advance = latencyClock(t)
  const f = controllerFixture()
  const c = f.controller
  t.after(() => c.release())
  await c.acquire()
  f.accept()
  await c.tick()
  advance(1499)
  f.accept({ ...f.feedback(), accepted_sequence: 0 })
  assert.equal(c.state, 'ready')
  assert.deepEqual(c.messageLatency(performance.now()), { ageMs: 1499, overdue: false })
  advance(1)
  assert.deepEqual(c.messageLatency(performance.now()), { ageMs: 1500, overdue: true })
  f.accept()
  assert.equal(c.state, 'locked', 'an ACK at the deadline cannot revive a pending command')
  assert.equal(c.diagnostics.at(-1).fault_code, 'ack_timeout')
})

test('the ongoing feedback deadline uses 1500 ms even with no pending commands', async t => {
  const advance = latencyClock(t)
  const f = controllerFixture()
  const c = f.controller
  t.after(() => c.release())
  await c.acquire()
  f.accept()
  advance(1499)
  assert.deepEqual(c.messageLatency(performance.now()), { ageMs: 1499, overdue: false })
  advance(1)
  assert.deepEqual(c.messageLatency(performance.now()), { ageMs: 1500, overdue: true })
  await c.tick()
  assert.equal(c.state, 'locked')
  assert.equal(c.diagnostics.at(-1).fault_code, 'authority_or_feedback_timeout')
  assert.ok(!f.calls.includes('publish'))
})

test('control latency only reads the active 1.1.4 clocks and repeated feedback cannot hide pending ACKs', async t => {
  const advance = latencyClock(t)
  const f = controllerFixture(10000, 0, { ack_budget_ms: 500 })
  const c = f.controller
  const read = () => c.messageLatency(performance.now())
  t.after(() => c.release())
  assert.equal(read(), undefined)
  await c.acquire()
  advance(350)
  assert.deepEqual(read(), { ageMs: 350, overdue: false }, 'first feedback has its own budget')
  f.accept()
  advance(40)
  assert.deepEqual(read(), { ageMs: 40, overdue: false })
  await c.tick()
  advance(30)
  f.accept({ ...f.feedback(), accepted_sequence: 0 })
  assert.deepEqual(read(), { ageMs: 30, overdue: false }, 'oldest pending dispatch is still outstanding')
  await c.tick()
  advance(270)
  f.accept({ ...f.feedback(), accepted_sequence: 0 })
  assert.deepEqual(read(), { ageMs: 300, overdue: false }, '1.1.4 has no browser pause at 300 ms')
  f.accept({ ...f.feedback(), accepted_sequence: 1 })
  assert.deepEqual(read(), { ageMs: 270, overdue: false }, 'partial ACK leaves the second dispatch pending')
  advance(229)
  assert.deepEqual(read(), { ageMs: 499, overdue: false })
  advance(1)
  const before = c.diagnostics
  assert.deepEqual(read(), { ageMs: 500, overdue: true })
  assert.deepEqual(c.diagnostics, before)
  assert.equal(c.state, 'ready', 'display reads do not run the watchdog')
  await c.tick()
  assert.equal(c.diagnostics.at(-1).fault_code, 'ack_timeout')
  assert.equal(read(), undefined)
})

test('first feedback latency matches the strict 1.1.4 deadline and clears on release', async t => {
  const advance = latencyClock(t)
  const { controller } = controllerFixture()
  await controller.acquire()
  advance(CONTROL_TIMING.initialFeedbackTimeoutMs)
  assert.deepEqual(controller.messageLatency(performance.now()), { ageMs: CONTROL_TIMING.initialFeedbackTimeoutMs, overdue: false })
  await controller.tick()
  assert.equal(controller.state, 'connecting')
  advance(1)
  assert.deepEqual(controller.messageLatency(performance.now()), { ageMs: CONTROL_TIMING.initialFeedbackTimeoutMs + 1, overdue: true })
  await controller.tick()
  assert.equal(controller.diagnostics.at(-1).fault_code, 'authority_or_feedback_timeout')
  await controller.release()
  assert.equal(controller.messageLatency(performance.now()), undefined)
})

test('control latency respects the feedback budget and reconnect grace without resetting either clock', async t => {
  const advance = latencyClock(t)
  const f = controllerFixture(10000, 0, { ack_budget_ms: 600, feedback_timeout_ms: 700, rtc_reconnect_grace_ms: 900 })
  const c = f.controller
  const read = () => c.messageLatency(performance.now())
  t.after(() => c.release())
  await c.acquire()
  f.accept()
  advance(699)
  assert.deepEqual(read(), { ageMs: 699, overdue: false })
  advance(1)
  assert.deepEqual(read(), { ageMs: 700, overdue: true })
  assert.equal(c.state, 'ready')
  c.setRtcReconnecting(true)
  advance(999) // Reconnect grace is clamped to the 1000 ms pause threshold.
  assert.deepEqual(read(), { ageMs: 1699, overdue: false })
  advance(1)
  assert.deepEqual(read(), { ageMs: 1700, overdue: true })
  await c.tick()
  assert.equal(c.state, 'locked')
  assert.match(c.error, /RTC reconnection timed out/)
})

test('repeated feedback cannot reset dispatch progress and a late ACK cannot revive it', async context => {
  let now = 1000
  context.mock.method(performance, 'now', () => now)
  for (const lateAck of [false, true]) {
    const f = controllerFixture()
    try {
      await f.controller.acquire()
      f.accept()
      await f.controller.tick()
      for (let i = 0; i < 5; i++) {
        now += 100
        f.accept({ ...f.feedback(), accepted_sequence: 0 })
        assert.equal(f.controller.state, 'ready')
      }
      now += CONTROL_TIMING.ackBudgetMs - 500 + 1
      if (lateAck) f.accept()
      else await f.controller.tick()
      assert.equal(f.controller.state, 'locked')
      assert.match(f.controller.error, /acknowledgement progress timed out/)
    } finally { await f.controller.release() }
  }
})

test('controller calibrates signed command timestamps from Gateway server_time_ms and falls back to local clock when omitted', async context => {
  let now = 1_000
  let wall = 1_700_000_000_500 // Browser PC clock is 500ms ahead of server/vehicle clock.
  context.mock.method(performance, 'now', () => now)
  context.mock.method(Date, 'now', () => wall)
  const published = []
  let instanceId = ''
  const session = {
    session_id: 'e0dfe6c0-63ee-416d-81b1-689bf10c785d', vehicle_id: 'car-test',
    protocol_version: 2, sender_identity: 'control-e0dfe6c0-63ee-416d-81b1-689bf10c785d',
    status: 'ACTIVE',
  }
  const controller = new ControlSessionClient('car-test', 'http://localhost', 'test-bearer',
    {
      connect: async () => {},
      publish: async (body) => { published.push(JSON.parse(new TextDecoder().decode(body))) },
      disconnect: async () => {},
    }, () => {},
    async (url, options) => {
      if (url.endsWith('/acquire')) {
        instanceId = JSON.parse(options.body).client_instance_id
        now += 40
        wall += 40
        return Response.json({
          session: { ...session, client_instance_id: instanceId },
          token: 'test-token', renew_after_ms: 10_000, server_time_ms: 1_700_000_000_020,
        })
      }
      if (url.endsWith('/release')) return Response.json({ state: 'PENDING' }, { status: 202 })
      return Response.json({ vehicle_id: 'car-test', session_id: session.session_id, state: 'CONFIRMED', vehicle_handover_confirmed: true })
    })
  try {
    await controller.acquire()
    assert.equal(controller.clockOffset, -500)
    controller.acceptFeedback('vehicle-car-test', true, new TextEncoder().encode(JSON.stringify({
      version: 2, type: 'control.feedback', vehicle_id: 'car-test', session_id: session.session_id,
      receiver_instance_id: 'a'.repeat(32), revision: 1, accepted_sequence: 0,
      status: 'READY', reason: 'awaiting_command', last_rejection: '', simulation: true, command: null,
    })))
    assert.equal(controller.isEmergencyStop, false)
    controller.setCommand({ steering: 0, throttle: 0, brake: 100, direction: 0 })
    assert.equal(controller.isEmergencyStop, true)
    await controller.tick()
    assert.equal(published.length, 1)
    assert.equal(published[0].timestamp_ms, wall - 500)
  } finally { await controller.release() }
})

test('controller retries transient renewal failures before lease deadline and locks immediately on terminal 409', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1000
  context.mock.method(performance, 'now', () => now)
  let instanceId = ''
  let renewCalls = 0
  let publishedSeq = 0
  let mode = 'transient-then-ok'
  const session = {
    session_id: 'e0dfe6c0-63ee-416d-81b1-689bf10c785d', vehicle_id: 'car-test',
    protocol_version: 2, sender_identity: 'control-e0dfe6c0-63ee-416d-81b1-689bf10c785d',
    status: 'ACTIVE',
  }
  const controller = new ControlSessionClient('car-test', 'http://localhost', 'test-bearer',
    {
      connect: async () => {},
      publish: async (body) => { publishedSeq = JSON.parse(new TextDecoder().decode(body)).sequence },
      disconnect: async () => {},
    }, () => {},
    async (url, options) => {
      if (url.endsWith('/acquire')) {
        instanceId = JSON.parse(options.body).client_instance_id
        return Response.json({ session: { ...session, client_instance_id: instanceId }, token: 'test-token', renew_after_ms: 5_000 })
      }
      if (url.endsWith('/renew')) {
        renewCalls++
        if (mode === 'transient-then-ok' && renewCalls === 1) return new Response(null, { status: 503 })
        if (mode === 'terminal-409') return new Response(null, { status: 409 })
        return Response.json({ session: { ...session, client_instance_id: instanceId }, renew_after_ms: 5_000 })
      }
      if (url.endsWith('/release')) return Response.json({ state: 'PENDING' }, { status: 202 })
      return Response.json({ vehicle_id: 'car-test', session_id: session.session_id, state: 'CONFIRMED', vehicle_handover_confirmed: true })
    })
  const accept = () => controller.acceptFeedback('vehicle-car-test', true, new TextEncoder().encode(JSON.stringify({
    version: 2, type: 'control.feedback', vehicle_id: 'car-test', session_id: session.session_id,
    receiver_instance_id: 'a'.repeat(32), revision: 1, accepted_sequence: publishedSeq,
    status: 'READY', reason: 'awaiting_command', last_rejection: '', simulation: true, command: null,
  })))
  const advanceWithFeedback = (ms) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 500) {
      const step = Math.min(500, ms - elapsed)
      now += step
      accept()
    }
  }
  try {
    await controller.acquire()
    accept()
    advanceWithFeedback(5_000)
    await controller.tick()
    await flush()
    assert.equal(renewCalls, 1)
    assert.equal(controller.state, 'ready', 'transient 503 renewal error must retry before deadline')
    advanceWithFeedback(500)
    context.mock.timers.tick(500)
    await flush()
    assert.equal(renewCalls, 2)
    assert.equal(controller.state, 'ready')
    assert.equal(controller.diagnostics.findLast(event => event.event === 'renew')?.event, 'renew')

    mode = 'terminal-409'
    advanceWithFeedback(5_000)
    await controller.tick()
    await flush()
    assert.equal(renewCalls, 3)
    assert.equal(controller.state, 'locked', '409 must fail closed without retrying')
    assert.equal(controller.diagnostics.findLast(event => event.event === 'fault')?.fault_code, 'renewal_failed')

    // Policy 503 (maintenance / handover support required) must not retry during renew/acquire,
    // and definitive HTTP rejections return to idle rather than stranding the operator in locked.
    let policyCalls = 0
    const policyController = new ControlSessionClient('car-test', 'http://localhost', 'test-bearer',
      { connect: async () => {}, publish: async () => {}, disconnect: async () => {} }, () => {},
      async () => {
        policyCalls++
        return new Response('managed native control unavailable: handover support required', { status: 503 })
      })
    await assert.rejects(policyController.acquire(), /受管实车控制暂未开放/)
    assert.equal(policyCalls, 1)
    assert.equal(policyController.state, 'idle', 'definitive HTTP 503 acquire rejection must stay idle')

    // Transient 503 during acquire retries briefly and succeeds, or returns to idle if exhausted.
    let transientCalls = 0
    const retryAcquire = new ControlSessionClient('car-test', 'http://localhost', 'test-bearer',
      { connect: async () => {}, publish: async () => {}, disconnect: async () => {} }, () => {},
      async (url, options) => {
        if (url.endsWith('/acquire')) {
          transientCalls++
          if (transientCalls === 1) return new Response('db busy', { status: 503 })
          instanceId = JSON.parse(options.body).client_instance_id
          return Response.json({ session: { ...session, client_instance_id: instanceId }, token: 'test-token', renew_after_ms: 5_000 })
        }
        if (url.endsWith('/release')) return Response.json({ state: 'PENDING' }, { status: 202 })
        return Response.json({ vehicle_id: 'car-test', session_id: session.session_id, state: 'CONFIRMED', vehicle_handover_confirmed: true })
      })
    const acquiring = retryAcquire.acquire()
    while (transientCalls === 0) await new Promise(resolve => setImmediate(resolve))
    await flush()
    context.mock.timers.tick(500)
    await acquiring
    assert.equal(transientCalls, 2)
    assert.equal(retryAcquire.state, 'connecting')
    await retryAcquire.release()
  } finally { await controller.release(); context.mock.timers.reset() }
})

test('video pause selects the command from current session arbitration and preserves emergency stop', async context => {
  let now = 1000
  context.mock.method(performance, 'now', () => now)
  const f = controllerFixture(10000, 0, { feedback_timeout_ms: 1600 })
  const c = f.controller
  const hold = { steering: -14, throttle: 0, brake: 20, direction: 0 }
  const standby = controlProtocol.neutralCommand
  const emergency = { ...standby, brake: 100 }
  function expectPause(outcome, command) {
    assert.equal(c.handheldReady, outcome === 'remote_brake_20')
    assert.deepEqual(c.selectVideoPauseCommand(), { outcome, command })
  }
  function report(state, mode, steer = 14, statusAge = 0, chassisAge = 0, override = 'SAFETY_OVERRIDE_NONE') {
    const wall = Date.now() + c.clockOffset
    const sample = (message, age) => ({ message, age_ms: age, source_timestamp_ms: wall - age })
    c.updateArbitration(state && sample({ state, safety_override: override }, statusAge),
      sample({ driving_mode: mode, steering_percentage: steer }, chassisAge), wall, state === undefined)
  }
  try {
    report('REMOTE', 'COMPLETE_AUTO_DRIVE')
    await c.acquire()
    f.accept()
    expectPause('standby', standby)
    report('REMOTE', 'COMPLETE_AUTO_DRIVE')
    expectPause('remote_brake_20', hold)
    // A longer feedback policy cannot extend an existing REMOTE confirmation.
    now += 999
    report(undefined, 'COMPLETE_AUTO_DRIVE', 6)
    expectPause('remote_brake_20', { ...hold, steering: -6 })
    now++
    report(undefined, 'COMPLETE_AUTO_DRIVE', 6)
    expectPause('standby', standby)
    for (const args of [
      [undefined, 'COMPLETE_MANUAL'], ['REMOTE', undefined], ['REMOTE', 'AUTO_STEER_ONLY'],
      ['AUTO', 'COMPLETE_AUTO_DRIVE'],
      ['REMOTE', 'COMPLETE_AUTO_DRIVE', 14, 1000], ['REMOTE', 'COMPLETE_AUTO_DRIVE', 14, 0, 1000],
      ['REMOTE', 'COMPLETE_AUTO_DRIVE', 14, 0, 0, 'SAFETY_OVERRIDE_HARD_ESTOP'],
    ]) {
      report('REMOTE', 'COMPLETE_REMOTE_DRIVE')
      expectPause('remote_brake_20', hold)
      report(...args)
      expectPause('standby', standby)
      report(undefined, 'COMPLETE_AUTO_DRIVE')
      expectPause('standby', standby)
    }
    report('EMERGENCY', 'COMPLETE_AUTO_DRIVE')
    expectPause('standby', standby)
    report('REMOTE', 'COMPLETE_AUTO_DRIVE')
    expectPause('standby', standby)
    c.setCommand(emergency)
    expectPause('emergency_stop', emergency)
    report('MANUAL', 'COMPLETE_MANUAL')
    expectPause('emergency_stop', emergency)
  } finally { await c.release() }
})

test('a signature completed during RTC reconnect consumes its sequence without dispatch or ACK debt', async context => {
  const f = controllerFixture()
  const started = deferred()
  const finish = deferred()
  const sign = crypto.subtle.sign.bind(crypto.subtle)
  context.mock.method(crypto.subtle, 'sign', async (...args) => {
    const signature = await sign(...args)
    started.resolve()
    await finish.promise
    return signature
  })
  try {
    await f.controller.acquire()
    f.accept()
    const sending = f.controller.tick()
    await started.promise
    f.controller.setRtcReconnecting(true)
    finish.resolve()
    await sending
    f.accept()
    assert.equal(f.publishedCommands.length, 0)
    assert.equal(f.controller.diagnostics.at(-1).pending_commands, 0)
    f.controller.setRtcReconnecting(false)
    await f.controller.tick()
    assert.deepEqual(f.publishedCommands, [controlProtocol.neutralCommand])
    assert.equal(f.feedback().accepted_sequence, 2)
    f.accept()
    assert.equal(f.controller.state, 'ready')
  } finally { await f.controller.release() }
})

for (const first of ['tick', 'reconnected']) {
  test(`RTC recovery at the deadline locks when ${first} runs first`, async context => {
    let now = 1000
    context.mock.method(performance, 'now', () => now)
    const f = controllerFixture()
    try {
      await f.controller.acquire()
      f.accept()
      f.controller.setRtcReconnecting(true)
      now += f.controller.timingPolicy.rtcReconnectGraceMs
      if (first === 'tick') await f.controller.tick()
      f.controller.setRtcReconnecting(false)
      assert.equal(f.controller.state, 'locked')
      await f.controller.tick()
      assert.match(f.controller.error, /RTC reconnection timed out/)
    } finally { await f.controller.release() }
  })
}

test('rtcReconnecting holds control session across transient <1.2s ICE reconnect and locks on timeout', async context => {
  let now = 1000
  context.mock.method(performance, 'now', () => now)
  const f = controllerFixture()
  try {
    await f.controller.acquire()
    f.accept()
    f.controller.setCommand({ steering: 20, throttle: 30, brake: 0, direction: 1 })
    await f.controller.tick()
    now += 100
    f.accept()
    // Dispatch an in-flight command right before Reconnecting; its late Reliable ACK
    // arriving after Reconnected must still be accepted cleanly.
    await f.controller.tick()
    f.controller.setRtcReconnecting(true)
    now += 900
    await f.controller.tick()
    assert.equal(f.controller.state, 'ready')
    f.accept({ ...f.feedback(), accepted_sequence: 1, status: 'PAUSED', reason: 'command_paused', command: null })
    assert.equal(f.controller.state, 'ready')
    f.controller.setRtcReconnecting(false)
    f.accept()
    assert.equal(f.controller.state, 'ready')
    await f.controller.tick()
    assert.equal(f.controller.state, 'ready')
    assert.deepEqual(f.publishedCommands.at(-1), { steering: 0, throttle: 0, brake: 0, direction: 0 })
    now += 100
    f.accept()
    f.controller.setRtcReconnecting(true)
    now += 1200
    await f.controller.tick()
    assert.equal(f.controller.state, 'locked')
  } finally { await f.controller.release() }
})

test('timely cumulative ACKs retire dispatched commands and record application response time', async context => {
  let now = 1000
  context.mock.method(performance, 'now', () => now)
  const f = controllerFixture()
  try {
    await f.controller.acquire()
    f.accept()
    await f.controller.tick()
    now += 100
    await f.controller.tick()
    now += 349
    f.accept()
    assert.equal(f.controller.state, 'ready')
    assert.equal(f.controller.diagnostics.findLast(event => event.event === 'ack').duration_ms, 349)
    now += 100
    f.accept()
    await f.controller.tick()
    assert.equal(f.controller.state, 'ready')
  } finally { await f.controller.release() }
})

test('ACK during publication advances progress without hiding the in-flight send age', async t => {
  const advance = latencyClock(t)
  const f = controllerFixture()
  const sign = crypto.subtle.sign.bind(crypto.subtle)
  t.mock.method(crypto.subtle, 'sign', async (...args) => {
    advance(40)
    return sign(...args)
  })
  const publish = f.connection.publish
  let duringPublish
  f.connection.publish = async body => {
    await publish(body)
    advance(10)
    f.accept()
    duringPublish = f.controller.messageLatency(performance.now())
  }
  try {
    await f.controller.acquire()
    f.accept()
    await f.controller.tick()
    assert.equal(f.controller.state, 'ready')
    assert.equal(f.controller.feedback.accepted_sequence, 1)
    assert.equal(f.controller.diagnostics.at(-1).pending_commands, 0)
    assert.deepEqual(duringPublish, { ageMs: 50, overdue: false })
    assert.deepEqual(f.controller.messageLatency(performance.now()), { ageMs: 0, overdue: false }, 'no pending dispatch after the ACK')
  } finally { await f.controller.release() }
})

test('release while signing discards the command even if the promise later succeeds', async context => {
  const f = controllerFixture()
  const sign = crypto.subtle.sign.bind(crypto.subtle)
  context.mock.method(crypto.subtle, 'sign', async (...args) => {
    const signature = await sign(...args)
    await f.controller.release()
    return signature
  })
  await f.controller.acquire()
  f.accept()
  await f.controller.tick()
  assert.equal(f.controller.state, 'closed')
  assert.equal(f.calls.includes('publish'), false)
})

test('faults retain the first cause through RTC failure, failed release and successful retry', async () => {
  const f = controllerFixture(10000, 1)
  const disconnect = f.connection.disconnect
  try {
    await f.controller.acquire()
    f.accept()
    f.connection.disconnect = async () => { throw new Error('private transport details') }
    f.controller.fail('stale_command')
    f.controller.fail('RTC disconnected')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.controller.error, 'stale_command')
    assert.match(f.controller.cleanupError, /disconnect failed/)
    assert.ok(!f.controller.cleanupError.includes('private'))
    await assert.rejects(f.controller.release(), /Control API: HTTP 400/)
    assert.equal(f.controller.state, 'pending')
    assert.equal(f.controller.error, 'stale_command')
    f.connection.disconnect = disconnect
    await f.controller.release()
    assert.equal(f.controller.state, 'closed')
    assert.equal(f.controller.error, 'stale_command')
    assert.equal(f.controller.cleanupError, '')
  } finally { f.connection.disconnect = disconnect; await f.controller.release() }
})

test('timing snapshots are bounded, independent copies without commands or credentials', async context => {
  let now = 1000
  context.mock.method(performance, 'now', () => now)
  const f = controllerFixture()
  try {
    await f.controller.acquire()
    f.accept()
    for (let i = 0; i < 70; i++) {
      await f.controller.tick()
      now += 1
      f.accept()
    }
    const trace = f.controller.diagnostics
    assert.equal(trace.length, 128)
    assert.equal(f.controller.state, 'ready')
    trace[0].event = 'mutated'
    assert.notEqual(f.controller.diagnostics[0].event, 'mutated')
    assert.doesNotMatch(JSON.stringify(trace), /test-bearer|test-token|signature|throttle|private/)
    assert.ok(trace.some(event => event.event === 'ack' && event.duration_ms === 1))
  } finally { await f.controller.release() }
})

test('teleopDiagnosticsBuffer bounds entries to 256 and returns defensive copies', async () => {
  const { TeleopDiagnosticsBuffer } = await loadBundle('teleop-diagnostics')
  const buf = new TeleopDiagnosticsBuffer()
  for (let i = 0; i < 270; i++) buf.record('video', `ev-${i}`, 'camera-left')
  const items = buf.entries()
  assert.equal(items.length, 256)
  assert.equal(items[0].event, 'ev-14')
  items[0].event = 'tampered'
  assert.equal(buf.entries()[0].event, 'ev-14')
})

test('unacknowledged dispatch storage has a hard count bound even during a rapid burst', async context => {
  context.mock.method(performance, 'now', () => 1000)
  const f = controllerFixture()
  try {
    await f.controller.acquire()
    f.accept()
    for (let i = 0; i < 65; i++) await f.controller.tick()
    assert.equal(f.calls.filter(call => call === 'publish').length, 64)
    assert.equal(f.controller.state, 'locked')
    assert.match(f.controller.error, /Too many unacknowledged/)
  } finally { await f.controller.release() }
})

test('local clock steps are diagnostic only and cannot extend a monotonic ACK deadline', async context => {
  let now = 1000, wall = 1_700_000_000_000
  context.mock.method(performance, 'now', () => now)
  context.mock.method(Date, 'now', () => wall)
  for (const step of [-5000, -250, -100, 100, 250, 5000]) {
    const f = controllerFixture()
    try {
      await f.controller.acquire()
      f.accept()
      await f.controller.tick()
      now += CONTROL_TIMING.ackBudgetMs - 1
      wall += CONTROL_TIMING.ackBudgetMs - 1 + step
      f.accept({ ...f.feedback(), accepted_sequence: 0 })
      assert.equal(f.controller.state, 'ready')
      assert.equal(f.controller.diagnostics.at(-1).wall_elapsed_delta_ms, step)
      now += 1
      wall += 1
      f.accept()
      assert.equal(f.controller.state, 'locked')
      assert.equal(f.controller.diagnostics.at(-1).fault_code, 'ack_timeout')
    } finally { await f.controller.release() }
  }
})

const sample = {
  age_ms: 100,
  source_timestamp_ms: 1_700_000_000_000,
  source_sequence: 4,
  message: { speed_mps: 2, steering_percentage: -3 },
}

const entry = {
  vehicle_id: 'fleet-1',
  name: 'Test vehicle',
  state: {
    schema_version: 1,
    type: 'vehicle_telemetry',
    vehicle_id: 'fleet-1',
    stream_id: 'stream-1',
    sequence: 10,
    published_at_ms: 1_700_000_000_100,
    chassis: sample,
    localization: {
      age_ms: 100,
      source_timestamp_ms: 1_700_000_000_000,
      source_sequence: 5,
      message: { position: { x: 1, y: 2, z: 3 }, heading_rad: 1.2, frame_id: 'map' },
    },
  },
  received_at_ms: 1_700_000_000_200,
  server_time_ms: 1_700_000_000_300,
  online: true,
  control: { status: 'free', is_self: false },
}

test('validates the strict telemetry envelope and matching directory identity', () => {
  assert.equal(api.vehicleEntrySchema.safeParse(entry).success, true)
  assert.equal(api.vehicleEntrySchema.safeParse({ ...entry, unexpected: true }).success, false)
  assert.equal(
    api.vehicleEntrySchema.safeParse({
      ...entry,
      state: { ...entry.state, vehicle_id: 'another-vehicle' },
    }).success,
    false,
  )
})

test('rejects invalid numbers and out-of-range steering values', () => {
  const invalid = {
    ...entry,
    state: {
      ...entry.state,
      chassis: {
        ...entry.state.chassis,
        message: { speed_mps: Number.POSITIVE_INFINITY, steering_percentage: 101 },
      },
    },
  }
  assert.equal(api.vehicleEntrySchema.safeParse(invalid).success, false)
})

test('computes source freshness from server timestamps and elapsed receipt time', () => {
  const received = {
    ...entry,
    receivedAtClientMs: 50_000,
    receivedAtWallMs: 1_700_000_000_300,
  }
  const sampleAtServer = {
    age_ms: 1_000,
    source_timestamp_ms: entry.server_time_ms - 1_000,
    source_sequence: 1,
    message: null,
  }

  assert.deepEqual(
    telemetry.getSampleFreshness(sampleAtServer, received, 52_500),
    {
      receiptAgeMs: 2_500,
      sourceAgeMs: 3_700,
      callbackAgeMs: 3_700,
      gatewayStateAgeMs: 2_600,
      publisherTransitAgeMs: 2_700,
      state: 'fresh',
    },
  )
  assert.equal(telemetry.getSampleFreshness(sampleAtServer, received, 60_000).state, 'stale')
})

test('old persisted snapshots stay stale across fresh directory polls', () => {
  const firstResponse = {
    ...entry,
    received_at_ms: entry.server_time_ms - 12_000,
    server_time_ms: entry.server_time_ms,
    receivedAtClientMs: 100_000,
    receivedAtWallMs: 1_700_000_000_300,
  }
  const freshSource = {
    ...sample,
    source_timestamp_ms: firstResponse.server_time_ms - 500,
    age_ms: 500,
  }
  const secondResponse = {
    ...firstResponse,
    server_time_ms: firstResponse.server_time_ms + 2_000,
    receivedAtClientMs: 102_000,
    receivedAtWallMs: 1_700_000_002_300,
  }

  assert.equal(telemetry.getSampleFreshness(freshSource, firstResponse, 100_000).state, 'stale')
  assert.equal(telemetry.getSampleFreshness(freshSource, secondResponse, 102_000).state, 'stale')
  assert.equal(
    telemetry.getSampleFreshness(freshSource, secondResponse, 102_000).gatewayStateAgeMs,
    14_000,
  )
})

test('missing source timestamps remain unknown while showing callback age', () => {
  const received = { ...entry, receivedAtClientMs: 1_000, receivedAtWallMs: 1_000 }
  const ageOnly = { ...sample, source_timestamp_ms: null }
  const freshness = telemetry.getSampleFreshness(ageOnly, received, 2_000)
  assert.equal(freshness.state, 'unknown')
  assert.equal(freshness.callbackAgeMs, 1_300)
  const unknown = { ...ageOnly, age_ms: null }
  assert.equal(telemetry.getSampleFreshness(unknown, received, 2_000).callbackAgeMs, null)
})

test('future sample, packet and receipt clocks are reported as clock errors', () => {
  const received = { ...entry, receivedAtClientMs: 1_000, receivedAtWallMs: 1_000 }
  const futureTimestamp = {
    ...sample,
    source_timestamp_ms: entry.server_time_ms + 10_000,
  }
  assert.equal(telemetry.getSampleFreshness(futureTimestamp, received, 2_000).state, 'clock-error')
  assert.equal(
    telemetry.getSampleFreshness(sample, {
      ...received,
      state: { ...entry.state, published_at_ms: entry.server_time_ms + 10_000 },
    }, 2_000).state,
    'clock-error',
  )
  assert.equal(
    telemetry.getSampleFreshness(sample, { ...received, received_at_ms: entry.server_time_ms + 10_000 }, 2_000).state,
    'clock-error',
  )
})

test('a stale callback age cannot be overridden by a fresh source timestamp', () => {
  const received = { ...entry, receivedAtClientMs: 1_000, receivedAtWallMs: 1_000 }
  const freshness = telemetry.getSampleFreshness(
    { ...sample, age_ms: 8_000, source_timestamp_ms: entry.server_time_ms - 100 },
    received,
    2_000,
  )
  assert.equal(freshness.callbackAgeMs, 9_200)
  assert.equal(freshness.state, 'stale')
})

test('directory online status ages out between polls and fails closed on errors', () => {
  const received = { ...entry, receivedAtClientMs: 10_000, receivedAtWallMs: 1_700_000_000_300 }
  assert.equal(telemetry.directoryOnline(received, false, 10_000), true)
  assert.equal(telemetry.directoryOnline(received, false, 21_000), false)
  assert.equal(telemetry.directoryOnline(received, true, 10_000), false)
  const oldReceipt = { ...received, received_at_ms: entry.server_time_ms - 9_000 }
  assert.equal(telemetry.directoryOnline(oldReceipt, false, 10_000), true)
  assert.equal(telemetry.directoryOnline(oldReceipt, false, 12_000), false)
  assert.equal(telemetry.directoryOnline({ ...received, received_at_ms: null }, false, 10_000), false)
  assert.equal(
    telemetry.directoryOnline({ ...received, received_at_ms: entry.server_time_ms + 1 }, false, 10_000),
    false,
  )
})

test('callback age adds persisted packet age and full elapsed request time', () => {
  const received = {
    ...entry,
    receivedAtClientMs: 10_000,
    receivedAtWallMs: 1_700_000_000_300,
    received_at_ms: entry.server_time_ms - 2_500,
    state: { ...entry.state, published_at_ms: entry.server_time_ms - 3_000 },
  }
  const freshness = telemetry.getSampleFreshness(
    { ...sample, age_ms: 2_000, source_timestamp_ms: entry.server_time_ms },
    received,
    12_000,
  )
  assert.equal(freshness.callbackAgeMs, 7_000)
  assert.equal(freshness.sourceAgeMs, 7_000)
  assert.equal(freshness.state, 'stale')
})

test('directory occupancy becomes unknown on failure or stale directory response', () => {
  const received = { ...entry, receivedAtClientMs: 10_000, receivedAtWallMs: 1_700_000_000_300 }
  assert.equal(telemetry.directoryControl(received, false, 10_000).status, 'free')
  assert.deepEqual(telemetry.directoryControl(received, true, 10_000), {
    status: 'unknown',
    is_self: false,
  })

  const occupied = { ...received, control: { status: 'occupied', is_self: true } }
  assert.equal(telemetry.directoryControl(occupied, false, 21_000).status, 'unknown')
  assert.equal(telemetry.directoryControl(occupied, true, 10_000).status, 'unknown')
})

test('validates bounded read-only vehicle operations and preview fixtures with the live schema', () => {
  const fixture = operations.createPreviewOperations('fleet-1')
  assert.equal(operations.vehicleOperationsSchema.safeParse(fixture).success, true)
  assert.equal(
    operations.vehicleOperationsSchema.safeParse({
      ...fixture,
      capabilities: { ...fixture.capabilities, driving: true },
    }).success,
    false,
  )
  assert.equal(
    operations.vehicleOperationsSchema.safeParse({
      ...fixture,
      history: Array(301).fill(fixture.history[0]),
    }).success,
    false,
  )
  const samples = [
    { ...fixture.history[0], stream_id: 'stream-a', sequence: 1, received_at_ms: 10 },
    { ...fixture.history[0], stream_id: 'stream-a', sequence: 4, received_at_ms: 20 },
    { ...fixture.history[0], stream_id: 'stream-b', sequence: 1, received_at_ms: 30 },
  ]
  const continuity = operations.recentHistoryWithMarkers(samples)
  assert.equal(continuity[0].marker.kind, 'stream')
  assert.match(continuity[1].marker.label, /序号缺口/)
  const ageAtReceipt = operations.conservativeAgeMs(500, 10_000, 12_500)
  const ageOneSecondLater = operations.conservativeAgeMs(500, 10_000, 13_500)
  assert.equal(ageAtReceipt, 3_000)
  assert.equal(ageOneSecondLater, ageAtReceipt + 1_000)
  assert.equal(operations.conservativeAgeMs(null, 10_000, 12_500), null)
  const vehicles = preview.createPreviewVehicles()
  assert.equal(vehicles.entries.length, 2)
  assert.equal(vehicles.entries.every(({ receivedAtClientMs, receivedAtWallMs, ...vehicle }) =>
    api.vehicleEntrySchema.safeParse(vehicle).success), true)
})

test('business operations request is read-only, scoped, bearer-authenticated and uncached', async () => {
  const originalFetch = globalThis.fetch
  let observedUrl
  let observedOptions
  const responseBody = operations.createPreviewOperations('fleet-1')
  globalThis.fetch = async (url, options) => {
    observedUrl = String(url)
    observedOptions = options
    return new Response(JSON.stringify(responseBody))
  }
  try {
    await operations.fetchVehicleOperations('fleet-1', 'test-bearer')
    assert.match(observedUrl, /\/api\/vehicles\/fleet-1\/operations$/)
    assert.equal(observedOptions.method, undefined)
    assert.equal(observedOptions.cache, 'no-store')
    assert.equal(observedOptions.headers.Authorization, `Bearer ${'test-bearer'}`)
    await assert.rejects(operations.fetchVehicleOperations('../other', 'test-bearer'))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('operations rejects malformed identifiers, zero timestamps and oversized Unicode mission descriptions', () => {
  const fixture = operations.createPreviewOperations('fleet-1')
  const mutations = [
    { server_time_ms: 0 },
    { alerts: [{ ...fixture.alerts[0], event_id: 'preview-id' }] },
    { missions: [{ ...fixture.missions[0], mission_id: '../mission' }] },
    { missions: [{ ...fixture.missions[0], updated_at_ms: 0 }] },
    { missions: [{ ...fixture.missions[0], description: '车'.repeat(2049) }] },
    { history: [{ ...fixture.history[0], stream_id: '' }] },
    { history: [{ ...fixture.history[0], sequence: 0 }] },
  ]
  for (const mutation of mutations) {
    assert.equal(operations.vehicleOperationsSchema.safeParse({ ...fixture, ...mutation }).success, false)
  }
  assert.equal(operations.vehicleOperationsSchema.safeParse({
    ...fixture,
    diagnostics: { ...fixture.diagnostics, chassis_age_ms: 0 },
    missions: [{ ...fixture.missions[0], description: '车'.repeat(2048) }],
  }).success, true)
})

test('all fixed preview scenarios use live contracts and preserve unknown, stale and recovery semantics', () => {
  const now = 1_793_333_000_000
  const expectedFreshness = { stale: 'stale', missing: 'unknown', clock: 'clock-error' }
  for (const scenario of preview.previewScenarios.filter((value) => value !== 'default')) {
    const vehicles = preview.createPreviewVehicles(now, scenario)
    for (const received of vehicles.entries) {
      const business = operations.createPreviewOperations(received.vehicle_id, now, scenario)
      assert.equal(operations.vehicleOperationsSchema.safeParse(business).success, true, scenario)
      assert.equal(telemetry.getSampleFreshness(
        received.state.chassis, received, received.receivedAtClientMs,
      ).state, expectedFreshness[scenario] ?? 'fresh', scenario)
      assert.equal(received.online, scenario !== 'stale', scenario)
      assert.deepEqual(business.history[0].chassis, received.state.chassis.message, scenario)
      assert.equal(business.history[0].stream_id, received.state.stream_id, scenario)
      assert.equal(business.history[0].sequence, received.state.sequence, scenario)
      if (scenario === 'missing' || scenario === 'clock') assert.equal(business.diagnostics.chassis_age_ms, null)
      if (scenario === 'error') assert.equal(business.alerts[0].status, 'open')
      if (scenario === 'recovered') assert.equal(business.alerts[0].status, 'resolved')
      if (scenario === 'mission-unknown') assert.equal(business.missions[0].status, 'unknown')
      if (scenario === 'history') assert.deepEqual(
        operations.recentHistoryWithMarkers(business.history).slice(0, 2).map((item) => item.marker.kind),
        ['stream', 'gap'],
      )
    }
  }
})

test('rejects an operations response belonging to a different requested vehicle', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify(
    operations.createPreviewOperations('another-vehicle'),
  ))
  try {
    await assert.rejects(operations.fetchVehicleOperations('fleet-1', 'test-bearer'), /格式不符/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('operations requests abort on timeout instead of falling back to preview data', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const originalFetch = globalThis.fetch
  let signal
  globalThis.fetch = async (_url, options) => {
    signal = options.signal
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    })
  }
  try {
    const request = operations.fetchVehicleOperations('fleet-1', 'test-bearer')
    const rejection = assert.rejects(request, /请求超时/)
    await flush()
    context.mock.timers.tick(operations.OPERATIONS_REQUEST_TIMEOUT_MS)
    await rejection
    assert.equal(signal.aborted, true)
  } finally {
    globalThis.fetch = originalFetch
    context.mock.timers.reset()
  }
})

test('uses bearer auth and URL-encodes detail IDs', async () => {
  const originalFetch = globalThis.fetch
  let observedUrl
  let observedAuthorization
  let observedCache
  globalThis.fetch = async (url, options) => {
    observedUrl = String(url)
    observedAuthorization = options.headers.Authorization
    observedCache = options.cache
    return new Response(JSON.stringify(entry), { status: 200 })
  }
  try {
    await api.fetchVehicle('fleet / one', 'secret-test-token')
    assert.match(observedUrl, /fleet%20%2F%20one\/state\?include=primary_camera$/)
    assert.equal(observedCache, 'no-store')
    assert.equal(observedAuthorization, 'Bearer secret-test-token')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('pending directory requests time out explicitly without signing out', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
  })
  try {
    const request = api.fetchVehicles('token')
    const rejection = assert.rejects(request, /请求超时.*自动重试/)
    context.mock.timers.tick(api.VEHICLES_REQUEST_TIMEOUT_MS)
    await rejection
  } finally {
    globalThis.fetch = originalFetch
    context.mock.timers.reset()
  }
})

test('surfaces explicit authorization failures', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('', { status: 403 })
  try {
    await assert.rejects(api.fetchVehicles('token'), /无权查看授权车辆目录/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

const sessionId = 'c0d0f0aa-8847-4901-97ad-35b766490a01'
const requestId = 'de6ad5ab-adc5-4765-a8d2-d5d00d17f639'
const clientInstanceId = '598324e0-0f47-4be3-a93f-016a5fbc3c62'
const viewingResponse = {
  vehicle_id: 'fleet-1',
  viewing_session_id: sessionId,
  expires_at_ms: 1_700_000_030_000,
  server_time_ms: 1_700_000_000_000,
  renew_after_ms: 10_000,
  token: 'test-livekit-token',
}
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }

function lifecycleHarness(overrides = {}, optionOverrides = {}) {
  const calls = { acquired: [], released: [], renewed: [], errors: [], disconnected: 0, created: 0, connected: 0, cleanupErrors: 0 }
  const lease = {
    ...viewingResponse,
    vehicle_id: optionOverrides.vehicleId ?? 'fleet-1',
    viewing_session_id: optionOverrides.sessionId ?? sessionId,
    deadlineMs: performance.now() + 30_000,
  }
  const options = {
    vehicleId: 'fleet-1',
    bearer: 'original-bearer',
    clientInstanceId,
    createObserver() {
      calls.created++
      return {
        connect: async () => {},
        disconnect: async () => { calls.disconnected++ },
      }
    },
    onConnected: () => { calls.connected++ },
    onError: (error) => { calls.errors.push(error) },
    onCleanupError: () => { calls.cleanupErrors++ },
    ...optionOverrides,
  }
  const lifecycle = new ViewingLifecycle(options, {
    acquire: async (...args) => { calls.acquired.push(args); return lease },
    renew: async (...args) => {
      calls.renewed.push(args)
      const advance = 10_000 * calls.renewed.length
      return {
        ...lease,
        expires_at_ms: lease.expires_at_ms + advance,
        server_time_ms: lease.server_time_ms + advance,
        deadlineMs: performance.now() + 30_000,
      }
    },
    release: async (...args) => { calls.released.push(args) },
    ...overrides,
  })
  return { lifecycle, calls, options, lease }
}

test('viewing requests use POST, no-store, original bearer, stable IDs and empty renew/release bodies', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), ...options })
    if (String(url).endsWith('/release')) return new Response(null, { status: 204 })
    const { token, ...renewal } = viewingResponse
    return new Response(JSON.stringify(String(url).endsWith('/acquire') ? viewingResponse : renewal))
  }
  try {
    const start = performance.now()
    const acquired = await viewing.acquireViewing('fleet-1', 'original-bearer', requestId, clientInstanceId)
    assert.ok(acquired.deadlineMs >= start + 30_000)
    assert.ok(acquired.deadlineMs <= performance.now() + 30_000)
    await viewing.renewViewing('fleet-1', sessionId, 'original-bearer')
    await viewing.releaseViewing('fleet-1', sessionId, 'original-bearer')
    assert.deepEqual(JSON.parse(calls[0].body), { request_id: requestId, client_instance_id: clientInstanceId })
    for (const call of calls) {
      assert.equal(call.method, 'POST')
      assert.equal(call.cache, 'no-store')
      assert.equal(call.headers.Authorization, 'Bearer original-bearer')
    }
    assert.equal(calls[1].body, undefined)
    assert.equal(calls[2].body, undefined)
    assert.equal(calls[2].keepalive, true)
    assert.match(calls[1].url, new RegExp(`/viewing/${sessionId}/renew$`))
  } finally { globalThis.fetch = originalFetch }
})

test('viewing validates strict identities, lease deadlines and response shape', async () => {
  const originalFetch = globalThis.fetch
  try {
    const { token, ...renewal } = viewingResponse
    for (const invalid of [
      { ...renewal, vehicle_id: 'other' },
      { ...renewal, viewing_session_id: 'malformed' },
      { ...renewal, viewing_session_id: clientInstanceId },
      { ...renewal, expires_at_ms: renewal.server_time_ms },
      { ...renewal, expires_at_ms: renewal.server_time_ms + 30_001 },
      { ...renewal, server_time_ms: Infinity },
      { ...renewal, renew_after_ms: 0 },
      { ...renewal, token: 'unexpected' },
    ]) {
      globalThis.fetch = async () => new Response(JSON.stringify(invalid))
      await assert.rejects(viewing.renewViewing('fleet-1', sessionId, 'bearer'), /无效/)
    }
    const calls = []
    globalThis.fetch = async (url) => {
      calls.push(String(url))
      return String(url).endsWith('/release')
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify({ ...viewingResponse, unexpected: true }))
    }
    await assert.rejects(viewing.acquireViewing('fleet-1', 'bearer', requestId, clientInstanceId), /响应无效/)
    assert.match(calls[1], /\/release$/)
  } finally { globalThis.fetch = originalFetch }
})

test('viewing deadline subtracts full RTT without relying on browser wall clock', async (context) => {
  const originalFetch = globalThis.fetch
  context.mock.method(performance, 'now', () => 1_000)
  globalThis.fetch = async () => {
    context.mock.method(performance, 'now', () => 3_000)
    return new Response(JSON.stringify(viewingResponse))
  }
  try {
    const lease = await viewing.acquireViewing('fleet-1', 'bearer', requestId, clientInstanceId)
    assert.equal(lease.deadlineMs, 31_000)
    assert.equal(lease.deadlineMs - performance.now(), 28_000)
  } finally {
    globalThis.fetch = originalFetch
    context.mock.restoreAll()
  }
})

test('viewing requests time out and abort even when fetch ignores cancellation', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const originalFetch = globalThis.fetch
  let signal
  globalThis.fetch = async (_url, options) => {
    signal = options.signal
    return new Promise(() => {})
  }
  try {
    const request = viewing.acquireViewing('fleet-1', 'bearer', requestId, clientInstanceId)
    const rejection = assert.rejects(request, /请求超时/)
    context.mock.timers.tick(viewing.VIEWING_REQUEST_TIMEOUT_MS)
    await rejection
    assert.equal(signal.aborted, true)
  } finally {
    globalThis.fetch = originalFetch
    context.mock.timers.reset()
  }
})

test('viewing timeout covers a stalled response body and renew/release requests', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) })
  try {
    for (const request of [
      () => viewing.acquireViewing('fleet-1', 'bearer', requestId, clientInstanceId),
      () => viewing.renewViewing('fleet-1', sessionId, 'bearer'),
      () => viewing.releaseViewing('fleet-1', sessionId, 'bearer'),
    ]) {
      const rejection = assert.rejects(request(), /请求超时/)
      await flush()
      context.mock.timers.tick(viewing.VIEWING_REQUEST_TIMEOUT_MS)
      await rejection
    }
  } finally {
    globalThis.fetch = originalFetch
    context.mock.timers.reset()
  }
})

test('viewing classifies maintenance 503 as non-retryable while keeping transient 503 retryable', async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response('{"code":"MANAGED_MAINTENANCE_REQUIRED"}', { status: 503 })
    await assert.rejects(
      viewing.renewViewing('fleet-1', sessionId, 'bearer'),
      err => err instanceof viewing.ViewingRequestError && err.retryable === false && /维护/.test(err.message),
    )
    globalThis.fetch = async () => new Response('storage unavailable', { status: 503 })
    await assert.rejects(
      viewing.renewViewing('fleet-1', sessionId, 'bearer'),
      err => err instanceof viewing.ViewingRequestError && err.retryable === true,
    )
  } finally { globalThis.fetch = originalFetch }
})

test('only the exact requested vehicle participant can provide video', () => {
  assert.equal(viewing.isVehicleVideoSender('vehicle-fleet-1', 'fleet-1'), true)
  for (const identity of ['vehicle-fleet-2', 'observer-' + sessionId, 'fleet-1', 'vehicle-fleet-1-extra', '', undefined]) {
    assert.equal(viewing.isVehicleVideoSender(identity, 'fleet-1'), false)
  }
})

test('renewal failure stops observing and releases with the captured bearer', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { lifecycle, calls } = lifecycleHarness({ renew: async () => { throw new Error('renew denied') } })
  try {
    await lifecycle.start()
    assert.equal(calls.created, 1)
    context.mock.timers.tick(10_000)
    await flush()
    assert.equal(lifecycle.active, false)
    assert.equal(calls.disconnected, 1)
    assert.deepEqual(calls.released, [['fleet-1', sessionId, 'original-bearer']])
    assert.match(calls.errors[0].message, /renew denied/)
    context.mock.timers.tick(60_000)
    await flush()
    assert.equal(calls.released.length, 1)
  } finally { await lifecycle.stop(); context.mock.timers.reset() }
})

test('read-only viewing acquire retries transient 503 and stops immediately on maintenance 503', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const originalFetch = globalThis.fetch
  let acquireCalls = 0
  const { options, calls } = lifecycleHarness({}, { onRecovering: () => {} })
  const lifecycle = new ViewingLifecycle(options)
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/acquire')) {
      acquireCalls++
      if (acquireCalls === 1) return new Response('redis unavailable', { status: 503 })
      return Response.json(viewingResponse)
    }
    return new Response(null, { status: 204 })
  }
  try {
    const starting = lifecycle.start()
    await flush()
    assert.equal(acquireCalls, 1)
    context.mock.timers.tick(500)
    await starting
    assert.equal(acquireCalls, 2)
    assert.equal(calls.connected, 1)
  } finally { await lifecycle.stop(); globalThis.fetch = originalFetch; context.mock.timers.reset() }

  const maintenance = lifecycleHarness({}, { onRecovering: () => {} })
  const lc2 = new ViewingLifecycle(maintenance.options)
  let maintCalls = 0
  globalThis.fetch = async () => {
    maintCalls++
    return new Response('{"code":"MANAGED_MAINTENANCE_REQUIRED"}', { status: 503 })
  }
  try {
    await lc2.start()
    assert.equal(maintCalls, 1)
    assert.match(maintenance.calls.errors[0].message, /维护/)
  } finally { await lc2.stop(); globalThis.fetch = originalFetch }
})

test('read-only viewing retries transient renewal without replacing the Room and stops on a gone lease', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  let renewed = 0
  let released = 0
  const { options, calls } = lifecycleHarness({}, { onRecovering: () => {} })
  const lifecycle = new ViewingLifecycle(options)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (url.endsWith('/acquire')) return Response.json(viewingResponse)
    if (url.endsWith('/release')) {
      released++
      return new Response(null, { status: 204 })
    }
    renewed++
    if (renewed !== 2) return new Response(null, { status: renewed === 1 ? 503 : 409 })
    const { token, ...lease } = viewingResponse
    return Response.json({
      ...lease, expires_at_ms: lease.expires_at_ms + 10_500, server_time_ms: lease.server_time_ms + 10_500,
    })
  }
  const advance = async (ms) => {
    now += ms
    context.mock.timers.tick(ms)
    await flush()
  }
  try {
    await lifecycle.start()
    await advance(10_000)
    assert.equal(renewed, 1)
    assert.equal(lifecycle.active, true)
    await advance(500)
    assert.equal(renewed, 2)
    assert.equal(calls.created, 1)
    await advance(10_000)
    assert.equal(renewed, 3)
    assert.equal(lifecycle.active, false)
    assert.equal(released, 1)
    assert.match(calls.errors[0].message, /租约已失效/)
  } finally { await lifecycle.stop(); globalThis.fetch = originalFetch }
})

test('SDK recovery restores transport independently of frames; transient disconnect rebuilds once', async () => {
  const events = []
  const tokens = []
  const refreshed = []
  const { lifecycle, calls, lease } = lifecycleHarness({
    refreshToken: async (...args) => {
      refreshed.push(args)
      return { ...lease, token: 'fresh-join-token' }
    },
  }, {
    onRecovering: () => {},
    createObserver(token, roomEvents) {
      events.push(roomEvents)
      tokens.push(token)
      return { connect: async () => {}, disconnect: async () => { calls.disconnected++ } }
    },
  })
  try {
    await lifecycle.start()
    events[0].reconnecting()
    lifecycle.frameRendered()
    assert.equal(calls.connected, 1, 'frames cannot recover a disconnected transport')
    events[0].reconnected()
    assert.equal(calls.connected, 2, 'transport recovery must not wait for vehicle frames')
    lifecycle.frameRendered()
    assert.equal(calls.connected, 2)
    assert.equal(events.length, 1, 'SDK recovery must not replace the Room')
    assert.equal(refreshed.length, 0)

    events[0].disconnected()
    await flush()
    assert.deepEqual(refreshed, [['fleet-1', sessionId, 'original-bearer']])
    assert.deepEqual(tokens, [viewingResponse.token, 'fresh-join-token'])
    assert.equal(events[0].current(), false)
    events[0].disconnected()
    events[0].reconnecting()
    lifecycle.frameRendered()
    assert.equal(calls.connected, 3)
    assert.equal(calls.released.length, 0)
    assert.equal(calls.disconnected, 1)
  } finally { await lifecycle.stop() }
  assert.equal(calls.released.length, 1)
})

test('a late token response cannot rebuild after the independent rebuild deadline', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  const pending = deferred()
  const rooms = []
  const { lifecycle, calls, lease } = lifecycleHarness({ refreshToken: () => pending.promise }, {
    onRecovering: () => {},
    createObserver(_token, events) {
      rooms.push(events)
      return { connect: async () => {}, disconnect: async () => {} }
    },
  })
  try {
    await lifecycle.start()
    rooms[0].reconnecting()
    now += 10_000
    context.mock.timers.tick(10_000)
    await flush()
    assert.equal(calls.renewed.length, 1, 'HTTP renewal continues during media recovery')
    rooms[0].disconnected()
    now += 5_000
    context.mock.timers.tick(5_000)
    await flush()
    assert.equal(calls.released.length, 0, 'SDK and rebuild budgets are independent')
    now += 10_000
    context.mock.timers.tick(10_000)
    pending.resolve(lease)
    await flush()
    assert.equal(rooms.length, 1)
    assert.equal(calls.released.length, 1)
    assert.match(calls.errors[0].message, /恢复超时/)
  } finally { await lifecycle.stop() }
})

test('recovery retries transient token refresh and permits bounded Room rebuilds inside the 15s window', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  let tokenAttempt = 0
  const rooms = []
  const { options, calls } = lifecycleHarness({}, {
    onRecovering: () => {},
    createObserver(_token, events) {
      rooms.push(events)
      return { connect: async () => {}, disconnect: async () => { calls.disconnected++ } }
    },
  })
  const lifecycle = new ViewingLifecycle(options)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/acquire')) return Response.json(viewingResponse)
    if (String(url).endsWith('/release')) return new Response(null, { status: 204 })
    if (String(url).endsWith('/token')) {
      tokenAttempt++
      if (tokenAttempt === 1) return new Response(null, { status: 503 })
      return Response.json({ ...viewingResponse, token: `token-${tokenAttempt}` })
    }
    const { token, ...lease } = viewingResponse
    return Response.json({
      ...lease, expires_at_ms: lease.expires_at_ms + 10_000, server_time_ms: lease.server_time_ms + 10_000,
    })
  }
  const advance = async (ms) => {
    now += ms
    context.mock.timers.tick(ms)
    await flush()
  }
  try {
    await lifecycle.start()
    rooms[0].disconnected()
    await flush()
    assert.equal(tokenAttempt, 1)
    assert.equal(rooms.length, 1)
    await advance(500)
    assert.equal(tokenAttempt, 2)
    assert.equal(rooms.length, 2, 'retryable 503 during token refresh must retry inside the recovery window')
    // Flapping before a new frame retains the rebuild backoff.
    rooms[1].disconnected()
    await flush()
    assert.equal(rooms.length, 2)
    await advance(500)
    assert.equal(rooms.length, 3)
    lifecycle.frameRendered()
    assert.equal(calls.connected, 3)
    assert.equal(calls.errors.length, 0)
  } finally { await lifecycle.stop(); globalThis.fetch = originalFetch; context.mock.timers.reset() }
})

test('recovery retries Room connect failures inside the 15s window up to MAX_MEDIA_REBUILD_ATTEMPTS', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  const rooms = []
  let connectAttempt = 0
  const { lifecycle, calls, lease } = lifecycleHarness({
    refreshToken: async () => ({ ...lease, token: `fresh-${connectAttempt}` }),
  }, {
    onRecovering: () => {},
    createObserver(_token, events) {
      rooms.push(events)
      return {
        connect: async () => {
          connectAttempt++
          if (connectAttempt === 2) throw new Error('transient livekit handshake error')
        },
        disconnect: async () => { calls.disconnected++ },
      }
    },
  })

  const advance = async (ms) => {
    now += ms
    context.mock.timers.tick(ms)
    await flush()
  }
  try {
    await lifecycle.start()
    assert.equal(connectAttempt, 1)
    rooms[0].disconnected()
    await flush()
    assert.equal(connectAttempt, 2, 'first rebuild failed during observer.connect()')
    assert.equal(calls.errors.length, 0, 'first connect failure must not abort recovery before 3 attempts')
    await advance(500)
    assert.equal(connectAttempt, 3, 'second rebuild attempt must run after backoff')
    lifecycle.frameRendered()
    assert.equal(calls.connected, 2)
    assert.equal(calls.errors.length, 0)
  } finally { await lifecycle.stop(); context.mock.timers.reset() }
})

test('viewer waits for delayed vehicle frames after transport recovery and bounds all-video loss', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  let events
  const { lifecycle, calls } = lifecycleHarness({}, {
    onRecovering: () => {},
    createObserver(_token, observerEvents) {
      events = observerEvents
      return { connect: async () => {}, disconnect: async () => {} }
    },
  })
  const advance = async ms => {
    now += ms
    context.mock.timers.tick(ms)
    await flush()
  }
  try {
    await lifecycle.start()
    events.reconnecting()
    await advance(5_000)
    events.reconnected()
    await advance(10_000)
    await advance(5_000)
    assert.equal(lifecycle.active, true, 'vehicle may return more than 15s after reconnect')
    assert.equal(calls.connected, 2)
    assert.equal(calls.released.length, 0)
    lifecycle.frameRendered()
    for (let i = 0; i < 5; i++) await advance(10_000)
    assert.equal(lifecycle.active, true)
    await advance(10_000)
    assert.equal(lifecycle.active, false)
    assert.equal(calls.released.length, 1)
    assert.match(calls.errors[0].message, /长时间没有视频/)
  } finally { await lifecycle.stop(); context.mock.restoreAll(); context.mock.timers.reset() }
})

test('a continuing displayed camera keeps observation alive beyond the no-video window', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  const { lifecycle, calls } = lifecycleHarness({}, { onRecovering: () => {} })
  try {
    await lifecycle.start()
    for (let i = 0; i < 8; i++) {
      now += 10_000
      context.mock.timers.tick(10_000)
      await flush()
      lifecycle.frameRendered()
    }
    assert.equal(lifecycle.active, true)
    assert.equal(calls.released.length, 0)
    assert.equal(calls.errors.length, 0)
  } finally { await lifecycle.stop(); context.mock.restoreAll(); context.mock.timers.reset() }
})

test('SDK recovery deadline hands off to one Room rebuild and removed participants do not rejoin', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  const rooms = []
  let refreshed = 0
  const { lifecycle, calls, lease } = lifecycleHarness({
    refreshToken: async () => { refreshed++; return lease },
  }, {
    onRecovering: () => {},
    createObserver(_token, events) {
      rooms.push(events)
      return { connect: async () => {}, disconnect: async () => {} }
    },
  })
  try {
    await lifecycle.start()
    rooms[0].reconnecting()
    for (let i = 0; i < 3; i++) {
      now += 10_000
      context.mock.timers.tick(10_000)
      await flush()
    }
    assert.equal(refreshed, 1)
    assert.equal(rooms.length, 2)
    assert.equal(rooms[0].current(), false)
    rooms[0].reconnected()
    assert.equal(calls.connected, 2)
    rooms[1].disconnected(true)
    await flush()
    assert.equal(lifecycle.active, false)
    assert.equal(refreshed, 1)
    assert.equal(calls.released.length, 1)
    assert.match(calls.errors[0].message, /连接已终止/)
  } finally { await lifecycle.stop(); context.mock.restoreAll(); context.mock.timers.reset() }
})

test('a late SDK reconnect after tab suspension cannot bypass the transport deadline', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  const rooms = []
  let refreshed = 0
  const { lifecycle, calls, lease } = lifecycleHarness({
    refreshToken: async () => { refreshed++; return lease },
  }, {
    onRecovering: () => {},
    createObserver(_token, events) {
      rooms.push(events)
      return { connect: async () => {}, disconnect: async () => {} }
    },
  })
  try {
    await lifecycle.start()
    rooms[0].reconnecting()
    for (let i = 0; i < 2; i++) {
      now += 10_000
      context.mock.timers.tick(10_000)
      await flush()
    }
    now += 10_000
    rooms[0].reconnected()
    await flush()
    assert.equal(refreshed, 1)
    assert.equal(rooms[0].current(), false)
    assert.equal(calls.connected, 2, 'only the replacement Room becomes connected')
  } finally { await lifecycle.stop(); context.mock.restoreAll(); context.mock.timers.reset() }
})

test('a stalled old Room disconnect cannot block rebuild, release, or revive the old Room', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  const pending = deferred()
  const rooms = []
  let refreshed = 0
  const { lifecycle, calls, lease } = lifecycleHarness({
    refreshToken: async () => { refreshed++; return lease },
  }, {
    onRecovering: () => {},
    createObserver(_token, events) {
      rooms.push(events)
      return { connect: async () => {}, disconnect: rooms.length === 1 ? () => pending.promise : async () => {} }
    },
  })
  try {
    await lifecycle.start()
    rooms[0].disconnected()
    await flush()
    assert.equal(refreshed, 0)
    now += 500
    context.mock.timers.tick(500)
    await flush()
    assert.equal(refreshed, 1)
    assert.equal(rooms.length, 2)
    rooms[0].reconnected()
    assert.equal(calls.connected, 2)
    await lifecycle.stop()
    assert.equal(calls.released.length, 1)
    pending.resolve()
    await flush()
    assert.equal(calls.connected, 2)
  } finally { await lifecycle.stop(); context.mock.restoreAll(); context.mock.timers.reset() }
})

test('a suspended read-only viewer does not start an HTTP renew that no longer fits before expiry', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  const { lifecycle, calls } = lifecycleHarness({}, { onRecovering: () => {} })
  try {
    await lifecycle.start()
    now = 27_000
    context.mock.timers.tick(10_000)
    await flush()
    assert.equal(calls.renewed.length, 0)
    assert.equal(lifecycle.active, true)
    now = 31_000
    context.mock.timers.tick(20_000)
    await flush()
    assert.equal(lifecycle.active, false)
    assert.equal(calls.released.length, 1)
  } finally { await lifecycle.stop() }
})

test('stale or regressed renewal timestamps fail closed before extending the local deadline', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    for (const advancesExpiry of [false, true]) {
      const { lifecycle, calls, lease } = lifecycleHarness({
        renew: async (...args) => {
          calls.renewed.push(args)
          return {
            ...lease,
            expires_at_ms: lease.expires_at_ms + (advancesExpiry ? 10_000 : 0),
            server_time_ms: lease.server_time_ms + (advancesExpiry ? -1 : 0),
            deadlineMs: performance.now() + 30_000,
          }
        },
      })
      await lifecycle.start()
      context.mock.timers.tick(10_000)
      await flush()
      assert.equal(calls.renewed.length, 1)
      assert.equal(lifecycle.active, false)
      assert.equal(calls.disconnected, 1)
      assert.equal(calls.released.length, 1)
      assert.match(calls.errors[0].message, /未推进服务端租约状态/)
    }
  } finally { context.mock.timers.reset() }
})

test('late acquire after cancellation releases without constructing a Room', async () => {
  const pending = deferred()
  const { lifecycle, calls, lease } = lifecycleHarness({ acquire: () => pending.promise })
  const starting = lifecycle.start()
  await lifecycle.stop()
  pending.resolve(lease)
  await starting
  assert.equal(calls.created, 0)
  assert.equal(calls.errors.length, 0)
  assert.deepEqual(calls.released, [['fleet-1', sessionId, 'original-bearer']])
})

test('Room connection and construction failures do not leak acquired leases', async () => {
  for (const constructionFails of [false, true]) {
    let disconnected = 0
    const { lifecycle, calls } = lifecycleHarness({}, {
      createObserver() {
        if (constructionFails) throw new Error('construction failed')
        return {
          connect: async () => { throw new Error('connect failed') },
          disconnect: async () => { disconnected++ },
        }
      },
    })
    await lifecycle.start()
    await lifecycle.stop()
    assert.equal(calls.released.length, 1)
    assert.equal(disconnected, constructionFails ? 0 : 1)
    assert.equal(calls.errors.length, 1)
  }
})

test('auth-switch cleanup retains the old bearer and cannot disconnect a newer attempt', async () => {
  const oldConnection = deferred()
  let oldDisconnects = 0
  const old = lifecycleHarness({}, {
    createObserver: () => ({
      connect: () => oldConnection.promise,
      disconnect: async () => { oldDisconnects++ },
    }),
  })

  const starting = old.lifecycle.start()
  await flush()
  await old.lifecycle.stop()
  const current = lifecycleHarness({}, { bearer: 'new-login-bearer' })
  try {
    await current.lifecycle.start()
    oldConnection.reject(new Error('stale connection failure'))
    await starting
    await flush()
    assert.equal(oldDisconnects, 1)
    assert.equal(old.calls.errors.length, 0)
    assert.deepEqual(old.calls.released[0], ['fleet-1', sessionId, 'original-bearer'])
    assert.equal(current.lifecycle.active, true)
    assert.equal(current.calls.disconnected, 0)
  } finally { await current.lifecycle.stop() }
  assert.equal(current.calls.released[0][2], 'new-login-bearer')
})

test('renewals remain serial and the hard TTL stops a stalled renewal', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = deferred()
  let renewals = 0
  const { lifecycle, calls } = lifecycleHarness({
    renew: () => { renewals++; return pending.promise },
  })
  try {
    await lifecycle.start()
    context.mock.timers.tick(10_000)
    await flush()
    context.mock.timers.tick(10_000)
    await flush()
    assert.equal(renewals, 1)
    context.mock.timers.tick(10_000)
    await flush()
    assert.equal(lifecycle.active, false)
    assert.equal(calls.disconnected, 1)
    assert.equal(calls.released.length, 1)
    pending.resolve({ ...viewingResponse, deadlineMs: performance.now() + 30_000 })
    await flush()
    context.mock.timers.tick(30_000)
    await flush()
    assert.equal(renewals, 1)
  } finally { await lifecycle.stop(); context.mock.timers.reset() }
})

test('late Room connect success after cancel is disconnected again without a ready callback', async () => {
  const pending = deferred()
  let disconnected = 0
  const { lifecycle, calls } = lifecycleHarness({}, {
    createObserver: () => ({
      connect: () => pending.promise,
      disconnect: async () => { disconnected++ },
    }),
  })
  const starting = lifecycle.start()
  await flush()
  await lifecycle.stop()
  await starting
  pending.resolve()
  await flush()
  assert.equal(disconnected, 2)
  assert.equal(calls.connected, 0)
  assert.equal(calls.released.length, 1)
})

test('connection timeout releases the lease and reports an error', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { lifecycle, calls } = lifecycleHarness({}, {
    createObserver: () => ({ connect: () => new Promise(() => {}), disconnect: async () => {} }),
  })
  try {
    const starting = lifecycle.start()
    await flush()
    context.mock.timers.tick(15_000)
    await starting
    await lifecycle.stop()
    assert.equal(calls.released.length, 1)
    assert.match(calls.errors[0].message, /LiveKit 超时/)
    assert.equal(calls.connected, 0)
  } finally { await lifecycle.stop(); context.mock.timers.reset() }
})

test('release failure reports cleanup error instead of silently abandoning the lease', async () => {
  const { lifecycle, calls } = lifecycleHarness({ release: async () => { throw new Error('offline') } })
  await lifecycle.start()
  await lifecycle.stop()
  assert.equal(calls.disconnected, 1)
  assert.equal(calls.cleanupErrors, 1)
})

test('a delayed renewal timer cannot start a request after the monotonic deadline', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  const { lifecycle, calls } = lifecycleHarness()
  try {
    await lifecycle.start()
    // Advance the clock without delivering expiry timers, as in a suspended tab.
    now = 31_000
    assert.equal(lifecycle.active, false)
    context.mock.timers.tick(10_000)
    await flush()
    assert.equal(calls.renewed.length, 0)
    assert.equal(calls.disconnected, 1)
    assert.equal(calls.released.length, 1)
    assert.equal(calls.errors.length, 1)
    context.mock.timers.tick(60_000)
    await flush()
    assert.equal(calls.errors.length, 1)
  } finally { await lifecycle.stop(); context.mock.restoreAll(); context.mock.timers.reset() }
})

test('late renewal cannot revive an expired deadline before the expiry timer runs', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  const renewal = deferred()
  const connecting = deferred()
  let renewals = 0
  let disconnected = 0
  const { lifecycle, calls } = lifecycleHarness({
    renew: () => { renewals++; return renewal.promise },
  }, {
    createObserver: () => ({
      connect: () => connecting.promise,
      disconnect: async () => { disconnected++ },
    }),
  })
  try {
    const starting = lifecycle.start()
    await flush()
    now = 11_000
    context.mock.timers.tick(10_000)
    await flush()
    assert.equal(renewals, 1)
    now = 31_001
    assert.equal(lifecycle.active, false)
    renewal.resolve({ ...viewingResponse, deadlineMs: now + 30_000 })
    await flush()
    await starting
    assert.equal(calls.connected, 0)
    assert.equal(disconnected, 1)
    assert.equal(calls.released.length, 1)
    assert.equal(calls.errors.length, 1)
    assert.match(calls.errors[0].message, /租约已过期/)
    connecting.resolve()
    await flush()
    context.mock.timers.tick(60_000)
    await flush()
    assert.equal(renewals, 1)
    assert.equal(calls.connected, 0)
    assert.equal(calls.errors.length, 1)
  } finally { await lifecycle.stop(); context.mock.restoreAll(); context.mock.timers.reset() }
})

test('connection completion after expiry fails closed without waiting for timers', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  const connecting = deferred()
  let disconnected = 0
  const { lifecycle, calls } = lifecycleHarness({}, {
    createObserver: () => ({
      connect: () => connecting.promise,
      disconnect: async () => { disconnected++ },
    }),
  })
  try {
    const starting = lifecycle.start()
    await flush()
    now = 31_000
    connecting.resolve()
    await starting
    await flush()
    assert.equal(calls.connected, 0)
    assert.equal(disconnected, 1)
    assert.equal(calls.released.length, 1)
    assert.equal(calls.errors.length, 1)
  } finally { await lifecycle.stop(); context.mock.restoreAll(); context.mock.timers.reset() }
})

test('a timely renewal updates the monotonic deadline used by active and later renewals', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000
  context.mock.method(performance, 'now', () => now)
  const { lifecycle, calls } = lifecycleHarness()
  try {
    await lifecycle.start()
    now = 11_000
    context.mock.timers.tick(10_000)
    await flush()
    now = 31_000
    assert.equal(lifecycle.active, true)
    context.mock.timers.tick(10_000)
    await flush()
    assert.equal(calls.renewed.length, 2)
    assert.equal(calls.errors.length, 0)
    now = 61_000
    assert.equal(lifecycle.active, false)
  } finally { await lifecycle.stop(); context.mock.restoreAll(); context.mock.timers.reset() }
})

test('independent vehicle observers keep their own lease and Room cleanup lifecycle', async () => {
  const firstSessionId = 'c0d0f0aa-8847-4901-97ad-35b766490a01'
  const secondSessionId = 'c0d0f0aa-8847-4901-97ad-35b766490a02'
  const first = lifecycleHarness({}, {
    vehicleId: 'fleet-1',
    sessionId: firstSessionId,
    createObserver: () => ({
      connect: async () => {},
      disconnect: async () => { first.calls.disconnected++ },
    }),
  })
  const second = lifecycleHarness({}, {
    vehicleId: 'fleet-2',
    sessionId: secondSessionId,
    createObserver: () => ({
      connect: async () => {},
      disconnect: async () => { second.calls.disconnected++ },
    }),
  })
  await Promise.all([first.lifecycle.start(), second.lifecycle.start()])
  await first.lifecycle.stop()
  assert.equal(first.lifecycle.active, false)
  assert.equal(first.calls.disconnected, 1)
  assert.equal(first.calls.released.length, 1)
  assert.deepEqual(first.calls.released[0], ['fleet-1', firstSessionId, 'original-bearer'])
  assert.equal(second.lifecycle.active, true)
  assert.equal(second.calls.disconnected, 0)
  assert.equal(second.calls.released.length, 0)
  await second.lifecycle.stop()
  assert.equal(second.calls.disconnected, 1)
  assert.deepEqual(second.calls.released[0], ['fleet-2', secondSessionId, 'original-bearer'])
})

test('rear-center is the fourth stamped track for both generated video and H.264', async () => {
  const { generatedFrameStamp, decodeCaptureStamp } = await loadBundle('bench-camera')
  assert.equal(cameraView.isSupportedCamera('rear-center'), true)
  assert.equal(cameraView.isSupportedCamera('rear-left'), false)
  const bytes = Buffer.from('b3000030390000000c80f35f', 'hex')
  const pixels = new Uint8ClampedArray(384)
  for (let i = 0; i < 96; ++i) pixels[4*i] = bytes[i >> 3] & (128 >> (i % 8)) ? 240 : 16
  assert.equal(generatedFrameStamp(pixels, 3, 12345), 3200)
  assert.equal(decodeCaptureStamp(bytes, 3, 12345), 3200)
  assert.equal(decodeCaptureStamp(bytes, 1, 12345), undefined)
  assert.equal(decodeCaptureStamp(bytes, 3, 12346), undefined)
  assert.equal(decodeCaptureStamp(bytes, 4, 12345), undefined)
})

test('generated-camera bench rejects corrupted, stale, wrong-camera and previous-Gateway frames', async () => {
  const { generatedFrameStamp, captureDeadline } = await loadBundle('bench-camera')
  // Fixed wire vector from the SDK's pixel encoder for right, epoch 12345, stamp 3200.
  const bytes = Buffer.from('b2000030390000000c809c1a', 'hex')
  const pixels = new Uint8ClampedArray(384)
  for (let i = 0; i < 96; ++i) pixels[4*i] = bytes[i >> 3] & (128 >> (i % 8)) ? 240 : 16
  assert.equal(generatedFrameStamp(pixels, 2, 12345), 3200)
  assert.equal(generatedFrameStamp(pixels, 1, 12345), undefined)
  assert.equal(generatedFrameStamp(pixels, 2, 12344), undefined)
  pixels[88] ^= 255
  assert.equal(generatedFrameStamp(pixels, 2, 12345), undefined)
  const clock = {epoch: 12345, started: 0, received: 50, elapsed_ms: 3000}
  const deadline = captureDeadline(clock, 3200, 250)
  assert.ok(deadline > 2190 && deadline < 2200)
  for (const gap of [1574, 1850])
    assert.ok(captureDeadline(clock, 3200, 250 + gap) > 250 + gap)
  for (const gap of [2610, 13329, 14653, 16120])
    assert.equal(captureDeadline(clock, 3200, 250 + gap), 0)
  assert.equal(captureDeadline(clock, 5000, 250), 0)
  assert.equal(captureDeadline(clock, 19000, 16000), 0)
})

test('camera latency and expiry use the same calibrated capture clock, including drift and clock expiry', async () => {
  const { captureAgeMs, captureDeadline, MAX_CAPTURE_AGE_MS } = await loadBundle('bench-camera')
  const clock = { epoch: 1, elapsed_ms: 10000, started: 100, received: 120 }
  assert.equal(captureAgeMs(clock, 9900, 1100), 1103)
  assert.equal(MAX_CAPTURE_AGE_MS, 2000)
  assert.ok(captureDeadline(clock, 9004, 1100) > 1100, 'an age bound of 1999 ms is fresh')
  assert.equal(captureAgeMs(clock, 9003, 1100), 2000)
  assert.equal(captureDeadline(clock, 9003, 1100), 0, 'an age bound of 2000 ms is for display only')
  const until = captureDeadline(clock, 9900, 1100)
  assert.ok(captureAgeMs(clock, 9900, until - 0.1) < MAX_CAPTURE_AGE_MS)
  assert.ok(captureAgeMs(clock, 9900, until + 0.1) >= MAX_CAPTURE_AGE_MS)
  assert.equal(captureDeadline(clock, 9900, until + 0.1), 0)
  assert.equal(captureAgeMs(clock, 24000, 15101), undefined, 'expired clock')
  assert.equal(captureAgeMs(clock, 9900, 119), undefined, 'before clock reply')
  assert.equal(captureAgeMs(clock, 20000, 1100), undefined, 'future capture')
  assert.equal(captureAgeMs(clock, NaN, 1100), undefined)
})

test('H.264 capture stamp is camera and epoch bound, and a displayed frame expires', async () => {
  const { decodeCaptureStamp, captureDeadline } = await loadBundle('bench-camera')
  const bytes = Buffer.from('00b2000030390000000c809c1a00', 'hex').subarray(1, 13)
  const stamp = decodeCaptureStamp(bytes, 2, 12345)
  assert.equal(stamp, 3200)
  assert.equal(decodeCaptureStamp(bytes, 1, 12345), undefined)
  assert.equal(decodeCaptureStamp(bytes, 2, 12346), undefined)
  assert.equal(decodeCaptureStamp(bytes.subarray(1), 2, 12345), undefined)
  const clock = { epoch: 12345, elapsed_ms: 3200, started: 100, received: 110 }
  for (const age of [180, 200, 1500, 1996]) {
    const now = clock.started + age
    const expiry = captureDeadline(clock, stamp, now)
    assert.ok(expiry > now && expiry < now + 2000 - age)
    assert.equal(captureDeadline(clock, stamp, Math.ceil(expiry)), 0)
  }
  bytes[6] ^= 1
  assert.equal(decodeCaptureStamp(bytes, 2, 12345), undefined)
})

test('signed Guardian reset is one-shot, capability gated and requires a new aligned takeover', async context => {
  const f = controllerFixture()
  const c = f.controller
  let wall = Date.now()
  context.mock.method(Date, 'now', () => wall)
  const report = (speed, error = 'REMOTE_EMERGENCY_STOP', age = 0) => {
    const cleared = error === 'ERROR_NONE'
    const sample = message => ({ message, source_timestamp_ms: wall - age, age_ms: age })
    c.updateArbitration(sample({ state: cleared ? 'MANUAL' : 'EMERGENCY', error_code: error,
      safety_override: cleared ? 'SAFETY_OVERRIDE_NONE' : 'SAFETY_OVERRIDE_HARD_ESTOP',
      reason: cleared ? 'guardian_reset_to_standby' : 'remote_hard_estop' }),
    sample({ speed_mps: speed, steering_percentage: 16, driving_mode: cleared ? 'COMPLETE_MANUAL' : 'COMPLETE_AUTO_DRIVE' }), wall)
  }
  const reset = { ...controlProtocol.neutralCommand, guardian_reset: true }
  try {
    await c.acquire()
    f.accept()
    report(0)
    assert.throws(() => c.setCommand(reset))
    const feedback = () => f.accept({ ...f.feedback(), status: 'APPLIED', reason: 'cyber_published_reset_v1' })
    feedback()
    c.setCommand({ ...controlProtocol.neutralCommand, brake: 100 })
    report(0.11)
    assert.throws(() => c.setCommand(reset))
    report(0, 'SYSTEM_STATUS_FAULT')
    assert.throws(() => c.setCommand(reset))
    report(0, 'REMOTE_CMD_TIMEOUT', 2000)
    assert.throws(() => c.setCommand(reset))
    report(-0.1)
    c.setCommand(reset)
    await c.tick()
    feedback()
    await c.tick()
    assert.deepEqual(f.publishedCommands, [reset, controlProtocol.neutralCommand])
    assert.equal(c.canTakeover, false)
    const resetTime = wall
    wall += 50
    const manual = { message: { state: 'MANUAL', error_code: 'ERROR_NONE',
      safety_override: 'SAFETY_OVERRIDE_NONE', reason: 'guardian_reset_to_standby' },
      source_timestamp_ms: wall, age_ms: 0 }
    const chassis = { message: { driving_mode: 'COMPLETE_AUTO_DRIVE', speed_mps: 0, steering_percentage: 16 },
      source_timestamp_ms: wall, age_ms: 0 }
    c.updateArbitration(manual, chassis, wall)
    assert.match(c.resetStatus, /COMPLETE_AUTO_DRIVE/)
    assert.equal(c.resetConfirmed, false)
    chassis.message.driving_mode = 'COMPLETE_MANUAL'
    c.updateArbitration(manual, { ...chassis, source_timestamp_ms: resetTime, age_ms: 50 }, wall)
    assert.equal(c.resetConfirmed, false)
    report(0.2, 'ERROR_NONE')
    assert.equal(c.resetConfirmed, false)
    report(0, 'ERROR_NONE')
    assert.equal(c.resetConfirmed, true)
    assert.equal(c.handheldReady, false)
    assert.throws(() => c.setCommand({ ...controlProtocol.neutralCommand, brake: 20 }))
    c.setCommand({ ...controlProtocol.neutralCommand, steering: -16, brake: 20 })
    await c.tick()
    assert.equal(f.publishedCommands.at(-1).steering, -16)
    assert.equal(c.handheldReady, false)
    const drive = { ...controlProtocol.neutralCommand, throttle: 10, direction: 1 }
    assert.throws(() => c.setCommand(drive))
    const remote = () => {
      const sample = message => ({ message, source_timestamp_ms: wall, age_ms: 0 })
      c.updateArbitration(sample({ state: 'REMOTE', error_code: 'ERROR_NONE', safety_override: 'SAFETY_OVERRIDE_NONE' }),
        sample({ driving_mode: 'COMPLETE_AUTO_DRIVE', steering_percentage: 16, speed_mps: 0 }), wall)
    }
    remote()
    assert.equal(c.handheldReady, false)
    wall += 50
    remote()
    assert.equal(c.handheldReady, true)
    c.setCommand(drive)
  } finally { await c.release() }
})

test('a previous lease stop may clear only with acknowledged, fresh stationary manual standby', async () => {
  const f = controllerFixture()
  const c = f.controller
  const report = (speed = 0, mode = 'COMPLETE_MANUAL', error = 'ERROR_NONE', age = 0) => {
    const wall = Date.now()
    const sample = message => ({ message, source_timestamp_ms: wall - age, age_ms: age })
    c.updateArbitration(sample({ state: 'MANUAL', error_code: error, safety_override: 'SAFETY_OVERRIDE_NONE' }),
      sample({ speed_mps: speed, steering_percentage: 0, driving_mode: mode }), wall)
  }
  try {
    await c.acquire()
    f.accept()
    report()
    assert.equal(c.cleanStandby, false)
    await c.tick()
    f.accept({ ...f.feedback(), status: 'APPLIED', reason: 'cyber_published_reset_v1' })
    report(0, 'COMPLETE_MANUAL', 'ERROR_NONE', 2000)
    assert.equal(c.cleanStandby, false)
    report(0.11)
    assert.equal(c.cleanStandby, false)
    report(0, 'COMPLETE_AUTO_DRIVE')
    assert.equal(c.cleanStandby, false)
    report(0, 'COMPLETE_MANUAL', 'SYSTEM_STATUS_FAULT')
    assert.equal(c.cleanStandby, false)
    report()
    assert.equal(c.cleanStandby, true)
    assert.equal(c.takeoverBlocker, '')
    c.setCommand({ ...controlProtocol.neutralCommand, brake: 100 })
    report()
    assert.equal(c.cleanStandby, false)
    assert.equal(c.canTakeover, false)
  } finally { await c.release() }
})

test('Chrome A1/X3 layout replays RB, A, X and RB through the signed controller', async context => {
  const saved = new Map()
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: (k, v) => saved.set(k, v), getItem: k => saved.get(k), removeItem: k => saved.delete(k),
  } })
  context.after(() => {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage)
    else delete globalThis.localStorage
  })
  const pad = {
    index: 0, id: 'test-controller', mapping: 'standard', connected: true,
    axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
  }
  assert.equal(controlInput.rememberGamepadLayout(pad, 'A1-X3'), true)
  assert.equal(controlInput.gamepadLayout({ ...pad, id: 'other' }, layouts).mapping.resetButton, 2)
  const f = controllerFixture()
  const c = f.controller
  let wall = Date.now()
  context.mock.method(Date, 'now', () => wall)
  const report = (state, reason) => {
    wall += 50
    const sample = message => ({ message, source_timestamp_ms: wall, age_ms: 0 })
    c.updateArbitration(sample({ state, reason,
      error_code: state === 'EMERGENCY' ? 'REMOTE_EMERGENCY_STOP' : 'ERROR_NONE',
      safety_override: state === 'EMERGENCY' ? 'SAFETY_OVERRIDE_HARD_ESTOP' : 'SAFETY_OVERRIDE_NONE' }),
    sample({ speed_mps: 0, steering_percentage: 12,
      driving_mode: state === 'MANUAL' ? 'COMPLETE_MANUAL' : 'COMPLETE_AUTO_DRIVE' }), wall)
  }
  const input = new controlInput.ControlInput({
    requireEmergencyConfirmation: true, send: async intent => c.setCommand(controlInput.toV2ControlCommand(intent)),
    onChange: () => {}, onError: error => { throw error },
  })
  let view
  const monitor = new controlInput.GamepadInput(input, value => { view = value }, () => 0, () => true, {
    standardMapping: v2GamepadMapping, mappingForPad: device => controlInput.gamepadLayout(device, layouts).mapping,
    canDrive: () => c.handheldReady, takeoverBlocker: () => c.takeoverBlocker,
    takeover: () => c.setCommand(c.takeoverHold), resetBlocker: () => c.resetBlocker,
    resetGuardian: () => c.setCommand({ ...controlProtocol.neutralCommand, guardian_reset: true }),
  })
  const poll = () => monitor.poll([pad], true)
  const tap = i => {
    pad.buttons[i] = { pressed: true, value: 1 }; poll(); poll()
    pad.buttons[i] = { pressed: false, value: 0 }; poll()
  }
  const publish = async () => {
    await c.tick()
    f.accept({ ...f.feedback(), status: 'APPLIED', reason: 'cyber_published_reset_v1' })
    return f.publishedCommands.at(-1)
  }
  try {
    poll()
    assert.equal(view.confirmed, false)
    monitor.confirmMapping(true)
    await c.acquire()
    f.accept()
    await publish()
    input.setAvailable(true)
    report('MANUAL')
    poll(); tap(5)
    assert.deepEqual(await publish(), c.takeoverHold)
    report('REMOTE')
    poll(); tap(1)
    assert.equal((await publish()).brake, 100)
    report('EMERGENCY')
    tap(2)
    assert.equal((await publish()).brake, 100)
    tap(3)
    assert.equal((await publish()).guardian_reset, true)
    assert.deepEqual(await publish(), controlProtocol.neutralCommand)
    report('MANUAL', 'guardian_reset_to_standby')
    assert.equal(c.resetConfirmed, true)
    input.confirmEmergencyRecovery()
    poll(); tap(5)
    assert.deepEqual(await publish(), c.takeoverHold)
    report('REMOTE')
    assert.equal(c.handheldReady, true)
    const fallback = controlInput.gamepadLayout(pad, [layouts[0]])
    assert.deepEqual(fallback.mapping, layouts[0].mapping)
    assert.notEqual(fallback.mapping, layouts[0].mapping)
    controlInput.rememberGamepadLayout(pad, layouts[0].id)
    assert.equal(controlInput.gamepadLayout(pad, layouts).mapping.resetButton, 2)
  } finally { input.setAvailable(false); await c.release() }
})


test('runtime layouts inherit axes and reject invalid or conflicting bindings', () => {
  const parse = controlInput.parseGamepadLayouts
  const config = structuredClone(layoutConfig)
  config.default.mapping.axisX = 2
  config.profiles.push({ id: 'alternate', label: 'Alternate', mapping: { takeoverButton: 4 } })
  const alternate = parse(config).at(-1).mapping
  assert.equal(alternate.axisX, 2)
  assert.equal(alternate.takeoverButton, 4)
  assert.equal(alternate.autoEnterButton, -1)
  for (const invalid of [{ resetButton: 1 }, { emergencyButton: -1 }, { takeoverButton: 1.5 },
    { invertY: 'false' }, { axisY: 2 }, { autoEnterButton: 0 }, { resetButon: 3 }]) {
    config.profiles.at(-1).mapping = invalid
    assert.throws(() => parse(config))
  }
  config.profiles.at(-1).mapping = {}
  config.profiles.at(-1).id = config.default.id
  assert.throws(() => parse(config))
})

test('trace records callback identity, bounded queue loss and only displayed frame references on dispatch', async () => {
  const { DashboardTrace } = await loadBundle('dashboard-trace')
  const originalFetch = globalThis.fetch
  const batches = []
  const status = {trace_id: 'test-trace', gateway_ms: Date.now(), start_ms: Date.now(), coverage: {}}
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('/browser')) batches.push(await new Response(init.body.stream().pipeThrough(new DecompressionStream('gzip'))).json())
    return Response.json(status)
  }
  const trace = new DashboardTrace('car-test', 'test', () => {})
  try {
    trace.frame('front', {sid: 'TR_old'}, {rtpTimestamp: 55})
    await trace.start('viewing')
    await trace.flush()
    const track = {sid: 'TR_new'}
    trace.frame('left', track, {rtpTimestamp: 0xffffffff})
    trace.frame('left', track, {rtpTimestamp: 0})
    trace.frame('right', {sid: 'TR_right'}, {})
    trace.control({stage:'command.dispatched',session_id:'session',revision:1,sequence:2})
    for (let i=0;i<1040;i++) trace.frame('right', track, {})
    await trace.flush()
    const batch = batches.at(-1)
    assert.equal(batch.events.length, 200)
    assert.equal(batch.drops, 20)
    assert.equal(batch.events[0].track_sid, 'TR_new')
    assert.equal(batch.events[1].subscriber_rtp, 0)
    assert.equal(batch.events[1].generation, batch.events[0].generation)
    assert.notEqual(batch.events[2].generation, batch.events[1].generation)
    assert.equal(batch.events[2].subscriber_rtp, undefined)
    assert.deepEqual(batch.events[3].displayed_frames, {left:2, right:3})
    // A lost HTTP response can leave the accepted batch pending locally.
    let first = true
    globalThis.fetch = async (_url, init) => {
      batches.push(await new Response(init.body.stream().pipeThrough(new DecompressionStream('gzip'))).json())
      if (first) { first = false; throw new Error('response lost') }
      return Response.json(status)
    }
    await trace.flush()
    await trace.flush()
    assert.deepEqual(batches.at(-2), batches.at(-1))
  } finally { trace.dispose(); globalThis.fetch = originalFetch }
})

test('a slow stopped-trace transfer is shared, retryable and retained until disposal', async () => {
  const { DashboardTrace } = await loadBundle('dashboard-trace')
  const originalFetch = globalThis.fetch
  const trace = new DashboardTrace('car-test', 'fixture', () => {})
  trace.status = {trace_id: 'test-id', stop_ms: 2}
  let requests = 0
  const payload = '{"version":1,"events":[]}'
  globalThis.fetch = async (_url, init) => {
    requests++
    if (requests === 1) return new Response(null, {status: 503})
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 4200)
      init.signal.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal.reason) }, {once: true})
    })
    return new Response(payload, {headers: {'Content-Type': 'application/json'}})
  }
  try {
    await trace.collect()
    assert.match(trace.error, /503/)
    assert.equal(trace.file, undefined)
    const retry = trace.collect()
    assert.equal(trace.preparingFile, true)
    await trace.collect()
    await retry
    assert.equal(requests, 2)
    assert.equal(trace.error, '')
    assert.equal(trace.file.name, 'teleop-trace-car-test-test-id.json')
    const url = trace.file.url
    assert.equal(await (await originalFetch(url)).text(), payload)
    await trace.collect()
    assert.equal(requests, 2)
    trace.dispose()
    await assert.rejects(originalFetch(url))
  } finally { globalThis.fetch = originalFetch; trace.dispose() }
})

test('client video uses actual receiver deltas, reports changes and resets on SSRC switches or counter resets', async () => {
  const { videoSample, formatBitrate } = await loadBundle('client-video-stats')
  const row = { type: 'inbound-rtp', kind: 'video', id: 'in', ssrc: 1, timestamp: 500, bytesReceived: 1200,
    frameWidth: 1920, frameHeight: 1080 }
  const report = (changes = {}) => new Map([
    ['in', {...row, ...changes}],
    ['audio', {...row, kind: 'audio'}],
    ['out', {...row, type: 'outbound-rtp'}],
    ['repair', {...row, codecId: 'rtx'}],
    ['rtx', {mimeType: 'video/rtx'}],
  ])
  const first = videoSample(report())
  assert.equal(formatBitrate(first.bitrate), '—')
  assert.equal(first.resolution, '1920 × 1080')
  const next = videoSample(report({timestamp: 1000, bytesReceived: 251200, frameWidth: 1280, frameHeight: 720}), first)
  assert.equal(formatBitrate(next.bitrate), '4.00 Mbps')
  assert.equal(next.resolution, '1280 × 720')
  assert.equal(formatBitrate(videoSample(report({timestamp: 1600}), first).bitrate), '0 kbps')
  for (const changes of [{timestamp: 500}, {timestamp: 600, ssrc: 2}, {timestamp: 700, bytesReceived: 5}]) {
    assert.equal(videoSample(report(changes), first).bitrate, undefined)
  }
  assert.equal(videoSample(report({frameHeight: 0})).resolution, undefined)
  assert.equal(videoSample(report({bytesReceived: NaN})), undefined)
  assert.equal(videoSample(undefined), undefined)
})

test('trace caps compressed bytes and excludes inactive center cameras from dispatch references', async () => {
  const { DashboardTrace } = await loadBundle('dashboard-trace')
  const originalFetch = globalThis.fetch
  const trace = new DashboardTrace('car-test', 'fixture', () => {})
  const batches = []
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('/browser')) {
      assert.equal(init.headers['Content-Type'], 'application/gzip')
      assert.ok(init.body.size <= 4096)
      batches.push(await new Response(init.body.stream().pipeThrough(new DecompressionStream('gzip'))).json())
    }
    return Response.json({trace_id: 'test', gateway_ms: Date.now(), coverage: {}})
  }
  try {
    await trace.start('viewer')
    await trace.flush()
    trace.frame('center', {sid: 'TR_center'}, {})
    trace.frame('rear-center', {sid: 'TR_rear'}, {}, false)
    trace.control({stage: 'command.dispatched', session_id: 'session', sequence: 1, revision: 1})
    trace.frame('rear-center', {sid: 'TR_rear'}, {}, true)
    trace.control({stage: 'command.dispatched', session_id: 'session', sequence: 2, revision: 1})
    for (let i = 0; i < 195; i++) trace.frame('left', {sid: 'TR_' + webcrypto.randomUUID()}, {rtpTimestamp: i})
    await trace.flush()
    const batch = batches.at(-1)
    assert.deepEqual(batch.events[2].displayed_frames, {center: 1})
    assert.deepEqual(batch.events[4].displayed_frames, {'rear-center': 3})
    assert.ok(batch.drops > 0)
    assert.equal(batch.events.length + batch.drops, 200)
  } finally { trace.dispose(); globalThis.fetch = originalFetch }
})

test('controller verification requires fresh separate presses, neutral sticks and continuous samples', async () => {
  const { startVerification, sampleVerification } = await loadBundle('controller-verification')
  let state = startVerification()
  let now = 1000
  function sample(pressed, x = 0) {
    const pad = { axes: [x, 0, 0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i) })) }
    state = sampleVerification(state, pad, v2GamepadMapping, now += 40)
  }
  sample([7])
  sample([])
  sample([7, 5])
  sample([7])
  sample([])
  sample([12])
  sample([])
  sample([7], 0.16)
  sample([7])
  assert.deepEqual(state.buttons, [])
  for (const index of [7, 7, 5, 0, 3, 6]) {
    sample([])
    sample([index])
    sample([index])
  }
  assert.deepEqual(state.buttons, [7, 5, 0, 3, 6])
  sample([], 0.15)
  sample([], 0.03)
  assert.equal(state.peak, 0.15)
  now += 3000
  sample([])
  assert.equal(state.since, now)
  sample([], 0.151)
  assert.equal(state.since, 0)
})

test('verified buttons persist by controller signature, reject invalid bindings and restore defaults', context => {
  const pad = { index: 0, id: 'custom', connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array(17).fill({ pressed: false }) }
  const saved = new Map()
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: (k, v) => saved.set(k, v), getItem: k => saved.get(k), removeItem: k => saved.delete(k),
  } })
  context.after(() => {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage)
    else delete globalThis.localStorage
  })
  const save = values => controlInput.saveVerifiedButtons(pad, v2GamepadMapping, values)
  const read = () => controlInput.gamepadLayout(pad, layouts).mapping
  assert.equal(save([4, 5, 0, 3, 7]), true)
  for (const invalid of [[4], [4, 5, 4, 3, 7], [4, 5, 12, 3, 7], [4, 5, 20, 3, 7], [4, 5, -1, 3, 7]]) {
    assert.equal(save(invalid), false)
  }
  assert.deepEqual(read(), { ...v2GamepadMapping, requestControlButton: 4, emergencyButton: 0, resetButton: 3, gearCycleButton: 7 })
  assert.equal(controlInput.gamepadLayout({ ...pad, id: 'other' }, layouts).mapping, v2GamepadMapping)
  saved.set([...saved.keys()][0], 'v1:[4,4,0,3,7]')
  assert.notEqual(read(), v2GamepadMapping)
  assert.deepEqual(read(), v2GamepadMapping)
  assert.equal(controlInput.restoreDefaultLayout(pad), true)
  assert.equal(read(), v2GamepadMapping)
})
