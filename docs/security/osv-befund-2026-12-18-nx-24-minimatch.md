---
type: Report
title: OSV-Befund 2026-12-18 — nx 24 löst minimatch 10.2.5 auf, die Ausnahmen bleiben für die übrigen Konsumenten
description: Nach dem Bump auf nx 24.1.1 (panary/panary-core#1531) hat minimatch 10.2.5 keinen Elternteil mehr. Die fünf osv-Ausnahmen für minimatch und glob (neun Funde mit Aliasen) gelten weiter bis 2027-01-08, weil mocha, test-exclude, jest und typescript-estree 8.71/8.72 noch minimatch 9.0.9 und 10.2.6 bzw. glob 10.5.0, 13.0.7 und 8.1.0 auflösen. Kein neuer Override nötig.
tags: [security, supply-chain, dependencies]
status: stable
generated: { by: claude-code/sonnet-5.5, at: 2026-12-18T02:30:00Z }
---

# OSV-Befund 2026-12-18 — nx 24 und minimatch

> Seit 2027-01-01 sind die Ausnahmen zu `glob` und `minimatch` und der Floor `glob@14` entfernt:
> [glob und minimatch behoben](osv-befund-2027-01-01-glob-minimatch-behoben.md).

## Anlass

[#1531](https://github.com/panary/panary-core/issues/1531) hebt nx und alle `@nx/*` auf 24.1.1
([nx-24-upgrade.md](../infrastructure/nx-24-upgrade.md)). Ziel war, dass minimatch 10.2.5 keinen nx-Elternteil mehr hat,
damit die Ausnahmen bis 2027-01-08 nicht verlängert werden müssen.

## Messung (Lockfile nach dem Bump)

| Paket | Elternteile |
|---|---|
| minimatch 10.2.5 | keine mehr (vorher nx, `@nx/devkit`, `@nx/jest` 23.3.1) |
| minimatch 10.2.6 | `@typescript-eslint/typescript-estree` 8.71.1/8.72.1, glob 13.0.7, nodemon, test-exclude |
| minimatch 9.0.9 | glob 10.5.0 (mocha 11.8.0, test-exclude 7.0.2) |
| minimatch 11.0.10 | nx und `@nx/*` 24.1.1 (pinnen 11.0.8; der bestehende Override `minimatch@11: ^11.0.10` hebt an, GHSA-3924-r96c-gp9w) |
| minimatch 5.1.9, 3.1.5 | glob 8.1.0 (`@rollup/plugin-commonjs` 25.0.8 unter `@nx/rollup`), eslint 9 |
| glob 13.0.7 | jest-config, jest-runtime 30.5.2 unter `@nx/jest` |
| glob 10.5.0 / 8.1.0 | mocha, test-exclude / `@rollup/plugin-commonjs` |

`osv-scanner scan source -L pnpm-lock.yaml --config osv-scanner.toml`: Exit 0, 9 Funde gefiltert, keine Meldung
„unused ignore". Die `reason`-Texte von GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4 und GHSA-c6wh-w8c3-cv3g sind auf diesen
Stand gebracht (nx-Teil erledigt, `@nx/rollup` 24.1.1).

## Entscheidung

Keine neue Ausnahme und kein neuer Override. Die Ausnahmen bleiben, bis mocha, test-exclude, `@nx/jest` (jest 30) und
die typescript-estree-Linie 8.71/8.72 auf minimatch ≥ 11 bzw. glob ≥ 14 ziehen. Ein Wiedervorlage-Termin ist 2027-01-08.
