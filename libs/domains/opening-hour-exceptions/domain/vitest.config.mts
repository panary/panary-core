import { defineConfig } from 'vitest/config'
import { panaryVitestPlugins } from '../../../../tools/vitest/panary-vitest'

export default defineConfig(() => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: __dirname,
  cacheDir: '../../../../node_modules/.vite/libs/domains/opening-hour-exceptions/domain',
  // Resolver + Waechter (enforce: 'pre') laufen vor Vites tsconfig-Aufloesung (tools/vitest/panary-vitest.ts).
  plugins: [...panaryVitestPlugins()],
  test: {
    name: 'opening-hour-exceptions-domain',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../../coverage/libs/domains/opening-hour-exceptions/domain',
      provider: 'v8' as const,
    },
  },
}))
