import { expect, test as base, type Page } from '@playwright/test'
import axe from 'axe-core'
import { build, buildSync } from 'esbuild'
import { resolve } from 'node:path'
import type { FleetMap } from '../src/lib/fleet-map'
import type { ChassisMessage, VehicleDirectoryEntry } from '../src/lib/vehicles-api'

declare global { interface Window { axe: typeof axe } }
// Synthetic loop in metres. No private map assets or running services are needed.
const circuit: [number, number][] = [
  [40, 120], [40, 240], [60, 260], [220, 260], [260, 220],
  [420, 220], [440, 200], [440, 60], [420, 40], [60, 40], [40, 60],
]
const map: FleetMap = {
  schema_version: 1, id: 'circuit', frame_id: 'map:circuit', version: '测试场 · 环线 01',
  units: 'meters', bounds: [0, 0, 480, 300],
  lanes: circuit.map((_, i) => ({
    id: String(i), center: [circuit[i], circuit[(i + 1) % circuit.length]], left: [], right: [],
  })),
}

const screens = [
  ['fleet', '', 'fleet-overview'],
  ['monitor', 'page=monitor', 'vehicle-monitor-list'],
  ['detail', 'page=monitor&view=detail&vehicle=sim-004', 'vehicle-monitor-detail'],
  ['drive', 'page=drive', 'remote-driving-list'],
  ['workbench', 'page=drive&driveVehicle=sim-004', 'remote-driving-workbench'],
  ['alerts', 'page=alerts', 'alert-dashboard'],
  ['queue', 'page=alerts&alertSection=work', 'vehicle-timeline'],
  ['history', 'page=alerts&alertSection=history', 'vehicle-alert-center'],
  ['tasks', 'page=tasks', 'task-center'],
  ['debug', '', 'fleet-overview'],
] as const

const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const unexpected: string[] = []
    await page.routeWebSocket('**/*', socket => {
      unexpected.push('WebSocket')
      void socket.close()
    })
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== baseURL || url.pathname.startsWith('/api/')) {
        unexpected.push(url.pathname)
        return route.abort()
      }
      if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: '' })
      if (url.pathname === '/maps/index.json') return route.fulfill({ json: { maps: [{ id: map.id, version: map.version }] } })
      if (url.pathname === '/maps/circuit.json') return route.fulfill({ json: map })
      return route.continue()
    })
    await use(page)
    expect(unexpected, 'Unexpected external or API traffic').toEqual([])
    expect((await page.pageErrors()).map(error => error.message)).toEqual([])
  },
})

async function preview(page: Page, [name, query, id]: typeof screens[number]) {
  await page.goto('/?preview=1#/?' + query)
  await expect(page.getByTestId(id)).toBeVisible()
  if (name === 'tasks') await page.getByRole('button', { name: '新建任务' }).click()
  if (name === 'debug') await page.getByRole('button', { name: '调试视图', exact: true }).click()
  await expect(page.locator('main')).not.toContainText(/stream_id|反馈序号|开始追踪|mock-3-raised/)
}

async function checkAccessibility(page: Page) {
  if (!await page.evaluate(() => Boolean(window.axe))) await page.addScriptTag({ content: axe.source })
  const issues = await page.evaluate(async () => {
    const audit = await window.axe.run(document, {
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
    })
    return audit.violations.map(({ id, nodes }) => ({
      id, nodes: nodes.slice(0, 3).map(({ target, failureSummary }) => ({ target, failureSummary })),
    }))
  })
  expect(issues).toEqual([])
}

async function checkWidth(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  expect(await page.locator('.responsive-table:visible').evaluateAll(tables =>
    tables.filter(table => table.parentElement!.scrollWidth > table.parentElement!.clientWidth).map(table => table.className),
  )).toEqual([])
}

for (const screen of screens) {
  const name = screen[0]
  test(`${name} @a11y`, async ({ page }) => {
    await preview(page, screen)
    await checkAccessibility(page)
    for (const [width, height] of [[1440, 900], [1024, 768], [900, 500], [768, 844], [390, 844], [320, 680]]) {
      await page.setViewportSize({ width, height })
      await checkWidth(page)
      if (width === 390 && ['drive', 'monitor', 'history'].includes(name)) await checkAccessibility(page)
    }
  })

  test(`${name} @visual`, async ({ page }) => {
    await page.clock.install({ time: new Date('2026-06-15T01:00:00Z') })
    await page.clock.pauseAt(new Date('2026-06-15T01:00:02Z'))
    await preview(page, screen)
    await expect(page).toHaveScreenshot(name + '.png')
    if (['fleet', 'workbench', 'drive', 'monitor', 'history'].includes(name)) {
      await page.setViewportSize({ width: 390, height: 844 })
      await expect(page).toHaveScreenshot(name + '-mobile.png', { fullPage: true })
    }
  })
}

test('keyboard map selection, filters, and debug preserve context @a11y', async ({ page }) => {
  await preview(page, screens[0])
  const marker = page.getByRole('button', { name: '选择 sim-004' })
  await marker.press('Enter')
  const row = page.getByRole('button', { name: '选中 sim-004' })
  await expect(row).toHaveAttribute('aria-pressed', 'true')
  await page.getByLabel('筛选车队车辆').fill('004')
  await expect(page).toHaveURL(/fleetQuery=004/)
  const url = page.url()
  const trigger = page.getByRole('button', { name: '调试视图', exact: true })
  await trigger.press('Enter')
  await expect(page.getByRole('complementary')).toContainText('mock-circuit-')
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(page.getByRole('complementary')).toBeHidden()
  await expect(page).toHaveURL(url)
  await expect(row).toHaveAttribute('aria-pressed', 'true')
  await page.getByLabel('地图设置').click()
  await page.getByLabel('车辆标签').uncheck()
  await expect(marker.locator('text')).toHaveCount(0)
  await page.getByRole('button', { name: '查看车辆详情' }).click()
  await page.getByRole('button', { name: '健康状态' }).click()
  await expect(page.getByText('模拟底盘故障')).toBeVisible()
  await checkAccessibility(page)
})

test('login and administration @a11y', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '登录组织运营平台' })).toBeVisible()
  await checkAccessibility(page)
  await page.goto('/#/admin')
  await expect(page.getByRole('button', { name: '管理员登录' })).toBeVisible()
  await checkAccessibility(page)
})

async function signIn(page: Page, role: 'viewer' | 'remote_operator' | 'org_admin' = 'viewer', report?: VehicleDirectoryEntry) {
  const organization = { org_id: '11111111-1111-4111-8111-111111111111', name: '东区测试车队 · 运营调度管理中心', role, scope: role === 'remote_operator' ? 'all' : 'none', can_manage: role === 'org_admin', vehicle_ids: [] }
  const vehicle = {
    vehicle_id: 'test-one', name: '测试车辆', state: null, received_at_ms: null,
    server_time_ms: Date.now(), online: false, control: { status: 'free', is_self: false },
  }
  let viewing = 0
  await page.route('**/api/auth/me', route => route.fulfill({ json: { Name: 'operator-name-for-layout-tests' } }))
  await page.route('**/api/organizations/context', route => route.fulfill({ json: { mode: 'managed', organizations: [organization] } }))
  await page.route('**/api/vehicles?include=primary_camera', route => route.fulfill({ json: { vehicles: [report ?? vehicle] } }))
  await page.route('**/api/vehicles/test-one/viewing/acquire', route => {
    viewing++
    return route.fulfill({ status: 403 })
  })
  page.once('dialog', dialog => dialog.accept('local-fixture'))
  await page.goto('/?dev=1#/')
  await page.getByRole('button', { name: '本机开发令牌登录' }).click()
  await expect(page.getByRole('button', { name: '选中 测试车辆' })).toBeVisible()
  await expect(page.getByLabel('车辆位置地图')).toHaveCount(0)
  return { organization, viewing: () => viewing }
}

test('organization driver view keeps diagnostics separate on viewing failure @a11y', async ({ page }) => {
  const { viewing } = await signIn(page)
  await page.getByRole('button', { name: '远程驾驶', exact: true }).click()
  await page.getByRole('button', { name: '进入 测试车辆 工作台' }).press('Enter')
  await expect(page.getByText(/监看租约请求失败/)).toBeVisible()
  await expect(page.getByRole('button', { name: '申请控制权' })).toBeDisabled()
  await expect(page.getByText('近期链路日志')).toHaveCount(0)
  const debug = page.getByRole('button', { name: '调试视图', exact: true })
  await debug.click()
  await expect(page.getByText('近期链路日志')).toBeVisible()
  await expect(page.getByRole('complementary')).toContainText('video_failed')
  await expect(page.locator('body')).not.toContainText('local-fixture')
  await checkAccessibility(page)
  await debug.click()
  await expect(page.getByText('近期链路日志')).toHaveCount(0)
  expect(viewing()).toBe(1)
})

