---
type: Report
title: OSV-Befund 2026-12-02 — ws und terser gehoben, minimatch (GHSA-c859) offen
description: Am 2026-12-01 erschienen drei Advisories, die den Scan auf core rot machen — ws 8.21.3 (GHSA-37g9-w4hg-h9qr, HIGH, Prod-Pfad über socket.io und mqtt) und terser 5.51.2 (GHSA-6jpm-p5cq-9q44, nur Build) sind per Override gehoben, minimatch (GHSA-c859-jr93-m5j4, nur Dev) bleibt offen, weil der Fix nur in Major 11 liegt und ein Ignore das Gate lockert.
tags: [security, supply-chain, dependencies]
status: stable
stale_after: 2026-12-20
generated: { by: claude-code/sonnet-5.5, at: 2026-12-02T00:00:00.000Z }
---

# OSV-Befund 2026-12-02 — ws und terser gehoben, minimatch offen

## Auslöser

Am 2026-12-01 wurden drei Advisories veröffentlicht, die in panary/panary-cloud den Security-Scan auf `main` rot machten
(panary/panary-cloud#2364). Das Lockfile von panary-core trägt dieselben Versionen (panary/panary-core#1560).

| Advisory | Paket | Schwere | Pfad | Fix |
| --- | --- | --- | --- | --- |
| GHSA-37g9-w4hg-h9qr | ws 8.21.3 | HIGH 7.5 | **Prod**: `@feathersjs/socketio` > socket.io > engine.io (api-edge), `mqtt` | 8.23.0 |
| GHSA-6jpm-p5cq-9q44 | terser 5.51.2 | MODERATE 5.3 | nur Build: optionaler Peer von vite, nichts im Repo nutzt ihn | 5.51.3 |
| GHSA-c859-jr93-m5j4 | minimatch 9.0.9, 10.2.5, 10.2.6 | MODERATE 5.4 | nur Dev (`pnpm why minimatch --prod` ist leer) | 11.0.8 |

## ws (GHSA-37g9-w4hg-h9qr): behoben

Der Override `ws` in `pnpm-workspace.yaml` stand auf `^8.20.1`, das Lockfile hielt 8.21.3. Er steht jetzt auf `^8.23.0`,
aufgelöst wird 8.23.0 (publiziert 2026-11-12, die Karenz ist erfüllt). Es kommt kein Eintrag für ws oder terser in `minimumReleaseAgeExclude`.
Das Lockfile ändert sich über die ws-Zeilen hinaus: Die neue Auflösung ändert Peer-Suffixe an einigen Paketen
(unter anderem `@nx/*`, `@angular/build`, `vite`, `vitest`). Fachlich ändert sich nur ws.

## terser (GHSA-6jpm-p5cq-9q44): behoben

Der neue Override `terser: ^5.51.3` hebt die Peer-Range von vite an. terser ist nur ein optionaler Peer, den nichts im
Repo nutzt. Mit dem Override löst pnpm ihn nicht mehr auf: terser 5.51.2 sowie seine Abhängigkeiten
`@jridgewell/source-map` und `commander@2.20.3` verschwinden aus dem Lockfile. Wer terser künftig als Minifier einsetzt,
installiert ihn selbst und bekommt mindestens 5.51.3.

## minimatch (GHSA-c859-jr93-m5j4): offen

Das Advisory betrifft `>= 7.4.0, < 11.0.8`, der Fix liegt nur in Major 11. Es gilt dieselbe Begründung wie für
GHSA-g3hv-75wg-m249 in `osv-scanner.toml` ([minimatch 11 blockiert](osv-befund-2026-11-09-minimatch-11-blockiert.md),
[Frist](osv-befund-2026-11-27-glob-minimatch-frist.md)): minimatch 11 entfernt `makeRe`, nx 23.3.1 ruft es auf, glob 10 und
13 prüfen `set`-Elemente per `instanceof RegExp`. Ein Override auf 11 bricht beides. Offen ist damit ein befristeter Ignore in
`osv-scanner.toml`. Er lockert das Gate und ist nicht in diesem PR enthalten; die Entscheidung liegt bei Michael.
Bis dahin bleibt der Scan-Check `osv-scanner (SCA)` auf `main` und in PRs rot.

## Weiterer Fund bei der Messung: tar (GHSA-25mm-r35j-6hgm), nicht Teil dieses Fixes

Der lokale Scan (`security-scan.mjs --max-severity=high`) meldet zusätzlich `tar@7.5.23` (HIGH, `UnpackSync` beendet die
synchrone Extraktion nach einem fehlgeschlagenen Eintrag nicht). Der Fix liegt in Major 8; der Override `tar: ^7.5.21`
löst darauf nicht auf. Die Version steht unverändert auch auf `origin/main`. Der Fund ist nicht Gegenstand von
panary/panary-core#1560 und hier weder geprüft (Prod- oder Dev-Pfad) noch behoben.
