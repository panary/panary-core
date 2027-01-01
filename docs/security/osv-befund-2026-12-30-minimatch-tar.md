---
type: Report
title: OSV-Befund 2026-12-30 — minimatch und tar im pnpm-Lockfile (GHSA-p9q2-3w37-w9wr, GHSA-q375-c72j-q2hj), befristet ausgenommen
description: Zwei Advisories vom 2026-12-30 machten den Scan rot; die Fixes waren in der Karenz und beide Pakete nur Werkzeuge, deshalb befristet ausgenommen. minimatch ist seit 2027-01-01 gehoben, tar folgt am 2027-01-03.
tags: [security, supply-chain, dependencies, ci]
status: stable
stale_after: 2027-01-03
generated: { by: claude-code/sonnet-5.6, at: 2026-12-30T18:45:00.000Z }
---

# OSV-Befund 2026-12-30 — minimatch und tar

> `minimatch` ist seit 2027-01-01 gehoben, `tar` folgt am 2027-01-03, siehe
> [Befund vom 2027-01-01](osv-befund-2027-01-01-minimatch-gehoben.md).

## Auslöser

`osv-scanner (SCA)` ist auf `main` und auf jedem PR rot, ohne dass sich `pnpm-lock.yaml` geändert hätte: Die Advisories sind
am 2026-12-30 gegen 00:40 UTC erschienen.

| Advisory | Paket | CVSS | Fix | Karenz endet |
| --- | --- | --- | --- | --- |
| GHSA-p9q2-3w37-w9wr | minimatch 11.0.10 | 5.9 | 11.0.25 | 2027-01-01 21:29 UTC |
| GHSA-q375-c72j-q2hj | tar 8.1.12 | 2.5 | 8.2.1 | 2027-01-01 00:32 UTC |

## Messung (2026-12-30)

| Frage | Befund |
| --- | --- |
| Wer zieht minimatch 11? | `nx`, `@nx/devkit`, `@nx/jest`, `typescript-estree` 8.73.0 und `glob` 14.0.6. |
| Wer zieht tar 8? | Allein `@capacitor/cli` 8.6.2. |
| Im Produktivbaum? | Nein. `pnpm why minimatch --prod` führt kein minimatch 11, `pnpm why tar --prod` ist leer. |

## Umgang

Michael hat am 2026-12-30 die befristete Ausnahme gewählt statt bis zum Ablauf der Karenz mit rotem Scan zu warten. Die
Karenz bleibt bestehen. Zwei Einträge in `osv-scanner.toml`, Frist 2027-01-03.

**Wiedervorlage ab 2027-01-02** (panary/panary-core#1733): die Override-Floors in `pnpm-workspace.yaml` auf `tar ^8.2.1` und
`minimatch@11 ^11.0.25` heben und beide Einträge entfernen, nicht erst zum Ablauf.

## Nachtrag 2026-12-31

Zwei weitere minimatch-Advisories (GHSA-2mvf-44v5-7m6v, GHSA-49wm-jrhm-7jr8) haben den Floor schon auf `minimatch@11
^11.0.12` gehoben, aufgelöst sind jetzt 11.0.12 und unter `rimraf` glob 14.0.9. Die Ausnahme GHSA-p9q2 und die
Wiedervorlage oben bleiben unverändert. Siehe [Befund vom 2026-12-31](osv-befund-2026-12-31-ws-js-yaml-glob.md).
