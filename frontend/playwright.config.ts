import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:8427'

export default defineConfig({
  testDir: './tests',
  workers: 2,
  reporter: 'list',
  use: {
    baseURL, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' }, serviceWorkers: 'block',
  },
  expect: {
    toHaveScreenshot: { animations: 'disabled', maxDiffPixelRatio: 0.001, stylePath: './tests/screenshot.css' },
  },
  webServer: {
    command: 'npm run dev',
    env: { HOST: '127.0.0.1', PORT: '8427' },
    url: baseURL + '/main.js',
    reuseExistingServer: !process.env.CI,
  },
})
