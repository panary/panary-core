---
type: Architecture
title: Sync-Pull-Apply — geteiltes Modul (gebatcht, entdoppelt, getestet)
description: Geteiltes Modul sync-apply.ts als Single Source für Cloud-zu-Edge-Pull-Applies mit gebatchtem Existenz-Check, Insert-Modus beim Bootstrap und Fokus-Tests.
tags: [sync, edge]
status: stable
generated: { by: claude-code/historic, at: 2026-07-05T00:00:00Z }
---

# Sync-Pull-Apply als geteiltes Modul (`sync-apply.ts`)

## Problem

Die Apply-Logik für Cloud→Edge-Pulls existierte **dupliziert** in
`cloud-sync-scheduler.worker.ts` (inkrementeller Pull) und
`cloud-bootstrap-runner.worker.ts` (Bootstrap-Pull), inklusive:

- zwei identischer `cloudFetch`-Implementierungen (nur Default-Timeout verschieden),
- mehrfach kopierter AJV-Fehler-Extraktion,
- pro gepulltem Record **bis zu 3 sequenzieller Feathers-Calls**:
  `get`-Existenz-Check mit `catch(() => null)`, dann einzelnes `patch` bzw.
  `create` — bei einer vollen 500er-Pull-Seite also ~1000+ Roundtrips inkl.
  kompletter Hook-Chains,
- zusätzlich lud der globale `capture-audit-before.hook` bei jedem Sync-Patch
  den Vorzustand (Audit-Doppel-`get`), obwohl für Sync-Applies nie ein
  Audit-Event geschrieben wird (`record-audit-event.hook` verlangt einen
  Akteur — `params.user` — den Sync-Applies nicht haben),
- die MAX_ATTEMPTS-Eskalationsgrenze im Push-Reject-Pfad war inline
  re-implementiert statt über den getesteten Domain-Helper
  `shouldEscalateAfterRetry` (`@panary/sync/domain`, backoff-schedule.ts).

## Entscheidung

Neues Modul `apps/api-edge/src/workers/sync-apply.ts` als Single Source für:

| Export | Zweck |
|---|---|
| `cloudFetch` | EIN authentifizierter Cloud-HTTP-Call (`X-Edge-Token`), Default-Timeout 10 s; Bootstrap-Call-Sites geben 60 s explizit mit |
| `extractAjvValidationErrors` | EINE AJV-Fehler-Extraktion (Feathers `BadRequest`: `.data`, alte Builds `.errors`) |
| `pullMasterDataPage` | eine Seite `/sync-pull` (cursor-basiert, `PULL_PAGE_SIZE` 500) |
| `applyPulledRecords` | gepullte Records via Service-API anwenden (`fromSync: true`), Rückgabe `{ applied, rejected, details, foreignTenant, unchanged }`; Optionen `mode`, `expectedTenantId`, `connectionId` |
| `detectForeignTenantId` | reine Fallunterscheidung des Fremd-Mandanten-Guards — liefert die fremde `tenantId` oder `null` (siehe unten) |
| `throwIfRateLimited` | EINE 429-Erkennung inkl. `Retry-After`-Auswertung und der einzigen `sync.rate_limited`-Logzeile; an jeder Call-Site **vor** `!response.ok` aufzurufen |
| `CloudRateLimitedError` | Marker-Error, an dem die Phasen-Wrapper Cloud-Rückstau von echten Fehlern trennen (trägt `phase` und ausgewertete `retryAfterMs`) |

Konsumenten: `cloud-sync-scheduler.worker.ts`,
`cloud-bootstrap-runner.worker.ts`, `cloud-pull-business-days.worker.ts`.

### Fremd-Mandanten-Guard (#337)

`applyPulledRecords` vergleicht seit [ADR 0044](../adr/0044-fremd-mandanten-guard-im-pull-apply.md)
die `tenantId` eingehender Records gegen `expectedTenantId` — den Mandanten, auf den der Edge
gepairt ist. Alle drei Konsumenten reichen ihn durch; im Bootstrap ist es die **neue**
`cloudTenantId`, weil der Restamp vor dem Pull läuft.

🚫 **Der Guard lehnt nicht ab.** Der Record wird geschrieben und zählt in `applied`. Grund ist
der Cursor: `upsertCursor` rückt unabhängig vom Apply-Ergebnis vor, ein hier verworfener Record
käme nie wieder. Dieselbe Mechanik trägt bereits den `_deletedAt`- und den
Legacy-`discount`-Strip.

Gemeldet wird über eine persistente Raste auf `cloud-connection`
(`foreignTenantRecordsAt`/`Count`/`LastTenantId`), die der Heartbeat an die Cloud trägt.
`connectionId` ist dafür Pflicht-Durchreichung und kein Komfort: Die Tabelle kann mehrere Zeilen
führen (`utils/cloud-connection-lookup.ts`), und eine Raste auf einer Altlast-Zeile wäre für den
Heartbeat unsichtbar.

### 429-Erkennung an einer Stelle

`throwIfRateLimited` ist bewusst hier gelandet und nicht im Scheduler-Worker: die
Drosselung kann jeden Edge→Cloud-Call treffen, und der Bootstrap-Runner wie der
BusinessDays-Poll brauchen dieselbe Behandlung. Die Regeln — 429 zählt nie als
Fehlversuch, `Retry-After` ist bindend, die Outbox bleibt `pending` — stehen in
[ADR 0019](../adr/0019-edge-429-rueckstau-behandlung.md).

### Gebatchter Existenz-Check

