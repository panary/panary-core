import { defineConfig } from 'vitest/config'
import { nxCopyAssetsPlugin } from '@nx/vite/plugins/nx-copy-assets.plugin'
import { panaryVitestPlugins } from '../../../../tools/vitest/panary-vitest'

export default defineConfig(() => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: __dirname,
  cacheDir: '../../../../node_modules/.vite/libs/domains/pre-orders/domain',
  // Reihenfolge traegt: Resolver + Waechter MUESSEN vor `nxViteTsPaths()` stehen (tools/vitest/panary-vitest.ts).
  plugins: [...panaryVitestPlugins(), nxCopyAssetsPlugin(['*.md'])],
  test: {
    name: 'pre-orders-domain',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../../coverage/libs/domains/pre-orders/domain',
      provider: 'v8' as const,
    },
  },
}))
