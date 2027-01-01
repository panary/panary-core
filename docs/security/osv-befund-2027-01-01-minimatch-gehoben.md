---
type: Report
title: OSV-Befund 2027-01-01 — minimatch auf 11.0.26 gehoben, tar folgt am 2027-01-03
description: Nach Ablauf der Karenz heben Overrides minimatch 11 und nonrecursive-glob-match, die Ausnahme GHSA-p9q2 entfällt; tar bleibt bis zum 2027-01-03 auf 8.1.12 ausgenommen und wird dann auf 8.2.2 gehoben.
tags: [security, supply-chain, dependencies, ci]
status: stable
stale_after: 2027-01-03
generated: { by: claude-code/sonnet-5.6, at: 2027-01-01T23:00:00.000Z }
---

# OSV-Befund 2027-01-01 — minimatch gehoben

## Auslöser

Die befristete Ausnahme für `minimatch` aus dem [Befund vom 2026-12-30](osv-befund-2026-12-30-minimatch-tar.md) war zum
Ende der Karenz aufzulösen (panary/panary-core#1733). Am 2026-12-31 kamen GHSA-69rp-mmxg-f33g und GHSA-x3pc-7mcg-p4r2
dazu.

## Änderung

| Override in `pnpm-workspace.yaml` | Aufgelöst | Warum |
| --- | --- | --- |
| `minimatch@11`: `^11.0.25` | 11.0.26 | GHSA-p9q2, GHSA-69rp, GHSA-x3pc. |
| `minimatch@11>brace-expansion`: `^5.1.6` | 5.1.6 | 11.0.25 verlangt `^5.1.6`; der globale Floor `^5.0.12` hätte die Anforderung abgeschwächt. |
| `@isaacs/nonrecursive-glob-match`: `^1.1.13` | 1.1.13 | `nx` pinnt exakt 1.1.0; GHSA-69rp erfasst das Paket (Fix 1.1.11), 11.0.25 verlangt `^1.1.13`. |

Alle aufgelösten Versionen waren älter als sieben Tage, die jüngste ist `minimatch` 11.0.26 (2026-12-25 21:36 UTC). Kein
`minimumReleaseAgeExclude`.

## tar bleibt vorerst auf 8.1.12

Der Fix für GHSA-q375 (8.2.1) ist seinerseits von GHSA-h4px-73qx-fmc4 betroffen (2026-12-30, LOW, Windows: Entpacken
schreibt durch einen Symlink ohne Ziel, Range ab 8.2.0 bis vor 8.2.2). 8.1.12 ist davon nicht erfasst, deshalb bleibt
die befristete Ausnahme GHSA-q375 bis 2027-01-03 stehen. 8.2.2 ist ab **2027-01-03 00:59 UTC** aus der Karenz, dann den
Floor auf `tar ^8.2.2` heben und den Eintrag entfernen.
