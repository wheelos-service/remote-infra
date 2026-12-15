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
  await page.route('**/api/vehicles', route => route.fulfill({ json: { vehicles: [report ?? vehicle] } }))
  await page.route('**/api/vehicles/test-one/viewing/acquire', route => {
    viewing++
    return route.fulfill({ status: 403 })
  })
  page.once('dialog', dialog => dialog.accept('local-fixture'))
  await page.goto('/?dev=1#/')
  await page.getByRole('button', { name: '本机开发令牌登录' }).click()
  await expect(page.getByRole('button', { name: '选中 test-one' })).toBeVisible()
  await expect(page.getByLabel('车辆位置地图')).toHaveCount(0)
  return { organization, viewing: () => viewing }
}

test('organization driver view keeps trace tools separate on viewing failure @a11y', async ({ page }) => {
  const { viewing } = await signIn(page)
  await page.getByRole('button', { name: '远程驾驶', exact: true }).click()
  await page.getByRole('button', { name: '进入 test-one 工作台' }).press('Enter')
  await expect(page.getByText(/监看租约请求失败/)).toBeVisible()
  await expect(page.getByRole('button', { name: '申请控制权' })).toBeDisabled()
  await expect(page.getByText('开始追踪')).toHaveCount(0)
  const debug = page.getByRole('button', { name: '调试视图', exact: true })
  await debug.click()
  await expect(page.getByRole('button', { name: '开始追踪' })).toBeDisabled()
  await expect(page.getByRole('complementary')).toContainText('video_failed')
  await expect(page.locator('body')).not.toContainText('local-fixture')
  await checkAccessibility(page)
  await debug.click()
  await expect(page.getByText('开始追踪')).toHaveCount(0)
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
  await page.getByRole('button', { name: '进入 test-one 工作台' }).click()
  await expect(page.getByText(/监看租约请求失败/)).toBeVisible()
  await expect(page.getByText('手柄检测与映射')).toBeVisible()
  return viewing
}

test('control availability and stop bar remain visible in fullscreen @a11y', async ({ page }) => {
  const viewing = await openOperatorWorkbench(page)
  const stop = page.getByRole('button', { name: /急停（Space）/ })
  await expect(stop).toBeDisabled()
  await expect(page.getByRole('button', { name: '申请控制权' })).toBeDisabled()
  await expect(page.locator('main')).not.toContainText(/反馈序号|导出近期遥操作诊断/)
  await page.getByText('手柄检测与映射').click()
  await checkAccessibility(page)
  const debug = page.getByRole('button', { name: '调试视图', exact: true })
  await debug.click()
  await expect(page.getByRole('complementary')).toContainText('反馈序号')
  await page.getByRole('button', { name: '全屏查看' }).click()
  const exposed = await page.locator('body').ariaSnapshot()
  expect(exposed).toContain('急停（Space）')
  expect(exposed).toContain('停止并停用手柄')
  expect(exposed).not.toContain('手柄检测与映射')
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
  await expect(page.getByText('正在出帧')).toHaveCount(query.includes('single') ? 1 : 3)
  await page.getByRole('button', { name: '全屏查看' }).click()
}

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

async function openControlFixture(page: Page, guardian = false) {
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
    renew_after_ms: 10_000, server_time_ms: guardian ? undefined : now, token: 'local-fixture',
  } }))
  await page.goto(guardian ? '/?control-fixture&guardian' : '/?control-fixture', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('video[data-attaches="1"]')).toHaveCount(3)
  await page.clock.runFor(250)
  await expect(page.getByText('正在出帧', { exact: true })).toHaveCount(3)
  return { session, now }
}

