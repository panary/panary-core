---
type: Domain Concept
title: Update-Status der Kassen (POS → Edge → Cloud)
description: Der POS meldet den Zustand seiner Update-Prüfung an den Edge-Service device-update-status, der Edge reicht ihn im Heartbeat als deviceUpdateStatus an die Cloud weiter.
tags: [devices, edge, sync, updater, heartbeat]
status: stable
generated: { by: claude-code, at: 2026-12-12T00:00:00Z }
---

# Update-Status der Kassen (POS → Edge → Cloud)

Die Cloud zeigt je Kasse, welche Version läuft, wann zuletzt geprüft wurde und was die Prüfung ergab (panary/panary-cloud#2517).
Quelle ist der `UpdateService` des POS (#1611). Entscheidung und Einordnung: Nachtrag in
[ADR 0070](../adr/0070-versions-kompatibilitaet-je-strecke.md). **Reine Selbstauskunft des Geräts: nur Anzeige, nie Gate.**

## Weg

| Stufe | Wer                  | Was                                                                                              |
| ----- | -------------------- | ------------------------------------------------------------------------------------------------ |
| 1     | `UpdateStatusReporter` (`apps/pos-client`) | `create` auf `device-update-status`, bei Anmeldung am Socket und nach jeder abgeschlossenen Prüfung. Nicht im Tier `cloud-direct`. |
| 2     | Service `device-update-status` (`apps/api-edge`) | prüft, speichert **im Speicher** (je Tenant und Gerät, höchstens 100 Geräte), antwortet `{ received: true }`. |
| 3     | `collectDeviceUpdateStatusForHeartbeat` (`apps/api-edge/src/workers`) | liest den Speicher, hängt den Gerätenamen an, setzt `deviceUpdateStatus` in den Heartbeat. |

Fehler beim Melden werden einmal protokolliert (nur Name und Meldung, `pos-logging.md`), sonst übergangen: Die nächste
Prüfung oder Anmeldung sendet den aktuellen Stand ohnehin. Keine Outbox, kein Wiederholen.

## Service `device-update-status`

- **Pfad und Methode:** `device-update-status`, nur `create`. Keine Events (`events: []`, `serviceEvents: []`), kein
  Channel-Publish: Der Stand eines Geräts geht nie an andere Geräte.
- **Schema:** `deviceUpdateStatusReportSchema` (`@panary/devices/domain`): `installedVersion`, `lastCheckAt`
  (ISO 8601 mit Zeitzone), `result`, optional `availableVersion`, `errorKind`, `errorPhase`, `errorMessage` (höchstens 300 Zeichen).
  Kein `deviceId`, kein `tenantId` im Body; `additionalProperties: false`.
- **Hooks (`around.all`):** `authenticate('jwt')`, `authorize()`, `multiTenancy({ isolateLocation: false, allowGlobalData: true })`;
  `before.create`: `requireReportingDevice`, `validateData`. Ein Array als Body wird abgewiesen.
- **Berechtigung:** Ressource `device-update-status`, Aktion `CREATE` für `device:pos-client` und `device:tablet`
  ([Rollen-Matrix](../security/rollen-matrix.md)). KDS und Kiosk führen keine Update-Prüfung aus.
- **Geräte-ID:** aus der Anmeldung (`authentication.payload.deviceId`), nur bei Strategie `apiKey`. Das ist das Feld
  `devices.deviceId`, nicht `devices._id` (wie `findDeviceType` in den API-Keys). Ein JWT-Mensch wird mit `Forbidden` abgewiesen, auch wenn sein
  Token eine `deviceId` trägt.
- **Warum im Speicher:** Der Stand ist flüchtig und binnen 30 Minuten wieder da, eine Tabelle bräuchte Migration,
  Sync-Regeln und Bereinigung für einen Wert, den niemand fachlich auswertet.

## Heartbeat-Feld `deviceUpdateStatus`

Vertrag wortgleich mit der Cloud (`edge-device-update-status.ts` in panary-cloud): höchstens 100 Einträge,
`deviceId` 1 bis 64, `deviceName` bis 100, Versionen 1 bis 32 Zeichen, `result` aus `up-to-date | update-available | error | unsupported`,
`errorKind` aus `network | release-not-found | platform | signature | install | unknown`, `errorPhase` aus `check | install`.
Die Cloud verwirft einen Eintrag einzeln und kürzt nichts, deshalb kürzt der Edge `errorMessage` (300) und `deviceName` (100) selbst und lässt leere optionale Felder weg.

- **Fehlt das Feld**, behält die Cloud den letzten Stand; **eine leere Liste** stempelte „keine Kasse meldet". Der Edge sendet
  deshalb nie eine leere Liste: Liegt keine Meldung der letzten 24 h vor (typisch kurz nach einem Neustart des Edge, bevor
  sich die Kassen neu verbunden haben), ohne Tenant oder bei einem Fehler des Sammlers lässt er das Feld weg. Eine Kasse, die sich nicht mehr meldet,
  bleibt in der Cloud mit ihrem letzten Prüfzeitpunkt stehen, statt zu verschwinden.
- Einträge älter als 24 h (nach Empfang am Edge) gehen nicht mit, neueste zuerst.
- Der Heartbeat prüft das Feld nie mit `validateData` (ein Fehler dort würde den ganzen Heartbeat und damit die Synchronisation stoppen).
- `cause` und `chain` der Netzwerkdiagnose reisen nicht mit (ADR 0069: Fehlerberichte bleiben lokal).
