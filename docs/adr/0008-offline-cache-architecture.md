---
type: ADR
title: 'Offline-Cache (Connect-Tier) — Architektur & Storage-Fundament'
description: 'Schlanker Client-Cache des cloud-direkten POS im Connect-Tier: IndexedDB via idb hinter austauschbarem Storage-Port, namespaced Tenant-Isolation und Wipe-on-Mismatch-Versionierung.'
tags: [sync, orders, products, devices, offline-cache, pos]
status: stable
decision: accepted
implementation: 'implementiert (Phasen 1–6); zurückgestellt: Profiling/Web-Worker, Asset-Stub, Multi-Replica-Zähler'
generated: { by: claude-code/historic, at: 2026-05-30T00:00:00Z }
---

# Offline-Cache (Connect-Tier) — Architektur & Storage-Fundament

ADR für den **schlanken Client-Cache** des POS-Clients im **Connect-Tier** (cloud-direkt,
ohne Edge-Hub). Dieses Dokument hält die Architektur-Entscheidung fest und beschreibt das
in **Phase 1** gelieferte Storage-Fundament (`@panary/shared/offline-cache`).

> **Abgrenzung:** Dies ist **kein Edge-Nachbau**. Keine geräteübergreifende Nummern-Autorität,
> keine Multi-Device-Koordination, keine vollständige Conflict-Engine, kein Print-Server.
> **Single-Device-Annahme.** Sobald Multi-Device / lückenloses Offline-Signieren / Print-Server
> gebraucht werden, greift der Edge-Hub (Operate-Tier, separat). Der vollständige Umsetzungsplan
> liegt außerhalb des Repos unter `_WORKBENCH_PANARY/_planning/pos-mobile-strategie/`.

## Problem

Der `pos-client` ist heute ein **reiner Socket.IO-Feathers-Client ohne clientseitige Persistenz**.
Fällt im Connect-Tier das Netz aus, rejecten `find/get/create/patch` und der Kassenbetrieb steht.
Es braucht einen Cache + eine Outbox, damit der **Bargeld**-Bestellbetrieb kurze Verbindungsausfälle
(Cloud ODER Edge) überlebt. Die Cache-Logik muss **backend-agnostisch** über dieselbe
FeathersJS-Service-Schnittstelle funktionieren.

## Entscheidung

- **Storage: IndexedDB via `idb`**, hinter einem austauschbaren `CACHE_STORAGE_PORT`.
  IndexedDB trägt in beiden App-Hüllen (Tauri-WebView, künftige Capacitor-WebView) **ohne natives
  Plugin**; async/Promise-basiert (kein Main-Thread-Block). Client-SQLite wurde verworfen (zwei
  Implementierungen je Hülle, WASM-Bundle, nähert sich der Edge an). Der Port erlaubt einen späteren
  SQLite-Adapter ohne Konsumenten-Änderung.
- **Namespacing:** Cache-DB-Name = `panary-cache::{tenantId}::{location}::{serverHost}` →
  **harte Tenant-/Location-Isolation auf physischer Ebene** (Defense-in-Depth zusätzlich zur
  server-/realtime-seitigen Isolation). Re-Pairing / Tenant- oder Location-Wechsel ⇒ andere DB.
