---
type: Architecture
title: Cloud-Pairing-Wizard — Edge-Seite (M7.2)
description: Vierstufiger Cloud-Pairing-Wizard auf Edge-Seite mit Preflight, Bootstrap-Runner, drei Initial-Sync-Richtungen, Konflikt-Review und Sync-Scheduler-Modi.
tags: [cloud-connection, sync]
status: draft
generated: { by: claude-code/opus-5-5, at: 2026-10-12T22:00:00Z }
---

# Cloud-Pairing-Wizard (Edge-Seite)

Setzt M7.2 aus dem [Cloud-Edge-Sync-ADR](../../../panary-cloud/docs/adr/0001-sync-protocol.md) um. Erweitert den bestehenden `cloud-connection`-Service und die Admin-UI um einen vierstufigen Pairing-Wizard mit drei Initial-Sync-Direction-Modi.

## Custom-Methods auf `cloud-connection`

| Methode | Zweck | Auth |
|---|---|---|
| `preflight({ cloudUrl, pairingCode, edgeName })` | Sammelt lokale Inventur, ruft Cloud `POST /edge-pairing/preflight`, persistiert `preflightSnapshot`. Idempotent — kann beliebig oft aufgerufen werden, solange der Code gültig ist. | JWT |
| `startBootstrap({ cloudConnectionId, initialDirection, confirmDataLoss })` | Konsumiert den Pairing-Code, mintet Token, persistiert `cloudToken`/`cloudEdgeId`/`bootstrapStatus=in-progress`, triggert `cloud-bootstrap-runner.worker`. | JWT |
| `syncNow({ cloudConnectionId })` | Triggert einen einzelnen Push-Pull-Zyklus über den Sync-Scheduler. Antwort: `{ pushed, pulled, durationMs, lastError? }`. | JWT |
| `reloadUsers({ cloudConnectionId })` | Reparaturweg „Benutzer neu laden“: löscht den Pull-Cursor `cloud:users` und triggert denselben Zyklus wie `syncNow`. Antwort wie dort, plus `_id` der Verbindung. Details unten. | JWT, Inhaber/Techniker |

### Benutzer neu laden (`reloadUsers`)

