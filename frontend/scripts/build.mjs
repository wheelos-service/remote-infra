import * as esbuild from 'esbuild'
import { rimraf } from 'rimraf'
import stylePlugin from 'esbuild-style-plugin'
import autoprefixer from 'autoprefixer'
import tailwindcss from 'tailwindcss'
import { existsSync } from 'node:fs'
import { cp } from 'node:fs/promises'

const args = process.argv.slice(2)
const isProd = args[0] === '--production'

await rimraf('dist')

/**
 * @type {esbuild.BuildOptions}
 */
const esbuildOpts = {
  color: true,
  entryPoints: ['src/main.tsx', 'index.html', { in: 'livekit-client/frame-metadata-worker', out: 'frame-metadata-worker' }],
  outdir: 'dist',
  entryNames: '[name]',
  write: true,
  bundle: true,
  format: 'iife',
  sourcemap: isProd ? false : 'linked',
  minify: isProd,
  treeShaking: true,
  jsx: 'automatic',
  loader: {
    '.html': 'copy',
    '.png': 'file',
  },
  plugins: [
    {
      name: 'public-assets',
      setup(build) {
        build.onEnd(async (result) => {
          if (!result.errors.length) {
            await cp('public/runtime-config.js', 'dist/runtime-config.js')
            await cp('public/gamepad-layouts.json', 'dist/gamepad-layouts.json')
            await cp('public/demo', 'dist/demo', { recursive: true })
            if (existsSync('public/maps')) {
              await cp('public/maps', 'dist/maps', { recursive: true })
            }
          }
        })
      },
    },
    stylePlugin({
      postcss: {
        plugins: [tailwindcss, autoprefixer],
      },
    }),
  ],
}

if (isProd) {
  await esbuild.build(esbuildOpts)
} else {
  const ctx = await esbuild.context(esbuildOpts)
  await ctx.watch()
  const host = process.env.HOST || '0.0.0.0'
  const requestedPort = Number(process.env.PORT || 8000)
  const { hosts, port } = await ctx.serve({ host, port: requestedPort, servedir: 'dist' })
  console.log(`Running on:`)
  hosts.forEach((host) => {
    console.log(`http://${host}:${port}`)
  })
}