- **Versionierung/Migration:** `CacheStorageSchema.version`-Bump ⇒ Stores verwerfen + neu anlegen
  (Recreate statt feingranularer Migration). Zusätzlich `cacheBuildId` (App-Version + Schema-Version)
  in einem Meta-Store; Mismatch beim Öffnen ⇒ **Wipe + Voll-Bootstrap** (`openCacheDatabase`).
  > **Präzisierung 2026-09-16 ([#322](https://github.com/panary/panary-core/issues/322)):** Der
  > Wipe trifft nur noch die **regenerierbaren** Stores. Die Offline-Outbox liegt in derselben
  > Datenbank, ihr Inhalt kommt aber von keinem Server zurück — und weil die `buildId` die
  > App-Version trägt, löschte der Voll-Destroy sie bei *jedem* Auto-Update, spurlos. Geleert
  > wird jetzt selektiv; `__outbox` überlebt auch den Schema-Versionssprung
  > (`preserveOnUpgrade`). Begründung und Grenzen:
  > [ADR 0039](0039-outbox-ueberlebt-den-cache-wipe.md).
- **Freshness (Folgephasen):** Hybrid — einmaliger Voll-Bootstrap, danach inkrementeller Delta-Sync
  über `updatedAt`-Cursor (`getAllByIndex` auf dem `updatedAt`-Index), Voll-Refresh als Fallback.
  > **Präzisierung 2026-09-13 ([#306](https://github.com/panary/panary-core/issues/306)):** Der
  > Voll-Refresh greift nur noch, wenn der Query-Validator die Delta-Query selbst ablehnt
  > (400/422) — der einzige Fehler, den ein Cursor-Reset heilt. Bei Netz-, Auth- und
  > Server-Fehlern zog er vorher den teuersten aller Pulls nach, und zwar genau dann, wenn die
  > Leitung ohnehin klemmte; dort heilt jetzt der nächste Connect, der `syncAll()` erneut auslöst.
- **Persistenz härten:** `requestPersistentStorage()` (`navigator.storage.persist()`) verhindert
  Eviction unter Storage-Druck.

## Konsequenzen

- Neue, opt-in nutzbare Shared-Lib `@panary/shared/offline-cache`; keine Auswirkung auf Konsumenten,
  die sie nicht einbinden (admin-dashboard unverändert).
- Neue Runtime-Dependency `idb`, Dev-Dependency `fake-indexeddb` (Tests laufen in Node).
- Der Cache ist nur ein Baustein: Read-Pfad-Integration am `BaseService`, Outbox/Replay und
  Offline-UX (Banner, Bargeld-Zwang, TSE-Ausfallvermerk, provisorische Belegnummer) folgen in
  späteren Phasen.
- **Entkopplung (cross-repo):** Der `BaseService` hängt an der Abstraktion `OfflineCachePort`
  (+ `normalizeToRecords`, `CachePolicy`, `CacheEntity`) in `@panary/shared-common` und am
  `OFFLINE_CACHE`-Token in `data-access` — **nicht** an `@panary/shared/offline-cache`. So muss
  das admin-dashboard (panary-cloud) den Cache samt `idb` nicht mitbundeln (es mappt
  `@panary/shared/offline-cache` nicht). Die POS-App bindet die konkrete `OfflineCacheStore` über
  `{ provide: OFFLINE_CACHE, useExisting: OfflineCacheStore }`.

## Geliefert in Phase 1 (`libs/shared/offline-cache`)

| Datei | Inhalt |
|---|---|
| `cache-storage.port.ts` | `CACHE_STORAGE_PORT` (InjectionToken) + Interfaces (`CacheStoragePort`, `CacheStorageSchema`, `CacheEntity`, …) |
| `idb-storage.adapter.ts` | `IdbStorageAdapter` — IndexedDB-Implementierung über `idb` (open/get/getAll/getAllByIndex/put/bulkPut/delete/clear/count/close/destroy) |
| `cache-namespace.ts` | `buildCacheDatabaseName` (Tenant/Location/Server-Namespace) + `buildCacheBuildId` |
| `cache-bootstrap.ts` | `openCacheDatabase` — Build-ID-Check, Wipe-on-Mismatch, Meta-Store |
| `persist-storage.ts` | `requestPersistentStorage` |

Tests: 17 Specs grün (`fake-indexeddb`, node-Environment). `nx lint`/`nx test offline-cache` grün.

## Geliefert in Phase 2 (Read-Pfad + POS-Aktivierung)

- **Cache-Schicht** (`OfflineCacheStore` + Merge-Helfer) und **opt-in `BaseService`-Integration**:
  `cachePolicy`/`cacheStoreName`, Read mit Offline-Fallback (find/get), Write-Through und
  Realtime-Spiegelung. Die Abstraktion (`OfflineCachePort`, `normalizeToRecords`, `CacheEntity`,
  `CachePolicy`) liegt in `@panary/shared-common`, der Token `OFFLINE_CACHE` in `data-access` —
  kein harter offline-cache-Import im `BaseService` (admin-dashboard bundelt kein `idb`).
- **POS-Aktivierung** (`apps/pos-client`): `providePosOfflineCache()` (Storage-Port + Store +
  App-Initializer aus `DeviceConfig`, non-blocking) + `POS_CACHE_SCHEMA`. Aktivierte Services:
  `products`, `product-groups`, `discounts`, `locations` (master-data) + `orders` (transactional).
  Bewusst (noch) nicht gecacht: `users` (posPin-Sensibilität, Offline-Wechsel gesperrt);
  Preise/Rezepte/Zutaten sind über die Produkt-Embedded-Snapshots abgedeckt.
- Verifiziert: `nx build pos-client` grün (Bundle inkl. `idb`). Ohne gekoppeltes Gerät bleibt der
  Cache inaktiv → unverändertes Verhalten.

## Geliefert in Phase 3 (Freshness — Bootstrap + Delta-Sync)

- **Cursor-Persistenz** im `OfflineCacheStore` (`getCursor`/`setCursor`, interner `__cursors`-Store)
  — lastPullAt pro Service.
- **`PosCacheSyncService`** (`apps/pos-client`): startet beim (Re-)Connect (effect auf `ready` +
  `connectionState='authenticated'`, `untracked`) je Service einen paginierten Pull — Delta
  (`updatedAt > cursor`) wo unterstützt (products, orders), sonst Voll-Refresh-Fallback
  (product-groups, discounts, locations). Seit core#1721 laden Produkte, Produktgruppen und Rabatte immer voll
  (Nachtrag unten). Die `find()` cachen über den `BaseService` write-through;
  der Sync verwaltet nur Cursor + Pagination. `#syncing`-Guard gegen Überlappung.
- Verifiziert: `nx build pos-client` grün; `nx test offline-cache` grün (32 Specs, inkl. Cursor).
- Bewusst offen (Folge): Soft-Delete-Reconciliation im Pull (heute via `cacheBuildId`-Wipe +
  Realtime-`removed`); Web-Worker-Auslagerung.

## Geliefert in Phase 4 (Write-Pfad — Outbox + Offline-Anlage + Replay)

- **`OutboxStore`** (`__outbox`-IDB-Store): enqueue/claimDue/markAcked/markRetry/markRejected, Backoff
  (`outboxBackoffMs`), Fehler-Klassifikation (`classifyOutboxError`: already-exists/terminal/transient).
  Implementiert `OfflineOutboxPort` (shared-common), Token `OFFLINE_OUTBOX` (data-access).
- **Schema-Marker** `offlineCreated` + `provisionalSequenceNumber` (`@panary/orders/domain`).
- **Backend-TSE-Skip** (api-edge **und** api-cloud): `signOrderTseStart` überspringt `offlineCreated`-
  Orders → **kein rückwirkendes Signieren** beim Replay (KassenSichV §146a). `_id` wird vom Order-
  Resolver akzeptiert (idempotent), `dailySequenceNumber` serverseitig re-gestempelt.
- **OrderService**: offline → `#enqueueOfflineOrder` (uuidv7-`_id`, provisorische Sequenz, Marker),
  optimistisch in Cache + Outbox, statt zu werfen. Online unverändert; ohne POS-Provider inert.
- **`PosOutboxReplayService`**: Replay beim (Re-)Connect über die **rohen** Feathers-Services (nicht
  `BaseService` — sonst Re-Queue + `_id`-Verlust), idempotent, Backoff, `rejected`→Operator (Phase 5),
  `#replaying`-Guard.
- Verifiziert: `nx build pos-client` grün; offline-cache 45 Specs, api-edge 12 / api-cloud 16 (TSE-Skip).
- **Cross-Repo:** api-cloud-Skip für **Prod** erst nach Core-Release (`offlineCreated`) + Cloud-Pin-Bump
  aktiv (Option-A-Flow); lokal greift alles. Offen (Folge): Replay-Retry-Timer (heute nur connect-getriggert).

## Geliefert in Phase 5 (Offline-UX)

- **Connect-Offline-Banner** (`selectActiveBanner`, w110): eigener Eintrag `connect-offline` (vor dem
  generischen `client-offline`), nur bei aktivem Offline-Cache und nicht-abgelaufener Session. Andere
  Botschaft als `client-offline` (kein Reload, sondern Bargeld-/Nachreich-Hinweis).
- **Bargeld-Zwang (defensiv)**: `OrderService.#patchOffline` lehnt offline jede Nicht-Bar-Transaktion ab
  (`TransactionMethod.CASH`-Check → Snackbar + Throw `OFFLINE_CASH_ONLY`). Heute hat der POS ohnehin keine
  Karten-UI (Stripe = Zukunft); der Guard verhindert, dass je eine Karten-/Online-Zahlung in die Outbox läuft.
- **Offline-PATCH (Checkout)**: `OrderService.patch` reiht offline einen `patch`-Outbox-Eintrag ein
  (optimistischer Cache-Merge), statt zu werfen → Bar-Abschluss funktioniert offline.
- **TSE-Ausfallvermerk auf dem Bon** (`print-dialog.component.ts`): bei `order.offlineCreated` ein
  Warnblock „Offline-Beleg — TSE-Ausfall" + Belegnummer als **vorläufig** markiert (KassenSichV-Ausfallmodus,
  kein Nachsignieren).
- **Outbox-Zähler im Banner**: `OutboxStore` hält reaktive Signal-Zähler (`pendingCount()`/`rejectedCount()`),
  über `OfflineOutboxPort` exponiert. Der `connect-offline`-Banner zeigt bei ausstehenden Einträgen
  „{{count}} Bestellung(en) ausstehend" (i18n `CONNECT_OFFLINE_SUBLINE_PENDING`).
- **Operator-Sicht** (POS-Settings → Verbindung): Karte „Offline-Warteschlange" mit Pending-/Rejected-Zählern
  und Detailliste terminal abgelehnter Übertragungen (Service · Operation · Fehler · Zeitpunkt). Nur sichtbar,
  wenn ein Outbox-Provider vorliegt (Connect-Tier; admin inert).
- Verifiziert: `nx build pos-client` (Dev) grün; offline-cache 48 Specs (inkl. Zähler), data-access 14 Specs
  (inkl. Pending-Subline). Lint der berührten Libs fehlerfrei.

## Geliefert in Phase 6 (Hardening — Teil)

- **Replay-Retry-Timer** (`PosOutboxReplayService`): leichter 30-s-Poll (am kürzesten Backoff ausgerichtet)
  zieht **backed-off** Einträge nach, solange `pendingCount() > 0`. Schließt die Lücke, dass der
  Connect-`effect()` nur beim Status-Wechsel auf `authenticated` feuert — eine `transient`-Mutation, die
  danach in den Backoff läuft, blieb sonst bis zum nächsten Reconnect liegen. `replayAll()` ist durch
  `#replaying` + `claimDue` idempotent und kurzschließt offline; `ngOnDestroy` räumt den Timer auf.
- **Staff-Logout-Sperre offline** (`DashboardComponent`): offline ist der Abmelde-Button deaktiviert
  (+ Tooltip) und `logout()` bricht mit Snackbar ab (`DASHBOARD.LOGOUT_OFFLINE_BLOCKED`). Grund: die
  Wiederanmeldung läuft über die **serverseitige** PIN-Prüfung (`verifyPin`) und `AuthService.logout()`
  löscht das Device-JWT (`sessionStorage.clear()`) — Abmelden ohne Verbindung würde das Gerät bis zum
  Reconnect aussperren (Entscheidung „Device-Session bleibt offline gültig").
- **Belegnummer-Reconcile-Kontrakt** (cross-repo, **panary-cloud**): neuer Hook
  `assignDailySequenceNumberCloud` in den cloud-`orders` vergibt im Connect-Tier die autoritative
  `dailySequenceNumber` für native Orders — online (`-1`) UND offline-replayed (provisorische Nummer →
  **re-gestempelt**). `fromSync`-Edge-Orders behalten ihre Nummer. Damit landet keine provisorische
  Offline-Belegnummer dauerhaft in der Cloud (keine Lücken/Dubletten). Details + Tests in
  `panary-cloud/docs/domains/connect-tier-belegnummer-reconcile.md`. Reine api-cloud-Änderung
  (kein Core-Release; `offlineCreated` ist bereits im gepinnten Core).
- **Storage-Persistenz** (bereits Phase 1): `requestPersistentStorage()` beim Bootstrap gegen Eviction.
- Verifiziert: `nx build pos-client` (Dev) grün; Lint `orders-feature-pos-dashboard` fehlerfrei;
  panary-cloud `nx build/lint/test api-cloud` grün (neuer Hook 6 Specs).

## Nachtrag (2026-07-03, Qualitäts-Review Stufe 2): Realtime-Merge statt Voll-Reload im OrderService

- **Problem:** `OrderService.handleItemCreated/Updated/Removed` verwarfen den Event-Payload und riefen
  `loadDocuments()` — 3 `find`-Calls (Count, Count COMPLETED, Liste `$limit: 200`) + `replaceAll` des
  IndexedDB-Spiegels + Snackbar, auf **jedem** verbundenen POS-Client **pro Event** (~1800 finds +
  600 IDB-Rewrites/Tag bei 300 Orders).
- **Fix:** Event-Payloads werden direkt ins `#orders`-Signal gemerged (reine Funktionen in
  `libs/domains/orders/data-access/src/lib/utils/order-realtime-merge.ts`, 18 Specs): `created` = Upsert
  (Echo-dedupliziert), `patched`/`updated` = Ersetzen (Insert bei unbekannter Order), `removed` = Entfernen.
  Die Counts (`totalOrders`/`totalFinishedOrders`) werden **inkrementell per Delta** geführt, weil die Liste
  auf `QUERY_LIMIT` gedeckelt sein kann und die Server-Counts daher nicht aus ihr ableitbar sind.
  Geschäftstags-Scope-Parität: Dokumente fremder `businessDayId` werden ignoriert bzw. aus Liste/Counts
  entfernt (Business-Day-Rotation). Den IndexedDB-Spiegel hält die `BaseService`-Realtime-Spiegelung
  (`cacheUpsert`/`cacheRemove`, s. Phase 2) bereits inkrementell aktuell — kein `replaceAll` mehr im Event-Pfad.
- **Drift-Schutz:** coalesced Reconcile — 45 s nach dem letzten Event läuft **ein** silent-`loadDocuments`
  (ohne Snackbar) pro Event-Burst. Korrigiert verpasste Events (Reconnect-Lücken) und Count-Drift bei
  gedeckelter Liste. Der server-autoritative `replaceAll`-Spiegel (`#mirrorOrdersCache`) greift dabei weiterhin.
- **Unverändert:** explizite `loadDocuments()`-Pfade (Initial-Load, nach `createOrder`, Offline-PATCH,
  „alle erledigt", manueller Refresh) inkl. Snackbar; ebenso die generischen `BaseService`-Event-Snackbars.

## Nachtrag (2026-10-07, core#649): Offline-Reads werten die Query aus, `count()` kennt den Cache

- **Problem:** Nach einem Offline-Start zeigte der POS keine Produktgruppen. Eine Offline-Bestellung war
  deshalb nicht erfassbar (gefunden im Sichttest core#648). `count()` hatte als einziger Read keinen
  Cache-Kurzschluss und hing am gepufferten Socket-Emit, und mit ihm jeder Lader, der zuerst die Seitenzahl
  ermittelt. `find()` filterte offline nur `businessDayId` und lieferte je Seite den ganzen Store.
  Produkte und Produktgruppen luden zudem nur mit authentifizierter Verbindung.
- **Fix:** `applyCachedQuery`/`filterCachedRecords` (`libs/shared/data-access/src/lib/utils/cached-query.ts`)
  werten die Query gegen die Cache-Liste aus: Gleichheit, `$in`/`$nin`/`$ne`, Bereiche, `$regex`/`$options`,
  `$sort`. Unbekannte Operatoren filtern bewusst nicht. `$skip`/`$limit` schneiden nur ein exaktes **und**
  sortiertes Ergebnis — ohne `$sort` ist die Cache-Reihenfolge nicht die des Servers, mit einem nicht
  ausgewerteten Filter wäre die Seite ein Ausschnitt einer zu weiten Liste. `$limit: 0` schneidet nie ab
  (`OrderService` liest offline die Summe aus der Länge). `count()` antwortet offline aus dem Cache und
  fällt bei einem Fehler online darauf zurück, wie `find()`. `shouldAutoLoad`
  (`utils/offline-auto-load.ts`) entscheidet für Produkte und Produktgruppen anhand von
  `BaseService.readsFromCache()`: offline aus dem Cache, nach dem Reconnect neu vom Server, dazwischen
  (Socket verbunden, Gerät nicht authentifiziert) warten. Ohne Cache (Cloud-/Admin-Frontends) bleibt alles
  wie vorher.
- **Grenze:** Die Auswertung bildet die Feathers-Query nach, nicht den Server. Was der Server zusätzlich
  einschränkt (`multiTenancy`, Resolver), steckt schon im Cache-Inhalt, weil der aus Online-Antworten stammt.

## Nachtrag (2026-12-28, core#1718): Nach einem Verbindungsabbruch kommt der Katalog neu vom Server

- **Problem:** Ereignisse aus der Zeit eines Abbruchs erreichen die Kasse nie. Produkte und Produktgruppen luden
  nach dem Reconnect nur neu, wenn ihr Stand aus dem Cache stammte; ein online geladener Stand blieb stehen. Der
  Delta-Abgleich (Phase 3) hilft nicht: Er schreibt in den Cache, nicht in die Liste, und sieht keine Löschungen.
- **Fix:** Der `ConnectionService` zählt Socket-Abbrüche (`connectionLosses`). Jeder Load merkt sich den Zähler,
  `shouldAutoLoad` lädt nach der nächsten Anmeldung neu, wenn er abweicht. Ein Zähler statt eines Schalters, weil so
  auch ein zweiter Abbruch während des Neuladens erkannt wird: Ein Load aus der alten Verbindung sperrt den neuen
  nicht und wird verworfen, falls er noch antwortet.
- **Kein Cache-Rückfall beim Neuladen:** Hält die Liste schon einen Server-Stand, lesen `count()` und `find()` mit
  `serverOnly`. Der Cache entfernt nur, was per `removed` ankam; der Rückfall holte verpasste Löschungen zurück.
  Scheitert das Neuladen, bleibt die bisherige Liste stehen, der nächste Versuch folgt nach dem nächsten Abbruch.
- **Cloud:** Die Cloud setzt am Token `ConnectionService` ihren eigenen Dienst ein. Er führt keinen Zähler,
  `BaseService.connectionLosses()` liest dann 0, dort ändert sich nichts.
- **Grenze:** Der Offline-Cache selbst wird nicht bereinigt. Eine verpasste Löschung bleibt darin und erscheint
  nach einem Offline-Start der Kasse wieder, bis ein Cache-Wipe (neue App-Version) ihn leert. Behoben für
  Produkte, Produktgruppen und Rabatte im Nachtrag zu core#1721.
- **Grenze:** Ein Live-Ereignis, das während des seitenweisen Ladens eintrifft, kann vom älteren Ergebnis des Loads
  überschrieben werden. Das galt schon für den ersten Load, jetzt auch nach jedem Abbruch.

## Nachtrag (2026-12-29, core#1721): Der Abgleich beim Verbinden zieht Löschungen nach

- **Problem:** Der Cache entfernt nur, was als `removed`-Ereignis ankommt. Laden und Delta-Abgleich schreiben per
  Upsert. Eine Löschung während eines Abbruchs blieb darin, und nach dem nächsten Offline-Start zeigte die Kasse den
  Artikel wieder.
- **Entscheidung:** `PosCacheSyncService` lädt Produkte, Produktgruppen und Rabatte bei jedem Verbinden voll und
  ungefiltert statt als Delta. Danach entfernt er einzeln, was vor dem ersten Abruf im Cache lag und in der Antwort
  fehlt. Ein Datensatz, der währenddessen per Ereignis dazukommt, bleibt.
- **Nur nach nachweislich vollständigem Lauf:** Jede Seite ist eine Server-Antwort mit `total` (der Cache-Rückfall in
  `find()` liefert ein bloßes Array), und die letzte Seite enthält den ganzen Rest. Fehler, Teil-Load, eine Seite
  ohne Fortschritt und jede leere Seite entfernen nichts.
- **Der Server muss den Bestand als vollständig melden.** Während eines Bootstraps sind die Tabellen der Edge geleert
  und erst teilweise gefüllt, nach einem Abbruch bleiben sie so. Ihre Antworten sind in sich stimmig, die Kasse kann
  das nicht erkennen. `/health` der Edge trägt deshalb `masterData: { complete, bootstrapStartedAt }`. Die Kasse fragt
  vor dem Laden und vor dem Entfernen frisch ab und entfernt nur, wenn beide Antworten vollständig sind und denselben
  Stempel tragen. Fehlt das Feld oder scheitert die Abfrage, bleibt der Cache, wie er ist. Die Cloud
  (`systemMode: 'cloud'`) hat keinen Bootstrap und braucht das Feld nicht.
- **Folge für die Auslieferung:** Gegen eine ältere Edge entfernt die neue Kasse nichts. Die Korrektur braucht Edge
  und POS.
- **Währenddessen neu angelegt:** Kommt ein zum Entfernen vorgemerkter Datensatz vorher per Ereignis zurück, bleibt er.
- **Seiten über `_id > letzte` statt `$skip`:** Sonst rückt bei einer Löschung zwischen zwei Seiten ein ungelesener
  Datensatz nach vorn, fehlt im Ergebnis und würde entfernt. Der Query-Validator verlangt bei `_id` eine UUID; den
  Vertrag hält `apps/api-edge/test/services/products/pos-cache-keyset.test.ts`.
- **Kein `replaceAll`:** Es leert den Store vor dem Schreiben. Ein Abbruch dazwischen ließe die Kasse ohne Katalog.
  `loadDocuments()` kommt als Ort nicht in Frage: Es lädt nur `ACTIVE`, und `count()`/`find()` antworten beim ersten
  Load im Fehlerfall unbemerkt aus dem Cache.
- **Reconnect während eines laufenden Abgleichs:** Der Lauf wird danach wiederholt.
- **Nicht betroffen:** `orders` spiegelt der `OrderService` selbst. Von `locations` liest die Kasse offline nur den
  eigenen Standort (core#644), eine Löschung anderer Standorte hat dort keine Wirkung.
- **Grenze:** Wird der letzte Datensatz einer der drei Sammlungen während eines Abbruchs gelöscht, bleibt er im
  Cache.
- **Kosten:** Der Katalog kommt bei jedem Verbinden vollständig über die Leitung, je 200 Datensätze eine Anfrage.

## Roadmap (Folgephasen)

2. ✅ **Read-Pfad + POS-Aktivierung** (siehe oben) — erledigt.
3. ✅ **Freshness — Bootstrap + Delta-Sync** (siehe oben) — erledigt.
4. ✅ **Write-Pfad — Outbox + Offline-Anlage + Replay** (siehe oben) — erledigt.
5. ✅ **Offline-UX** (siehe oben) — erledigt.
6. ✅ **Hardening**: Replay-Retry-Timer ✅, Staff-Logout-Sperre offline ✅, Storage-`persist()` ✅,
   Belegnummer-Reconcile-Kontrakt (api-cloud) ✅. **Bewusst zurückgestellt** (eigene Tickets):
   Performance-Profiling/Web-Worker (braucht Geräte-Profiling), Asset-Caching-Stub (kein Bild-Feld am
   Produkt → erst bei `imageUrl`), Multi-Replica-race-freier Belegnummer-Zähler (Single-Replica genügt
   im Connect-Betrieb), Geschäftstag-Eröffnung bleibt online-pflichtig (bewusste Annahme).
