---
type: Report
title: OSV-Befund 2026-12-02 — ws und terser gehoben, minimatch (GHSA-c859) befristet ignoriert, tar später auf 8 gehoben
description: Am 2026-12-01 erschienen Advisories, die den Scan auf core rot machen — ws (GHSA-37g9-w4hg-h9qr, HIGH, Prod-Pfad) und terser (GHSA-6jpm-p5cq-9q44, nur Build) sind per Override behoben, minimatch (GHSA-c859-jr93-m5j4, nur Dev) ist bis 2027-01-08 befristet ignoriert, tar (GHSA-25mm-r35j-6hgm und weitere, nur Dev) blieb bis zur Karenz offen und ist am 2026-12-06 per Override auf ^8.0.2 gehoben (panary/panary-core#1597).
tags: [security, supply-chain, dependencies]
status: stable
stale_after: 2026-12-20
generated: { by: claude-code/sonnet-5.5, at: 2026-12-02T00:00:00.000Z }
---

# OSV-Befund 2026-12-02 — ws und terser gehoben, minimatch befristet ignoriert, tar später auf 8 gehoben

> Seit 2027-01-01 sind die Ausnahmen zu `glob` und `minimatch` und der Floor `glob@14` entfernt:
> [glob und minimatch behoben](osv-befund-2027-01-01-glob-minimatch-behoben.md).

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

## tar (GHSA-25mm-r35j-6hgm): offen bis 2026-12-05

Das Advisory betrifft `>= 7.5.22, < 8.0.0` (`UnpackSync` beendet die synchrone Extraktion nach einem fehlgeschlagenen
Eintrag nicht, HIGH, nur Verfügbarkeit); der Fix liegt erst in 8.0.0. Der Override `tar: ^7.5.21` löst auf 7.5.23 auf.
tar hängt in core allein an `@capacitor/cli` (Root-devDependency): `pnpm why tar --prod` ist leer, das Edge-Image entfernt
devDependencies mit `pnpm prune --prod`, der Tauri-POS ist Rust. cloud hat keinen tar-Eintrag in seinen Lockfiles.

**Ein Rückschritt auf 7.5.21 hilft nicht.** Die Annahme, 7.5.21 sei die letzte 7.x ohne Fund, war falsch: Der Scan
(`node scripts/security-scan.mjs --max-severity=high`, Messung 2026-12-02) meldet auf `tar@7.5.21` selbst 13 HIGH und
1 MEDIUM, alle mit Fix 8.0.0 (unter anderem GHSA-3wwj-8j6r-q339, GHSA-wpwg-r92p-fjjh, GHSA-p96f-8xj2-g85p). Auf `tar@7.5.23`
meldet er 17 HIGH und 1 MEDIUM aus OSV, dazu den Dependabot-Alert zu GHSA-25mm-r35j-6hgm. Ein exakter Pin hätte die Zahl
also gesenkt, den Scan aber nicht grün gemacht. Installation (`ERR_PNPM_TRUST_DOWNGRADE` blieb aus) und
`pnpm exec cap sync android` liefen mit 7.5.21 durch. Der Override bleibt deshalb unverändert auf `^7.5.21`.

Entscheidung (Michael, 2026-12-02): **kein Ignore für tar.** Der Scan bleibt in core wegen tar rot, bis tar 8.0.0 reif ist
(publiziert 2026-11-28, `minimumReleaseAge` 7 Tage, reif ab 2026-12-05). Dann folgt ein zweiter PR mit dem Override
`tar: ^8.0.0`, einer Prüfung von `pnpm exec cap sync android` (`@capacitor/cli` deklariert `^7.5.3`, ob es mit tar 8 läuft,
ist ungeprüft) und der Entfernung dieses Hinweises; er schließt panary/panary-core#1560.

**Nachtrag 2026-12-06:** Erledigt, der Satz „Der Scan bleibt in core wegen tar rot“ oben ist damit überholt. tar ist per Override `^8.0.2` gehoben (8.0.0 ließe GHSA-7c32-79xj-j3jp offen). Die
Capacitor-Templates entpacken mit tar 8 dateigleich zu bsdtar, `cap sync android` läuft durch
([Befund vom 2026-12-06](osv-befund-2026-12-06-tar-glob-minimatch.md), panary/panary-core#1597).
