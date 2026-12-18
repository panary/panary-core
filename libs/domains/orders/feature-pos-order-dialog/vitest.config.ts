import { defineConfig } from 'vitest/config'
import { nxCopyAssetsPlugin } from '@nx/vite/plugins/nx-copy-assets.plugin'

export default defineConfig(() => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: __dirname,
  cacheDir: '../../../../node_modules/.vite/libs/domains/orders/feature-pos-order-dialog',
  plugins: [nxCopyAssetsPlugin(['*.md'])],
  test: {
    name: 'feature-pos-order-dialog',
    watch: false,
    globals: true,
    environment: 'node',
    passWithNoTests: true,
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../../coverage/libs/domains/orders/feature-pos-order-dialog',
      provider: 'v8' as const,
    },
  },
}))
