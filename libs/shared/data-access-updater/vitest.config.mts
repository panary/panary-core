import { defineConfig } from 'vitest/config'
import { panaryVitestPlugins } from '../../../tools/vitest/panary-vitest'

export default defineConfig(() => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: __dirname,
  cacheDir: '../../../node_modules/.vite/libs/shared/data-access-updater',
  // Resolver + Waechter (enforce: 'pre') laufen vor Vites tsconfig-Aufloesung (tools/vitest/panary-vitest.ts).
  plugins: [...panaryVitestPlugins()],
  test: {
    name: 'data-access-updater',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../coverage/libs/shared/data-access-updater',
      provider: 'v8' as const,
    },
  },
}))