test('phone map, offline filter and fullscreen camera wall @a11y', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await preview(page, screens[0])
  const mapArea = await page.getByRole('group', { name: '车辆位置地图' }).boundingBox()
  const zoom = await page.getByRole('button', { name: '放大地图' }).boundingBox()
  expect(zoom!.y).toBeGreaterThanOrEqual(mapArea!.y + mapArea!.height)
  await page.getByRole('button', { name: '离线 1' }).click()
  await expect(page.locator('[data-vehicle]')).toHaveCount(1)
  await page.getByRole('button', { name: '选中 sim-007' }).click()
  await expect(page.locator('.selection')).toContainText('最后已知位置')
  await checkAccessibility(page)
  await preview(page, screens[4])
  const fullscreen = page.getByRole('button', { name: '全屏查看' })
  await fullscreen.click()
  const wall = page.locator('.camera-wall')
  await expect(wall).toContainText('sim-004')
  expect(await wall.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 })
  await page.keyboard.press('Escape')
  await expect(fullscreen).toBeVisible()
})

test('map failures keep developer instructions in the debug view @a11y', async ({ page }) => {
  await page.route('**/maps/index.json', route => route.fulfill({ status: 404 }))
  await page.goto('/?preview=1')
  await expect(page.locator('main')).toContainText('数据加载失败')
  await expect(page.locator('body')).not.toContainText('prepare:maps')
  await page.getByRole('button', { name: '调试视图', exact: true }).click()
  await expect(page.getByRole('complementary')).toContainText('prepare:maps')
  await checkAccessibility(page)
})

async function openOperatorWorkbench(page: Page) {
  await page.route('**/api/vehicles/test-one/control/bench-clock', route =>
    route.fulfill({ json: { epoch: 1, elapsed_ms: 100, receiver_ttl_ms: 0 } }))
  const { viewing } = await signIn(page, 'remote_operator')
  await page.getByRole('button', { name: '远程驾驶', exact: true }).click()
  await page.getByRole('button', { name: '进入 测试车辆 工作台' }).click()
  await expect(page.getByText(/监看租约请求失败/)).toBeVisible()
  await expect(page.getByText('手柄状态', { exact: true })).toBeVisible()
  return viewing
}

async function checkLatencyPlacement(page: Page) {
  const overlay = page.getByRole('group', { name: '相机与控制延迟（毫秒）' })
  await expect(overlay).toBeInViewport({ ratio: 1 })
  const overlaps = await overlay.evaluate(element => {
    const box = element.getBoundingClientRect()
    const video = document.querySelector('[data-camera="center"] video')!.getBoundingClientRect()
    const conflicts = []
    if (Array.from(element.querySelectorAll('dd')).some(item => item.scrollWidth > item.clientWidth)) {
      conflicts.push('truncated latency')
    }
    if (box.top < video.top || box.right > video.right || box.bottom > video.bottom || box.left < video.left) {
      conflicts.push('outside center video')
    }
    for (const selector of ['[data-camera="left"]', '[data-camera="right"]', '[data-camera="center"] .feed-header',
      '[data-camera="center"] .frame-warning', '.hud-map', '.hud-dial', '.control-dock']) {
      const other = document.querySelector(selector)?.getBoundingClientRect()
      if (other && box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top) {
        conflicts.push(selector)
      }
    }
    return conflicts
  })
  expect(overlaps).toEqual([])
}

test('control availability and stop bar remain visible in fullscreen @a11y', async ({ page }) => {
  const viewing = await openOperatorWorkbench(page)
  await checkLatencyPlacement(page)
  const stop = page.getByRole('button', { name: /急停（Space）/ })
  await expect(stop).toBeDisabled()
  await expect(page.getByRole('button', { name: '申请控制权' })).toBeDisabled()
  await expect(page.locator('main')).not.toContainText(/反馈序号|导出近期遥操作诊断/)
  await expect(page.getByText('手柄检测与映射')).toHaveCount(0)
  await expect(page.getByLabel('手柄布局')).toHaveCount(0)
  await checkAccessibility(page)
  const debug = page.getByRole('button', { name: '调试视图', exact: true })
  await debug.click()
  await expect(page.getByRole('complementary')).toContainText('反馈序号')
  await page.getByRole('button', { name: '全屏查看' }).click()
  const exposed = await page.locator('body').ariaSnapshot()
  expect(exposed).toContain('急停（Space）')
  expect(exposed).toContain('停止并停用手柄')
  expect(exposed).not.toContain('手柄状态')
  await checkAccessibility(page)
  for (const [width, height, minMirrorHeight = 50] of [
    [1440, 900], [900, 500], [844, 390], [568, 320], [480, 320],
    [375, 320, 40], [320, 320, 22], [390, 844], [320, 568],
  ]) {
    await page.setViewportSize({ width, height })
    await expect(stop).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('button', { name: '停止并停用手柄' })).toBeInViewport({ ratio: 1 })
    expect(await stop.evaluate(button => {
      const box = button.getBoundingClientRect()
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === button
    })).toBe(true)
    expect(await page.locator('.camera-wall').evaluate(wall => wall.contains(document.elementFromPoint(10, 10)))).toBe(true)
    const dock = await page.locator('.control-dock').boundingBox()
    const gauge = await page.locator('.hud-dial').boundingBox()
    expect(gauge!.y + gauge!.height).toBeLessThan(dock!.y)
    const gear = await page.locator('.hud-gear').boundingBox()
    const speed = await page.locator('.hud-speed').boundingBox()
    const pedal = await page.locator('.hud-pedal-value').first().boundingBox()
    expect(pedal!.y + pedal!.height).toBeLessThan(gear!.y)
    expect(gear!.y + gear!.height).toBeLessThan(speed!.y)
    const mirror = await page.locator('[data-camera="right"] video').boundingBox()
    expect(mirror!.height).toBeGreaterThan(minMirrorHeight)
    expect(mirror!.y + mirror!.height).toBeLessThan(gauge!.y)
    await checkLatencyPlacement(page)
    await checkWidth(page)
  }
  await page.keyboard.press('Escape')
  await expect(page.getByRole('complementary')).toBeVisible()
  await expect(stop).toBeDisabled()
  expect(viewing()).toBe(1)
})

async function mockDirectory(page: Page) {
  await page.route('**/api/admin/organizations/*/people', route => route.fulfill({ json: [] }))
  await page.route('**/api/admin/organizations/*/vehicles', route =>
    route.fulfill({ json: [{ name: '测试车辆', vehicle_id: 'test-one', status: 'active', subject: 'local' }] }))
}

test('managed fleet, account navigation and directory tabs @a11y', async ({ page }) => {
  const { organization } = await signIn(page, 'org_admin')
  await checkAccessibility(page)
  for (const width of [1440, 1242, 1102, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await checkWidth(page)
    await expect(page.getByLabel('当前组织')).toBeInViewport()
  }
  await page.route('**/api/admin/context', route =>
    route.fulfill({ json: { mode: 'managed', organizations: [organization], platform_admin: true } }))
  await mockDirectory(page)
  await page.getByRole('button', { name: '打开导航' }).click()
  await page.getByRole('link', { name: '组织管理' }).click()
  const vehicles = page.getByRole('tab', { name: /车辆管理/ })
  await expect(vehicles).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('table')).toContainText('test-one')
  await checkWidth(page)
  await checkAccessibility(page)
  await vehicles.press('ArrowRight')
  await expect(page.getByRole('tab', { name: /人员管理/ })).toBeFocused()
  await checkWidth(page)
  await page.getByRole('button', { name: '打开导航' }).click()
  const nav = page.getByRole('navigation', { name: '主导航' })
  await expect(nav.getByRole('link', { name: '组织管理' })).toHaveAttribute('aria-current', 'page')
  await nav.getByRole('button', { name: '车辆监控' }).click()
  await expect(page.getByTestId('vehicle-monitor-list')).toBeVisible()
})

