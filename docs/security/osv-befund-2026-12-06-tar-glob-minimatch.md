---
type: Report
title: OSV-Befund 2026-12-06 — tar auf 8 und minimatch auf 11.0.10 gehoben, glob (GHSA-c6wh) befristet ignoriert
description: osv-scanner (SCA) war an jedem core-PR rot, wegen tar 7.5.23 (21 Advisories), glob 8.1.0, 10.5.0 und 13.0.7 (GHSA-c6wh-w8c3-cv3g) und minimatch 11.0.9 (GHSA-3924-r96c-gp9w). tar ist per Override auf ^8.0.2 gehoben, ohne Ignore, und das gegen die Capacitor-Templates geprüft. glob ist wie die Geschwister-Advisories bis 2027-01-08 ignoriert. minimatch ist nach der Karenz per Override auf ^11.0.10 gehoben. Im POS-Cargo.lock sind url und cookie gehoben, serde_json (RUSTSEC-2026-0649/-0650) ist bis zur Reife des Fixes am 2026-12-14 befristet ignoriert.
tags: [security, supply-chain, dependencies]
status: stable
stale_after: 2027-01-08
generated: { by: claude-code/opus-5.5, at: 2026-12-07T20:00:00.000Z }
---

# OSV-Befund 2026-12-06 — tar auf 8 und minimatch auf 11.0.10 gehoben, glob befristet ignoriert

## Auslöser

