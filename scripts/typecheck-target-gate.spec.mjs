#!/usr/bin/env node
/**
 * Tests fuer typecheck-target-gate.mjs und die Ableitung in tools/nx-typecheck/.
 *
 * Reines Node-Skript wie die Schwester-Gates (`vitest.workspace.ts` schliesst `scripts/` nicht ein), der
 * Aufruf steht in der CI. Die Last tragen die Faelle, gegen die das Gate gebaut ist: ein Projekt OHNE
 * Target (nx 24 laesst typecheckende Builds aus), das `noEmit`-Echo und das nx-24-Kommando `-p … --noEmit`.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { checkTypecheckTargets, outputDirs } from './typecheck-target-gate.mjs'

const require = createRequire(import.meta.url)
const { buildTypecheckTarget, NOEMIT_ECHO } = require('../tools/nx-typecheck/index.cjs')
const ts = require('typescript')

let failures = 0
const test = (name, fn) => {
  try {
    fn()
    console.log(`  ok  ${name}`)
  } catch (error) {
    failures++
    console.error(`  FAIL ${name}\n       ${error.message}`)
  }
}

const COMMAND = 'tsc --build tsconfig.json --emitDeclarationOnly'
const node = (root, typecheck) => ({ data: { root, targets: typecheck ? { typecheck } : {} } })
const good = outputs => ({
  options: { command: COMMAND, cwd: 'libs/a' },
  dependsOn: ['build', '^typecheck'],
  outputs,
})
const io = outDirs => ({ compiler: 'tsc', hasTsconfig: () => true, outDirsOf: () => outDirs })

test('outputDirs: Glob-Rest und {projectRoot}/{workspaceRoot} werden aufgeloest', () => {
  assert.deepEqual(
    outputDirs(
      ['{workspaceRoot}/dist/out-tsc/libs/a/lib/**/*.{d.ts,d.cts,d.mts}', '{projectRoot}/tsconfig.tsbuildinfo'],
      'libs/a',
    ),
    ['dist/out-tsc/libs/a/lib', 'libs/a/tsconfig.tsbuildinfo'],
  )
})

test('vollstaendiges Target besteht', () => {
  const r = checkTypecheckTargets(
    { a: node('libs/a', good(['{workspaceRoot}/dist/out-tsc/libs/a/lib/**/*.{d.ts,d.cts,d.mts}'])) },
    io(['dist/out-tsc/libs/a/lib']),
  )
  assert.deepEqual(r.problems, [])
  assert.equal(r.checked, 1)
})

test('Projekt mit tsconfig.json OHNE typecheck-Target schlaegt an', () => {
  const r = checkTypecheckTargets({ a: node('libs/a') }, io([]))
  assert.match(r.problems.join('\n'), /a: kein typecheck-Target/)
})

test('nx-24-Kommando (-p tsconfig.lib.json --noEmit) schlaegt an', () => {
  const target = { ...good([]), options: { command: 'tsc -p tsconfig.lib.json --noEmit' } }
  const r = checkTypecheckTargets({ a: node('libs/a', target) }, io([]))
  assert.match(r.problems.join('\n'), /Kommando ist "tsc -p tsconfig.lib.json --noEmit"/)
})

test('noEmit-Echo schlaegt an', () => {
  const target = { ...good([]), options: { command: NOEMIT_ECHO } }
  assert.equal(checkTypecheckTargets({ a: node('libs/a', target) }, io([])).problems.length, 1)
})

test('fehlendes ^typecheck schlaegt an', () => {
  const target = { ...good([]), dependsOn: ['build'] }
  assert.match(checkTypecheckTargets({ a: node('libs/a', target) }, io([])).problems.join('\n'), /\^typecheck/)
})

test('nicht abgedeckter outDir schlaegt an', () => {
  const r = checkTypecheckTargets(
    { a: node('libs/a', good(['{workspaceRoot}/dist/out-tsc/libs/a/lib/**/*.{d.ts,d.cts,d.mts}'])) },
    io(['dist/out-tsc/libs/a/lib', 'dist/out-tsc/libs/a/spec']),
  )
  assert.match(r.problems.join('\n'), /outDir dist\/out-tsc\/libs\/a\/spec/)
})

