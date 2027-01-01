---
type: Report
title: OSV-Befund 2027-01-01 — glob GHSA-w4g8 ausgenommen, glob- und minimatch-Frist bis 2027-01-31
description: GHSA-w4g8-mp59-hhc3 (glob) ist bis 2027-01-31 ausgenommen, weil der Fix nur in Major 15 liegt; die fünf älteren glob- und minimatch-Ausnahmen sind noch benutzt und auf dieselbe Frist verlängert.
tags: [security, supply-chain, dependencies, ci]
status: deprecated
generated: { by: claude-code/sonnet-5.6, at: 2027-01-01T22:35:00.000Z }
---

# OSV-Befund 2027-01-01 — glob-Ausnahme und Fristen

> Überholt am selben Tag: Die Ausnahmen sind entfernt, siehe [glob und minimatch behoben](osv-befund-2027-01-01-glob-minimatch-behoben.md).

## Auslöser

GHSA-w4g8-mp59-hhc3 (2026-12-31, LOW) hält den Security-Scan rot (panary/panary-core#1737). Dazu wären fünf ältere
Ausnahmen am 2027-01-08 abgelaufen.

## Messung (2027-01-01)

| Frage | Befund |
| --- | --- |
| Wer zieht ein betroffenes `glob`? | 10.5.0: `mocha` 11.8.0, `test-exclude` 7.0.2. 13.0.7: `jest-config`, `jest-runtime` 30.5.2. 14.0.9: `rimraf` 6.1.4. |
| Im Produktivbaum? | Nein, `pnpm why glob --prod` ist leer. |
| Nutzt jemand `childrenIgnored()`? | Nein, weder diese Konsumenten noch eigener Code (`grep`). |
| Fix | 15.0.14, nur in Major 15; ein Override über die Major-Grenzen bricht die API der Konsumenten. |

## Umgang

Michael hat am 2027-01-01 die Ausnahme für GHSA-w4g8 bis 2027-01-31 freigegeben, samt Verlängerung der alten Ausnahmen.
Der Scanner meldet keinen Eintrag als unbenutzt, deshalb sind GHSA-3g3m, GHSA-qxr8, GHSA-ph72 (`glob`), GHSA-g3hv und
GHSA-c859 (`minimatch`) auf 2027-01-31 verlängert. Andere Einträge sind unverändert.

Zum Heben von `minimatch` und zum Stand von `tar` siehe [Befund vom selben Tag](osv-befund-2027-01-01-minimatch-gehoben.md).
