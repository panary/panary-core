---
type: Report
title: OSV-Befund 2026-12-29 — tar auf 8.1.12 gehoben, überholten glob-Ignore entfernt
description: Sechs neue Advisories zu tar 8.0.2 machten osv-scanner (SCA) auf jedem core-PR rot; der Override-Floor steht jetzt auf ^8.1.6, und der Ignore GHSA-c6wh-w8c3-cv3g ist entfallen.
tags: [security, supply-chain, dependencies, ci]
status: stable
generated: { by: claude-code/sonnet-5.6, at: 2026-12-29T22:21:44.000Z }
---

# OSV-Befund 2026-12-29 — tar auf 8.1.12 gehoben

## Auslöser

Der CI-Check `osv-scanner (SCA)` war am Abend des 2026-12-29 auf PRs rot (panary/panary-core#1727, zuerst an
panary/panary-core#1726). Betroffen war allein `tar@8.0.2`, ein Build-Werkzeug unter `@capacitor/cli` 8.6.2.

| Advisory | CVSS | Fix ab |
| --- | --- | --- |
| GHSA-qxp6-2fh7-hvwj | 7.5 | 8.1.5 |
| GHSA-q6pp-gp3x-fc7h | 7.1 | 8.1.4 |
| GHSA-5vw7-xqq4-x9hg | 6.8 | 8.1.4 |
| GHSA-2h56-6pjq-xv8m | 2.0 | 8.1.6 |
| GHSA-9pfw-68pj-348w | 2.0 | 8.1.3 |
| GHSA-hjrx-998g-jwmr | 2.0 | 8.1.1 |

## tar: Floor auf ^8.1.6

Der Override in `pnpm-workspace.yaml` steht auf `^8.1.6`, aufgelöst wird 8.1.12 (veröffentlicht am 2026-12-21, älter
als die Karenz von sieben Tagen). Die 8.2er liegen noch in der Karenz. Keine Karenz-Ausnahme, kein Ignore. Im Lockfile
ändert sich nur `tar`.

Der Floor geht wie schon [8.0.2](osv-befund-2026-12-06-tar-glob-minimatch.md) über den Bereich `^7.5.3` von
`@capacitor/cli` hinaus. Geprüft am 2026-12-29:

- `cap --version` meldet 8.6.2, die CLI löst `tar` 8.1.12 auf.
- `extractTemplate` aus `@capacitor/cli` entpackt alle fünf Templates, `diff -r` gegen bsdtar ist jeweils leer.
- `cap sync android` in `apps/pos-client` läuft gegen den frisch gebauten POS durch.

Nicht geprüft: ein APK-Build und `cap add`/`cap sync ios` mit Xcode.

## glob: Ignore GHSA-c6wh-w8c3-cv3g entfernt

Laut OSV (abgefragt am 2026-12-29, zuletzt geändert am 2026-12-21) sind nur 14.0.0 bis 14.0.5 betroffen. Das Lockfile
löst 8.1.0, 10.5.0, 13.0.7 und 14.0.6 auf, keine davon ist betroffen. Der Scan meldete den Ignore deshalb als unbenutzt. Ohne ihn meldet ein lokaler Lauf
keine Funde. Die Ignores GHSA-3g3m-2fjr-6pw4 und GHSA-qxr8-q827-836c bleiben.

Der Kopf von `osv-scanner.toml` verlangt, die Liste mit panary-cloud synchron zu halten. Der Eintrag dort ist in
diesem PR nicht angefasst.

## Workbench-Root

Der Root-Baum des Workbenchs trägt noch den Override `tar: ^8.0.2` und löst 8.0.4 auf. Er wird dort nachgezogen, nicht
in diesem Repo.