test('Projekt ohne tsconfig.json wird ignoriert', () => {
  const r = checkTypecheckTargets({ t: node('tools/tsc') }, { ...io([]), hasTsconfig: () => false })
  assert.deepEqual(r, { checked: 0, problems: [] })
})

// --- Ableitung im Plugin: Wegwerf-Workspace mit lib + spec ---------------------------------------------------
const workspace = mkdtempSync(join(tmpdir(), 'nx-typecheck-'))
const write = (path, content) => {
  mkdirSync(join(workspace, path, '..'), { recursive: true })
  writeFileSync(join(workspace, path), JSON.stringify(content))
}
write('tsconfig.base.json', { compilerOptions: { rootDir: '.', declaration: true } })
for (const [dir, build] of [
  ['libs/with-build', true],
  ['libs/no-build', false],
]) {
  write(`${dir}/project.json`, { name: dir })
  write(`${dir}/tsconfig.json`, {
    extends: '../../tsconfig.base.json',
    files: [],
    include: [],
    references: [{ path: './tsconfig.lib.json' }, { path: './tsconfig.spec.json' }],
  })
  const out = name => ({ outDir: `../../dist/out-tsc/${dir}/${name}`, declaration: true })
  if (build)
    write(`${dir}/tsconfig.lib.json`, {
      extends: '../../tsconfig.base.json',
      compilerOptions: out('lib'),
      include: ['src/**/*.ts'],
    })
  else
    write(`${dir}/tsconfig.app.json`, {
      extends: '../../tsconfig.base.json',
      compilerOptions: out('app'),
      include: ['src/**/*.ts'],
    })
  write(`${dir}/tsconfig.spec.json`, {
    extends: '../../tsconfig.base.json',
    compilerOptions: out('spec'),
    include: ['src/**/*.spec.ts'],
  })
}
write('libs/no-build/tsconfig.json', {
  extends: '../../tsconfig.base.json',
  files: [],
  include: [],
  references: [{ path: './tsconfig.app.json' }, { path: './tsconfig.spec.json' }],
})
write('libs/no-emit/project.json', { name: 'no-emit' })
write('libs/no-emit/tsconfig.json', {
  extends: '../../tsconfig.base.json',
  compilerOptions: { noEmit: true },
  include: [],
})

const derive = projectRoot =>
  buildTypecheckTarget({
    ts,
    workspaceRoot: workspace,
    projectRoot,
    compiler: 'tsc',
    targetName: 'typecheck',
    pmExec: 'pnpm exec',
  })

test('Plugin: Build-Modus, Lib UND Spec in den Outputs, build vor ^typecheck', () => {
  const target = derive('libs/with-build')
  assert.equal(target.command, COMMAND)
  assert.deepEqual(target.dependsOn, ['build', '^typecheck'])
  const outputs = target.outputs
  assert.ok(
    outputs.includes('{workspaceRoot}/dist/out-tsc/libs/with-build/lib/**/*.{d.ts,d.cts,d.mts}'),
    outputs.join(),
  )
  assert.ok(
    outputs.includes('{workspaceRoot}/dist/out-tsc/libs/with-build/spec/**/*.{d.ts,d.cts,d.mts}'),
    outputs.join(),
  )
  assert.ok(outputs.some(o => o.endsWith('.tsbuildinfo')))
})

test('Plugin: ohne tsconfig.lib.json kein build im dependsOn, App-Config zaehlt', () => {
  const target = derive('libs/no-build')
  assert.deepEqual(target.dependsOn, ['^typecheck'])
  assert.ok(target.outputs.includes('{workspaceRoot}/dist/out-tsc/libs/no-build/app/**/*.{d.ts,d.cts,d.mts}'))
})

test('Plugin: noEmit bleibt laut (Echo), nie ein stilles Fehlen', () => {
  assert.equal(derive('libs/no-emit').command, NOEMIT_ECHO)
})

test('Plugin: Inputs nehmen die tsbuildinfo aus dem eigenen Hash', () => {
  assert.ok(derive('libs/with-build').inputs.includes('!{projectRoot}/**/*.tsbuildinfo'))
})

if (failures > 0) {
  console.error(`\n${failures} Test(s) fehlgeschlagen`)
  process.exit(1)
}
console.log('\nalle Tests bestanden')