test('failed services keep raw responses out of the dashboard @a11y', async ({ page }) => {
  await page.route('**/api/auth/me', route => route.fulfill({ status: 503, body: 'raw-server-diagnostic' }))
  page.once('dialog', dialog => dialog.accept('fixture-only'))
  await page.goto('/?dev=1#/')
  await page.getByRole('button', { name: '本机开发令牌登录' }).click()
  await expect(page.getByRole('alert')).toContainText('登录服务暂不可用')
  await expect(page.locator('body')).not.toContainText('raw-server-diagnostic')
  await signIn(page, 'org_admin')
  // Directory requests run in parallel with the administrator context.
  await mockDirectory(page)
  await page.route('**/api/admin/context', route =>
    route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', error: 'raw-server-diagnostic', request_id: 'test-correlation' } }))
  await page.getByRole('link', { name: '组织管理' }).click()
  await expect(page.getByRole('alert')).toContainText('管理服务暂不可用')
  await expect(page.getByRole('table')).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText('test-one')
  await expect(page.locator('body')).not.toContainText(/raw-server-diagnostic|test-correlation/)
  await page.getByRole('button', { name: '调试视图', exact: true }).click()
  await expect(page.getByRole('complementary')).toContainText('test-correlation')
  await expect(page.locator('main')).not.toContainText('test-correlation')
  await checkAccessibility(page)
})

test('organization fleet and narrow account header @visual', async ({ page }) => {
  await signIn(page, 'org_admin')
  await expect(page).toHaveScreenshot('organization.png')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page).toHaveScreenshot('organization-mobile.png', { fullPage: true })
})

test('operator workspace with unavailable video @visual', async ({ page }) => {
  await openOperatorWorkbench(page)
  await expect(page).toHaveScreenshot('operator.png')
  await page.locator('.control-panel').evaluate(panel => panel.scrollIntoView({ block: 'center' }))
  await expect(page.locator('.control-panel')).toHaveScreenshot('controls.png')
})

test('sidebar keeps navigation and workspace context when collapsed @a11y', async ({ page }) => {
  await preview(page, screens[0])
  const nav = page.getByRole('navigation', { name: '主导航' })
  const names = ['车队总览', '车辆监控', '远程驾驶', '告警中心', '任务管理']
  await expect(nav.getByRole('button')).toHaveText(names)
  await expect(nav.getByRole('link', { name: '组织管理' })).toHaveAttribute('href', '/#/admin')
  const bounds = await nav.boundingBox()
  expect(bounds!.x).toBe(0)
  expect(bounds!.height).toBeGreaterThan(bounds!.width)
  const url = page.url()
  await page.getByRole('button', { name: '收起侧栏' }).press('Enter')
  await expect(page.getByRole('button', { name: '展开侧栏' })).toHaveAttribute('aria-expanded', 'false')
  await expect(page).toHaveURL(url)
  expect((await nav.boundingBox())!.width).toBeLessThan(bounds!.width / 2)
  await checkAccessibility(page)
  await nav.getByRole('button', { name: '车辆监控' }).press('Enter')
  await expect(page.getByTestId('vehicle-monitor-list')).toBeVisible()
  await page.reload()
  await expect(nav.getByRole('button', { name: '车辆监控' })).toHaveAttribute('aria-current', 'page')
  await page.getByRole('button', { name: '展开侧栏' }).click()
  await expect(page.getByRole('button', { name: '收起侧栏' })).toHaveAttribute('aria-expanded', 'true')
})

test('phone drawer traps and returns focus and closes on selection @a11y', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await preview(page, screens[0])
  const menu = page.getByRole('button', { name: '打开导航' })
  const drawer = page.getByRole('dialog')
  await menu.press('Enter')
  await expect(drawer.getByRole('button', { name: '关闭导航' })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(drawer.getByRole('link', { name: '组织管理' })).toBeFocused()
  await checkAccessibility(page)
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  await menu.click()
  await drawer.getByRole('button', { name: '任务管理' }).click()
  await expect(drawer).toHaveCount(0)
  await expect(page.getByTestId('task-center')).toBeVisible()
})

test('compact sidebar and mobile navigation @visual', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-06-15T01:00:00Z') })
  await page.clock.pauseAt(new Date('2026-06-15T01:00:02Z'))
  await preview(page, screens[0])
  await page.getByRole('button', { name: '收起侧栏' }).click()
  await expect(page).toHaveScreenshot('sidebar-compact.png')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '打开导航' }).press('Enter')
  await expect(page).toHaveScreenshot('sidebar-mobile.png')
})

for (const screen of [screens[2], screens[4]]) {
  test(`${screen[0]} fullscreen keeps the same feeds and limits instruments to the front view @a11y`, async ({ page }) => {
    await preview(page, screen)
    const main = page.locator('[data-camera="center"]')
    const left = page.locator('[data-camera="left"]')
    const right = page.locator('[data-camera="right"]')
    const hud = page.getByRole('group', { name: '车速与挡位' })
    await expect(hud).toHaveCount(0)
    const original = await main.locator('video').elementHandle()
    const fullscreen = page.getByRole('button', { name: '全屏查看' })
    if (screen[0] === 'workbench') {
      expect((await main.boundingBox())!.width).toBeGreaterThan(2 * (await left.boundingBox())!.width)
    }
    await fullscreen.press('Enter')
    await expect(hud).toBeVisible()
    await expect(page.getByRole('navigation', { name: '主导航' })).toBeHidden()
    const exposed = await page.locator('body').ariaSnapshot()
    expect(exposed).toContain('远程请求挡位 未知，底盘挡位 D')
    expect(exposed).not.toContain('主导航')
    await expect(hud.locator('.hud-gear strong')).toHaveText('—/D')
    await expect(hud.locator('.hud-speed')).toHaveText('7.2km/h')
    await expect(hud.getByRole('meter', { name: '油门' })).toHaveAttribute('aria-valuenow', '10')
    await expect(hud.getByRole('meter', { name: '制动' })).toHaveAttribute('aria-valuenow', '0')
    await expect(page.getByRole('img', { name: '车道参考 · 车头向上' })).toBeVisible()
    await checkAccessibility(page)
    for (const [width, height] of [[1440, 900], [900, 500], [844, 390], [390, 844], [320, 680]]) {
      await page.setViewportSize({ width, height })
      const center = await main.boundingBox()
      expect(center!.width).toBe(width)
      expect(center!.height).toBeGreaterThan(height * 0.75)
      for (const corner of [left, right, hud, page.getByRole('group', { name: '局部导航地图' })]) {
        await expect(corner).toBeInViewport({ ratio: 1 })
        const box = await corner.boundingBox()
        expect(box!.width * box!.height).toBeLessThan(center!.width * center!.height / 4)
      }
      await checkWidth(page)
    }
    await page.getByRole('button', { name: '平铺三路' }).click()
    await expect(hud).toHaveCount(0)
    await page.getByRole('button', { name: '主视角' }).click()
    await expect(hud).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(fullscreen).toBeFocused()
    await expect(hud).toHaveCount(0)
    expect(await main.locator('video').evaluate((video, saved) => video === saved, original)).toBe(true)
  })
}

for (const route of ['page=drive&driveVehicle=sim-001', 'page=monitor&view=detail&vehicle=sim-001']) {
  test(`read-only yard preview plays three local clips on ${route} @a11y`, async ({ page }) => {
    const maps: string[] = []
    page.on('request', request => { if (request.url().includes('/maps/')) maps.push(request.url()) })
    await page.clock.install()
    await page.goto('/?preview=1&demo=yard#/?' + route)
    await expect(page.getByText('合成画面', { exact: true })).toHaveCount(3)
    await expect(page.getByRole('button', { name: '申请控制权' })).toHaveCount(0)
    await expect(page.locator('.camera-hud')).toHaveCount(0)
    const center = page.locator('[data-camera="center"] video')
    const saved = await center.elementHandle()
    const playing = () => page.locator('video').evaluateAll(videos =>
      videos.filter(video => video instanceof HTMLVideoElement && !video.paused && video.currentTime > 0 && video.videoWidth > 0).length)
    await expect.poll(playing).toBe(3)
    await page.getByRole('button', { name: '全屏查看' }).click()
    await expect(page.locator('.camera-status')).toContainText('模拟数据 · 只读')
    await expect(page.locator('.hud-gear strong')).toHaveText(/[DR]\/[DR]/)
    await expect(page.locator('.hud-speed')).toHaveText(/\d+\.\dkm\/h/)
    await expect(page.locator('.hud-map')).toContainText('车道参考')
    await expect(page.locator('.hud-dial').getByRole('meter')).toHaveCount(2)
    for (const selector of ['.hud-map', '.hud-dial']) {
      await expect(page.locator(selector)).toHaveCSS('background-color', 'rgba(10, 19, 28, 0.12)')
    }
    await page.getByRole('button', { name: '暂停演示' }).click()
    await expect.poll(playing).toBe(0)
    await page.clock.fastForward(6000)
    await expect(page.getByText('演示暂停')).toHaveCount(3)
    await expect(page.locator('.frame-warning')).toHaveCount(0)
    await expect(page.locator('.hud-gear strong')).toHaveText('—/—')
    await expect(page.locator('.hud-map')).toContainText('最后位置 · 已过期')
    await expect(page.locator('.hud-pedal-value strong')).toHaveText(['—', '—'])
    await page.getByRole('button', { name: '继续演示' }).click()
    await expect.poll(playing).toBe(3)
    await expect(page.locator('.hud-map')).toHaveAttribute('data-stale', 'false')
    await expect(page.locator('.hud-dial').getByRole('meter')).toHaveCount(2)
    await checkAccessibility(page)
    await page.getByRole('button', { name: '平铺三路' }).click()
    await expect(page.locator('.camera-hud')).toHaveCount(0)
    await page.keyboard.press('Escape')
    expect(await center.evaluate((video, original) => video === original, saved)).toBe(true)
    expect(maps).toEqual([])
  })
}

