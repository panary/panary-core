---
type: Report
title: OSV-Befund 2027-01-01 — glob und minimatch an der Ursache behoben, sechs Ausnahmen entfernt
description: "Alle sechs Ausnahmen zu glob und minimatch sind entfernt: ungenutzte Pakete raus, typescript-eslint und rimraf gehoben, vier gezielte Overrides für jest und test-exclude."
tags: [security, supply-chain, dependencies, ci]
status: stable
generated: { by: claude-code/sonnet-5.6, at: 2027-01-01T23:10:00.000Z }
---

# OSV-Befund 2027-01-01 — glob und minimatch behoben

## Auslöser

Michael will die `glob`- und `minimatch`-Meldungen durch Updates erledigen, nicht durch Schließen oder Ausnehmen
(panary/panary-core#1737). Sechs befristete Einträge standen in `osv-scanner.toml`.

## Änderungen

| Paket | Vorher | Maßnahme |
| --- | --- | --- |
| `nodemon` | zog `minimatch` 10.2.6 | Entfernt, kein Skript oder Werkzeug rief es auf. |
| `mocha`, `@types/mocha` | zog `glob` 10.5.0, `minimatch` 9.0.9 | Entfernt, die Tests laufen mit Vitest. |
| `typescript-eslint`, `@typescript-eslint/utils` | `typescript-estree` 8.71, `minimatch` 10.2.6 | Auf `^8.77.0`, dazu die transitiven Kopien unter `@nx/angular` und `@nx/eslint-plugin`. |
| `rimraf` (über `@capacitor/cli`) | `glob` 14.0.9 | 6.1.6 verlangt `glob` 15; der Floor `glob@14` entfällt. |
| `jest-config`, `jest-runtime` | `glob` 13.0.7 | Override `glob ^15.0.14`. |
| `test-exclude` | `glob` 10.5.0, `minimatch` 10.2.6 | Override `glob ^15.0.14`, `minimatch ^11.0.25`. |

Alle aufgelösten Versionen sind älter als sieben Tage, kein `minimumReleaseAgeExclude`.

## Messung der Overrides

Grüne Tests belegen die drei überschriebenen Bezieher nicht, weil die Tests mit Vitest laufen. Deshalb direkt geprüft:

* `jest-config` und `jest-runtime`: ihr `glob.sync`-Aufruf mit `windowsPathsNoEscape` liefert mit `glob` 15.0.14
  dieselben Treffer wie vorher mit 13.0.7.
* `test-exclude`: `glob`, `globSync` und `shouldInstrument` arbeiten, auch mit `exclude` und Negation. Vorher brach
  `test-exclude` mit `TypeError` ab (siehe unten).
* `@nx/jest` samt Plugin laden, der Generator `@nx/js:lib --unitTestRunner=jest` läuft im Trockenlauf durch.

## Ergebnis

Ohne Konfiguration meldet `osv-scanner` 2.3.8 für `pnpm-lock.yaml` nur noch `tar` GHSA-q375, die bis zum 2027-01-03
befristet ist (siehe [Befund zu minimatch und tar](osv-befund-2027-01-01-minimatch-gehoben.md)).

## Offen: brace-expansion

Der globale Override `brace-expansion: ^5.0.12` zwingt auch `minimatch` 3.1.5 und 5.1.9 auf Major 5. Deren
Klammer-Muster (`*.{ts,js}`) werfen dadurch `TypeError: expand is not a function`. Das bestand schon vor dieser
Änderung; `minimatch` 9.0.9 war genauso betroffen und ist jetzt nicht mehr aufgelöst.
