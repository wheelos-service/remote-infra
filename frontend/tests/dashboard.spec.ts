import { expect, test as base, type Page } from '@playwright/test'
import axe from 'axe-core'
import type { FleetMap } from '../src/lib/fleet-map'
import type { VehicleDirectoryEntry } from '../src/lib/vehicles-api'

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

test('organization driver view keeps diagnostics separate on viewing failure @a11y', async ({ page }) => {
  const { viewing } = await signIn(page)
  await page.getByRole('button', { name: '远程驾驶', exact: true }).click()
  await page.getByRole('button', { name: '进入 test-one 工作台' }).press('Enter')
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