test('the direct fullscreen preview opens read-only and Escape returns to the same running camera', async ({ page }) => {
  await page.goto('/?preview=1&demo=yard&fullscreen=1#/?page=drive&driveVehicle=sim-001')
  await expect(page.getByText('合成画面', { exact: true })).toHaveCount(3)
  await expect(page.getByRole('button', { name: '退出全屏' })).toBeFocused()
  await expect(page.locator('.camera-status')).toContainText('模拟数据 · 只读')
  await expect(page.locator('.hud-dial').getByRole('meter')).toHaveCount(2)
  const video = page.locator('[data-camera="center"] video')
  const original = await video.elementHandle()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '全屏查看' })).toBeFocused()
  await expect(page.locator('.camera-hud')).toHaveCount(0)
  expect(await video.evaluate((v, saved) => v === saved && v instanceof HTMLVideoElement && !v.paused, original)).toBe(true)
})

test('yard clips require explicit mock mode and do not override a selected map', async ({ page }) => {
  const media: string[] = []
  page.on('request', request => { if (request.url().includes('/demo/')) media.push(request.url()) })
  await page.goto('/?demo=yard&fullscreen=1#/?page=drive&driveVehicle=sim-001')
  await expect(page.getByRole('heading', { name: '登录组织运营平台' })).toBeVisible()
  await page.goto('/?preview=1&demo=yard&fullscreen=1&map=circuit#/?page=drive&driveVehicle=sim-001')
  await expect(page.locator('.camera-hud')).toHaveCount(0)
  await expect(page.getByText('未接入该相机')).toHaveCount(3)
  await expect(page.getByRole('button', { name: '暂停演示' })).toHaveCount(0)
  expect(media).toEqual([])
})

test('yard preview follows the same timeline across monitoring and driving @a11y', async ({ page }) => {
  await page.clock.install()
  await page.goto('/?preview=1&demo=yard#/?page=monitor&view=detail&vehicle=sim-001')
  await expect(page.getByText('合成画面', { exact: true })).toHaveCount(3)
  await page.clock.fastForward(4000)
  const videos = page.locator('video')
  const times = () => videos.evaluateAll(elements => elements.map(element => (element as HTMLVideoElement).currentTime))
  await expect.poll(async () => Math.min(...await times())).toBeGreaterThan(3.9)
  const previous = await videos.elementHandles()
  await page.getByRole('button', { name: '进入远程驾驶' }).click()
  await expect(page.getByTestId('remote-driving-workbench')).toBeVisible()
  await expect(page.getByText('合成画面', { exact: true })).toHaveCount(3)
  for (const video of previous) {
    expect(await video.evaluate(element => element instanceof HTMLVideoElement && !element.isConnected && !element.hasAttribute('src'))).toBe(true)
  }
  await expect.poll(async () => Math.min(...await times())).toBeGreaterThan(3.9)
  const playheads = await times()
  expect(Math.max(...playheads) - Math.min(...playheads)).toBeLessThan(0.3)
  await page.setViewportSize({ width: 320, height: 680 })
  await checkWidth(page)
  const expand = page.getByRole('button', { name: '全屏查看' })
  await expand.scrollIntoViewIfNeeded()
  await expect(expand).toBeInViewport({ ratio: 1 })
  await expand.click()
  await page.getByRole('button', { name: '平铺三路' }).click()
  await page.setViewportSize({ width: 1440, height: 900 })
  const main = await page.locator('[data-camera="center"]').boundingBox()
  const left = await page.locator('[data-camera="left"]').boundingBox()
  expect(main!.width).toBeGreaterThan(left!.width)
  expect(main!.x + main!.width).toBeLessThanOrEqual(left!.x)
  await checkAccessibility(page)
})

test('an unavailable clip only affects its own preview camera @a11y', async ({ page }) => {
  await page.route('**/demo/left.webm', route => route.fulfill({ status: 404 }))
  await page.goto('/?preview=1')
  await page.getByRole('button', { name: '预览账号菜单' }).click()
  await page.getByRole('menuitem', { name: '查看园区相机演示' }).click()
  await expect(page.getByText('合成画面', { exact: true })).toHaveCount(2)
  await expect(page.locator('[data-camera="left"] .feed-placeholder')).toHaveText('演示视频不可用')
  await expect(page.getByRole('button', { name: '申请控制权' })).toHaveCount(0)
  await checkAccessibility(page)
})

test('offline telemetry cannot look like a stopped car or a current position @a11y', async ({ page }) => {
  await page.goto('/?preview=1#/?page=drive&driveVehicle=sim-007')
  await page.getByRole('button', { name: '全屏查看' }).click()
  await expect(page.locator('.hud-gear strong')).toHaveText('—/—')
  await expect(page.locator('.hud-speed')).toHaveText('—km/h')
  await expect(page.locator('.hud-pedal-value strong')).toHaveText(['—', '—'])
  await expect(page.locator('.hud-dial [stroke-dasharray]')).toHaveCount(0)
  await expect(page.locator('.hud-map')).toContainText('最后位置 · 已过期')
  await expect(page.locator('.camera-status')).toContainText('遥测离线')
  await checkAccessibility(page)
})

async function playTestFeeds(page: Page, query = '') {
  const script = buildSync({
    entryPoints: ['tests/camera-fixture.tsx'], jsx: 'automatic', bundle: true, minify: true, write: false,
  }).outputFiles[0].text
  await page.route('**/main.js', route => route.fulfill({ contentType: 'text/javascript', body: script }))
  await page.goto('/?' + query)
  await expect(page.getByText('正在出帧')).toHaveCount(query.includes('single') ? 1 : query.includes('four') ? 4 : 3)
  await page.getByRole('button', { name: '全屏查看' }).click()
}

test('four playing videos stay attached and advance while the primary view changes', async ({ page }) => {
  await playTestFeeds(page, 'four&shift')
  const front = page.locator('[data-camera="center"]')
  const rear = page.locator('[data-camera="rear-center"]')
  await expect(page.locator('.hud-gear strong')).toHaveText('R/D')
  await expect(rear).toHaveAttribute('aria-hidden', 'true')
  const nextFrame = (camera: string) => page.locator(`[data-camera="${camera}"] video`).evaluate(video =>
    new Promise<void>(resolve => (video as HTMLVideoElement).requestVideoFrameCallback(() => resolve())))
  await nextFrame('rear-center')
  await page.evaluate(() => window.dispatchEvent(new Event('shift-chassis')))
  await expect(front).toHaveAttribute('aria-hidden', 'true')
  await expect(rear).toHaveCSS('opacity', '1')
  await nextFrame('center')
  await page.evaluate(() => window.dispatchEvent(new Event('shift-chassis')))
  await expect(front).toHaveCSS('opacity', '1')
  await expect(page.locator('video[data-attaches="1"]')).toHaveCount(4)
})

