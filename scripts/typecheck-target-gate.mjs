#!/usr/bin/env node
/**
 * Gate: Jedes Projekt mit `tsconfig.json` hat ein `typecheck`-Target im Build-Modus, das Lib UND Spec prueft.
 *
 * `@nx/js/typescript` leitet das Target ab nx 24 nur noch im TS-Solution-Setup so ab (core hat
 * `tsconfig.base.json`, kein Solution-Setup); sonst faellt es auf `<compiler> -p tsconfig.lib.json
 * --noEmit` (Specs ungeprueft) zurueck und laesst Projekte mit typecheckendem Build ganz ohne Target. Das Target kommt deshalb aus dem lokalen
 * Plugin `tools/nx-typecheck/` (panary/panary-core#1673, Pendant panary/panary-cloud#2635;
 * docs/infrastructure/nx-typecheck-target.md).
 *
 * Gegen den ABGELEITETEN Graphen geprueft, nicht gegen die Konfiguration: Das typecheck-Gate vergleicht nur
 * die Planliste von Nx mit den gelaufenen Tasks und merkt nicht, wenn ein Projekt gar kein Target mehr hat.
 *
 * Je Projekt (ausgenommen `EXPLICIT`, das ein eigenes Kommando traegt):
 *   1. es gibt ein `typecheck`-Target,
 *   2. sein Kommando ist `<compiler> --build tsconfig.json --emitDeclarationOnly` (nicht der `noEmit`-Ersatz),
 *   3. `dependsOn` enthaelt `^typecheck`,
 *   4. die Outputs decken den `outDir` jeder intern referenzierten Config ab.
 *
 * Aufruf: `node scripts/typecheck-target-gate.mjs [--from-graph <datei>] [--compiler tsc]`.
 * Ohne `--from-graph` erzeugt es den Graphen selbst (`nx graph --file`).
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const EXPLICIT = new Set([])
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const posix = p => p.split('\\').join('/')

/** Wo die Outputs eines Targets liegen, als Pfade relativ zum Repo-Root (ohne Glob-Rest). */
export function outputDirs(outputs, projectRoot) {
  return outputs.map(output => {
    const expanded = output.replace('{workspaceRoot}/', '').replace('{projectRoot}', projectRoot)
    return posix(expanded.replace(/\/?\*\*.*$/, '').replace(/\/[^/]*\{.*$/, ''))
  })
}

/**
 * @param {Record<string, {data: {root: string, targets: Record<string, any>}}>} nodes
 * @param {{ compiler: string, hasTsconfig: (root: string) => boolean, outDirsOf: (root: string) => string[] }} io
 *   `outDirsOf` liefert die aufgeloesten `outDir`s (relativ zum Repo-Root) der Config und ihrer internen
 *   Referenzen.
 */
export function checkTypecheckTargets(nodes, { compiler, hasTsconfig, outDirsOf }) {
  const problems = []
  let checked = 0
  for (const [name, node] of Object.entries(nodes)) {
    const root = node.data.root
    if (!hasTsconfig(root)) continue
    const target = node.data.targets?.typecheck
    if (!target) {
      problems.push(`${name}: kein typecheck-Target (tsconfig.json vorhanden)`)
      continue
    }
    checked++
    if (EXPLICIT.has(name)) continue
    const command = target.options?.command
    const expected = `${compiler} --build tsconfig.json --emitDeclarationOnly`
    if (command !== expected) problems.push(`${name}: Kommando ist "${command}", erwartet "${expected}"`)
    if (!(target.dependsOn ?? []).includes('^typecheck')) problems.push(`${name}: dependsOn enthaelt kein ^typecheck`)
    const dirs = outputDirs(target.outputs ?? [], root)
    for (const outDir of outDirsOf(root)) {
      if (!dirs.some(dir => dir === outDir || outDir.startsWith(`${dir}/`))) {
        problems.push(`${name}: outDir ${outDir} wird von keinem Output abgedeckt`)
      }
    }
  }
  return { checked, problems }
}

function outDirsFromDisk(root) {
  const require = createRequire(join(ROOT, 'package.json'))
  const ts = require('typescript')
  const parse = path => {
    const read = ts.readConfigFile(posix(path), ts.sys.readFile)
    return ts.parseJsonConfigFileContent(read.config ?? {}, { ...ts.sys, readDirectory: () => [] }, dirname(path))
  }
  const projectAbs = join(ROOT, root)
  const dirs = new Set()
  const seen = new Set()
  const visit = path => {
    if (seen.has(path)) return
    seen.add(path)
    const parsed = parse(path)
    if (parsed.options.outDir) dirs.add(posix(relative(ROOT, parsed.options.outDir)))
    for (const ref of parsed.projectReferences ?? []) {
      const refPath = ref.path.endsWith('.json') ? ref.path : join(ref.path, 'tsconfig.json')
      if (existsSync(refPath) && !relative(projectAbs, refPath).startsWith('..')) visit(refPath)
    }
  }
  visit(join(projectAbs, 'tsconfig.json'))
  return [...dirs]
}

function main() {
  const args = process.argv.slice(2)
  const option = flag => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
  const compiler = option('--compiler') ?? 'tsc'
  let graphFile = option('--from-graph')
  if (!graphFile) {
    graphFile = join(mkdtempSync(join(tmpdir(), 'typecheck-target-gate-')), 'graph.json')
    execFileSync('pnpm', ['nx', 'graph', `--file=${graphFile}`], {
      cwd: ROOT,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true' },
    })
  }
  const nodes = JSON.parse(readFileSync(graphFile, 'utf8')).graph.nodes
  const { checked, problems } = checkTypecheckTargets(nodes, {
    compiler,
    hasTsconfig: root => existsSync(join(ROOT, root, 'tsconfig.json')),
    outDirsOf: outDirsFromDisk,
  })
  if (checked === 0) {
    console.error(
      'typecheck-target-gate: kein einziges Projekt mit tsconfig.json und typecheck-Target gefunden — Graph leer?',
    )
    process.exit(2)
  }
  if (problems.length > 0) {
    console.error(`typecheck-target-gate: ${problems.length} Abweichung(en) bei ${checked} Projekten mit typecheck:`)
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exit(1)
  }
  console.log(`typecheck-target-gate: ${checked} Projekte mit typecheck im Build-Modus (Lib + Spec), keine Abweichung.`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
