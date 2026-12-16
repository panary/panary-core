---
type: Report
title: OSV-Befund 2026-12-16 — serde_json gehoben, zbus- und chrono-Ignores bis 2027-01-15 verlängert
description: Der Security-Scan auf main war seit dem 2026-12-16 rot, weil sieben Ignores im POS-Cargo.lock am 2026-12-15 abliefen. serde_json steht jetzt auf 1.0.157 (drei Ignores entfernt); zvariant, zvariant_derive, zbus_names und chrono sind unmaintained ohne Fix und werden bis 2027-01-15 weiter ignoriert.
tags: [security, supply-chain, dependencies, ci, pos]
status: stable
stale_after: 2027-01-15
generated: { by: claude-code/sonnet-5.5, at: 2026-12-16T09:30:00.000Z }
---

# OSV-Befund 2026-12-16 — serde_json gehoben, zbus- und chrono-Ignores bis 2027-01-15 verlängert

## Auslöser

`osv-scanner (SCA)` ist auf `main` seit dem Lauf 2026-12-16 00:25 UTC rot, ebenso an jedem PR (panary/panary-core#1623, Folge von
panary/panary-core#1597). Sieben Ignores in `apps/pos-client/src-tauri/osv-scanner.toml` trugen `ignoreUntil = 2026-12-15`:

| Advisory | Crate | Lage | Umgang |
| --- | --- | --- | --- |
| RUSTSEC-2026-0649, -0650, -0659 | serde_json 1.0.151 | Fix 1.0.156/1.0.157 seit 2026-12-06/07, Karenz seit 2026-12-14 durch | `cargo update -p serde_json --precise 1.0.157`, drei Ignores entfernt |
| RUSTSEC-2026-0370, -0371, -0372 | zvariant, zbus_names, zvariant_derive (zbus 5.18.0) | unmaintained, in zbus 6 aufgegangen | Frist bis 2027-01-15 |
| RUSTSEC-2026-0543 | chrono 0.4.44 | unmaintained, alle Versionen | Frist bis 2027-01-15 |

## serde_json

Im `Cargo.lock` ändert sich nur der serde_json-Block (Version und Checksumme, `git diff --stat`: 2 Zeilen), kein weiteres Crate
rückt mit. 1.0.157 ist am 2026-12-07 03:08 UTC erschienen und damit seit 2026-12-14 reif. Das behebt auch RUSTSEC-2026-0659
(Fix 1.0.156). Der Scanner meldet danach keinen der drei als „unused“, weil die Einträge entfernt sind.

## zbus-Teilcrates

Geprüft gegen die crates.io-Abhängigkeiten am 2026-12-16: `tauri-plugin-opener` 2.7.3 (2026-11-10, neueste 2.x) verlangt für Linux und
BSD weiter `zbus ^5.9`; 3.0.0 gibt es nur als Alpha (`3.0.0-alpha.3`). Die zbus-Linie 6 ist erschienen (6.6.0), aber der einzige Parent lässt
sie nicht zu. Ein Heben über Cargo geht also nicht; ein Patch/Override auf zbus 6 würde die API des Plugins brechen. Plattform und Exposure sind
unverändert: zbus ist nur für Linux/BSD eingebunden, `build-pos.yml` baut Windows und macOS, es sind reine Unmaintained-Meldungen.
Neue Frist 2027-01-15, Wiedervorlage: opener 2.x oder 3.0 mit zbus 6.

## chrono

`serde_with` 3.25.0 (neueste, 2026-11-19) führt chrono weiter als optionale Abhängigkeit (`chrono ^0.4.20`, optional), chrono 0.4.46 vom
2026-12-10 ist laut Advisory ebenfalls betroffen („alle Versionen“). `cargo tree -i chrono --locked --target all -e all` findet weiter keinen
Pfad vom POS-Crate; chrono wird nicht kompiliert. Neue Frist 2027-01-15.

## Messung

`osv-scanner scan source -L apps/pos-client/src-tauri/Cargo.lock --config apps/pos-client/src-tauri/osv-scanner.toml` meldet „No issues found“,
neun Funde sind gefiltert, kein Ignore wird als „unused“ gemeldet. Den Nachweis für die CI liefert der osv-Lauf des PRs; `pos-build-check` baut das
geänderte `Cargo.lock`.