test('matching gear and active video feeds in fullscreen @visual', async ({ page }) => {
  await playTestFeeds(page)
  await expect(page.locator('.hud-gear strong')).toHaveText('D/D')
  await expect(page.locator('.hud-speed')).toHaveText('14.4km/h')
  await expect(page.locator('.hud-pedal-value strong')).toHaveText(['0%', '64%'])
  await expect(page.getByRole('meter', { name: '油门' }).locator('[stroke-dasharray]')).toHaveAttribute('stroke-dasharray', '64 100')
  await expect(page.getByRole('meter', { name: '制动' }).locator('[stroke-dasharray]')).toHaveCount(0)
  await expect(page).toHaveScreenshot('front-camera.png')
  await page.getByRole('button', { name: '平铺三路' }).click()
  await expect(page).toHaveScreenshot('camera-tiles.png')
  await page.getByRole('button', { name: '主视角' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page).toHaveScreenshot('front-camera-mobile.png')
})

test('braking and navigation remain legible over a bright front camera feed @visual', async ({ page }) => {
  await playTestFeeds(page, 'braking&glare')
  const dial = page.locator('.hud-dial')
  await expect(dial.locator('.hud-speed')).toHaveText('14.4km/h')
  await expect(dial.locator('.hud-pedal-value strong')).toHaveText(['72%', '0%'])
  await expect(dial.getByRole('meter', { name: '制动' }).locator('[stroke-dasharray]')).toHaveAttribute('stroke-dasharray', '72 100')
  await expect(dial.getByRole('meter', { name: '油门' }).locator('[stroke-dasharray]')).toHaveCount(0)
  await expect(dial).toHaveScreenshot('pedals-braking.png')
  await expect(page.locator('.hud-map')).toHaveScreenshot('navigation-glare.png')
  await checkAccessibility(page)
})

test('fullscreen preserves playing streams and shows a pending gear change and stalled camera @a11y', async ({ page }) => {
  await playTestFeeds(page, 'shift')
  await expect(page.locator('.hud-gear strong')).toHaveText('R/D')
  await expect(page.locator('.hud-gear')).toHaveAttribute('data-mismatch', 'true')
  await expect(page.getByRole('group', { name: '车速与挡位' })).toContainText('远程请求挡位 R，底盘挡位 D')
  const video = page.locator('[data-camera="center"] video')
  await video.evaluate(element => (element as HTMLVideoElement).pause())
  await expect(page.locator('[data-camera="center"] .frame-warning')).toBeVisible()
  await video.evaluate(element => (element as HTMLVideoElement).play())
  await expect(page.getByText('正在出帧')).toHaveCount(3)
  await page.getByRole('button', { name: '退出全屏' }).click()
  await page.getByRole('button', { name: '放大中间' }).click()
  await page.getByRole('button', { name: '全屏查看' }).click()
  await page.getByRole('button', { name: '平铺三路' }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '恢复三路布局' })).toBeVisible()
  await expect(page.locator('video[data-attaches="1"]')).toHaveCount(3)
  await expect(page.getByText('正在出帧')).toHaveCount(3)
})

test('a replacement camera observer resets video without leaving the chosen fullscreen layout @a11y', async ({ page }) => {
  await playTestFeeds(page)
  const center = page.locator('[data-camera="center"] video')
  const previous = await center.elementHandle()
  const hud = page.locator('.camera-hud')
  await page.evaluate(() => window.dispatchEvent(new Event('replace-observer')))
  await expect(page.locator('video[data-attaches="2"]')).toHaveCount(3)
  expect(await previous!.evaluate(video => !video.isConnected && !(video as HTMLVideoElement).srcObject)).toBe(true)
  await expect(page.getByText('正在出帧')).toHaveCount(3)
  await expect(hud).toBeVisible()
  await page.getByRole('button', { name: '平铺三路' }).click()
  await page.evaluate(() => window.dispatchEvent(new Event('replace-observer')))
  await expect(page.locator('video[data-attaches="3"]')).toHaveCount(3)
  await expect(page.getByRole('button', { name: '主视角' })).toBeVisible()
  await expect(hud).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '全屏查看' })).toBeFocused()
})

test('the sole front camera fills the viewport without phantom mirrors @a11y', async ({ page }) => {
  await playTestFeeds(page, 'single')
  await expect(page.locator('video')).toHaveCount(1)
  const video = page.locator('[data-camera="front"] video')
  expect((await video.boundingBox())!.width).toBe(1440)
  await page.getByRole('button', { name: '隐藏仪表' }).click()
  await expect(page.locator('.camera-hud')).toHaveCount(0)
  await expect(video).toHaveAttribute('data-attaches', '1')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '放大中间' })).toHaveCount(0)
})

async function installTestRoom(page: Page, entry: string) {
  const script = await build({
    entryPoints: [entry], jsx: 'automatic', bundle: true, minify: true, write: false, loader: { '.css': 'empty' },
    plugins: [{
      name: 'local-observer',
      setup(builder) {
        builder.onResolve({ filter: /^livekit-client$/ }, args => {
          if (!args.importer.endsWith('observer-room.ts')) return { path: resolve('tests/observer-room.ts') }
        })
      },
    }],
  })
  await page.route('**/main.js', route => route.fulfill({ contentType: 'text/javascript', body: script.outputFiles[0].text }))
}

