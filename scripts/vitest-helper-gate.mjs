#!/usr/bin/env node
// Vitest-Helfer-Gate: jede `vitest.config.*` mit `resolve.tsconfigPaths: true` MUSS `panaryVitestPlugins()` aus
// `tools/vitest/panary-vitest.ts` in `plugins` einhaengen (CLAUDE.md §2.1, #404, #1531).
//
// Zwei Regeln:
//  1. Lib mit `paths`-Override auf ein FREMDES dist in `tsconfig.lib.json` (bisherige Regel, #404).
//  2. Jede Config mit `tsconfigPaths: true`. Seit nx 24 loest Vite die `paths` nativ und je IMPORTIERENDER Datei
//     auf (nach deren naechster tsconfig); `nxViteTsPaths()` las dagegen immer `tsconfig.base.json`. Laedt eine
//     Spec transitiv die Quelle einer Lib MIT Override, zeigt der Import auf die `.d.ts` im dist — auch wenn
//     die Lib der Spec selbst keinen Override hat (#1531: 8 Frontend-Libs und api-edge rot). Der Resolver des
//     Helfers (`enforce: 'pre'`) biegt `@panary/*` vor dieser Aufloesung auf die Quelle.
// Steht in einer Config noch ein `nxViteTsPaths()`, muss der Helfer davor stehen.
//
// WARUM ES DIESES GATE GIBT
// Der Helfer schuetzt nur, wo er eingebaut ist. Eine neue Lib mit Override faellt sonst
// still durch: `nxViteTsPaths()` laedt, sobald das dist liegt, eine `.d.ts` statt Code, und
// ob ein dist liegt, entscheidet die Task-Reihenfolge — also gruen oder rot je nach Lauf.
// Der `feathers-service`-Generator uebernimmt die `vitest.config.mts` von `@nx/js`
// unveraendert; dieses Gate faengt auch nachtraeglich hinzugekommene Overrides.
//
// WAS ES NICHT MISST
// Libs ohne `vitest.config.*` (kein Test-Target, nichts zu laden), Configs ohne `tsconfigPaths` und Overrides,
// die nicht auf ein dist zeigen. Ob der Helfer inhaltlich greift, belegt `tools/vitest/panary-vitest.spec.mjs`.
//
// Aufruf:
//   pnpm vitest-helper:gate

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Override `"@panary/x": ["../…/dist/…"]` — umbruchfest (der Suchbefehl aus dem Leitfaden). */
export const hasDistOverride = tsconfigText =>
  /"@panary\/[^"]+": *\[ *"\.\.\/[^"]*\/dist\//.test(tsconfigText.replace(/\n/g, ''))

/** Steht `...panaryVitestPlugins()` im `plugins`-Array — und, falls noch vorhanden, vor `nxViteTsPaths()`? */
export const usesHelperBeforeTsPaths = rawConfigText => {
  const configText = rawConfigText.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const helper = configText.indexOf('...panaryVitestPlugins()')
  const pluginsAt = configText.indexOf('plugins:')
  if (pluginsAt === -1 || helper < pluginsAt) return false
  const tsPaths = configText.indexOf('nxViteTsPaths()', pluginsAt)
  return tsPaths === -1 || helper < tsPaths
}

export const usesTsconfigPaths = rawConfigText =>
  /tsconfigPaths: *true/.test(rawConfigText.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''))

/** @returns { checked, violations } — Regel 1 (Override) und Regel 2 (jede Config mit `tsconfigPaths: true`) zusammen. */
export function findViolations(root = ROOT, trackedFiles) {
  const git = pattern =>
    execFileSync('git', ['ls-files', pattern], { cwd: root, encoding: 'utf-8' }).split('\n').filter(Boolean)
  const files = trackedFiles ?? git('*tsconfig.lib.json')
  const violations = new Set()
  let checked = 0
  for (const file of files) {
    if (!hasDistOverride(readFileSync(join(root, file), 'utf-8'))) continue
    const dir = dirname(file)
    const config = ['vitest.config.mts', 'vitest.config.ts'].map(n => join(dir, n)).find(p => existsSync(join(root, p)))
    if (!config) continue
    checked++
    if (!usesHelperBeforeTsPaths(readFileSync(join(root, config), 'utf-8'))) violations.add(config)
  }
  // Regel 2: nur der Aufruf ohne Testliste prueft alle getrackten Configs; ein Test uebergibt `trackedFiles` fuer Regel 1.
  const configs = trackedFiles ? [] : [...git('*vitest.config.mts'), ...git('*vitest.config.ts')]
  for (const config of configs) {
    const text = readFileSync(join(root, config), 'utf-8')
    if (!usesTsconfigPaths(text)) continue
    checked++
    if (!usesHelperBeforeTsPaths(text)) violations.add(config)
  }
  return { checked, violations: [...violations].sort() }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { checked, violations } = findViolations()
  if (checked === 0) {
    console.error('vitest-helper-gate: 0 Configs gefunden — Suche zu eng, das Gate misst nichts.')
    process.exit(1)
  }
  if (violations.length === 0) {
    console.log(
      `vitest-helper-gate: ${checked} Prüfungen (Libs mit dist-Override, Configs mit tsconfigPaths), alle binden panaryVitestPlugins() ein.`,
    )
    process.exit(0)
  }
  console.error(`vitest-helper-gate: ${violations.length} Configs ohne Helfer (${checked} geprüft):`)
  for (const v of violations) console.error(`  - ${v}`)
  console.error(
    "\nEinbau: import { panaryVitestPlugins } from '<relativ>/tools/vitest/panary-vitest' und\n" +
      '`plugins: [...panaryVitestPlugins()]` — Regel: CLAUDE.md §2.1.',
  )
  process.exit(1)
}
