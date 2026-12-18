import { defineConfig } from 'vitest/config'

export default defineConfig(() => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: __dirname,
  cacheDir: '../../../../node_modules/.vite/libs/domains/write-offs/feature-pos-dialog',
  test: {
    name: 'write-offs-feature-pos-dialog',
    watch: false,
    globals: true,
    environment: 'node',
    passWithNoTests: true,
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../../coverage/libs/domains/write-offs/feature-pos-dialog',
      provider: 'v8' as const,
    },
  },
}))
