---
type: Report
title: OSV-Befund 2026-12-02 — ws, terser und tar gehoben, minimatch (GHSA-c859) befristet ignoriert
description: Am 2026-12-01 erschienen Advisories, die den Scan auf core rot machen — ws (GHSA-37g9-w4hg-h9qr, HIGH, Prod-Pfad), terser (GHSA-6jpm-p5cq-9q44, nur Build) und tar (GHSA-25mm-r35j-6hgm, HIGH, nur Dev) sind per Override behoben, minimatch (GHSA-c859-jr93-m5j4, nur Dev) ist bis 2027-01-08 befristet ignoriert, weil der Fix nur in Major 11 liegt und nx 23 daran bricht.
tags: [security, supply-chain, dependencies]
status: stable
stale_after: 2026-12-20
generated: { by: claude-code/sonnet-5.5, at: 2026-12-02T00:00:00.000Z }
---

# OSV-Befund 2026-12-02 — ws, terser und tar gehoben, minimatch befristet ignoriert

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

## minimatch (GHSA-c859-jr93-m5j4): befristet ignoriert

Das Advisory betrifft `>= 7.4.0, < 11.0.8`, der Fix liegt nur in Major 11. Es gilt dieselbe Begründung wie für
GHSA-g3hv-75wg-m249 in `osv-scanner.toml` ([minimatch 11 blockiert](osv-befund-2026-11-09-minimatch-11-blockiert.md),
[Frist](osv-befund-2026-11-27-glob-minimatch-frist.md)): minimatch 11 entfernt `makeRe`, nx 23.3.1 ruft es auf, glob 10 und
13 prüfen `set`-Elemente per `instanceof RegExp`. Ein Override auf 11 bricht beides. Michael hat am 2026-12-02 entschieden: Ignore bis 2027-01-08, wie beim Geschwister-Advisory GHSA-g3hv-75wg-m249.
Der Eintrag steht in `osv-scanner.toml` (Pendant panary/panary-cloud#2364). Er lockert das Gate nur für diese eine ID und nur
für die Dev-Abhängigkeit: `pnpm why minimatch --prod` ist leer, das Edge-Image trägt minimatch nicht. Er wird entfernt, sobald nx
minimatch >= 11.0.8 zieht und kein Konsument mehr glob < 14 auflöst.

## tar (GHSA-25mm-r35j-6hgm): per exaktem Override auf 7.5.21 behoben

Das Advisory betrifft `>= 7.5.22, < 8.0.0` (`UnpackSync` beendet die synchrone Extraktion nach einem fehlgeschlagenen
Eintrag nicht, HIGH, nur Verfügbarkeit); der Fix liegt erst in 8.0.0. Der Override `tar: ^7.5.21` löste auf 7.5.23 auf.
tar hängt in core allein an `@capacitor/cli` (Root-devDependency): `pnpm why tar --prod` ist leer, das Edge-Image entfernt
devDependencies mit `pnpm prune --prod`, der Tauri-POS ist Rust. cloud hat keinen tar-Eintrag in seinen Lockfiles.

Entscheidung (Michael, 2026-12-02): Override exakt auf `7.5.21`, der letzten 7.x ohne Fund. Das lockert kein Gate.
Gemessen im Worktree:

- `pnpm install --no-frozen-lockfile` lief ohne `ERR_PNPM_TRUST_DOWNGRADE` (7.5.21 liegt außerhalb von
  `trustPolicyIgnoreAfter`, die Version wird nicht auf Trust-Downgrade geprüft).
- Das Lockfile hat nur noch `tar@7.5.21`, `pnpm why tar` zeigt den einen Pfad über `@capacitor/cli@8.6.2`.
- `pnpm exec cap sync android` in `apps/pos-client` läuft durch (mit einer Platzhalter-`index.html`, ohne Web-Build). Der
  Capacitor-CLI nutzt tar nur in `util/spm.js` und `util/template.js`; `sync` berührt es nicht. Ein Entpacken eines Archivs mit
  dem geladenen tar 7.5.21 funktioniert.

Der Pin fällt weg, sobald tar 8.0.0 reif ist (publiziert 2026-11-28, Karenz bis 2026-12-05) und `@capacitor/cli`
(deklariert `^7.5.3`) damit läuft; dann `^8.0.0`.