Der CI-Check `osv-scanner (SCA)` war an jedem PR rot. Die PRs ab panary/panary-core#1586 wurden deshalb per Admin-Merge
gemergt (panary/panary-core#1597). Den Bestand misst ein lokaler Lauf von `osv-scanner scan source -L pnpm-lock.yaml`
(2.3.8) auf `origin/main` @ `9d6b3a6f`. Die Advisory-IDs decken sich mit dem CI-Job des PRs panary/panary-core#1593: Was die
CI zusätzlich nennt, sind die schon ignorierten Einträge.

| Advisory | Paket | Schwere | Pfad | Fix |
| --- | --- | --- | --- | --- |
| 21 GHSA, darunter GHSA-25mm-r35j-6hgm, GHSA-7c32-79xj-j3jp, GHSA-ph3c-p786-j4rp | tar 7.5.23 | 20× HIGH, 1× MODERATE | nur Dev: `@capacitor/cli` 8.6.2 | 8.0.0, GHSA-7c32 erst 8.0.2 |
| GHSA-c6wh-w8c3-cv3g | glob 8.1.0, 10.5.0, 13.0.7 | MEDIUM (CVSS 6.3) | nur Dev (siehe unten) | 14.0.6 |
| GHSA-3924-r96c-gp9w | minimatch 11.0.9 | LOW (CVSS 3.7) | nur Dev: `glob@14.0.6` < `rimraf` 6.1.4 < `@capacitor/cli` | 11.0.10 |

`pnpm why tar --prod`, `pnpm why glob --prod` und `pnpm why minimatch --prod` sind leer. Keines der Pakete steckt im
Edge-Image, das `pnpm prune --prod` ausführt.

## tar: auf 8 gehoben, ohne Ignore

Der Override `tar` in `pnpm-workspace.yaml` stand auf `^7.5.21` und lag damit innerhalb des Bereichs `^7.5.3` von
`@capacitor/cli`. Er steht jetzt auf `^8.0.2`. Aufgelöst wird 8.0.2, veröffentlicht am 2026-11-28 06:01 UTC und damit seit
dem 2026-12-05 reif. Es gibt keinen Eintrag in `minimumReleaseAgeExclude`. 8.0.2 ist die erste Version außerhalb aller 21
Ranges; 8.0.0 ließe GHSA-7c32-79xj-j3jp offen. tar 8 bringt keine eigenen Abhängigkeiten mehr mit: `@isaacs/fs-minipass`,
`chownr`, `minizlib` und `yallist@5` fallen aus dem Lockfile.

**Warum nicht 7.5.24.** Nur GHSA-ph3c-p786-j4rp ist in 7.5.24 behoben, die übrigen 20 erst in 8.0.0 oder 8.0.2. Die
tar-7-Linie bekam binnen einer Woche mehrere Schübe neuer Advisories (2026-12-01, 12-02, 12-05), alle mit Fix nur in 8.
Mit 20 Ignores wäre jeder weitere Schub wieder ein roter Scan. Michael hatte am 2026-12-02 entschieden, tar nicht zu
ignorieren, sondern nach der Karenz auf 8 zu heben ([Befund vom 2026-12-02](osv-befund-2026-12-02-ws-terser-minimatch.md)).

**Der Override geht über den Bereich von `@capacitor/cli` hinaus.** Auch Capacitor 9.1.0 deklariert noch `tar ^7.5.3`.
Capacitor ruft tar an genau zwei Stellen auf, beide als `extract({ file, cwd })` auf eigene, mitgelieferte Templates:
`dist/util/template.js` (`cap add`) und `dist/util/spm.js` (iOS Swift Package Manager). tar 8 exportiert `extract` mit
derselben Signatur und verlangt Node 22 oder neuer; `.nvmrc` und CI stehen auf Node 26. Geprüft wurde im Worktree:

- `extractTemplate` aus `@capacitor/cli`, mit tar 8.0.2 aufgelöst, entpackt alle fünf Templates aus
  `@capacitor/cli/assets` (Android, iOS Pods, iOS SPM, Cordova-Plugins für Android und iOS). `diff -r` gegen dieselben
  Archive, entpackt mit bsdtar, ist in allen fünf Fällen leer (52, 4, 3, 16 und 20 Dateien).
- `pnpm exec cap sync android` in `apps/pos-client` läuft durch (2026-12-07, gegen den frisch gebauten
  `dist/apps/pos-client/browser` aus `nx build pos-client`, die CLI löst tar 8.0.2 auf): Web-Assets kopiert, beide Plugins
  (`@capacitor/filesystem`, `@capacitor/share`) aktualisiert, Exit 0. `sync` ruft tar selbst nicht auf, lädt aber die CLI
  mit tar 8.

Nicht geprüft ist ein vollständiger APK-Build (`pnpm android:build`) und `cap add`/`cap sync ios` auf einem Mac mit Xcode.

## glob (GHSA-c6wh-w8c3-cv3g): befristet ignoriert

Das Advisory betrifft jede glob-Version vor 14.0.6 (ein absolutes `ignore`-Muster wird umgangen, wenn `root` oder `cwd`
geschweifte Klammern enthalten). Es ist eine neue ID: Die vorhandenen Ignores GHSA-3g3m-2fjr-6pw4 und GHSA-qxr8-q827-836c
decken glob 10.5.0 und 13.0.7 nicht ab. Betroffen sind:

| Version | Konsument |
| --- | --- |
| 8.1.0 | `@rollup/plugin-commonjs` 25.0.8 unter `@nx/rollup` 23.3.1 |
| 10.5.0 | mocha 11.8.0, test-exclude 7.0.2 |
| 13.0.7 | `@jest/reporters`, `jest-config`, `jest-runtime` 30.5.2 unter `@nx/jest` |

Für 10.5.0 und 13.0.7 gilt dieselbe Lage wie für die Geschwister-Advisories ([Frist](osv-befund-2026-11-27-glob-minimatch-frist.md)):
Der Fix liegt nur in Major 14, ein Override über die Major-Grenze bricht die API der Konsumenten.

**Warum `@rollup/plugin-commonjs` 29 kein Ausweg ist.** commonjs 29 kommt ohne glob aus (fdir und picomatch). `@nx/rollup`
pinnt aber `^25.0.7`, auch in 24.1.1. Ein Override auf 29 ginge also über eine Major-Grenze und änderte den Build aller
publizierten Domain-Libs, die mit `@nx/rollup:rollup` bauen. Der Ignore entfiele trotzdem nicht, weil 10.5.0 und 13.0.7
bleiben. commonjs 25 ruft glob nur für `dynamicRequireTargets` auf, ohne `ignore`-Option, und kein Projekt setzt diese
Option.

Der Eintrag steht in `osv-scanner.toml` bis 2027-01-08, wie die Geschwister-Advisories. Er wird entfernt, sobald kein
Konsument mehr glob < 14.0.6 auflöst.

Nachtrag: Der Eintrag ist am 2026-12-29 entfallen, weil das Advisory auf die 14er-Linie eingeengt wurde
([Befund](osv-befund-2026-12-29-tar.md)).

## minimatch (GHSA-3924-r96c-gp9w): behoben

minimatch 11.0.9 hing an `glob@14.0.6`, das `rimraf` 6.1.4 für `@capacitor/cli` zieht. Der Fix 11.0.10 ist ein Patch
innerhalb von Major 11, veröffentlicht am 2026-11-30 19:39 UTC. Die Karenz wurde dafür nicht gesenkt: Der Override
`minimatch@11: ^11.0.10` kam am 2026-12-07 nach 19:39 UTC dazu, aufgelöst wird 11.0.10. Das Lockfile ändert sich nur in
den minimatch-Zeilen; die Majors 3, 9 und 10 bleiben, wie sie sind (ihre Advisories sind über GHSA-g3hv-75wg-m249 und
GHSA-c859-jr93-m5j4 befristet ignoriert).

## POS-Cargo.lock: url und cookie gehoben, serde_json befristet ignoriert

Die CI scannt mit `--recursive ./` auch `apps/pos-client/src-tauri/Cargo.lock` (eigene `osv-scanner.toml` daneben). Am
2026-12-07 war der Teil aus zwei Gründen rot:

| Advisory | Crate | Lage | Umgang |
| --- | --- | --- | --- |
| RUSTSEC-2026-0592, RUSTSEC-2026-0594 | url 2.5.8, cookie 0.18.1 | Ignores aus panary/panary-core#1519 liefen am 2026-12-07 ab, Fixes seit 2026-11-27 bzw. 11-30 reif | gehoben auf 2.5.9 und 0.18.3, Ignores entfernt (panary/panary-core#1522, [Nachtrag](osv-befund-2026-11-24-url-cookie.md)) |
| RUSTSEC-2026-0649, RUSTSEC-2026-0650 | serde_json 1.0.151 | veröffentlicht 2026-12-06, Fix 1.0.157 vom 2026-12-07 03:08 UTC, reif 2026-12-14 | Ignore bis 2026-12-15, Bump in panary/panary-core#1623 |

**serde_json ist erreichbar, das steht so im Ignore.** tauri-plugin-updater 2.14.1 liest die Antwort des Update-Servers
per `res.json()` als `serde_json::Value`, und das Feature `raw_value` ist aktiv (tauri 2.12.1, serialize-to-javascript),
weil Tauri IPC-Daten als `RawValue` durchreicht. Für RUSTSEC-2026-0650 braucht ein Angreifer Kontrolle über den
Update-Endpunkt oder die TLS-Verbindung dorthin; die Folge ist ein Absturz (Verfügbarkeit), Update-Pakete bleiben
signaturgeprüft. Die Quelle der IPC-Daten für RUSTSEC-2026-0649 ist das eigene POS-Frontend, das POS-Crate selbst nutzt
`RawValue` nicht. Michael hat am 2026-12-07 das befristete Ignore statt eines roten Scans bis zum 2026-12-14 gewählt.

## Stand nach diesem Schritt

`osv-scanner scan source -L pnpm-lock.yaml --config osv-scanner.toml` (2.3.8, 2026-12-07) meldet „No issues found“,
11 Funde sind über die bestehenden Ignores gefiltert, keiner davon wird als „unused“ gemeldet. Für
`apps/pos-client/src-tauri/Cargo.lock` mit der dortigen `osv-scanner.toml` gilt dasselbe (11 gefiltert, keine unused). Der rekursive Aufruf der CI
(`--recursive ./`) fand lokal mit osv-scanner 2.3.8 keine Quellen; gescannt sind deshalb die Lockfiles einzeln. Den
Nachweis für die CI liefert der osv-Lauf des PRs.

## Folgearbeiten

- panary/panary-core#1623: erledigt am 2026-12-16, serde_json steht auf 1.0.157, die zbus- und chrono-Ignores laufen bis 2027-01-15
  ([OSV-Befund 2026-12-16](osv-befund-2026-12-16-rust-pos-lockfile.md)).
- Workbench-Root: Der Override `tar` steht dort ebenfalls und wird nachgezogen wie die Floors aus panary/panary-core#1552.
- panary-cloud: `osv-scanner.toml` soll synchron bleiben; ob cloud dieselben Funde trägt, ist hier nicht gemessen.
