import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync } from 'fs'
import { execSync } from 'child_process'
import { resolve } from 'path'

const znPkg = JSON.parse(readFileSync('../zeroneurone/package.json', 'utf-8'))
const onPkg = JSON.parse(readFileSync('./package.json', 'utf-8'))

const getGitCommit = () => {
  try {
    return execSync('git rev-parse --short HEAD').toString().trim()
  } catch {
    return 'unknown'
  }
}

// En dev, le publicDir de ZN contient plugins/manifest.json avec le
// oneneurone.js compile : ZN le chargerait EN PLUS du plugin workspace
// (double enregistrement → boutons dupliques). On sert un manifest
// filtre sans l'entree oneneurone ; les autres plugins restent charges.
const filterOwnPluginFromManifest = () => ({
  name: 'on-filter-plugin-manifest',
  apply: 'serve' as const,
  configureServer(server: { middlewares: { use: (fn: (req: any, res: any, next: () => void) => void) => void } }) {
    server.middlewares.use((req, res, next) => {
      if (req.url?.split('?')[0] !== '/plugins/manifest.json') return next()
      try {
        const raw = readFileSync(resolve(__dirname, '../zeroneurone/public/plugins/manifest.json'), 'utf-8')
        const manifest = JSON.parse(raw)
        manifest.plugins = (manifest.plugins ?? []).filter((p: { id?: string }) => p.id !== 'oneneurone')
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify(manifest))
      } catch {
        next()
      }
    })
  },
})

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    filterOwnPluginFromManifest(),
  ],
  publicDir: resolve(__dirname, '../zeroneurone/public'),
  server: {
    allowedHosts: ['magic-zeppelin-snake.p0rt.xyz'],
    port: 5174,
  },
  preview: {
    allowedHosts: ['magic-zeppelin-snake.p0rt.xyz'],
  },
  optimizeDeps: {
    include: ['@xenova/transformers', 'onnxruntime-web', 'gliner'],
  },
  define: {
    // Build options, see vite.config.plugin.ts (the dev server keeps every engine
    // unless asked otherwise, in-browser engines included)
    __ON_PROVIDERS__: JSON.stringify(process.env.ON_PROVIDERS === 'locked' ? 'locked' : 'all'),
    __ON_CROSS_ANALYSIS__: JSON.stringify(process.env.ON_CROSS_ANALYSIS !== '0'),
    __APP_VERSION__: JSON.stringify(`${znPkg.version}+on${onPkg.version}`),
    __ON_VERSION__: JSON.stringify(onPkg.version),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __GIT_COMMIT__: JSON.stringify(getGitCommit()),
  },
})
