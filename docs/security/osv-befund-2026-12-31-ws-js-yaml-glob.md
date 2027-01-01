---
type: Report
title: OSV-Befund 2026-12-31 — ws, js-yaml, glob 14 und minimatch 11 gehoben, glob GHSA-ph72 befristet ausgenommen
description: Acht Advisories vom 2026-12-30 zu ws, js-yaml, glob und minimatch; ws (Produktivpfad), js-yaml, glob 14 und minimatch 11 sind per Override-Floor behoben, GHSA-ph72 (Fix nur in glob 15, nur Werkzeuge) ist bis 2027-01-08 ausgenommen.
tags: [security, supply-chain, dependencies, ci]
status: stable
generated: { by: claude-code/sonnet-5.6, at: 2026-12-30T23:25:00.000Z }
---

# OSV-Befund 2026-12-31 — ws, js-yaml, glob und minimatch

> Seit 2027-01-01 sind die Ausnahmen zu `glob` und `minimatch` und der Floor `glob@14` entfernt:
> [glob und minimatch behoben](osv-befund-2027-01-01-glob-minimatch-behoben.md).

## Auslöser

Die Advisories sind am 2026-12-30 zwischen 21:02 und 21:26 UTC erschienen, nach dem letzten grünen Lauf auf `main`
(panary/panary-core#1734, Pendant panary/panary-cloud#2861).

| Advisory | Paket | CVSS | Aufgelöst vorher | Jetzt |
| --- | --- | --- | --- | --- |
| GHSA-w7p6-25gg-jppr | ws | 7.5 | 8.23.0 | 8.23.4 |
| GHSA-rx28-c24h-x234 | ws | 7.5 | 8.23.0 | 8.23.4 |
| GHSA-2xrw-5p2q-h55j | js-yaml | 7.5 | 4.3.2 | 4.3.3 |
| GHSA-c2rc-mfgr-7g6v | glob | 6.3 | 14.0.6 | 14.0.9 |
| GHSA-hp5p-9wvv-f553 | glob | 6.3 | 14.0.6 | 14.0.9 |
| GHSA-ph72-6qx5-m2gq | glob | 6.3 | 10.5.0, 13.0.7, 14.0.6 | ausgenommen |
| GHSA-2mvf-44v5-7m6v | minimatch | 3.7 | 11.0.10 | 11.0.12 |
| GHSA-49wm-jrhm-7jr8 | minimatch | 3.7 | 11.0.10 | 11.0.12 |

GHSA-c2rc, GHSA-hp5p und die beiden zu minimatch nennt das Issue nicht, der Scan fand sie zusätzlich. Alle gehobenen Versionen sind älter als
sieben Tage, ohne Ausnahme von der Karenz.

## Messung (2026-12-31)

| Frage | Befund |
| --- | --- |
| Wer zieht ws? | `engine.io`, `engine.io-client`, `socket.io-adapter` und `mqtt` (Produktivbaum), dazu `jsdom` (nur Tests). |
| js-yaml und glob im Produktivbaum? | Nein. `pnpm why <paket> --prod` ist für beide leer. |
| Wer zieht glob? | 10.5.0: `mocha`, `test-exclude`. 13.0.7: `jest-config`, `jest-runtime`. 14: `rimraf` unter `@capacitor/cli`. |
| Setzt jemand `includeChildMatches: false`? | Nein, weder ein installiertes Paket außer `glob` selbst noch eigener Code. |

## Umgang

Override-Floors in `pnpm-workspace.yaml`: `ws ^8.23.2`, `js-yaml ^4.3.3`, neu `glob@14 ^14.0.9` und `minimatch@11 ^11.0.12`.

minimatch ist auf 11.0.12 aufgelöst wie in panary-cloud. Die Ausnahme GHSA-p9q2 (Fix 11.0.25, in der Karenz) bleibt
unverändert, siehe [Befund vom 2026-12-30](osv-befund-2026-12-30-minimatch-tar.md).

GHSA-ph72 ist erst in glob 15.0.5 behoben. glob 10 und 13 hängen an Werkzeugen, deren API ein Override über
Major-Grenzen bricht, deshalb ein befristeter Eintrag in `osv-scanner.toml` mit derselben Frist wie die übrigen
glob-Einträge (2027-01-08).

## Socket-Verbindung mit ws 8.23.4

Lokaler Lauf mit einem Wegwerf-Test gegen die echte Edge-App auf der migrierten Test-SQLite: Zwei Clients mit
`transports: ['websocket']` melden sich an, Client A ändert eine Filiale, Client B bekommt `locations patched`.
Server und Client lösen `ws` 8.23.4 auf, beide Server-Verbindungen nutzen den Transport `websocket`.