`applyPulledRecords` prüft Existenz **pro Pull-Seite** mit EINEM
`find({ _id: { $in: pageIds } })` statt einem `get` pro
Record. Danach `patch` (existiert und weicht ab) bzw. `create` (neu); `deletedAt`-Records
werden via `remove` angewandt. Fehler pro Record blockieren nie die Seite
(REJECTED-Detail + Wide-Event-Log). Idempotent: dieselbe Seite doppelt
angewandt schreibt beim zweiten Lauf nichts.

### Gescheiterte Löschungen sind sichtbar (#1719)

Bei `remove` ist nur `NotFound` ein Erfolg: Der Datensatz ist dann schon weg, etwa weil der Edge ihn nie hatte. Jeder
andere Fehler zählt als `rejected`, steht im Sync-Lauf als `REJECTED` (der Lauf als teilweise gescheitert) und wird
als `sync.pull.apply_failed` mit `op: remove` geloggt.

🚫 **Eine abgelehnte Löschung wird nicht wiederholt.** `upsertCursor` rückt unabhängig vom Ergebnis vor, wie bei
abgelehntem Anlegen und Ändern, auch nach einem vorübergehenden Fehler. Der Datensatz bleibt am Edge stehen. Ein
Bootstrap heilt das nur, wo er die Tabelle leert; `discounts` und `tenants` gehören nicht dazu. Ein Halten des
Cursors würde den Pull an einem dauerhaft abgelehnten Datensatz blockieren.

Der Sync-Lauf zählt Ablehnungen über alle Seiten, nicht aus der bei 500 gekappten Detail-Liste.

### Unveränderte Records werden nicht gepatcht (#1105)

Der Existenz-Check lädt seit panary/panary-core#1105 die **volle Zeile** statt nur `_id`.
`isUnchangedRecord` vergleicht jedes eingehende Feld mit ihr; stimmt alles überein, entfällt
der Patch, der Record zählt in `unchanged` (nicht in `applied`, kein Detail).

Anlass: Nach einem Voll-Pull (leerer Cursor, etwa der erste Pull nach dem Bootstrap) kam
jeder Geschäftstag erneut an und wurde gepatcht. Jeder Patch stempelte `updatedAt` neu und
schickte ein `patched`-Event an den POS, der je Event „Geschäftstag wurde geändert“ zeigte
(in der Sandbox +43). Echte Änderungen der Cloud patchen und melden weiter.

- `updatedAt` geht nicht in den Vergleich ein: Der Patch-Resolver des Edge stempelt es selbst,
  der lokale Wert weicht deshalb nach jedem früheren Apply vom Cloud-Wert ab.
- SQLite speichert Booleans als `0`/`1`. Ein `false` der Cloud gegen eine gespeicherte `0`
  gilt als gleich, gemessen an `businessdays.isOpen` (`test/workers/sync-apply-unchanged.test.ts`).
- Fail-open in Richtung Patch: Jede andere abweichende Darstellung (fehlendes Feld statt
  `null`, Zahl statt String) zählt als Änderung und patcht wie vorher.

### Bootstrap-Pfad: `mode: 'insert'`

`pull-cloud-to-edge` truncated die Master-Tabellen unmittelbar vor dem
Pull-Loop — jede `_id` ist garantiert neu. Der Bootstrap übergibt daher
`{ mode: 'insert' }`: direkter `create` ohne Existenz-Find (der wäre pro
Seite ein Leer-Roundtrip). Alle anderen Pfade nutzen den Upsert-Default.

### `captureAuditBefore` überspringt Sync-Applies

Der Hook returnt früh bei `params.fromSync` — der Vorzustands-Load war für
Sync-Applies toter Aufwand, weil `record-audit-event.hook` ohne
`params.user` (Schritt 3, Akteur-Pflicht) ohnehin kein Event schreibt.

### Eskalationsgrenze über Domain-Helper

Der Push-Reject-Pfad (transient-Klassifikation) nutzt jetzt
`shouldEscalateAfterRetry(entry.attempts)` statt der inline-Grenze
`nextAttempts >= MAX_RETRY_ATTEMPTS` — Semantik identisch, aber Single
Source in `backoff-schedule.ts` (dort hermetisch getestet).

## Konsequenzen

- Pull-Apply einer vollen Seite: 1 `find` + N Writes statt 2×N Reads + N
  Writes (Existenz-`get` + Audit-`get` entfallen).
- Verhaltensneutrale Nebenwirkung: `pullMasterDataPage`-Timeout im
  BusinessDays-Worker sinkt von 60 s (alter Bootstrap-Default) auf 30 s
  (`PULL_TIMEOUT_MS`) — für einen 5-s-Kadenz-Worker angemessen.
- Tests: `test/workers/sync-apply.test.ts` (Apply happy/gemischt,
  Batch-Existenz-Spy, Idempotenz doppelter Seite, insert-Modus,
  Reject-Isolation, unveränderte Records (#1105), Legacy-`discount`-Strip sowie die acht Fälle des
  Fremd-Mandanten-Guards: Erkennung ohne Ablehnung, Rasten-Stempel kumulativ,
  Verdichtung, eigener Mandant, Record ohne `tenantId`, fail-open ohne
  erwarteten Mandanten, nicht schreibbare Raste, Treffer der durchgereichten
  Verbindung statt der erstbesten Zeile) und `test/workers/cloud-sync-push-reject.test.ts`
  (Retry/Backoff, Eskalation an der Grenze, conflict-/terminal-Klassifikation)
  — in-memory, ohne App-Boot, nach dem Muster von
  `cloud-sync-push-drain.test.ts`.
