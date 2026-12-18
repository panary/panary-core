const { withNx } = require('@nx/rollup/with-nx')

// These options were migrated by @nx/rollup:convert-to-inferred from project.json
const options = {
  outputPath: './dist',
  project: '../../../../libs/domains/products/package.json',
  tsConfig: './tsconfig.lib.json',
  main: './src/index.ts',
  format: ['cjs'],
  external: [
    '@feathersjs/feathers',
    '@feathersjs/typebox',
    '@sinclair/typebox',
    '@panary/shared-common',
    '@panary/allergens/domain',
  ],
  generatePackageJson: false,
  compiler: 'tsc',
}

const config = withNx(options, {
  // Provide additional rollup configuration here. See: https://rollupjs.org/configuration-options
  // e.g.
  // output: { sourcemap: true },
})

module.exports = config
