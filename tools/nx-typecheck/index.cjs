'use strict'
// Lokales Nx-Plugin: leitet das `typecheck`-Target im Build-Modus ab
// (`<compiler> --build tsconfig.json --emitDeclarationOnly`, Lib UND Spec).
//
// Warum es das gibt: @nx/js/typescript kennt diesen Modus ab nx 24 nur noch im TS-Solution-Setup
// (core hat `tsconfig.base.json`, kein Solution-Setup). Ohne Solution-Setup faellt es auf `<compiler> -p
// tsconfig.lib.json --noEmit` zurueck (Specs ungeprueft) und laesst Projekte mit typecheckendem Build ganz ohne
// Target (panary/panary-core#1673, Pendant panary/panary-cloud#2635, docs/infrastructure/nx-typecheck-target.md).
// Die Ableitung hier bildet das
// Verhalten von @nx/js/typescript 23.3.1 nach; `scripts/typecheck-target-gate.mjs` haelt es fest.
//
// nx.json: @nx/js/typescript bekommt `typecheck: false`, dieses Plugin `{ compiler, targetName }`.
const { existsSync } = require('node:fs')
const { basename, dirname, join, relative, resolve, isAbsolute } = require('node:path')

const CONFIG_NAME = 'tsconfig.json'
const BUILD_CONFIG_NAME = 'tsconfig.lib.json'
const NOEMIT_ECHO =
  `echo "The 'typecheck' target is disabled because one or more project references set 'noEmit: true' ` +
  `in their tsconfig. Remove this property to resolve this issue."`

function toPosix(p) {
  return p.split('\\').join('/')
}

function joinFragments(...parts) {
  return toPosix(join(...parts))
}

function parseConfig(ts, absolutePath) {
  const read = ts.readConfigFile(toPosix(absolutePath), ts.sys.readFile)
  return ts.parseJsonConfigFileContent(read.config ?? {}, { ...ts.sys, readDirectory: () => [] }, dirname(absolutePath))
}

function referencePath(ref) {
  return ref.path.endsWith('.json') ? ref.path : join(ref.path, CONFIG_NAME)
}

function isInside(root, path) {
  return !relative(root, path).startsWith('..')
}

// Alle Configs, die zum Projekt gehoeren und per `references` (transitiv) erreichbar sind. Referenzen
// ausserhalb des Projektverzeichnisses gehoeren einem anderen Projekt (deren Typecheck kommt ueber
// `^typecheck`); sie zaehlen nur fuer die noEmit-Pruefung (eine Ebene tief).
function resolveReferences(ts, parsed, projectRootAbs, internal = new Map(), external = new Map()) {
  for (const ref of parsed.projectReferences ?? []) {
    const path = referencePath(ref)
    if (internal.has(path) || external.has(path) || !existsSync(path)) continue
    const config = parseConfig(ts, path)
    if (isInside(projectRootAbs, path)) {
      internal.set(path, config)
      resolveReferences(ts, config, projectRootAbs, internal, external)
    } else {
      external.set(path, config)
    }
  }
  return { internal, external }
}

function pathToInputOrOutput(path, workspaceRoot, projectRootAbs) {
  const fullPath = resolve(workspaceRoot, path)
  const rel = toPosix(relative(projectRootAbs, fullPath))
  if (rel.startsWith('..')) return joinFragments('{workspaceRoot}', relative(workspaceRoot, fullPath))
  return joinFragments('{projectRoot}', rel)
}

function tsBuildInfoOutput(options, configPath, workspaceRoot, projectRootAbs) {
  if (options.tsBuildInfoFile) return pathToInputOrOutput(options.tsBuildInfoFile, workspaceRoot, projectRootAbs)
  if (options.outFile) {
    const dir = relative(workspaceRoot, dirname(options.outFile))
    return pathToInputOrOutput(
      joinFragments(dir, `${basename(options.outFile, '.js')}.tsbuildinfo`),
      workspaceRoot,
      projectRootAbs,
    )
  }
  const configNoExt = join(dirname(configPath), basename(configPath, '.json'))
  if (options.outDir) {
    const info = options.rootDir
      ? `${resolve(options.outDir, relative(options.rootDir, configNoExt))}.tsbuildinfo`
      : joinFragments(options.outDir, `${basename(configNoExt)}.tsbuildinfo`)
    return pathToInputOrOutput(info, workspaceRoot, projectRootAbs)
  }
  return joinFragments('{projectRoot}', `${basename(configNoExt)}.tsbuildinfo`)
}

