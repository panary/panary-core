---
type: Report
title: OSV-Befund 2026-12-27 — zbus RUSTSEC-2026-0724 im POS-Cargo.lock, befristet bis 2027-01-15 ausgenommen
description: RUSTSEC-2026-0724 (zbus 5.18.0, Fix nur in 6.9.0) hielt osv-scanner (SCA) an jedem core-PR rot. tauri-plugin-opener erlaubt zbus 6 nicht, und kein ausgeliefertes Ziel (Windows, macOS) enthält zbus; die eine Advisory-ID wird deshalb wie die drei verwandten zbus-Einträge bis 2027-01-15 ausgenommen.
tags: [security, supply-chain, dependencies, ci, pos]
status: stable
stale_after: 2027-01-15
generated: { by: claude-code/sonnet-5.5, at: 2026-12-27T15:30:00.000Z }
---

# OSV-Befund 2026-12-27 — zbus RUSTSEC-2026-0724

## Auslöser

`osv-scanner (SCA)` ist seit dem 2026-12-27 an jedem core-PR rot, zuerst gesehen an panary/panary-core#1708 (der Diff fasste keine
Abhängigkeit an). Grund ist RUSTSEC-2026-0724 (GHSA-pw6x-mf6v-82h4, veröffentlicht 2026-12-26, CVSS 5.5 Medium): Eine D-Bus-Nachricht mit
unbekanntem Header-Feld trennt das Programm vom Bus. Betroffen ist `zbus` 5.18.0 in `apps/pos-client/src-tauri/Cargo.lock`, behoben
nur in `zbus` 6.9.0 (2026-12-26). Der Scan auf `main` von 11:11 UTC war noch grün.

## Messung (2026-12-27)

| Frage | Befund |
| --- | --- |
| Gibt es einen Fix in 5.x? | Nein. Das Advisory nennt nur `fixed: 6.9.0`; 5.19.0 ist die neueste 5.x. |
| Erlaubt `tauri-plugin-opener` zbus 6? | Nein. 2.7.3 (2026-11-10, neueste 2.x) verlangt `zbus ^5.9` (nur `cfg(linux, dragonfly, freebsd, netbsd, openbsd)`); 3.0.0 gibt es nur als Alpha (`3.0.0-alpha.3`). Einziger Parent im Lockfile. |
| Enthält ein ausgeliefertes Ziel zbus? | Nein. `cargo tree -i zbus --locked --target <Ziel> -e normal,build` findet nichts für `x86_64-pc-windows-msvc`, `aarch64-apple-darwin`, `x86_64-apple-darwin` und `aarch64-linux-android`; einen Treffer gibt es nur für `x86_64-unknown-linux-gnu`. |
| Wird für Linux ausgeliefert? | Nein. `build-pos.yml` und `release-pos.yml` bauen `x86_64-pc-windows-msvc` und `aarch64-apple-darwin`. `pos-build-check.yml` (ubuntu) kompiliert ein Debug-Binary ohne Bundle und lädt nichts hoch, `release-sbom` (ubuntu) liest nur die Lockfiles. |

## Umgang

Befristete Ausnahme für genau diese eine ID in `apps/pos-client/src-tauri/osv-scanner.toml`, Frist 2027-01-15 wie bei RUSTSEC-2026-0370,
-0371 und -0372 (gleicher Parent, gleiche Plattform). Ein Override auf zbus 6 bricht die API des Plugins; zbus 6.9.0 liegt zudem noch unter
der 7-Tage-Karenz.

**Wiedervorlage und Rückfall:** Die Ausnahme fällt, sobald `tauri-plugin-opener` 2.x oder 3.0 `zbus >= 6.9.0` erlaubt (dann heben und die
Einträge der zbus-Linie gemeinsam entfernen) oder bevor ein Linux-Build ins Release kommt, weil `zbus` dann im Artefakt stünde. Die Frist
läuft von selbst ab, damit der Eintrag erneut geprüft wird.

## Rot-Nachweis

`osv-scanner scan source -L apps/pos-client/src-tauri/Cargo.lock --config <osv-scanner.toml>`: Ohne den neuen Eintrag meldet der Scanner einen Fund
(`RUSTSEC-2026-0724`, zbus 5.18.0, Fix 6.9.0, Exit 1); mit dem Eintrag „No issues found“, zehn Funde gefiltert, kein Ignore als „unused“.
Den Nachweis für die CI liefert der osv-Lauf des PRs.

## Nachtrag 2026-12-30

„Keiner in 5.x“ gilt nicht mehr: Das Advisory nennt inzwischen `zbus` 5.19.1 als Fix (veröffentlicht 2026-12-28). Der Eintrag
bleibt, bis `zbus` ab 2027-01-05 gehoben wird, siehe [Befund vom 2026-12-30](osv-befund-2026-12-30-zbus-zvariant.md).