test('control telemetry with no reported gear retains measured pedals until the sample expires', async ({ page }) => {
  await installTestRoom(page, 'tests/camera-fixture.tsx')
  const now = Date.now()
  const session = '00000000-0000-4000-8000-000000000002'
  await page.clock.install({ time: new Date(now) })
  await page.clock.pauseAt(new Date(now + 1000))
  await page.route('**/api/vehicles/sim-001/control/acquire', route => route.fulfill({ json: {
    session: {
      session_id: session, vehicle_id: 'sim-001', protocol_version: 2, status: 'ACTIVE',
      client_instance_id: route.request().postDataJSON().client_instance_id, sender_identity: 'control-' + session,
    },
    renew_after_ms: 10_000, server_time_ms: now, token: 'local-fixture',
  } }))
  await page.goto('/?control-fixture', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('video[data-attaches="1"]')).toHaveCount(3)
  await page.clock.runFor(250)
  await expect(page.getByText('正在出帧', { exact: true })).toHaveCount(3)
  await page.getByRole('button', { name: '申请控制权' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-test-room', 'connected')
  await page.getByRole('button', { name: '全屏查看' }).click()
  const pedals = page.locator('.hud-pedal-value strong')
  const send = (sequence: number, message: Record<string, unknown>) => page.evaluate(detail =>
    window.dispatchEvent(new CustomEvent('test-vehicle-state', { detail })), {
    schema_version: 2, type: 'vehicle.state', telemetry: {
      vehicle_id: 'sim-001', schema_version: 1, type: 'vehicle_telemetry', stream_id: 'control-room',
      sequence, published_at_ms: now, chassis: { age_ms: 0, source_timestamp_ms: now, source_sequence: sequence, message },
      localization: { age_ms: null, source_timestamp_ms: null, source_sequence: null, message: null },
    },
  })
  await send(1, { gear_location: 'GEAR_DRIVE', speed_mps: 5, throttle_percentage: 68, brake_percentage: 0 })
  await expect(page.locator('.hud-gear strong')).toHaveText('—/D')
  await expect(pedals).toHaveText(['0%', '68%'])
  await send(2, { speed_mps: 2.5, throttle_percentage_cmd: 100, brake_percentage: 33.5 })
  await expect(page.locator('.hud-gear strong')).toHaveText('—/—')
  await expect(page.locator('.hud-speed')).toHaveText('9.0km/h')
  await expect(pedals).toHaveText(['34%', '—'])
  await page.clock.runFor(600)
  await expect(pedals).toHaveText(['—', '—'])
  await expect(page.locator('.hud-speed')).toHaveText('—km/h')
})

async function openViewingRoom(page: Page, screen: 'monitor' | 'drive' | 'operator') {
  await installTestRoom(page, 'src/main.tsx')
  const now = Date.now()
  const sample = { age_ms: 0, source_timestamp_ms: now, source_sequence: 1 }
  const directory = {
    schema_version: 1, type: 'vehicle_telemetry', vehicle_id: 'test-one', stream_id: 'gateway-state',
    sequence: 32, published_at_ms: now,
    chassis: { ...sample, message: { speed_mps: 1, gear_location: 'GEAR_PARKING', throttle_percentage: 0, brake_percentage: 20 } },
    localization: { ...sample, message: null },
  } satisfies NonNullable<VehicleDirectoryEntry['state']>
  await page.clock.install({ time: new Date(now) })
  await page.clock.pauseAt(new Date(now + 2000))
  await page.route('**/api/vehicles/test-one/data', route => route.fulfill({ status: 503 }))
  // Advance the Gateway clock on each directory poll alongside page.clock.
  let polls = 0
  await signIn(page, screen === 'operator' ? 'remote_operator' : 'viewer', {
    vehicle_id: 'test-one', name: '测试车辆', state: directory, get server_time_ms() { return now + polls++ * 2000 }, received_at_ms: now,
    online: true, control: { status: 'free', is_self: false },
  })
  await page.route('**/api/vehicles/test-one/viewing/acquire', route => route.fulfill({ json: {
    vehicle_id: 'test-one', viewing_session_id: '00000000-0000-4000-8000-000000000001', token: 'local-fixture',
    server_time_ms: now, expires_at_ms: now + 30_000, renew_after_ms: 10_000,
  } }))
  await page.route('**/api/vehicles/test-one/viewing/*/release', route => route.fulfill({ status: 204 }))
  if (screen !== 'monitor') {
    await page.getByRole('button', { name: '远程驾驶', exact: true }).click()
    await page.getByRole('button', { name: '进入 测试车辆 工作台' }).click()
    await expect(page.getByRole('button', { name: '申请控制权' })).toBeDisabled()
  } else {
    await page.getByRole('button', { name: '车辆监控', exact: true }).click()
    await page.getByRole('button', { name: '查看车辆 测试车辆', exact: true }).click()
    await page.getByRole('button', { name: '开始监看' }).click()
  }
  await expect(page.getByText(/已连接 · 0\/3 路出帧/)).toBeVisible()
  await page.getByRole('button', { name: '全屏查看' }).click()
  const values = page.locator('.hud-pedal-value strong')
  await expect(values).toHaveText(['20%', '0%'])
  const publish = (sequence: number, message: Record<string, unknown>) => page.evaluate(detail =>
    window.dispatchEvent(new CustomEvent('test-vehicle-state', { detail })), {
    schema_version: 2, type: 'vehicle.state', sources_omitted: true,
    telemetry: {
      ...directory, stream_id: 'rtc-state', sequence, published_at_ms: now + sequence * 100,
      chassis: { ...sample, source_timestamp_ms: now + sequence * 100, message },
      localization: { ...sample, source_timestamp_ms: now + sequence * 100,
        message: { position: { x: sequence, y: 5 }, heading_rad: 0, frame_id: 'yard' } },
    },
  })
  return { publish, values }
}

async function openDrivingCameras(page: Page, four = false) {
  let sync = 0
  await page.route('**/api/vehicles/test-one/control/bench-clock', route =>
    route.fulfill({ json: { epoch: 12345, elapsed_ms: 10000 + 2000 * sync++, receiver_ttl_ms: 5000 } }))
  const { publish } = await openViewingRoom(page, 'operator')
  await expect(page.getByText('手柄状态', { exact: true })).toBeAttached()
  const overlay = page.locator('[data-camera="center"] .feed-latency')
  await expect(overlay.locator('dt')).toHaveText(['前左', '前中', '前右', '控制'])
  await expect(overlay.locator('dd')).toHaveText(['—', '—', '—', '—'])
  await page.evaluate(four => {
    for (const name of four ? ['left', 'center', 'right', 'rear-center'] : ['left', 'center', 'right']) {
      let userData: Uint8Array
      const track = {
        kind: 'video',
        lookupFrameMetadata: () => ({ userData }),
        attach(video: HTMLVideoElement) {
          let present: VideoFrameRequestCallback
          let rtpTimestamp = 0
          video.requestVideoFrameCallback = callback => { present = callback; return 1 }
          video.addEventListener('test-frame', event => {
            const { bytes, residenceMs } = (event as CustomEvent<{ bytes: string; residenceMs: number }>).detail
            userData = Uint8Array.from(bytes.match(/../g)!, byte => parseInt(byte, 16))
            const now = performance.now()
            present(now, { rtpTimestamp: ++rtpTimestamp, receiveTime: now - residenceMs } as VideoFrameCallbackMetadata)
          })
          video.dataset.attached = 'true'
        },
        detach() {},
      }
      window.dispatchEvent(new CustomEvent('test-track', { detail: {
        trackName: 'camera-' + name, trackSid: name, track, isMuted: false, setSubscribed() {},
      } }))
    }
  }, four)
  await expect(page.locator('video[data-attached]')).toHaveCount(four ? 4 : 3)
  const frame = (name: string, bytes: string, residenceMs = 0) => page.locator(`[data-camera="${name}"] video`).evaluate(
    (video, detail) => video.dispatchEvent(new CustomEvent('test-frame', { detail })), { bytes, residenceMs })
  // Camera-bound capture stamps 9900, 9800 and 9700 ms in epoch 12345.
  await frame('left', 'b00000303900000026ac4e53')
  await frame('center', 'b10000303900000026489cbc')
  await frame('right', 'b20000303900000025e40c46')
  return { frame, overlay, publish }
}

test('confirmed reverse switches only the center feed, retaining streams through stale feedback', async ({ page }) => {
  const { frame, publish } = await openDrivingCameras(page, true)
  const front = page.locator('[data-camera="center"]')
  const rear = page.locator('[data-camera="rear-center"]')
  const original = await front.locator('video').elementHandle()
  const bounds = await front.boundingBox()
  await frame('rear-center', 'b30000303900000025804f21')
  await expect(rear).toHaveAttribute('aria-hidden', 'true')
  await page.clock.runFor(100)
  await publish(1, { gear_location: 'GEAR_REVERSE', speed_mps: 0 })
  await expect(front).toHaveAttribute('aria-hidden', 'true')
  await expect(rear).toHaveCSS('opacity', '1')
  expect(await rear.boundingBox()).toEqual(bounds)
  await expect(rear.locator('.feed-latency dt')).toHaveText(['前左', '后中', '前右', '控制'])
  await expect(rear.locator('[data-latency="rear-center"] dd')).toHaveText('502')
  await page.clock.runFor(600)
  await expect(page.locator('.hud-gear strong')).toHaveText('—/—')
  await expect(front).toHaveAttribute('aria-hidden', 'true')
  await page.getByRole('button', { name: '平铺三路' }).click()
  await expect(rear).toHaveCSS('opacity', '1')
  await page.keyboard.press('Escape')
  await expect(page.getByText(/已连接 · 3\/3 路出帧/)).toBeVisible()
  await publish(7, { gear_location: 'GEAR_NEUTRAL' })
  await expect(rear).toHaveAttribute('aria-hidden', 'true')
  await expect(front).toHaveCSS('opacity', '1')
  expect(await front.locator('video').evaluate((video, saved) => video === saved, original)).toBe(true)
})

test('front corridors stay on the matching live camera through reverse and expire independently', async ({ page }) => {
  const { frame, publish } = await openDrivingCameras(page, true)
  await frame('rear-center', 'b30000303900000025804f21')
  await page.locator('video[data-attached]').evaluateAll(videos => {
    for (const video of videos) {
      Object.defineProperties(video, { videoWidth: { value: 640 }, videoHeight: { value: 480 } })
    }
  })
  const send = (camera: string) => page.evaluate(camera_track => {
    const routing = {
      schema_version: 1, vehicle_id: 'test-one', stream_id: 'test-stream', sequence: 1, ttl_ms: 300, camera_track,
    }
    const mesh = JSON.stringify({
      ...routing, type: 'vehicle.corridor', valid: true, image_width: 640, image_height: 480,
      calibration_id: 'fixture', frame_time_us: 1000, steering_time_us: 1000, attitude_time_us: 1000,
      max_distance_mm: 8000, vertices: [[0, 0, 0], [4096, 0, 1000], [2048, 4096, 2000]], triangles: [[0, 0, 1, 2]],
    })
    const parts = Math.ceil(mesh.length / 300)
    for (let part = 0; part < parts; part++) {
      window.dispatchEvent(new CustomEvent('test-corridor', { detail: {
        ...routing, type: 'vehicle.corridor.fragment', part, parts, data: mesh.slice(part * 300, (part + 1) * 300),
      } }))
    }
  }, camera)
  const corridor = page.locator('svg[aria-label="车辆转向预测轨迹（非规划路径）"]')
  await send('camera-center')
  await expect(page.locator('[data-camera="center"]').locator(corridor)).toBeVisible()
  await page.clock.runFor(100)
  await publish(1, { gear_location: 'GEAR_REVERSE', speed_mps: 0 })
  await expect(page.locator('[data-camera="rear-center"]')).toHaveCSS('opacity', '1')
  await send('camera-rear-center')
  await expect(corridor).toHaveCount(0)
  await send('camera-left')
  await expect(page.locator('[data-camera="left"]').locator(corridor)).toBeVisible()
  await page.clock.runFor(350)
  await expect(corridor).toHaveCount(0)
  await expect(page.locator('[data-camera="left"]')).toContainText('正在出帧')
})

test('reverse requires a verified rear frame in addition to all three front streams', async ({ page }) => {
  const { frame, publish } = await openDrivingCameras(page, true)
  await page.keyboard.press('Escape')
  const acquire = page.getByRole('button', { name: '申请控制权' })
  await frame('rear-center', 'b3000030390000002710aafa')
  for (const [left, center, right, rear] of [
    ['b00000303900000029046a8f', 'b100003039000000290405ca', 'b2000030390000002904b405', 'b3000030390000002904db40'],
    ['b0000030390000002af8114f', 'b1000030390000002af87e0a', 'b2000030390000002af8cfc5', 'b3000030390000002af8a080'],
    ['b0000030390000002cece95c', 'b1000030390000002cec8619', 'b2000030390000002cec37d6', 'b3000030390000002cec5893'],
  ]) {
    await page.clock.runFor(500)
    await frame('left', left)
    await frame('center', center)
    await frame('right', right)
    await frame('rear-center', rear)
  }
  await page.clock.runFor(500)
  await publish(20, { gear_location: 'GEAR_REVERSE' })
  await expect(page.locator('.camera-title')).toContainText('后视主画面')
  await expect(acquire).toBeEnabled()
  await frame('rear-center', 'b1000030390000002cec8619') // Front stamp cannot authorize reverse.
  await expect(acquire).toBeDisabled()
  await page.clock.runFor(100)
  await publish(21, { gear_location: 'GEAR_DRIVE' })
  await page.clock.runFor(25)
  await expect(acquire).toBeEnabled()
})

test('driving accepts 2000 ms of browser residence and rejects 2001 ms', async ({ page }) => {
  const { frame, overlay } = await openDrivingCameras(page)
  const left = overlay.locator('[data-latency="left"] dd')
  await frame('left', 'b00000303900000027101b35', 2000)
  await page.clock.runFor(100)
  await expect(left).toHaveText('102')
  await frame('left', 'b00000303900000027101b35', 2001)
  await page.clock.runFor(100)
  await expect(left).toHaveText('—')
})

test('the driving overlay ages each verified camera independently and drops invalid evidence', async ({ page }) => {
  const { frame, overlay } = await openDrivingCameras(page)
  await page.clock.runFor(100)
  await expect(overlay.locator('dd')).toHaveText(['202', '302', '402', '—'])
  await frame('center', 'b10000303900000026489cbc')
  await frame('left', 'b00000303900000027101b35')
  await frame('right', 'b20000303900000025e40c47') // bad CRC
  await page.clock.runFor(100)
  await expect(overlay.locator('dd')).toHaveText(['202', '402', '—', '—'])
  await frame('right', 'b2000030390000001f401376') // authentic but already too old
  await page.clock.runFor(100)
  await expect(overlay.locator('[data-latency="right"]')).toHaveAttribute('data-overdue', 'true')
  await expect(overlay.locator('dd')).toHaveText(['302', '502', '2302超时', '—'])
  await checkLatencyPlacement(page)
  await frame('right', 'b200003039000000000048ff')
  await page.clock.runFor(100)
  await expect(overlay.locator('[data-latency="right"] dd')).toHaveText('>9999超时')
  await page.getByRole('button', { name: '平铺三路' }).click()
  await checkLatencyPlacement(page)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '放大中间' }).click()
  await checkLatencyPlacement(page)
  await page.getByRole('button', { name: '全屏查看' }).click()
  await page.clock.runFor(1500)
  await expect(overlay.locator('dd')).toHaveText(['—', '—', '—', '—'])
  await expect(page.locator('[data-camera="center"] .frame-warning')).toBeVisible()
  for (const [width, height] of [[1440, 900], [1200, 1200], [768, 1024], [320, 320]]) {
    await page.setViewportSize({ width, height })
    await checkLatencyPlacement(page)
  }
})

