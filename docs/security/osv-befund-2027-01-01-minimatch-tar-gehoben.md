---
type: Report
title: OSV-Befund 2027-01-01 — minimatch auf 11.0.26 und tar auf 8.2.1 gehoben, neue tar-Meldung offen
description: Nach Ablauf der Karenz heben Overrides minimatch 11, nonrecursive-glob-match und tar, die Ausnahmen GHSA-p9q2 und GHSA-q375 entfallen; tar 8.2.1 ist von GHSA-h4px betroffen, dessen Fix 8.2.2 bis 2027-01-03 in der Karenz ist, dazu glob GHSA-w4g8.
tags: [security, supply-chain, dependencies, ci]
status: stable
stale_after: 2027-01-03
generated: { by: claude-code/sonnet-5.6, at: 2027-01-01T22:15:00.000Z }
---

# OSV-Befund 2027-01-01 — minimatch und tar gehoben

## Auslöser

Die befristeten Ausnahmen aus dem [Befund vom 2026-12-30](osv-befund-2026-12-30-minimatch-tar.md) waren zum Ende der
Karenz aufzulösen (panary/panary-core#1733). Am 2026-12-31 kamen GHSA-69rp-mmxg-f33g und GHSA-x3pc-7mcg-p4r2 dazu.

## Änderung

| Override in `pnpm-workspace.yaml` | Aufgelöst | Warum |
| --- | --- | --- |
| `minimatch@11`: `^11.0.25` | 11.0.26 | GHSA-p9q2, GHSA-69rp, GHSA-x3pc. |
| `minimatch@11>brace-expansion`: `^5.1.6` | 5.1.6 | 11.0.25 verlangt `^5.1.6`; der globale Floor `^5.0.12` hätte die Anforderung abgeschwächt. |
| `@isaacs/nonrecursive-glob-match`: `^1.1.13` | 1.1.13 | `nx` pinnt exakt 1.1.0; GHSA-69rp erfasst das Paket (Fix 1.1.11), 11.0.25 verlangt `^1.1.13`. |
| `tar`: `^8.2.1` | 8.2.1 | GHSA-q375. Einziger Bezieher ist `@capacitor/cli` (Dev). |

Alle aufgelösten Versionen waren älter als sieben Tage, die jüngste ist `minimatch` 11.0.26 (2026-12-25 21:36 UTC). Kein
`minimumReleaseAgeExclude`.

## Messung (2027-01-01, `osv-scanner` 2.3.8, `pnpm-lock.yaml`)

| Advisory | Paket | Fix | Stand |
| --- | --- | --- | --- |
| GHSA-w4g8-mp59-hhc3 | `glob` 10.5.0, 13.0.7, 14.0.9 | 15.0.14 (nur Major 15) | Am selben Tag bis 2027-01-31 ausgenommen, siehe [glob-Ausnahme](osv-befund-2027-01-01-glob-ausnahme.md) (panary/panary-core#1737). |
| GHSA-h4px-73qx-fmc4 | `tar` 8.2.1 | 8.2.2 | Siehe unten. |

`pnpm audit --audit-level=moderate --prod` meldet nichts.

## tar: GHSA-h4px

Das Advisory (2026-12-30, LOW, Windows: Entpacken schreibt durch einen Symlink ohne Ziel) erfasst `tar` ab 8.2.0 bis vor
8.2.2. Das zuvor aufgelöste 8.1.12 war nicht betroffen, das Heben auf 8.2.1 bringt die Meldung also mit. 8.2.2 ist am
2026-12-27 00:59 UTC erschienen und ab **2027-01-03 00:59 UTC** aus der Karenz. Dann den Floor auf `tar ^8.2.2` heben,
ohne Ausnahme.
