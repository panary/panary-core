---
type: Guide
title: Nx 24 — was das Upgrade von 23.3.1 auf 24.1.1 geändert hat und was bewusst gleich blieb
description: Versionsstand nach panary/panary-core#1531 (nx und alle @nx/* auf 24.1.1), die angewandten Migrationen (Rollup-Libs zu abgeleiteten Targets mit rollup.config.cjs, Vite-Pfadauflösung, affected.legacy), die nicht übernommenen Nicht-nx-Bumps von nx migrate, die Folgen für den Vitest-Helfer und das Helfer-Gate sowie die gemessene Gleichheit der Targets und der Build-Ausgabe.
tags: [infra, nx, tooling, dependencies, security]
status: stable
generated: { by: claude-code/sonnet-5.5, at: 2026-12-18T02:30:00Z }
sources:
  - { id: core-1531, resource: 'https://github.com/panary/panary-core/issues/1531', title: 'core#1531' }
  - { id: core-1673, resource: 'https://github.com/panary/panary-core/issues/1673', title: 'core#1673 (Vorstufe typecheck)' }
---

# Nx 24 — Upgrade von 23.3.1 auf 24.1.1

## Anlass

`minimatch` 10.2.5 hing im Lockfile an `nx`, `@nx/devkit` und `@nx/jest` 23.3.1; ein Override auf minimatch 11 war nicht
möglich, weil nx 23 `minimatch.makeRe` aufruft und 11 es entfernt (`osv-scanner.toml`, GHSA-g3hv-75wg-m249). Nach dem Bump
löst das Lockfile minimatch 10.2.5 gar nicht mehr auf (gemessen mit `pnpm why minimatch@10.2.5`: leer). Es bleiben
9.0.9 (glob 10.5.0, mocha), 10.2.6 (glob 13.0.7, test-exclude, nodemon, typescript-estree 8.71/8.72), 3.1.5, 5.1.9 und die
11.0.10 aus dem bestehenden Override `minimatch@11: ^11.0.10` — nx 24.1.1 pinnt 11.0.8, der Override hebt es an
(GHSA-3924-r96c-gp9w). Seit 2027-01-01 gilt `minimatch@11: ^11.0.25`, aufgelöst 11.0.26 (core#1733). Ein neuer Override war deshalb nicht nötig.

Die Aufzählung der verbliebenen Versionen ist Stand 2026-12: Seit 2027-01-01 löst das Lockfile 3.1.5, 5.1.9 und 11.0.26
auf ([glob und minimatch behoben](../security/osv-befund-2027-01-01-glob-minimatch-behoben.md)).

Gewählt wurde 24.1.1 (`latest`), die Karenz (`minimumReleaseAge`) war abgelaufen, die Peers passen unverändert
(`@nx/angular` 24.1.1: Angular `< 23`; `nx` und `@nx/*`: TypeScript `^5.8 || ^6`; wir stehen auf Angular 22.2 und `~6.0`).

## Voraussetzung: typecheck-Target

nx 24 leitet den Typecheck im Build-Modus nur noch im TS-Solution-Setup ab; ohne die Vorstufe
[#1673](https://github.com/panary/panary-core/issues/1673) hätten Projekte die Specs nicht mehr geprüft. Das Target kommt
deshalb aus dem lokalen Plugin `tools/nx-typecheck/`
([ADR 0074](../adr/0074-typecheck-target-aus-lokalem-nx-plugin.md), [nx-typecheck-target.md](nx-typecheck-target.md)).
Unter nx 24.1.1 sind alle 86 Targets bei 125 Projekten in Kommando, `dependsOn`, `outputs` und `cwd` gleich dem Stand
unter nx 23; `typecheck:targets:gate` meldet „86 Projekte, keine Abweichung".

## Angewandte Migrationen

`nx migrate 24.1.1` und `nx migrate --run-migrations`, 20 Migrationen angewandt; `migrations.json` und die
KI-Prompts unter `tools/ai-migrations/` wurden nicht committet.

| Änderung | Wirkung |
|---|---|
| `@nx/rollup:rollup`-Executor → abgeleitetes Target (`@nx/rollup/plugin`, je Lib eine `rollup.config.cjs` mit `withNx`) | 38 Domain- und Shared-Libs bauen mit denselben Optionen (`format: cjs`, `external`, `generatePackageJson: false`, `compiler: tsc`) und derselben Ausgabe `dist/`; das `build`-Target ist jetzt `rollup -c rollup.config.cjs` im Projektverzeichnis. Das `targetDefaults`-Gegenstück für `@nx/rollup:rollup` entfiel. |
| `nxViteTsPaths()` → `resolve.tsconfigPaths: true` in den Vite-/Vitest-Configs | Pfad-Mappings aus `tsconfig.base.json` löst Vite selbst auf (siehe Vitest-Helfer unten). |
| `nxCopyAssetsPlugin(['*.md'])` entfernt (113 Configs) | Unter nx 24 ist die Funktion eine wirkungslose Attrappe, die nur warnt; die Libs kopieren keine Assets über Vite. |
| `affected.legacy: true` in `nx.json` | `nx affected` wählt weiter ganze Projekte; nx 24 wählte standardmäßig einzelne Tasks. Die CI-Aufrufe ändern sich nicht. |
| `dependentTasksOutputFiles` im Input-Satz der esbuild-Builds | Ein Build trifft den Cache nicht mehr, nachdem sich die Ausgabe eines Vorgänger-Tasks geändert hat. |
| `readyWhen: { signal: true }` an `serve`/`serve-static` von admin-client, pos-client, setup-client; `serve-static` hängt jetzt von `build` ab | Tasks mit `waitFor: ready` starten erst, wenn der Server lauscht; der Build läuft als eigener, gecachter Task davor. |
| `outputs` des Lint-Targets als Nx-24-Platzhalter | Nur die Schreibweise; die Lint-Aufrufe sind gleich. |

Nicht angewandt (keine Wirkung hier): ESLint-10-Vorbereitung (core bleibt auf ESLint 9, die Migration meldete keine
Änderung), Hasher-Migration (kein Executor im Workspace deklariert einen `hasher`).

### Gemessen: Build-Ausgabe der Rollup-Libs

Vier Libs (`orders-domain`, `businessdays-aggregator`, `cloud-connection-domain`, `sync-domain`) wurden unter nx 23 und
unter nx 24 mit `--skip-nx-cache` gebaut. `diff -r` der beiden `dist/`-Verzeichnisse: keine Abweichung (46, 34, 8 und 34
Dateien).

## Vitest-Helfer und Helfer-Gate

`nxViteTsPaths()` ist unter nx 24 entfernt; `resolve.tsconfigPaths: true` ersetzt es, löst die `paths` aber **je
importierender Datei** nach deren nächster tsconfig auf. `nxViteTsPaths()` las immer `tsconfig.base.json`. Eine Spec
einer Lib ohne eigenen `paths`-Override, die transitiv die Quelle einer Lib **mit** Override lädt (z. B.
`business-day.service.ts` → `@panary/shared/data-access`), bekam darum die `.d.ts` aus dem dist: `Class extends value
undefined`. Der gate-runner maß 9 rote `test`-Targets (8 Frontend-Libs, api-edge mit 87 von 174 Dateien), nachdem nur
die 21 Libs mit eigenem Override den Helfer hatten. Der Helfer `panaryVitestPlugins()` (`tools/vitest/panary-vitest.ts`,
`enforce: 'pre'`) biegt `@panary/*` vor dieser Auflösung auf die Quelle aus `tsconfig.base.json`, also genau das, was
`nxViteTsPaths()` tat. Er steht deshalb jetzt in **jeder** Vitest-Config mit `tsconfigPaths: true` (83 Configs, 62
neu). Gemessen danach: dieselben 9 Targets grün, api-edge 174 Dateien und 1892 Tests.

`scripts/vitest-helper-gate.mjs` verlangte den Helfer nur bei Libs mit Override und davor `nxViteTsPaths()`; es meldete
den Fehler nicht (21 von 21 grün). Es prüft jetzt zwei Regeln: jede Lib mit dist-Override und jede getrackte
`vitest.config.*` mit `tsconfigPaths: true` braucht `...panaryVitestPlugins()` im `plugins`-Array (vor einem
eventuell noch vorhandenen `nxViteTsPaths()`). Ohne Helfer in `orders-feature-pos-dashboard` schlägt das Gate an.

## Was `nx migrate` mit anhob und zurückgenommen wurde

`nx migrate` hob zusätzlich `eslint` 9 → 10.16, `@eslint/js` → 10.0.1, `typescript-eslint`/`@typescript-eslint/utils` → 8.75
und `angular-eslint` → 22.8 an. Ein ESLint-Major gehört nicht in einen Nx-Bump (`@nx/eslint-plugin` 24 trägt
`eslint ^9 || ^10`); die fünf direkten Abhängigkeiten stehen auf dem Stand vor dem Upgrade.

## CI-Nx-Cache

Die CI sichert Cache und Task-DB über `NX_CACHE_DIRECTORY=.nx/cache` ([ci-nx-cache.md](ci-nx-cache.md)). Unter nx 24.1.1
nachgemessen: Die DB heißt `<Maschinen-ID>-v6.db` (der Glob im Workflow kennt keinen festen Suffix), liegt mit der Variablen
in `.nx/workspace-data`, enthält `cache_outputs`, und `scripts/nx-cache-mass.mjs` misst sie (2 Einträge, 436 KB). Ohne die
Variable legt nx 24 Cache und DB für alle Checkouts eines Repos unter `~/.nx/<id>/{cache,databases}` ab, das war schon
unter 23 so.

## Folgen für die Security-Ausnahmen

> Seit 2027-01-01 sind alle Ausnahmen zu `glob` und `minimatch` entfernt:
> [glob und minimatch behoben](../security/osv-befund-2027-01-01-glob-minimatch-behoben.md).

Alle fünf osv-Ausnahmen (GHSA-g3hv, GHSA-c859, GHSA-3g3m, GHSA-qxr8, GHSA-c6wh; neun Funde mit Aliasen) greifen weiter, kein
„unused ignore". Ihre `reason`-Texte nennen den neu gemessenen Stand; die Frist 2027-01-08 gilt unverändert für die
übrigen Konsumenten (mocha, test-exclude, jest, typescript-estree 8.71/8.72). Befund:
[OSV-Befund 2026-12-18](../security/osv-befund-2026-12-18-nx-24-minimatch.md).