// Entspricht getOutputs(..., emitDeclarationOnly = true) aus @nx/js/typescript 23.3.1.
function outputsFor(configs, workspaceRoot, projectRootAbs) {
  const outputs = new Set()
  for (const { path, parsed } of configs) {
    const { options, raw } = parsed
    if (options.outFile) {
      const name = basename(options.outFile, '.js')
      const dir = relative(workspaceRoot, dirname(options.outFile))
      for (const file of [options.outFile, `${name}.js.map`, `${name}.d.ts`, `${name}.d.ts.map`]) {
        outputs.add(
          pathToInputOrOutput(
            file === options.outFile ? file : joinFragments(dir, file),
            workspaceRoot,
            projectRootAbs,
          ),
        )
      }
    } else if (options.outDir) {
      outputs.add(
        pathToInputOrOutput(joinFragments(options.outDir, '**/*.{d.ts,d.cts,d.mts}'), workspaceRoot, projectRootAbs),
      )
      if (options.declarationMap) {
        outputs.add(
          pathToInputOrOutput(
            joinFragments(options.outDir, '**/*.{d.ts,d.cts,d.mts}.map'),
            workspaceRoot,
            projectRootAbs,
          ),
        )
      }
    } else if (raw?.include?.length || raw?.files?.length || (!raw?.include && !raw?.files)) {
      for (const ext of [
        'js',
        'cjs',
        'mjs',
        'jsx',
        'js.map',
        'jsx.map',
        'd.ts',
        'd.cts',
        'd.mts',
        'd.ts.map',
        'd.cts.map',
        'd.mts.map',
      ]) {
        outputs.add(joinFragments('{projectRoot}', `**/*.${ext}`))
      }
    }
    outputs.add(tsBuildInfoOutput(options, path, workspaceRoot, projectRootAbs))
  }
  return [...outputs]
}

// Gleich oder Obermenge der Inputs von @nx/js/typescript 23.3.1: das ganze Projekt (inkl. Specs), die
// Basis-tsconfig, die erzeugten Deklarationen der Abhaengigkeiten, dazu der Compiler. Die tsbuildinfo
// ist eigener Output und darf nicht in den eigenen Hash laufen, sonst trifft der Cache nie.
function inputsFor(compiler, pmExec) {
  return [
    'default',
    '{workspaceRoot}/tsconfig.base.json',
    '!{projectRoot}/**/*.tsbuildinfo',
    { dependentTasksOutputFiles: '**/*.{d.ts,d.cts,d.mts,tsbuildinfo}', transitive: true },
    { fileset: '{projectRoot}/**/*.{d.ts,d.cts,d.mts}', dependencies: true },
    // Compilerversion in den Hash.
    { runtime: `${pmExec} ${compiler} --version` },
  ]
}

function buildTypecheckTarget({ ts, workspaceRoot, projectRoot, compiler, targetName, pmExec }) {
  const projectRootAbs = resolve(workspaceRoot, projectRoot)
  const configPath = join(projectRootAbs, CONFIG_NAME)
  const parsed = parseConfig(ts, configPath)
  const { internal, external } = resolveReferences(ts, parsed, projectRootAbs)
  const noEmit =
    parsed.options.noEmit || [...internal.values(), ...external.values()].some(config => config.options.noEmit)
  // Abweichung vom Original: dort gilt `build` nur, wenn @nx/js/typescript selbst eines ableitet (inkl. Pruefung der
  // package.json-Entry-Points). Hier genuegt eine tsconfig.lib.json; ein `build` ohne Target ist in dependsOn wirkungslos.
  // Gleich im Bestand: alle abgeleiteten Projekte (scripts/typecheck-target-gate.mjs). Nicht nachgebaut: `next.config.*` (Projekt uebersprungen) und
  // `nx.addTypecheckTarget: false` — beides gibt es im Repo nicht.
  const dependsOn = [`^${targetName}`]
  if (existsSync(join(projectRootAbs, BUILD_CONFIG_NAME))) dependsOn.unshift('build')
  const configs = [{ path: configPath, parsed }, ...[...internal].map(([path, config]) => ({ path, parsed: config }))]
  return {
    dependsOn,
    command: noEmit ? NOEMIT_ECHO : `${compiler} --build ${CONFIG_NAME} --emitDeclarationOnly`,
    options: { cwd: toPosix(projectRoot) },
    cache: true,
    inputs: inputsFor(compiler, pmExec),
    outputs: outputsFor(configs, workspaceRoot, projectRootAbs),
    syncGenerators: ['@nx/js:typescript-sync'],
    metadata: {
      technologies: ['typescript'],
      description: 'Runs type-checking for the project.',
      help: { command: `${pmExec} ${compiler} --build --help`, example: { args: ['--force'] } },
    },
  }
}

function isProjectRoot(workspaceRoot, projectRoot) {
  if (!projectRoot || projectRoot === '.') return false
  const abs = resolve(workspaceRoot, projectRoot)
  return existsSync(join(abs, 'project.json')) || existsSync(join(abs, 'package.json'))
}

const createNodesV2 = [
  `**/${CONFIG_NAME}`,
  async (configFiles, options, context) => {
    const { createNodesFromFiles, detectPackageManager, getPackageManagerCommand } = require('@nx/devkit')
    const ts = require(require.resolve('typescript', { paths: [context.workspaceRoot] }))
    const pmExec = getPackageManagerCommand(detectPackageManager(context.workspaceRoot)).exec
    const compiler = options?.compiler ?? 'tsc'
    const targetName = options?.targetName ?? 'typecheck'
    return createNodesFromFiles(
      configFile => {
        const projectRoot = toPosix(dirname(configFile))
        if (!isProjectRoot(context.workspaceRoot, projectRoot)) return {}
        const target = buildTypecheckTarget({
          ts,
          workspaceRoot: context.workspaceRoot,
          projectRoot,
          compiler,
          targetName,
          pmExec,
        })
        return { projects: { [projectRoot]: { targets: { [targetName]: target } } } }
      },
      configFiles,
      options,
      context,
    )
  },
]

module.exports = { createNodesV2, buildTypecheckTarget, parseConfig, resolveReferences, isAbsolute, NOEMIT_ECHO }
