---
type: Architecture
title: Cloud-Status-Banner — priorisiertes Einzel-Banner-System (POS + Admin)
description: Zentrales gewichtetes Regelwerk zeigt in POS und Admin immer nur den höchstpriorisierten Cloud-Status-Banner; Wurzelursachen unterdrücken nachgelagerte Symptome.
tags: [cloud-connection, data-access, ui]
status: stable
generated: { by: claude-code/historic, at: 2026-05-27T00:00:00Z }
---

# Cloud-Status-Banner — priorisiertes Einzel-Banner-System

## Problem

POS- und Admin-Client zeigten mehrere Cloud-Status-Hinweise **gleichzeitig und
unkoordiniert** oben am Bildschirm:

- vollbreiter Outage-Banner „Cloud-Verbindung nicht erreichbar" + „Offline-Modus
  aktivieren" (nur Admin, eigene Komponente, eigenes Polling auf `cloud-connection`),
- schwebende Pillen „Letzter Cloud-Sync vor X min" und „Token abgelaufen — neu pairen"
  (`<lib-cloud-status-badges>`, POS + Admin),
- im POS zusätzlich hardcodierte „Offline"- und „neu pairen"-Pillen.

Das war optisch unaufgeräumt und sachlich redundant: mehrere Meldungen beschrieben
dieselbe Wurzelursache (ein abgelaufener Token erzeugt zugleich „nicht erreichbar"
und „Sync veraltet"). Jeder Konsument rannte seine eigene Logik — keine zentrale
Priorisierung.

## Entscheidung

**Es ist immer nur EIN Banner sichtbar** — der mit der höchsten Gewichtung. Alle
möglichen Zustände liegen in einer zentralen, gewichteten Regel-Liste; eine pure
Funktion wählt den höchstpriorisierten aktiven Zustand. Die Leiter bildet die
**Kausalität** ab: eine Wurzelursache unterdrückt nachgelagerte Symptome.

### Prioritätsleiter (höchstes Gewicht zuerst)

| # | id | Bedingung | Gewicht | level | Action |
|---|----|-----------|---------|-------|--------|
| – | `tenant-suspended` | Tier `cloud-direct` oder `edge-with-cloud` + Sperre erkannt (Schreib-403 `TENANT_SUSPENDED` oder Statusabruf, core#1401) | 120 | crit | – |
| 1 | `client-offline` | WS `disconnected`/`error` | 100 | crit | `reload` |
| 2 | `re-pairing-required` | `cloudNeedsRePairing`: `cloudPairingStatus==='disconnected'` mit gespeichertem Grund, in jedem Tier außer Cloud-direkt (core#1701) | 90 | crit | – |
| 3 | `offline-mode-active` | Override aktiv (`offlineOverrideActiveUntil` in Zukunft) | 80 | warn | – (Restminuten) |
| 4 | `token-expired` | `tokenExpiry.level==='crit'` & `remainingSec<=0` | 70 | crit | – |
| 5 | `cloud-unreachable` | Tier 3 + pairing connected + `lastCloudContactAt` > `CLOUD_CONTACT_STALE_SEC` (5 min) + Override inaktiv | 60 | crit | `activate-offline-mode` |
| 6 | `token-expiring-soon` | `tokenExpiry.level==='warn'` | 40 | warn | – |
| 6b | `emergency-override-active` | Notfall-Modus aktiv (`emergencyOverride`, ADR 0001) | 35 | warn | `end-emergency-override` |
| 7/8 | `sync-stale` | `syncStaleness.level==='crit'`/`'warn'` | 30/20 | warn/info | – |

Einträge 3–8 nur in **Tier 3** (`showsCloudSyncStatus` / `systemMode==='connected'`); Eintrag 2 (Re-Pairing) gilt in jedem Tier außer Cloud-direkt, siehe unten (core#1701).
Kein Eintrag aktiv → kein Banner.

**Re-Pairing (2) steht vor dem Tier-3-Gate** (core#1701). Nach einem 401 der Cloud setzt der Scheduler die Verbindung auf `disconnected`; der Edge meldet `systemMode: connected` nur für eine aktive Verbindung ([`systemModeFromPairing`](../../apps/api-edge/src/utils/system-mode.ts)), also jetzt `standalone`, und `showsCloudSyncStatus` ist `false`. Bis core#1701 verlangte `cloudNeedsRePairing` `systemMode==='connected'`, und der Banner erschien weder im POS noch im Admin-Client. Jetzt zählt `disconnected` **mit gespeichertem `tokenErrorReason`**: Nur der 401-Pfad schreibt ihn, eine Altlast-Zeile aus einem abgebrochenen Pairing löst nichts aus, ein nie gekoppelter oder vom Anwender getrennter Edge hat gar keine Zeile. `systemMode` selbst bleibt unverändert (reine Beschreibung nach außen, sperrt in Admin-Formularen). Die Banner 3 bis 8 bleiben an Tier 3 gebunden. Die Unterzeile nennt den Grund in Klartext (`REPAIRING_REASON_EDGE_REVOKED`, `..._TOKEN_EXPIRED`, `..._UNAUTHORIZED`, im POS mit Hinweis an die Leitung, im Admin-Client mit Weg zur Neukopplung); unbekannte Gründe zeigen den Rohcode (`REPAIRING_REASON`). Der Admin-Client nennt den Grund zusätzlich auf der [Kopplungsseite](cloud-pairing-wizard.md#getrennte-verbindung-grund-auf-der-kopplungsseite-core1699).

**Begründungen:**

- `client-offline` (w100) unterdrückt alle Cloud-Banner: ist der Edge nicht
  erreichbar, ist der `/health`-State veraltet → alle Cloud-Aussagen unzuverlässig;
  einzige sinnvolle Aktion ist Reload. Bis panary/panary-core#1367 wurde er bei
  `userSessionExpired()` unterdrückt. Das Signal wurde nie `true` (der JWT-Socket-Login
  hatte keinen Token) und ist entfallen.
- `offline-mode-active` (w80) **über** token-expired/cloud-unreachable: der Operator
  hat den Offline-Modus bewusst aktiviert; sein Countdown darf nicht vom Symptom
  verdeckt werden, das er bereits akzeptiert hat. `re-pairing-required` (w90) bleibt
  darüber — neues, hartes, aktionspflichtiges Versagen.
- `emergency-override-active` (w35) **unter** den vier aktionspflichtigen
  Meldungen: `cloud-unreachable` (w60) trägt die `activate-offline-mode`-Aktion,
  ohne die neue Bestellungen blockiert bleiben — die darf dieser Banner nicht
  verdecken. **Über** `sync-stale`, das nur ein Symptom desselben Ausfalls ist.
  Seine eigentliche Daueraussage ist ohnehin nicht die Ausfallwarnung, sondern
  „es liegen nicht abgeglichene lokale Drucker-Änderungen vor": dieser Zustand
  überlebt den Ausfall, weil `runReconcileOverrides` das Flag bei offenen
  Konflikten stehen lässt — dann ist er der einzig verbliebene Banner. Die
  Aktion ist RBAC-pflichtig und deshalb wie `activate-offline-mode` per
  Host-Input gegated: nur der Admin-Client schaltet sie frei, der POS nicht.
- Referenz-Szenario (Praxis): pairing connected, Token abgelaufen, Sync 12 min,
  `lastCloudContactAt` stale → Sieger **`token-expired`** → nur „Token abgelaufen —
  neu pairen". (Der abgelaufene Token ist die Wurzel; „nicht erreichbar" + „Sync
  veraltet" sind Folgen.)
- **Stale-Schwelle 5 min** (`CLOUD_CONTACT_STALE_SEC`): Single Source of Truth im
  `ConnectionService`, von Dashboard-Pille, Banner UND Cloud-Kopplung-Live-Status
  geteilt (Konsistenz). Ruhig genug, dass kurze Cloud-Neustarts keinen Fehlalarm
  auslösen — eine kurze Cloud-Unterbrechung zeigt daher bewusst KEIN „nicht
  erreichbar".

## Architektur

```
/health (RBAC-frei)
  └─ lastSyncAt, edgeTokenExpiresAt, cloudPairingStatus, cloudTokenErrorReason,
     systemMode, lastCloudContactAt*, offlineOverrideActiveUntil*      (* neu)
        │  60s-Poll
        ▼
ConnectionService (libs/shared/data-access)
  └─ Signals + Computeds: connectionState, syncStaleness, tokenExpiry,
     cloudNeedsRePairing, showsCloudSyncStatus,
     offlineModeActive, offlineModeRemainingMin, cloudUnreachable*,
     lastCloudContactAgeMin*                                            (* neu)
        │
        ▼
selectActiveBanner(state)  ── pure, gewichtete Leiter → CloudBanner | null
        │  (CloudStatusBannerService.activeBanner = computed)
        ▼
<lib-cloud-status-banner>  ── EINE zentrierte adaptive Karte, Action-Output
        │
   ┌────┴────┐
  POS        Admin (enableOfflineModeAction=true → OfflineOverrideService.activate())
```

**Pure Selektor-Funktion** (`cloud-status-banner.selector.ts`): kein DI, keine
Signals → ohne TestBed unit-testbar (11 Specs, u.a. der Referenz-Fall). Der
`CloudStatusBannerService` wrappt sie in ein `computed()` aus den
ConnectionService-Signals.

**UI** (`<lib-cloud-status-banner>`): zentrierte, abgerundete Karte oben
(positioniert sich selbst). Inhalt adaptiv — Info kompakt (Icon + Text), kritisch
mit Subline + Action-Button; Farbe nach `level`. Die `activate-offline-mode`-Aktion
ist per `enableOfflineModeAction`-Input gegated (Admin `true`; POS `false`, weil das
Device kein RBAC-Write auf `cloud-connection` hat). Die `reload`-Aktion ist überall
verfügbar.

**Offline-Modus-Aktion**: im Admin-Host (`OfflineOverrideService`) über den
HTTP-`ApiService` (RBAC `CLOUD_CONNECTION: MANAGE` → TENANT_OWNER/TENANT_TECHNICIAN);
setzt `offlineOverrideActiveUntil = now + 2h`. Auto-Reset auf `null` weiterhin beim
nächsten erfolgreichen Cloud-Pull (`cloud-pull-business-days.worker.ts`).

### Mandant gesperrt (`tenant-suspended`, core#434)

Der Cloud-Guard `assertTenantStatus` antwortet bei SUSPENDED/ARCHIVED mit `403`, `data.code = 'TENANT_SUSPENDED'`.
`ServiceHelper.handleError` erkennt den Code (Rückfall: Message-Präfix), zeigt **keinen Toast** und setzt den Zustand im
`TenantSuspensionService`. Ein generischer 403 setzt ihn nie. Eine so erkannte Sperre läuft nach 60 s ohne weiteren 403 von
selbst ab. Der Zustand liegt samt Ablaufzeitpunkt in `sessionStorage` (`panary.tenantSuspension`, core#1030): Ein Neuladen stellt die Sperre
mit der Restlaufzeit wieder her, ein abgelaufener oder unlesbarer Eintrag wird verworfen, `clear()` löscht ihn mit. Bei ARCHIVED nennt die
Subline keinen Ausweg über den Tagesabschluss (auch der ist dort gesperrt).

**Erkennung ohne Schreibversuch (core#1401).** Die Cloud lässt Lesezugriffe unter Sperre durch, ein Schreib-403 allein
erkennt die Sperre also erst beim nächsten Buchen. Zwei Statusquellen ergänzen ihn:

| Tier | Quelle | Takt |
| --- | --- | --- |
| `cloud-direct` | `TenantStatusPollService` fragt `entitlements.getForTenant` ab (Feld `tenantStatus`; jeder angemeldete User, eigener Mandant, unter Sperre „lesend") | sofort nach Anmeldung, dann alle 60 s |
| `edge-with-cloud` | api-edge merkt sich eine `403 TENANT_SUSPENDED` aus `/sync-pull` (`utils/cloud-tenant-suspension.ts`), ein durchgelaufener Pull hebt sie auf; `/health` meldet sie als `cloudTenantSuspension`, `ConnectionService` überträgt das Feld | Sync-Zyklus des Edge (Standard 300 s) + 60 s Health-Poll |

Bestätigt eine Quelle die Sperre (SUSPENDED/ARCHIVED), hält `holdSuspended()` sie **ohne** 60-s-Ablauf, bis ein Abruf
einen anderen Status meldet (`clear()`). Ein Schreib-403 stuft eine gehaltene Sperre nicht herab. „Unbekannt" ändert nie
etwas: `tenantStatus: null` (die Cloud liefert das auch, wenn ihr Mandanten-Read scheitert), ein fehlgeschlagener Abruf und
ein fehlendes `/health`-Feld (ältere Edge, oder seit dem Edge-Start noch kein Pull). Ohne gekoppelte Cloud meldet `/health`
`null`, damit nach dem Entkoppeln keine Sperre hängen bleibt. Der Edge hält den Zustand nur im
Speicher; nach einem Neustart klärt ihn der nächste Pull. In den Sync-Modi `manual`, `disabled` und `scheduled` läuft der
Pull selten oder gar nicht; dort bleibt im Edge-Tier der Schreibversuch die Erkennung. Tier `standalone` zeigt die Sperre
nie (`tenantSuspensionShown`).

**Sperre der Auslöser (core#489):** Solange `TenantSuspensionService.suspended()` gilt, sind am POS die Stempel-/Pausen-Buttons
und die Dashboard-Aktion „Neue Bestellung" deaktiviert, `placeOrder()` im Bestelldialog bucht nicht und meldet per Snackbar.
Der Warenkorb bleibt stehen. Der Tagesabschluss bleibt bedienbar. Seit core#1401 gilt das auch im Tier `edge-with-cloud`.
Eine nur per Schreib-403 erkannte Sperre gibt nach 60 s alles wieder frei, der nächste Versuch läuft ggf. erneut in den 403;
eine vom Statusabruf gehaltene bleibt, bis der Abruf sie aufhebt.

## Sekundär-Fix: Token-Fehler beim Re-Pairing zurücksetzen

`tokenErrorReason` + `lastTokenErrorAt` im Hauptschema von `cloud-connection`
nullable gemacht (Patch-Schema erbt via `Type.Pick`) und in `startBootstrap`
`upsertData` auf `null` gesetzt. Sonst meldete `/health` nach erfolgreichem
Re-Pairing weiter einen veralteten `tokenErrorReason` (z.B. `'token-expired'`).
Risikofrei: `cloud-connection` wird **nicht** zur Cloud gesynct, `null` ist das
etablierte Clear-Pattern, keine DB-Migration nötig (SQLite-Spalten bereits nullable).

## Konsequenzen

- Die Outage-Banner-Komponente (`offline-override-banner.ts`) und die Sync/Token-
  Badges (`<lib-cloud-status-badges>` + `cloud-status.types.ts`) wurden **entfernt** —
  ihre Funktion ist nun je ein Eintrag der Prioritätsleiter.
- Schwellwerte bleiben zentral statisch im `ConnectionService`
  (`SYNC_WARN_SEC`/`SYNC_CRIT_SEC`/`TOKEN_WARN_SEC`/`TOKEN_CRIT_SEC`/
  `CLOUD_CONTACT_STALE_SEC`) — später per Tenant-Settings überschreibbar.
- Der **Setup-Client** bleibt bewusst unverändert (eigener Landing-Kontext,
  einmaliger `/health`-Check, eigener Re-Pairing-Hinweis).

## Dateien

**Backend (Edge):**
- `apps/api-edge/src/app.ts` — `/health` um `lastCloudContactAt` + `offlineOverrideActiveUntil`
- `libs/domains/cloud-connection/domain/src/lib/cloud-connection.schema.ts` — `tokenErrorReason`/`lastTokenErrorAt` nullable
- `apps/api-edge/src/services/cloud-connection/cloud-connection.ts` — `startBootstrap`: Token-Fehler-Reset

**Shared:**
- `libs/shared/data-access/src/lib/services/connection.service.ts` — neue Signals/Computeds
- `libs/shared/data-access/src/lib/services/cloud-status-banner.selector.ts` (+ `.spec.ts`) — pure Prioritätsleiter
- `libs/shared/data-access/src/lib/services/cloud-status-banner.service.ts` — `activeBanner` computed
- `libs/shared/ui-cloud-status/src/lib/cloud-status-banner/cloud-status-banner.component.ts` — `<lib-cloud-status-banner>`

**Apps:**
- `apps/admin-client/src/app/app.ts` + `core/offline-override.service.ts`; Entfernung in `layout/admin-layout.ts`
- `apps/pos-client/src/app/app.ts`
- `apps/{admin-client,pos-client}/src/assets/i18n/{de,en,tr}.json` — `CLOUD_STATUS`-Keys

## Verifikation

- Unit: `nx test data-access` — 11 Selektor-Specs (alles-ok→null, Referenz-Fall→token-expired,
  re-pairing>token, client-offline schlägt alles,
  offline-mode>token, cloud-unreachable+Action, token-expiring Stunden-Key, sync-stale info-Level,
  nicht-Tier-3→null, client-offline auch außerhalb Tier 3).
- Build/Lint: `nx run-many -t lint,test,build -p data-access shared-ui-cloud-status
  cloud-connection-domain api-edge admin-client pos-client` — grün.
- Manuell (offen, vom Operator durchzuspielen): WS trennen → „Offline"+Reload; Token ablaufen →
  „Token abgelaufen"; Cloud kurz weg → „nicht erreichbar"+Subline+Button (nur Admin) → „Offline-Modus
  aktiv noch X min"; Re-Pairing → Token-Banner verschwindet sofort, `tokenErrorReason` im `/health` `null`;
  nie mehr als ein Banner gleichzeitig.