Der Pull ist inkrementell (`updatedAt > lastPullAt`). Ein Benutzer, der lokal fehlt, in der Cloud aber
unverändert ist, kommt deshalb nie wieder an den Edge. Am Kunden-Edge geschah das nach dem Verwerfen von
Datenkonflikten ([#663](https://github.com/panary/panary-core/issues/663)). Zurückholen ließ er sich nur, indem
jemand ihn in der Cloud änderte, denn `DELETE /sync-cursor/cloud:users` ist für den Inhaber gesperrt (403).

`reloadUsers` ([#666](https://github.com/panary/panary-core/issues/666)) löscht genau diesen einen Cursor und
lässt danach den regulären Zyklus laufen:

- **Unter dem Single-Flight-Mutex.** Cursor-Reset und Zyklus laufen in `runUsersReloadCycle`, das auf einen
  laufenden Zyklus wartet. Außerhalb des Mutex schriebe ein gerade laufender Tick den gelöschten Cursor am Ende
  seines Benutzer-Pulls zurück, und der Voll-Pull fände nicht statt.
- **Nicht über wartende Änderungen.** Stehen `users`-Ops noch `pending`/`in-flight` in der Outbox, lehnt die
  Methode ab. Der Zyklus läuft zwar Push vor Pull, aber ein Push-Fehler hält den Pull nicht auf, und der
  Voll-Pull wendet den Cloud-Stand bedingungslos an.
- **Sichtbarkeits-Abgleich.** Der Initial-Pull bringt den Snapshot mit, `reconcileStaleUsers` archiviert
  danach Benutzer, die die Cloud diesem Edge nicht mehr zuordnet (`tenant:owner` ausgenommen). Das ist
  dieselbe Wirkung wie beim Erst-Sync. Die Rückfrage im Admin-Panel nennt sie.
- **Scheitert der Zyklus** (offline, Rate-Limit), bleibt der Cursor gelöscht. Der nächste reguläre Tick holt
  den Voll-Pull nach, `lastError` meldet den Grund.
- **Im Admin-Panel** steht die Aktion im ⋯-Menü neben „Jetzt synchronisieren“, nicht als gleichrangiger Knopf: Sie ist ein seltener Reparaturweg ([#673](https://github.com/panary/panary-core/issues/673)).
- **Rechte:** auf `UPDATE` gemappt wie `syncNow`, also Inhaber und Techniker (beide `MANAGE` auf
  `cloud-connection`). Der Filialleiter hat dort keine Rechte; Entscheidung Michael 2026-10-11, keine
  Matrix-Änderung.
- **Audit:** `CONFIG_CHANGE`, Kategorie `CONFIGURATION`, Schwere `WARNING`, Entity ist die Verbindung.

Der alte `create`-Pfad (cloudUrl + pairingCode) bleibt fuer Rueckwaertskompatibilitaet erhalten und mappt auf `pull-cloud-to-edge` als Default-Direction (nicht empfohlen — der Wizard sollte verwendet werden).

## Schema-Erweiterung

`cloud-connection.schema.ts` enthaelt jetzt Wizard-/Sync-Mode-Felder:

- `initialDirection?: 'bootstrap-edge-to-cloud' | 'pull-cloud-to-edge' | 'merge-by-external-id'`
- `bootstrapStatus?: 'idle' | 'in-progress' | 'done' | 'failed'`
- `bootstrapStartedAt`, `bootstrapCompletedAt`, `bootstrapResumeToken`, `bootstrapError`, `bootstrapFailure` (strukturierte Ursache, siehe unten)
- `preflightSnapshot?: { cloudInventory, edgeInventory, suggestedDirection, requiresTenantIdRestamp, ... }`
- `tenantIdRestampedAt`, `preTenantIdRestampBackupPath`
- ADR §7 Sync-Modi: `syncMode`, `syncIntervalSec`, `syncSchedule`, `lastManualSyncAt`, `lastScheduledSyncAt`, `lastClockSkewMs`, `outboxBacklog`

Migration: [`20260502000001_cloud_connection_v2.ts`](../../apps/api-edge/migrations/20260502000001_cloud_connection_v2.ts).

## Bootstrap-Runner-Logik

[`cloud-bootstrap-runner.worker.ts`](../../apps/api-edge/src/workers/cloud-bootstrap-runner.worker.ts) wird via dynamischem Import aus `cloud-connection.startBootstrap` getriggert (kein blocking call). Ablauf:

1. `requiresTenantIdRestamp = true` → SQLite-File-Backup (`<filename>.pre-pairing-<ts>.bak`) + `applyCloudTenantId`-Util in einer Transaktion. Backup-Pfad in `cloud-connection.preTenantIdRestampBackupPath`.
2. `cloud-connection`-Datensatz wird selbst restampt (separat, weil multiTenancy ihn sonst nicht mehr findet).
3. Direction-spezifischer Lauf (siehe ADR §10).
4. Status auf `done` oder `failed` setzen, `bootstrapCompletedAt` schreiben.

Bei Fehlern bleibt `bootstrapStatus = failed` mit `bootstrapError`-Text und der strukturierten Ursache `bootstrapFailure`. Wiederholung ohne neues Pairing: siehe „Fehlerursache und Wiederholung“.

### Fehlerursache und Wiederholung (core#1687)

Vorher stand nach jedem `failed` derselbe Text im Admin-Client: „Verbindung zuruecksetzen, neuen Pairing-Code generieren und neu pairen.“ Auch wenn der Grund ein Geschaeftstag war, den der Anwender in der Cloud in Ruhe schliessen konnte. Jetzt gilt:

- **`bootstrapFailure`** (JSON-Spalte, [Migration](../../apps/api-edge/migrations/20261223120000_cloud_connection_add_bootstrap_failure.ts)) haelt `kind` (`rejected`, `transient`, `auth`, `cloud-error`, `preflight-missing`, `internal`), den Service, den HTTP-Status und bei `rejected` bis zu zehn Ablehnungen mit `code`, `reason`, `classification`, Datensatz-ID und `params` (Werte wie Geschaeftstag-Daten, Filialname; nie die `tenantId`). Die Klassifikation steht in [`bootstrap-failure.ts`](../../apps/api-edge/src/workers/bootstrap-failure.ts).
- **Vorlaeufige Gruende** (`transient`: HTTP 408, 429, 5xx, Netzfehler) setzen den Bootstrap **nicht** auf `failed`. Er bleibt `in-progress`, `bootstrapFailure` traegt `attempt` und `nextRetryAt`, und der Runner wartet 30 s, 1, 2, 5, 10, dann 15 min (bei 429 gewinnt ein laengeres `Retry-After`). Nach zwoelf Versuchen wird er `failed`. Eine Ablehnung einzelner Datensaetze wird **nie** automatisch wiederholt, auch wenn die Cloud sie als `transient` klassifiziert: aeltere Clouds ohne `code` tun das fuer Konflikte, und der Edge liefe endlos gegen denselben Datensatz.
- **`retryBootstrap({ cloudConnectionId })`** setzt aus `failed` fort: Token, Preflight-Snapshot und Richtung bleiben, der Fehler wird geleert, der Runner startet neu. Bei `in-progress` holt der Aufruf den naechsten automatischen Versuch vor. Abgelehnt wird bei `auth` und `preflight-missing`: dort hilft nur neues Pairing. Die Wiederholung ist idempotent, denn die Cloud nimmt `create` auf eine vorhandene `_id` als Upsert an.
- **Restamp und Backup laufen nur einmal.** Traegt die Verbindung schon die Cloud-IDs aus dem Snapshot (`isRestampAlreadyDone`), ueberspringt der Runner beides; das Backup vor dem Restamp bleibt das einzige.
- **Ein Lauf je Verbindung.** `runBootstrap` fuehrt eine Registry: Startet waehrend des Wartens ein zweiter Lauf, loest er den wartenden ab; laeuft einer aktiv, wird der zweite uebersprungen. Nach jeder Wartezeit prueft der Runner, dass die Verbindung noch `connected`, der Bootstrap `in-progress` und die Edge-ID dieselbe ist.
- **Admin-Client:** [`bootstrap-failure-guidance.ts`](../../apps/admin-client/src/app/features/cloud-connection/bootstrap-failure-guidance.ts) macht aus Code und Werten die Anleitung (Geschaeftstag in der Cloud schliessen, Konto gesperrt, doppelte externe ID, Validierungsfelder). Unbekannte Codes und Zeilen aus der Zeit vor core#1687 zeigen den Rohtext und „Erneut versuchen“. Der Cloud-Vertrag fuer `code`/`params` steht in cloud#2679; die Edge funktioniert auch mit Staenden ohne ihn.

### Getrennte Verbindung: Grund auf der Kopplungsseite (core#1699)

Beantwortet die Cloud eine Anfrage des Edge mit 401, setzt der Sync-Scheduler die Verbindung auf `pairingStatus: disconnected` und speichert `tokenErrorReason` (`edge-revoked`, `token-expired` oder `unauthorized`), `errorMessage` und `lastTokenErrorAt`. Die Kopplungsseite im Admin-Client zeigte danach nur das leere Formular, wie bei einem Edge, der nie gekoppelt war.

- **Hinweis:** [`connection-lost-guidance.ts`](../../apps/admin-client/src/app/features/cloud-connection/connection-lost-guidance.ts) macht aus Grund und Zeitpunkt einen Text (widerrufen, abgelaufen, allgemein abgelehnt; jeweils mit dem Weg zur Neukopplung). Die Komponente zeigt ihn als roten Kasten über dem Formular (`data-testid="connection-lost"`), nach dem Muster der Bootstrap-Anleitung. Unbekannte Gründe werden wie `unauthorized` erklärt, der Code bleibt sichtbar.
- **Wann er erscheint:** nur im Zustand `disconnected` und nur mit gespeichertem Grund. Ein nie gekoppelter Edge hat keinen Datensatz; eine Verbindung, die der Anwender selbst getrennt hat, löscht den Datensatz. Beide zeigen weiter nur das Formular.
- **Wann er verschwindet:** Die Neukopplung (`upsertData` in `cloud-connection.ts`) setzt `tokenErrorReason` und `lastTokenErrorAt` auf `null` und den Status auf `connected`.
- **Verhältnis zum globalen Banner:** Das Banner `re-pairing-required` ergänzt der Hinweis nicht, er springt für es ein (Lücke: [panary/panary-core#1701](https://github.com/panary/panary-core/issues/1701)). `/health` meldet `systemMode: connected` nur bei einer Zeile mit `pairingStatus: connected` ([`system-mode.ts`](../../apps/api-edge/src/utils/system-mode.ts)); nach dem 401 steht die Zeile auf `disconnected`, der Modus ist `standalone`, `cloudNeedsRePairing` bleibt `false`. Siehe [Priorisierung](cloud-status-banner-priorisierung.md).

### Destruktiver Modus `pull-cloud-to-edge`: Truncate ist Vorbedingung, kein Versuch

[`truncateMasterTables`](../../apps/api-edge/src/workers/truncate-master-tables.ts) leert die Stammdaten des Mandanten, bevor der Pull im `insert`-Modus laeuft. Es **wirft**, sobald ein Service danach nicht leer ist — der Bootstrap endet dann in `failed`, statt einen gemischten Bestand als Erfolg zu melden. Das DB-Backup aus Schritt 1 bleibt unberuehrt.

Warum das eine eigene Regel braucht: Der naheliegende Bulk-`remove(null, { query })` funktioniert nur, wenn `remove` in den `multi`-Adapter-Optionen des Service steht. Von den acht Master-Services tut das ausschliesslich `products`. Bis #183 protokollierte der Runner die sieben Fehlschlaege („Can not remove multiple entries") nur als Warnung, degradierte den Pull still auf `upsert` und meldete „Bootstrap erfolgreich abgeschlossen" — mit vollstaendig erhaltenem Alt-Bestand, obwohl der Operator `confirmDataLoss` bestaetigt hatte. Sichtbar wurde es erst an der Folge (`Location hat 2 gleichzeitig offene Geschaeftstage`).

> ⚠️ `multi: ['remove']` auf den betroffenen Services waere der naheliegende, aber falsche Fix: Der Feathers-Adapter unterscheidet nicht zwischen internem und externem Aufruf — ein `DELETE /users` ohne id wuerde damit alle Tenant-User loeschen. Der Truncate faellt stattdessen auf Einzel-Removes zurueck und verifiziert das Ergebnis.

### Bootstrap-Umbauten schreiben keine Outbox-Auftraege

Truncate und Merge-Restamping (`remove` der Edge-ID + `create` des Cloud-Records im Modus `merge-by-external-id`) laufen ueber die Adapter-API und damit durch den globalen After-Hook [`recordSyncOutbox`](../../apps/api-edge/src/hooks/sync-outbox-recorder.hook.ts). Beide setzen deshalb `params.skipSyncOutbox = true`; der Recorder ueberspringt solche Aufrufe.

Ohne den Marker schrieb der Truncate fuer jeden Bestands-User ein `REMOVE` in die Outbox (`users` ist ein `SyncableTransactionService`). Bei einer Neukopplung „alles aus der Cloud uebernehmen" standen so unter Sync-Status je Benutzer ein Auftrag „Personal geloescht" — und nur ein Fehler der Cloud (panary/panary-cloud#1112: `remove` verlangte einen Payload) verhinderte, dass der Bootstrap genau die Benutzer in der Cloud loeschte, die er uebernehmen sollte (#660). Das Merge-Restamping betrifft heute nur `product-groups` und `products`, keine Transaktions-Pfade; der Marker haelt es auch fuer kuenftige Eintraege der Allowlist dicht.

Zusaetzlich verwirft der Truncate je geleertem Service dessen offene Outbox-Auftraege (`pending`, `in-flight`, `rejected` → `superseded`). Sie beschreiben Edge-Staende, die der Operator mit `confirmDataLoss` aufgegeben hat — etwa ein lokal angelegter, noch nicht gepushter Kassierer. Frueher verdraengte das REMOVE des Truncate sie per Coalescing; ohne es wuerden sie nach dem Bootstrap gepusht und den gerade uebernommenen Cloud-Stand per bedingungslosem Upsert ueberschreiben. Auftraege anderer Services (z. B. `orders`) und erledigte (`acked`) bleiben unberuehrt.

> ⚠️ Bewusst **nicht** `fromSync`: Der Marker unterdrueckt zwar auch die Outbox, schaltet aber in den Create-/Patch-Resolvern (`users`, `business-days`) auf die Uebernahme der Rohwerte um — fuer das Restamping-`create` waere das eine zweite, ungewollte Wirkung. `skipSyncOutbox` wirkt ausschliesslich im Recorder.
>
> Bestands-Edges, die den Bootstrap vor dem Fix gefahren sind, tragen die Loesch-Auftraege weiter in der Outbox. Sie muessen am Edge unter Sync-Status verworfen werden, **bevor** panary/panary-cloud#1112 ausgerollt ist — danach fuehrte die Cloud sie aus.

### Der eigene Standort muss nach dem Pull existieren

Nach dem Truncate gibt es am Edge keine Location mehr, und jeder Pull des eigenen Standorts laeuft ueber **CREATE**, im Bootstrap (`insert`) wie im spaeteren Live-Sync (`upsert` findet keine Zeile). Im Normalbetrieb ist es dagegen ein **PATCH**. Das Create-Schema `locationDataSchema` ist eine Pick-Liste mit `additionalProperties: false`; was dort fehlt, lehnt `validateData` ab, waehrend das Patch-Schema (`Type.Partial(locationSchema)`) es annimmt. Am 2026-10-08 fehlten `currentBusinessDay` (setzt die Cloud ab dem ersten Geschaeftstag) und `organizationName` (Altbestand). Der Edge verwarf den eigenen Standort, meldete `done` und haette ihn ohne Fix nie wieder angelegt: ohne Zeile kein PATCH, ohne erfolgreiches CREATE keine Zeile (#664).

- [`assertOwnLocationPulled`](../../apps/api-edge/src/workers/assert-own-location-pulled.ts) prueft nach dem Pull-Loop, ob die Location aus `connection.locationId` (Rueckfall `preflightSnapshot.cloudLocationId`) existiert. Fehlt sie, endet der Bootstrap als `failed` mit Verweis auf das Backup.
- Die Spec `location.schema.spec.ts` haelt die Pick-Liste deckungsgleich mit `locationSchema`. Ein neues Feld am Standort ohne Eintrag im Create-Schema wird rot; eine bewusste Ausnahme steht mit Begruendung in `ausgenommen`.
- Migration `20261012230000_reset_location_pull_cursors_after_create_fix` setzt die Pull-Cursor von `locations` und `opening-hour-exceptions` einmalig zurueck. Betroffene Edges holen ihren Standort damit beim naechsten Sync ohne Handgriff.

> ⚠️ Dieselbe Pick-Listen-Luecke besteht bei `productDataSchema` (`mainPrice`), `userDataSchema` (`hasPosPin`, `mfaEnrolledAt`) und `businessDayDataSchema`. Am betroffenen Edge liefen diese Pulls durch, deshalb sind sie hier nicht angepasst. Wer einen weiteren Service in den Truncate aufnimmt oder ein Cloud-Feld ergaenzt, prueft das Create-Schema mit.

### Gepairter Edge ohne Standort: nicht lokal anlegen

Der Start-Bootstrap in [`main.ts`](../../apps/api-edge/src/main.ts) legt bei leerer `locations`-Tabelle einen Standort mit frisch erzeugter tenantId an, gedacht fuer die Ersteinrichtung ohne Cloud. Am 2026-10-13 lief er an einem gepairten Edge, dessen Tabelle seit dem Bootstrap vom 2026-10-08 leer war. Der [Repair-Hook](../../apps/api-edge/src/workers/repair-location-restamp.worker.ts) stempelte danach nur die LocationId auf die Cloud-ID um. Die Zeile trug weiter den erfundenen Mandanten: Der Pull fand sie (intern, ohne Mandantenfilter) und patchte sie „OK“, Admin und Kasse sahen sie nie (#677).

- Ist eine `cloud-connection` mit `pairingStatus` `pairing` oder `connected` vorhanden, ueberspringt der Start-Bootstrap die Location (`bootstrap.location_create_skipped_paired`). Der Standort kommt per Pull ([`isCloudPairedConnection`](../../apps/api-edge/src/utils/local-location-bootstrap.ts)).
- Der Repair-Hook vergleicht zusaetzlich die tenantId der einzigen Location mit dem Cloud-Mandanten (`preflightSnapshot.cloudTenantId`, Rueckfall `connection.tenantId`) und stempelt sie bei Abweichung um, auch wenn die LocationId schon stimmt. `applyCloudTenantId` trifft dabei nur Zeilen mit exakt der alten tenantId. Danach setzt er die Pull-Cursor zurueck wie bisher. Ein betroffener Edge heilt sich so beim naechsten Start.

### Restamp auf Edges mit Bestellreferenzen

`applyCloudTenantId` schreibt nur, was sich wirklich ändert, und stempelt Append-only-Tabellen wie `order-references` nur an den Eigentümer-Spalten `tenantId`/`locationId` um. Dafür entfernt es die UPDATE-Wächter kurz und legt sie in derselben Transaktion wortgleich wieder an. Eingefrorene Kopien (`refLocationId`) bleiben. Am 2026-10-13 scheiterte der Repair aus #677 genau daran (#681), allgemein jedes Pairing mit Mandantenwechsel auf einem Edge mit Stornos (#682). Begründung und verworfene Alternativen: [ADR 0055](../adr/0055-restamp-append-only-tabellen.md).

### Diagnose: verworfene Cloud-Records im Support-Log

`sync.pull.apply_failed` loggt `entityId` und `validationErrors` (Pfad, Keyword, Parameter des AJV-Fehlers). Der Support-Log-Export ([`log-bundle.ts`](../../apps/api-edge/src/utils/log-bundle.ts)) hat beides bis #674 verworfen; der Export vom 2026-10-12 sagte deshalb nur „validation failed“. Fuer genau dieses Event exportiert `scrubLogEntry` jetzt `entityId` (nur als uuid) und eine Strukturform der Fehler: `path`, `keyword`, `additionalProperty`, `missingProperty`, `format`, `type`, `limit`. Jeder Wert, der kein Schema-Bezeichner ist, wird `*`; `message`, `data` und `params` als Ganzes bleiben draussen. Request-400 aus dem Wide Event bleiben ohne Validierungsdetails, dort sind die Schluessel Client-Eingabe. Dazu kommen die Zaehler `rejectedTotal`/`total` aus `sync.bootstrap.pull_records_rejected`.

Im Edge-Admin zeigt die Standort-Seite im gepairten Betrieb ohne Standort nicht mehr „wird beim ersten Setup automatisch erstellt“, sondern verweist auf Cloud-Kopplung → Sync-Historie und die Support-Logs.

### Push-Payloads: `null` aus leeren SQLite-Spalten

Der Edge-Push liest Stammdaten-Rows roh (`collectAllRecords`) und reicht sie unveraendert an die Cloud-Validierung. Jede nie befuellte nullable Spalte kommt dabei als `null` an — nicht als `undefined`. Ein Domain-Feld, das nur `Type.Optional(Type.String())` deklariert, weist den kompletten Record ab und reisst den **gesamten** Bootstrap mit, weil `runBootstrapEdgeToCloud` beim ersten Service-Fehler wirft und `locations` an erster Stelle steht.

**Regel:** Ein Schema-Feld, dessen SQLite-Spalte nullable ist und nicht bei jedem Create gesetzt wird, gehoert als `Type.Optional(Type.Union([<typ>, Type.Null()]))` deklariert. Betroffen waren `locations.brandId/handle/locale/defaultCurrency` und `users.staffRole/posPin/discountDetails` (#183); `users.staffMealDiscountId` und `users.activeLocationId` trugen die Union bereits.

## Konflikt-Review

[`sync-conflicts`](../../apps/api-edge/src/services/sync-conflicts/sync-conflicts.ts) speichert Records aus `merge-by-external-id`-Bootstrap. Der Modus verarbeitet dabei ausschliesslich Services, deren Domain-Schema `externalId` fuehrt — aktuell `product-groups` und `products` ([ADR 0027](../adr/0027-merge-bootstrap-nur-mit-externalid.md), Allowlist in [`merge-services.ts`](../../apps/api-edge/src/workers/merge-services.ts)). Alle uebrigen Stammdaten laufen ueber den nachgelagerten Edge→Cloud-Push.

Patch mit `resolution`-Feld triggert Anwendung:

- `use-cloud`: Cloud-Variante wird auf den Edge-Service angewandt
- `use-edge`: lokal nichts (Outbox-Push uebernimmt Edge-Variante)
- `discard`: richtet sich nach dem Ursprung des Konflikts. Bei einer abgelehnten Lösch-Op wird nur der Auftrag verworfen, sonst lokal gelöscht, ohne Lösch-Auftrag an die Cloud ([ADR 0054](../adr/0054-konflikt-verwerfen-nach-ursprung.md)). Lokal so gelöschte Benutzer holt [`reloadUsers`](#benutzer-neu-laden-reloadusers) zurück.

UI-Counter zeigt offene Konflikte im Connected-State an. Eine dedizierte Konflikt-Tabellen-Komponente mit Diff-Anzeige fehlt noch (TODO).

Lokale User, die per Design nie ein Cloud-Pendant bekommen (`tenant:owner`, `platform:*` — sie stehen auf der Push-Blockliste), erzeugen **keinen** Konflikt mehr, sondern erscheinen als `WARN` im Konsistenz-Check des Bootstrap-Reports ([`edge-only-users.ts`](../../apps/api-edge/src/services/bootstrap-reports/edge-only-users.ts)). Bis #184 legte der Merge-Modus fuer sie einen `external-id-missing`-Konflikt an, der sich nicht aufloesen liess: Ohne Cloud-Pendant ist `use-cloud` gegenstandslos, `use-edge` folgenlos und `discard` loescht das Owner-Konto.

> ⚠️ `syncConflictPatchSchema` fuehrt neben `resolution` auch `tenantId` — nicht als Erlaubnis, sondern weil `multiTenancy()` in `around.all` stempelt und damit **vor** `validateData` in `before.patch` laeuft. Ohne das Feld scheiterte jeder externe Patch an `additionalProperties: false` mit 400 („Mandant: must NOT have additional properties"), Konflikte waren ueber die UI gar nicht aufloesbar (#183). Der Patch-Resolver verwirft `_id`/`tenantId`/`createdAt` anschliessend wieder. Gleiche Klasse wie panary/panary-cloud#200 — bei jedem handgeschriebenen Patch-Schema pruefen.

## Sync-Scheduler

[`cloud-sync-scheduler.worker.ts`](../../apps/api-edge/src/workers/cloud-sync-scheduler.worker.ts) ersetzt den alten heartbeat-only-Worker. Vier Modi:

- `auto`: alle `syncIntervalSec` (60..3600 s) Push + Pull-Pro-Service + Heartbeat
- `scheduled`: festgelegte Uhrzeiten in `syncSchedule.times` mit `syncSchedule.timezone`. Ein bereits vergangener Slot wird bis zu 12 h nachgeholt; nach längerem Stillstand genau einmal, nicht einmal pro verpasstem Tag.
- `manual`: nur Heartbeat alle 30 min; Push/Pull nur via `cloud-connection.syncNow`
- `disabled`: keine Datenübertragung — aber weiterhin Keepalive-Heartbeat (siehe unten)

Im Modus `scheduled` wartet kein Tick länger als 30 min (`SCHEDULER_MAX_TICK_SEC`). Ohne diesen Deckel schlief der Scheduler bis zu 24 h bis zum nächsten Slot; da es keinen Re-Arm-Pfad gibt, war ein Moduswechsel im Admin so lange wirkungslos. Der Deckel gilt bewusst **nur** dort — ein globaler Deckel würde einen bewusst gesetzten `auto`-Stundentakt auf 30 min verkürzen und die Sync-Last verdoppeln.

Ist der Zeitplan unbrauchbar (fehlend, leer, ungültige Uhrzeit, unbekannte Zeitzone) oder steht ein unbekannter Wert in `syncMode`, fährt der Tick `auto`-Verhalten mit Warn-Log (`sync.scheduler.schedule_missing` bzw. `sync.scheduler.unknown_mode`). Der gespeicherte Modus bleibt unangetastet.

Slot-Berechnung: [`scheduled-slot.ts`](../../apps/api-edge/src/workers/scheduled-slot.ts) als pure function, getestet in `scheduled-slot.spec.ts`. Gestempelt wird in `lastScheduledSyncAt` der **Slot-Zeitpunkt**, nicht die Ausführungszeit — sonst wandert die Doppelfeuer-Sperre mit jeder Laufzeitverzögerung nach hinten.

### Keepalive und Token-Rotation

Token-Rotation: Die Heartbeat-Response kann `nextToken` enthalten und wird sofort als neues `cloudToken` persistiert. Der Heartbeat ist damit der **einzige** Träger der Rotation — die Cloud liefert einen Nachfolge-Token nur dort, und erst wenn die Restlaufzeit unter den Rotationsvorlauf fällt (Default 12 h bei 24 h Lebensdauer).

Deshalb läuft er **modusunabhängig**: liegt der letzte erfolgreiche Heartbeat länger als 4 h zurück (`KEEPALIVE_HEARTBEAT_INTERVAL_SEC`), erzwingt der Tick einen — auch bei `disabled`. Vorher hing der Heartbeat vollständig am `syncMode`, wodurch `disabled` deterministisch und `scheduled` praktisch nach 24 h die Kopplung verlor und ein manuelles Re-Pairing nötig wurde. Begründung, Messwerte und die verworfenen Alternativen: [ADR 0015](../adr/0015-modusunabhaengiger-sync-keepalive.md).

Clock-Skew >5 min → Push wird pausiert, UI zeigt blockierende Meldung.

## Wizard-UI

[`cloud-connection.ts` (Component)](../../apps/admin-client/src/app/features/cloud-connection/cloud-connection.ts) wurde um drei Sub-Steps im disconnected-State erweitert:

1. **input** — Code + URL + Edge-Name → Aufruf `cloud-connection.preflight`
2. **preflight-result** — Inventur-Diff, Direction-Auswahl, Bestaetigung
3. **progress** — Polling auf `bootstrapStatus`, zeigt Live-Status

Der connected-State bietet:

- Cloud-URL, Edge-Name, Connected-Seit, Last-Sync, Clock-Skew
- Sync-Mode-Dropdown (4 Modi) + Intervall-Input (nur bei `auto`)
- "Jetzt synchronisieren"-Button (zeigt `pushed/pulled/durationMs`)
- Counter fuer offene Sync-Konflikte (Link auf separate Route fehlt noch)

## Migrationen (Reihenfolge)

1. `20260502000001_cloud_connection_v2.ts` — neue Spalten an `cloud-connection`
2. `20260502000002_sync_conflicts.ts` — neue Tabelle
3. `20260502000003_sync_outbox.ts` — neue Tabelle
4. `20260502000004_sync_cursor.ts` — neue Tabelle

## Folge-Schritte

- Konflikt-Review-Komponente im admin-client (separate Route)
- Bootstrap-Resume nach Edge-Restart waehrend laufendem Bootstrap
- Volle Integration-Tests: Pairing-End-to-End mit Mock-Cloud
- Token-Verschluesselung in SQLite (`cloud-connection.cloudToken` ist aktuell Klartext)
