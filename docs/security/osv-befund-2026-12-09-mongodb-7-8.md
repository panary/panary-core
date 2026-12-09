---
type: Report
title: OSV-Befund 2026-12-09 — mongodb auf 7.9.1 gehoben (GHSA-qmhq, GHSA-77w5)
description: Zwei neue Advisories zum MongoDB-Treiber (GHSA-qmhq-mh7j-xr7c critical, GHSA-77w5-j825-v4qm high, beide behoben in 7.8.0) ließen den pre-push-Hook security-scan jeden core-Push ablehnen; die direkte Abhängigkeit steht jetzt auf ^7.8.0 und löst 7.9.1 auf, ohne Ignore und ohne Ausnahme von der Karenz.
tags: [security, supply-chain, dependencies, sync]
status: stable
generated: { by: claude-code/opus-5.5, at: 2026-12-09T01:00:00.000Z }
---

# OSV-Befund 2026-12-09 — mongodb auf 7.9.1 gehoben

## Auslöser

Seit 2026-12-09 lehnt der pre-push-Hook `security-scan` jeden Push nach core ab (panary/panary-core#1629). `origin/main`
löste `mongodb@7.3.0` auf.

| Advisory | Schwere | Betroffen | Fix |
| --- | --- | --- | --- |
| GHSA-qmhq-mh7j-xr7c (SRV-Validierung leitet DB-Verkehr aus der erwarteten Domain) | critical | `>= 3.3.3, < 7.8.0` | 7.8.0 |
| GHSA-77w5-j825-v4qm (ein Timeout kann fremde DB-Antworten zeigen) | high | `>= 7.0.0, < 7.8.0` | 7.8.0 |

## Umgang: direkte Abhängigkeit gehoben

`mongodb` ist eine direkte Abhängigkeit von core (`package.json`), `@feathersjs/mongodb` 5.0.51 nutzt dieselbe Instanz.
Kein Override nötig: Der Bereich steht jetzt auf `^7.8.0` statt `^7.1.0`. Aufgelöst wird 7.9.1 (veröffentlicht
2026-11-19); 7.10.0 vom 2026-12-03 stand zum Stand 2026-12-09 noch unter der 7-Tage-Karenz und wurde nicht genommen. Es gibt keinen Eintrag in
`minimumReleaseAgeExclude` und keinen Ignore.

Mitgezogen sind `@mongodb-js/saslprep` 1.4.11 → 1.6.3 (2026-11-09) und `mongodb-connection-string-url` 7.0.1 → 7.0.3
(2026-11-16). Letzteres nutzt das schon gesperrte `whatwg-url` 15.1.0, dadurch fallen `whatwg-url` 14.2.0, `tr46`
5.1.1 und `webidl-conversions` 7.0.0 aus dem Lockfile. Der optionale Peer `mongodb-client-encryption` steigt von `>=7.0.0 <7.1.0` auf `^7.2.0`; er ist in core nicht installiert.
Node-Anforderung bleibt `>= 20.19.0`.

## Wo der Treiber läuft

Die Edge baut ihre Services über `libs/shared/data-access/src/lib/services/service.factory.ts`. Standard ist SQLite
(`dbType` fehlt oder `sqlite`); nur mit `dbType: mongodb` entsteht ein `MongoDBService`. Die Fabrik importiert
`@feathersjs/mongodb` als Wert, der Treiber wird also auch in der SQLite-Konfiguration geladen. Eine Verbindung entsteht dort
nicht. Er liegt damit im Edge-Image (Laufzeit-Abhängigkeit), wird aber in der üblichen Konfiguration nicht benutzt.

## Stand

`osv-scanner scan source -L pnpm-lock.yaml --config osv-scanner.toml` meldet „No issues found“,
`node scripts/security-scan.mjs --mode=local --max-severity=critical` 0 Funde (2026-12-09).

## Nebenbefund: serde_json RUSTSEC-2026-0659 befristet ignoriert

Die CI meldete im POS-`Cargo.lock` zusätzlich RUSTSEC-2026-0659 (`serde_json` < 1.0.156: Deserialisieren von JSON-Text in
eine Map mit `bool`-Schlüssel kann einen Fehlertext erzeugen, der kein gültiges UTF-8 ist). `main` ist damit seit dem
Nachtlauf vom 2026-12-08 rot, unabhängig von diesem Bump. 1.0.156 erschien am 2026-12-06 um 19:34 UTC und steht bis
2026-12-13 unter Karenz. Der Eintrag in `apps/pos-client/src-tauri/osv-scanner.toml` gilt deshalb bis 2026-12-15, wie
RUSTSEC-2026-0649 und -0650. Das POS-Crate hat keine Map mit `bool`-Schlüssel, und Tauri-IPC und Updater lesen über
`serde_json::Value`, das laut Advisory nicht betroffen ist. Die Abhängigkeiten sind nicht erschöpfend geprüft. Der Bump
auf 1.0.157 (panary/panary-core#1623) behebt alle drei Advisories und entfernt die Einträge.

## Folgearbeiten

- Workbench-Root: Nach dem Nachziehen des core-Haupt-Checkouts löst `pnpm install` am Root den neuen Bereich auf; ein
  Override ist dort nicht nötig, weil der Bereich in core selbst steht.
- panary-cloud nutzt `mongodb` 6.20.0 und ist ebenfalls betroffen (panary/panary-cloud#2547).