test('control delay on camera two follows first feedback and pending ACKs without pausing at 300 ms', async ({ page }) => {
  const { frame, overlay } = await openDrivingCameras(page)
  const control = overlay.locator('[data-latency="control"]')
  const session = '00000000-0000-4000-8000-000000000002'
  const receiver = 'a'.repeat(32)
  await page.route('**/api/vehicles/test-one/control/acquire', route => route.fulfill({ json: {
    session: {
      session_id: session, vehicle_id: 'test-one', protocol_version: 2, contract_version: 3,
      receiver_instance_id: receiver, status: 'ACTIVE', client_instance_id: route.request().postDataJSON().client_instance_id,
      sender_identity: 'control-' + session,
    },
    renew_after_ms: 10_000, token: 'local-fixture',
  } }))
  await page.keyboard.press('Escape')
  const acquire = page.getByRole('button', { name: '申请控制权' })
  await expect(acquire).toBeDisabled()
  // Keep all three tracks fresh for two continuous seconds.
  await page.clock.runFor(500)
  await frame('left', 'b00000303900000029046a8f')
  await frame('center', 'b100003039000000290405ca')
  await frame('right', 'b2000030390000002904b405')
  await page.clock.runFor(499)
  await expect(acquire).toBeDisabled()
  await page.clock.runFor(1)
  await frame('left', 'b0000030390000002af8114f')
  await frame('center', 'b1000030390000002af87e0a')
  await frame('right', 'b2000030390000002af8cfc5')
  await expect(acquire).toBeDisabled()
  await page.clock.runFor(500)
  await frame('left', 'b0000030390000002cece95c')
  await frame('center', 'b1000030390000002cec8619')
  await frame('right', 'b2000030390000002cec37d6')
  await page.clock.runFor(499)
  await expect(acquire).toBeDisabled()
  await page.clock.runFor(1)
  await expect(acquire).toBeEnabled()
  await acquire.click()
  await expect(page.locator('.control-dock')).toContainText('连接中')
  await page.clock.runFor(100)
  await expect(control.locator('dd')).toHaveText('100')
  await page.evaluate(({ session, receiver }) => {
    const base = { version: 2, type: 'control.feedback', vehicle_id: 'test-one', session_id: session,
      receiver_instance_id: receiver, revision: 1, last_rejection: '' }
    window.addEventListener('test-control-published', event => {
      const { sequence, command } = (event as CustomEvent).detail
      window.dispatchEvent(new CustomEvent('test-control-feedback', { detail: {
        ...base, accepted_sequence: sequence, command, status: 'ACCEPTED', reason: 'cyber_published',
      } }))
    }, { once: true })
    window.dispatchEvent(new CustomEvent('test-control-feedback', { detail: {
      ...base, accepted_sequence: 0, command: null, status: 'READY', reason: 'awaiting_command',
    } }))
  }, { session, receiver })
  await page.clock.runFor(50)
  await expect(page.getByTestId('control-feedback')).toHaveAttribute('data-sequence', '1')
  await page.getByRole('button', { name: '全屏查看' }).click()
  await page.clock.runFor(50)
  await expect(control.locator('dd')).toHaveText('50')
  await page.clock.runFor(300)
  await expect(control.locator('dd')).toHaveText('350')
  await expect(control).toHaveAttribute('data-overdue', 'false')
  await expect(page.getByTestId('control-feedback')).toHaveAttribute('data-sequence', '1')
})

test('live position trail has a readable range and heading at both display sizes @visual', async ({ page }) => {
  const { publish } = await openViewingRoom(page, 'monitor')
  const trail = page.locator('.position-trail circle')
  for (let sequence = 1; sequence <= 16; sequence++) {
    await page.clock.runFor(100)
    await publish(sequence, { speed_mps: 10, gear_location: 'GEAR_DRIVE', throttle_percentage: 30, brake_percentage: 0 })
    await expect(trail).toHaveCount(sequence)
  }
  const navigation = page.getByRole('group', { name: '局部导航地图' })
  await expect(navigation).toHaveScreenshot('live-navigation.png')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(navigation).toHaveScreenshot('live-navigation-mobile.png')
})