test('controller RT, RB, X and B use the dashboard gates and require recentering after PAUSED', async ({ page }) => {
  await page.addInitScript(() => {
    const pad = { index: 0, id: 'test-pad', connected: true, mapping: 'standard', axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })) }
    Object.defineProperty(navigator, 'getGamepads', { value: () => [pad] })
    window.addEventListener('test-pad', event => {
      const { button, axis } = (event as CustomEvent).detail
      pad.axes[3] = axis
      pad.buttons.forEach((b, i) => { b.pressed = i === button; b.value = Number(b.pressed) })
    })
  })
  const { session } = await openControlFixture(page, true)
  const pad = async (button = -1, axis = 0, ms = 35) => {
    await page.evaluate(detail => window.dispatchEvent(new CustomEvent('test-pad', { detail })), { button, axis })
    await page.clock.runFor(ms)
  }
  const reset = page.getByRole('button', { name: '解除急停（RB）' })
  const takeover = page.getByRole('button', { name: '请求接管（X）' })
  const recovery = page.getByTestId('guardian-recovery')
  await expect(reset).toBeDisabled()
  await expect(takeover).toBeDisabled()
  await pad(7)
  await expect(page.locator('body')).toHaveAttribute('data-test-room', 'connected')
  await page.evaluate(session => {
    const base = { version: 2, type: 'control.feedback', vehicle_id: 'sim-001', session_id: session,
      receiver_instance_id: 'a'.repeat(32), revision: 1, simulation: true, last_rejection: '' }
    let sequence = 0
    let takeovers = 0
    function feedback(status: string, reason: string, command: unknown = null) {
      window.dispatchEvent(new CustomEvent('test-control-feedback', { detail: {
        ...base, accepted_sequence: sequence, command, status, reason,
      } }))
    }
    window.addEventListener('test-control-published', event => {
      const packet = (event as CustomEvent).detail
      sequence = packet.sequence
      const c = packet.command
      if (c.brake === 20 && !c.service_brake) takeovers++
      document.body.dataset.takeovers = String(takeovers)
      feedback('APPLIED', 'cyber_published', c)
    })
    window.addEventListener('test-pause', () => feedback('PAUSED', 'command_paused'))
    feedback('READY', 'awaiting_command_gear_v1')
  }, session)
  const report = async (state: string, speed = 0) => page.evaluate(({ state, speed }) => {
    const stamp = { age_ms: 0, source_timestamp_ms: Date.now() }
    const emergency = state === 'EMERGENCY'
    window.dispatchEvent(new CustomEvent('test-vehicle-state', { detail: {
      type: 'vehicle.state', telemetry: { vehicle_id: 'sim-001', published_at_ms: Date.now(), chassis: { ...stamp, message: {
        driving_mode: 'COMPLETE_AUTO_DRIVE', speed_mps: speed, steering_percentage: 12, gear_location: 'GEAR_DRIVE',
      } } }, sources: { vehicle_status: { ...stamp, message: { state,
        safety_override: emergency ? 'SAFETY_OVERRIDE_HARD_ESTOP' : 'SAFETY_OVERRIDE_NONE',
        error_code: emergency ? 'REMOTE_CMD_TIMEOUT' : 'ERROR_NONE',
        reason: emergency ? 'remote_cmd_timeout' : 'confirmed',
      } } },
    } }))
  }, { state, speed })
  const command = page.getByTestId('control-feedback')
  await pad(-1, 0, 75)
  await expect(command).toHaveAttribute('data-sequence', /[1-9]/)
  await report('EMERGENCY', 0.11)
  await expect(page.getByTestId('vehicle-arbitration-status')).toContainText(/EMERGENCY.*HARD_ESTOP.*REMOTE_CMD_TIMEOUT.*remote_cmd_timeout/)
  await expect(reset).toBeDisabled()
  await report('EMERGENCY', 0.1)
  await expect(reset).toBeEnabled()
  await pad(5)
  await expect(reset).toBeDisabled()
  await expect(recovery).toContainText('等待 Guardian 确认')
  await expect(command).toHaveAttribute('data-command', /"throttle":0,"brake":0/)
  await report('AUTO')
  await expect(recovery).toHaveText('急停已解除，按 X 请求接管')
  await expect(takeover).toBeEnabled()
  await expect(page.locator('body')).toHaveAttribute('data-takeovers', '0')
  await pad()
  await pad(2, 0, 110)
  await expect(page.locator('body')).toHaveAttribute('data-takeovers', '1')
  await expect(command).toHaveAttribute('data-command', /"steering":-12,"throttle":0,"brake":20/)
  await report('REMOTE')
  await pad(-1, -1)
  await expect(page.locator('.control-dock')).toContainText('手柄输入待命')
  await pad()
  await pad(-1, -1)
  await expect(command).toHaveAttribute('data-command', /"throttle":100/)
  await page.evaluate(() => window.dispatchEvent(new Event('test-pause')))
  await expect(recovery).toContainText('输入已暂停')
  await page.clock.runFor(65)
  await report('REMOTE')
  await pad(-1, -1)
  await expect(command).toHaveAttribute('data-command', /"throttle":0/)
  await expect(page.locator('.control-dock')).toContainText('手柄输入待命')
  await pad()
  await expect(page.locator('.control-dock')).toContainText('手柄输入就绪')
  await page.evaluate(() => window.dispatchEvent(new Event('test-pause')))
  await pad(1)
  await expect(command).toHaveAttribute('data-command', /"brake":100/)
  await report('EMERGENCY')
  await expect(recovery).toContainText(/START.*无法通过 RB/)
  await expect(reset).toBeDisabled()
  await checkWidth(page)
})

test('control telemetry with no reported gear retains measured pedals until the sample expires', async ({ page }) => {
  const { now } = await openControlFixture(page)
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

async function openViewingRoom(page: Page, screen: 'monitor' | 'drive') {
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
  await signIn(page, 'viewer', {
    vehicle_id: 'test-one', name: '测试车辆', state: directory, server_time_ms: now, received_at_ms: now,
    online: true, control: { status: 'free', is_self: false },
  })
  await page.route('**/api/vehicles/test-one/viewing/acquire', route => route.fulfill({ json: {
    vehicle_id: 'test-one', viewing_session_id: '00000000-0000-4000-8000-000000000001', token: 'local-fixture',
    server_time_ms: now, expires_at_ms: now + 30_000, renew_after_ms: 10_000,
  } }))
  await page.route('**/api/vehicles/test-one/viewing/*/release', route => route.fulfill({ status: 204 }))
  if (screen === 'drive') {
    await page.getByRole('button', { name: '远程驾驶', exact: true }).click()
    await page.getByRole('button', { name: '进入 test-one 工作台' }).click()
    await expect(page.getByRole('button', { name: '申请控制权' })).toBeDisabled()
  } else {
    await page.getByRole('button', { name: '车辆监控', exact: true }).click()
    await page.getByRole('button', { name: '查看车辆 test-one', exact: true }).click()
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
  await page.getByRole('button', { name: '查看车辆 test-one', exact: true }).click()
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
