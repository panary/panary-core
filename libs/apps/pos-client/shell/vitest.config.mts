import { defineConfig } from 'vitest/config'
import { nxCopyAssetsPlugin } from '@nx/vite/plugins/nx-copy-assets.plugin'

export default defineConfig(() => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: __dirname,
  cacheDir: '../../../../node_modules/.vite/libs/apps/pos-client/shell',
  plugins: [nxCopyAssetsPlugin(['*.md'])],
  test: {
    name: 'shell',
    watch: false,
    globals: true,
    // `node` wie im gesamten Workspace: getestet wird die reine
    // Entscheidungslogik (idle-evaluator), nicht die Angular-Schale.
    environment: 'node',
    passWithNoTests: true,
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../../coverage/libs/apps/pos-client/shell',
      provider: 'v8' as const,
    },
  },
}))