for (const screen of ['monitor', 'drive'] as const) {
  test(`signed-in ${screen} renders the current vehicle's measured pedals before the next directory poll @a11y`, async ({ page }) => {
    const { publish, values } = await openViewingRoom(page, screen)
    await page.clock.runFor(100)
    await publish(1, { speed_mps: 4, throttle_percentage: 43, brake_percentage: 0, throttle_percentage_cmd: 90, brake_percentage_cmd: 75 })
    await expect(values).toHaveText(['0%', '43%'])
    await expect(page.locator('.hud-speed')).toHaveText('14.4km/h')
    await expect(page.locator('.hud-gear strong')).toHaveText('—/—')
    await expect(page.locator('.position-trail circle')).toHaveCount(1)
    await page.clock.runFor(100)
    await publish(2, { speed_mps: 2, gear_location: 'GEAR_DRIVE', brake_percentage: 62, throttle_percentage: null })
    await expect(values).toHaveText(['62%', '—'])
    await expect(page.locator('.hud-gear strong')).toHaveText('—/D')
    await expect(page.locator('.position-trail circle')).toHaveCount(2)
    await expect(page.locator('.position-trail circle').first()).toHaveAttribute('cy', '126')
    await publish(1, { throttle_percentage: 100, brake_percentage: 0 })
    await expect(values).toHaveText(['62%', '—'])
    await page.clock.runFor(600)
    await expect(values).toHaveText(['—', '—'])
    await expect(page.locator('.hud-speed')).toHaveText('—km/h')
    await expect(page.locator('.hud-map')).toContainText('定位不可用')
    await publish(8, { gear_location: 'GEAR_REVERSE', speed_mps: -1, brake_percentage: 0, throttle_percentage: 7 })
    await expect(values).toHaveText(['0%', '7%'])
    await expect(page.locator('.hud-gear strong')).toHaveText('—/R')
    await expect(page.getByText('倒挡 · 后视不可用')).toBeVisible()
    await expect(page.locator('[data-camera="rear-center"] .feed-placeholder')).toBeVisible()
    await expect(page.locator('[data-camera="center"]')).toHaveAttribute('aria-hidden', 'true')
    await page.keyboard.press('Escape')
    await expect(page.locator('.camera-hud')).toHaveCount(0)
    const readings = page.locator('.vehicle-readings dd')
    await expect(readings.first()).toHaveText(/-3\.6\s*km\/h/)
    await expect(readings.nth(1)).toHaveText('R')
    await page.clock.runFor(500)
    await expect(readings.nth(1)).toHaveText('—')
    await page.getByRole('button', { name: '全屏查看' }).click()
    await expect(values).toHaveText(['—', '—'])
    await publish(13, { gear_location: 'GEAR_DRIVE', speed_mps: 1, brake_percentage: 0, throttle_percentage: 9 })
    await expect(page.locator('[data-camera="rear-center"]')).toHaveCount(0)
    await expect(values).toHaveText(['0%', '9%'])
    await page.clock.resume()
    await checkAccessibility(page)
  })
}

test('monitoring is opt-in and the local trail cannot span different coordinate frames @a11y', async ({ page }) => {
  const now = Date.now()
  const sample = { age_ms: 0, source_timestamp_ms: now, source_sequence: 1 }
  const fix = { frame_id: 'test-frame', heading_rad: 0, position: { x: 13, y: 7 } }
  const chassis: ChassisMessage = { speed_mps: 5, gear_location: 'GEAR_DRIVE', brake_percentage: 100 }
  const state = {
    schema_version: 1, type: 'vehicle_telemetry', vehicle_id: 'test-one', stream_id: 'test-stream',
    sequence: 1, published_at_ms: now,
    chassis: { ...sample, message: chassis },
    localization: { ...sample, message: fix },
  } satisfies NonNullable<VehicleDirectoryEntry['state']>
  await page.clock.install({ time: new Date(now) })
  await page.clock.pauseAt(new Date(now + 2000))
  await page.route('**/api/vehicles/test-one/data', route => route.fulfill({ status: 503 }))
  const { viewing } = await signIn(page, 'viewer', {
    vehicle_id: 'test-one', name: '测试车辆', state, server_time_ms: now, received_at_ms: now,
    online: true, control: { status: 'free', is_self: false },
  })
  await page.getByRole('button', { name: '车辆监控', exact: true }).click()
  await page.getByRole('button', { name: '查看车辆 测试车辆', exact: true }).click()
  await expect(page.getByRole('button', { name: '全屏查看' })).toHaveCount(0)
  expect(viewing()).toBe(0)
  await page.getByRole('button', { name: '开始监看' }).click()
  await expect(page.getByText(/监看租约请求失败/)).toBeVisible()
  await page.getByRole('button', { name: '全屏查看' }).click()
  await expect(page.locator('.hud-speed')).toHaveText('18.0km/h')
  await expect(page.locator('.hud-pedal-value strong')).toHaveText(['100%', '—'])
  await expect(page.getByRole('group', { name: '油门未知' })).toBeVisible()
  await expect(page.getByRole('meter', { name: '制动' })).toHaveAttribute('aria-valuetext', '100%')
  await expect(page.locator('.hud-gear strong')).toHaveText('—/D')
  await expect(page.getByRole('img', { name: '定位轨迹 · 车头向上' })).toBeVisible()
  const fixes = page.locator('.hud-map .position-trail circle')
  await expect(fixes).toHaveCount(1)
  fix.position.x += 10
  chassis.brake_percentage = 7.5
  chassis.throttle_percentage = 0.25
  state.sequence++
  await page.clock.runFor(2200)
  await expect(fixes).toHaveCount(2)
  await expect(page.locator('.hud-pedal-value strong')).toHaveText(['8%', '<1%'])
  await expect(page.locator('.hud-dial [stroke-dasharray]')).toHaveCount(2)
  fix.frame_id = 'different-frame'
  fix.heading_rad = -Math.PI / 2
  chassis.brake_percentage = 0
  chassis.throttle_percentage = 99.7
  chassis.speed_mps = -4
  state.sequence++
  await page.setViewportSize({ width: 320, height: 320 })
  await page.clock.runFor(2200)
  await expect(fixes).toHaveCount(1)
  const caption = await page.locator('.hud-map-caption').boundingBox()
  const axis = await page.locator('.hud-map').getByText('+Y', { exact: true }).boundingBox()
  const range = await page.locator('.hud-map').getByText('10 m', { exact: true }).boundingBox()
  expect(caption!.y + caption!.height).toBeLessThan(range!.y)
  expect(range!.y + range!.height).toBeLessThan(axis!.y)
  await expect(page.locator('.hud-pedal-value strong')).toHaveText(['0%', '>99%'])
  await expect(page.locator('.hud-speed')).toHaveText('-14.4km/h')
  const dial = await page.locator('.hud-dial').boundingBox()
  const speed = await page.locator('.hud-speed').boundingBox()
  expect(speed!.y + speed!.height).toBeLessThan(dial!.y + dial!.height)
  state.localization.age_ms = state.chassis.age_ms = 6000
  await page.clock.runFor(2200)
  await expect(page.locator('.hud-pedal-value strong')).toHaveText(['—', '—'])
  await expect(page.locator('.hud-dial').getByRole('meter')).toHaveCount(0)
  await expect(page.locator('.hud-speed')).toHaveText('—km/h')
  await expect(page.locator('.hud-gear strong')).toHaveText('—/—')
  await expect(page.locator('.hud-map')).toContainText('定位不可用')
  await expect(page.locator('.camera-status')).toContainText('底盘状态未知')
  await expect(fixes).toHaveCount(0)
  await page.getByRole('button', { name: '退出全屏' }).click()
  await page.getByRole('button', { name: '返回并重新申请' }).click()
  await expect(page.getByRole('button', { name: '开始监看' })).toBeVisible()
  expect(viewing()).toBe(1)
})

test('optional controller setup captures five buttons locally and applies them in the workbench', async ({ page }) => {
  await page.addInitScript(() => {
    const device = {
      id: 'test-pad', index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0, touched: false })),
    }
    Object.defineProperty(navigator, 'getGamepads', { value: () => [device] })
  })
  await page.route('**/api/vehicles/test-one/control/bench-clock', route =>
    route.fulfill({ json: { epoch: 1, elapsed_ms: 100, receiver_ttl_ms: 0 } }))
  await signIn(page, 'remote_operator')
  await page.getByRole('button', { name: '远程驾驶', exact: true }).click()
  await page.getByRole('button', { name: '手柄设置与验证' }).click()
  await expect(page.getByText(/请单按并松开 RT/)).toBeVisible()
  await expect(page.getByRole('button', { name: '申请控制权', exact: true })).toHaveCount(0)
  const save = page.getByRole('button', { name: '保存配置', exact: true })
  await expect(save).toBeDisabled()
  for (const index of [7, 5, 0, 3, 6]) {
    await page.evaluate(i => { Object.assign(navigator.getGamepads()[0]!.buttons[i], { pressed: true }) }, index)
    await expect(page.getByText('✓ 按钮 ' + index, { exact: true })).toBeVisible()
    await page.evaluate(i => { Object.assign(navigator.getGamepads()[0]!.buttons[i], { pressed: false }) }, index)
    await expect(page.getByText(/按下按钮：无/)).toBeVisible()
  }
  await expect(save).toBeEnabled()
  await save.click()
  await expect(page.getByText(/已保存到本浏览器/)).toBeVisible()
  await page.getByRole('button', { name: '返回远程驾驶列表' }).click()
  await page.getByRole('button', { name: '进入 测试车辆 工作台' }).click()
  await expect(page.getByText('申请 / 释放 7 · 接管 5 · 急停 0 · 解除 3 · 换挡 6')).toBeVisible()
  await expect(page.getByRole('button', { name: '确认映射', exact: true })).toBeEnabled()
})
