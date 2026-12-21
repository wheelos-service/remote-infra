// Run only against a disposable --local deployment with its initial admin.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:8443/'
const state = process.argv[2]
const settings = JSON.parse(await readFile(join(state, 'onboarding.json')))
assert.equal(settings.console_url, origin.slice(0, -1))
assert.equal(settings.casdoor_url, 'http://127.0.0.1:8444')
const { admin_password, browser_id } = JSON.parse(await readFile(join(state, 'secrets.json')))
const profile = await mkdtemp(join(tmpdir(), 'teleop-session-'))
let context
let acquisitions = 0
async function open() {
  context = await chromium.launchPersistentContext(profile, { headless: true })
  context.setDefaultTimeout(10000)
  context.on('request', request => {
    if (request.url().includes('/control/acquire')) acquisitions++
  })
  return context.pages()[0]
}
const signedIn = page => page.getByText('退出登录', { exact: true }).waitFor()
const login = page => page.getByText('组织账号登录', { exact: true })
try {
  let page = await open()
  await page.goto(origin)
  await login(page).click()
  await page.locator('#username').waitFor()
  assert.equal(new URL(page.url()).origin, settings.casdoor_url)
  assert.equal(new URL(page.url()).searchParams.get('client_id'), browser_id)
  await page.locator('#username').fill('platform-admin')
  await page.locator('#password').fill(admin_password)
  await page.locator('#password').press('Enter')
  await signedIn(page)
  const cookie = (await context.cookies()).find(c => c.name === '__Secure-teleop-session')
  assert.ok(cookie?.secure && cookie.httpOnly && cookie.expires > Date.now()/1000 + 29 * 86400)
  await page.reload()
  await signedIn(page)
  await context.close()
  if (process.env.TEST_SHORT_ACCESS === '1') {
    // The disposable fixture issues 18-second access tokens in this mode.
    await new Promise(resolve => setTimeout(resolve, 20000))
  }
  page = await open()
  const admin = await context.newPage()
  await Promise.all([page.goto(origin), admin.goto(origin + '#/admin')])
  await Promise.all([signedIn(page), signedIn(admin)])
  assert.equal(acquisitions, 0)
  const logout = admin.getByText('退出登录', { exact: true })
  await page.evaluate(() => new Promise(ready => {
    void navigator.locks.request('teleop.active-control', { mode: 'shared' }, () =>
      new Promise(resolve => {
        window.addEventListener('test-release', resolve, { once: true })
        ready()
      }))
  }))
  await logout.click()
  await admin.getByText('其他页面正在控制车辆，请先安全释放控制权').waitFor()
  await page.evaluate(() => window.dispatchEvent(new Event('test-release')))
  await logout.click()
  await Promise.all([login(page).waitFor(), login(admin).waitFor()])
  assert.ok(!(await context.cookies()).some(c => c.name === cookie.name))
  await context.addCookies([cookie]) // A replayed cookie must also fail after DELETE.
  await page.reload()
  await login(page).click()
  await page.locator('#password').waitFor()
  console.log('PASS: login, reload, browser restart, two portals, logout and fresh credentials')
} finally {
  await context?.close()
  await rm(profile, { recursive: true, force: true })
}
