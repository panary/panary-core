---
type: Report
title: OSV-Befund 2026-12-30 — zbus und zvariant im POS-Cargo.lock (RUSTSEC-2026-0740, -0741), befristet ausgenommen
description: Zwei Advisories vom 2026-12-29 (RUSTSEC-2026-0740, -0741) machten den Scan rot; der Fix ist bis 2027-01-05 in der Karenz und kein ausgeliefertes Ziel enthält die Crates, deshalb bis 2027-01-15 ausgenommen gehoben wird ab 2027-01-07 auf zbus 5.19.3.
tags: [security, supply-chain, dependencies, ci, pos]
status: stable
stale_after: 2027-01-15
generated: { by: claude-code/sonnet-5.6, at: 2026-12-30T07:20:29.000Z }
---

# OSV-Befund 2026-12-30 — zbus und zvariant

## Auslöser

`osv-scanner (SCA)` ist auf `main` seit dem Lauf zu `151d41d03` (2026-12-29, 23:06 UTC) rot; eine Viertelstunde davor war er
grün. `apps/pos-client/src-tauri/Cargo.lock` hatte sich nicht geändert, die Advisories sind neu (veröffentlicht 2026-12-29).

| Advisory | Paket | CVSS | Fix in 5.x | Fix veröffentlicht |
| --- | --- | --- | --- | --- |
| RUSTSEC-2026-0740 | zbus 5.18.0 | 5.5 | 5.19.2 | 2026-12-29 11:10 UTC |
| RUSTSEC-2026-0741 | zvariant 5.13.1 | 5.5 | 5.15.2 | 2026-12-29 11:09 UTC |

Laut Advisory kann eine einzelne D-Bus-Nachricht viel Speicher belegen (bis 3 GiB bei 1 MiB Methodenaufruf), die
Verbindung zum Bus beenden oder eine Panik auslösen.

## Messung (2026-12-30)

| Frage | Befund |
| --- | --- |
| Wer zieht die Crates? | `zvariant` hängt nur an `zbus`, `zbus_macros` und `zbus_names`, `zbus` nur an `tauri-plugin-opener` 2.7.3. |
| Lässt der Parent den Fix zu? | Ja. `tauri-plugin-opener` verlangt `zbus ^5.9`, `zbus` 5.19.2 verlangt `zvariant ^5.15.2`. Es braucht keine Manifest-Änderung. |
| Enthält ein ausgeliefertes Ziel die Crates? | Nein. `cargo tree -i <crate> --locked --target <Ziel> -e normal,build` findet für `zbus` und `zvariant` nichts bei `x86_64-pc-windows-msvc`, `aarch64-apple-darwin`, `x86_64-apple-darwin` und `aarch64-linux-android`; Treffer nur bei `x86_64-unknown-linux-gnu`. |
| Wird für Linux ausgeliefert? | Nein. `build-pos.yml` und `release-pos.yml` bauen Windows und macOS. Der ubuntu-Job in `release-pos.yml` erzeugt nur die Stückliste aus den Lockfiles, `pos-build-check.yml` kompiliert unter Linux ein Debug-Binary ohne Bundle. |

## Umgang

Michael hat am 2026-12-30 die befristete Ausnahme gewählt; die Karenz bleibt bestehen.

Ein befristeter Eintrag `RUSTSEC-2026-0740` in `apps/pos-client/src-tauri/osv-scanner.toml`, Frist 2027-01-15. Er filtert
`-0741` mit, weil beide IDs Aliase sind; ein zweiter Eintrag wird als „unused ignore“ gemeldet.

**Wiedervorlage ab 2027-01-07 23:03 UTC:** `zbus` direkt auf 5.19.3 und `zvariant` auf mindestens 5.15.2 heben, dann die
`zbus`-Ausnahmen entfernen (siehe Nachtrag unten; der frühere Termin 5. Januar entfällt).

**Zum Eintrag RUSTSEC-2026-0724** ([Befund vom 2026-12-27](osv-befund-2026-12-27-zbus-rustsec-2026-0724.md), panary/panary-core#1709): Seine Begründung „keiner in 5.x“ ist überholt. Das Advisory
nennt inzwischen 5.19.1 als Fix (veröffentlicht 2026-12-28). Mit dem Heben auf 5.19.2 ist auch er erledigt und wird dann
entfernt. Bis dahin bleibt er unverändert.

## Rot-Nachweis

`osv-scanner scan source -L apps/pos-client/src-tauri/Cargo.lock --config <osv-scanner.toml>` (2.3.8): ohne den neuen Eintrag
zwei Funde (`-0740`, `-0741`, Exit 1); mit ihm „No issues found“, zwölf gefiltert, kein „unused ignore“. Mit zusätzlichem
Eintrag für `-0741` meldet der Scanner diesen als ungenutzt. Den Nachweis für die CI liefert der osv-Lauf des PRs.

## Nachtrag 2027-01-01: RUSTSEC-2026-0752

Am 2026-12-31 kam eine weitere `zbus`-Meldung dazu (Deadlock, CVSS 5.5, Fix 5.19.3 vom 2026-12-31 23:03 UTC). Michael
hat am 2027-01-01 die befristete Ausnahme bis 2027-01-15 freigegeben. `zbus` steckt weiter nur im Linux-Ziel, das
nicht ausgeliefert wird.

Gehoben wird damit einmal statt zweimal: ab 2027-01-07 23:03 UTC direkt auf `zbus` 5.19.3 (`zvariant` mindestens
5.15.2), der Schritt am 5. Januar entfällt. Danach fallen die Ausnahmen zu RUSTSEC-2026-0724, -0740 und -0752.
