---
type: ADR
title: 'Versions-Kompatibilität je Strecke — Cloud zuerst, Rückstand in Monatsständen, Mindestversion von Hand, nie eine Sperre im laufenden Betrieb'
description: 'Für Browser-Clients, POS ↔ Edge und Edge ↔ Cloud gilt je eine Regel: zulässiger Rückstand in Monatsständen (YY.MM), Erkennungsort und Verhalten bei Überschreitung. Release-Reihenfolge Cloud → Edge → POS dauerhaft, Mindestversion nur von Hand, der POS wird nie im laufenden Betrieb gesperrt. Der ADR baut keinen Mechanismus, er schneidet die Folge-Issues.'
tags: [versionierung, kompatibilität, sync, pos-client, api-edge, release]
status: stable
decision: accepted
generated: { by: claude-code/sonnet-5.5, at: 2026-11-15T17:00:00Z }
---

# ADR 0070 — Versions-Kompatibilität je Strecke

> **Entschieden am 2026-11-15** von Michael (panary/panary-core#1411, zwei Kommentare): die Entscheidungen 1–4
> am Vormittag, das Toleranz-Fenster („Fenster je Strecke") am Abend mit „Ja, so festschreiben".

## Problem

Zwischen den Teilen des Systems prüft heute nichts, ob sie zueinander passen. Der Auslöser war die
Frage, wie viele Versionen Rückstand je Strecke tragbar sind, ob Gleichstand erzwungen wird und ob eine
neue Version das Weiterarbeiten sperren soll. Die Bestandsaufnahme am Code (`origin/main` core
`d3e292e9`, cloud `8158e7e50`, 2026-11-15) ergibt:

| Strecke | Was heute geschieht | Beleg |
| --- | --- | --- |
| Browser ↔ Cloud (`admin-dashboard`) | Der einzige Vergleich im System: `VersionMonitorService` pollt `/health` der Cloud alle 60 s, bei Abweichung zeigt ein Banner „Neue Version verfügbar" mit Reload-Knopf. Rein informativ. | `panary-cloud/libs/shared/ui-layout/src/lib/version-monitor.service.ts:7,47-51,107-114` |
| Browser ↔ Edge (`admin-client`, `setup-client`) | Kein Vergleich. Der Admin-Client zeigt die Edge-Version aus `/health` an und vergleicht sie nicht mit der eigenen. | `apps/admin-client/src/app/core/edge-version.service.ts` |
| POS → Edge | Kein Versions-Header, kein Interceptor, kein Handshake. Das Socket-`auth` trägt nur `apiKey`, `deviceId`, `deviceName`. `appVersion` ist Anzeige und Cache-Schlüssel, kein Vertragscheck. | `libs/shared/data-access/src/lib/services/connection.service.ts:712-716`, `libs/shared/offline-cache/src/lib/cache-namespace.ts:45` |
| POS-Selbstaktualisierung | Tauri-Updater prüft 5 s nach Start und alle 30 min gegen `latest.json`, Banner nur auf der Login-Seite. Vergleich mit dem Edge: keiner. Geräte aktualisieren sich laut panary/panary-workbench#214 nie selbst. Sunmi: nur Debug-APK per `adb`. | `libs/shared/data-access-updater/.../update.service.ts:24-47`, `tools/scripts/android-apk.sh` |
| Edge → Cloud | Der Edge sendet `edgeVersion` im Heartbeat, die Cloud liest es dort nicht. Gespeichert ist nur der **Pairing-Stand**, einziger Schreiber ist `edge-pairing.ts:388`. | `apps/api-edge/src/workers/cloud-sync-scheduler.worker.ts:1194`, `panary-cloud/apps/api-cloud/src/services/sync/sync.ts:1027-1130` |
| Mindestversion | `requiredEdgeMinVersion` existiert nur als optionales Schema-Feld, ohne Setzer und ohne Leser. | `libs/domains/sync/domain/src/lib/sync-status.schema.ts:19` |
| Messfelder | `posClientVersion` und `edgeAppVersion` in `order_interactions` haben keinen Schreiber. | `libs/domains/order-interactions/domain/src/lib/order-interaction.schema.ts:110-111` |
| Sync-Vertrag | Gemeinsame TypeBox-Schemas, Lockstep per Pin-Bump (cloud ADR 0018). Payloads tragen keine Versionsfeld. Geschlossene Schemas (`additionalProperties: false`) machen jedes neue Feld zum Vertragsbruch. | cloud ADR 0018, `panary-cloud/docs/log.d/2026-08-15-291-pin-bump-26-8-21.md` |

**Der Vorfall, der die Reihenfolge begründet:** Am 2026-08-15 trug `receiptSchema` mit `v26.8.21` das neue
Feld `discounts`; die Cloud lief noch auf den Libs von `26.8.20`. Ein Edge auf `26.8.21` schickte
rabattierte Belege mit dem Feld, die Cloud wies sie bei der Validierung ab. Sync **TERMINAL**, kein Retry,
die Operation war weg (ADR 0002, Abschnitt „Das Gate gegen den stillen Fehlschlag"; dort war die Ursache ein vergessenes Lib-Publish, der Pfad „Edge kennt ein Feld, das die Cloud-Libs nicht kennen" ist derselbe). Ein Edge, der **neuer** ist als die Cloud, ist
damit kein Schönheitsfehler, sondern ein Datenverlust-Pfad.

**Warum eine Versionsprüfung kein Sicherheits-Gate sein kann:** `edgeVersion` ist ungeprüfte Selbstauskunft
(cloud ADR 0014, Zeile 26). Ein Gate darauf läuft in dasselbe Argument wie der Outbox-Backlog als
Tagesabschluss-Gate (cloud ADR 0032). Die Versionsprüfung dient der **Erkennung von Drift**, nicht der
Abwehr.

## Datenbasis

Gemessen am 2026-11-15 aus den Git-Tags beider Repos (`git for-each-ref refs/tags`).

| Reihe | Zahl | Zeitraum |
| --- | --- | --- |
| core `v*` (Edge-Release) | 142 Tags; je Monat 13 / 19 / 24 / 18 / 17 / **40** / 11 (Apr, Jun–Nov) | seit 2026-04-01 |
| core `pos-v*` (POS-Release) | 88 Tags; je Monat 11 / 6 / 13 / 10 / 7 / **32** / 9 | seit 2026-04-06 |
| cloud `v*` (Prod-Release) | 51 Tags; je Monat 3 / 22 / 7 / 7 / 8 / 4 (Jun–Nov) | seit 2026-06-12 |
| Releases innerhalb von 14 Tagen nach einem core-`v*`-Tag | Median 12, p90 23, max 28 | |
| Releases innerhalb von 30 Tagen nach einem core-`v*`-Tag | Median 19, p90 39, max 41 | |
| Releases innerhalb von 14 Tagen nach einem cloud-`v*`-Tag | Median 4, p90 7, max 11 | |
| Pausen ohne core-Release | 27 Tage (2026-08-15 → 09-11), 22 Tage (07-09 → 07-27), 56 Tage (04-11 → 06-07) | |
| Edge-Rückstand im Feld | zwei Installationen standen **38** und **31 Tage** auf `v26.8.6` bzw. `v26.8.17`, rund 30 Releases, weil Watchtower still ausfiel | `docs/infrastructure/edge-auto-update-watchtower.md` |
| Schema-Änderungen (`*.schema.ts` in `libs/domains/*/domain`) | 17 / 15 / 16 Commits je Monat (Aug–Okt) | |
| Edge-Migrationen | 3 / 8 / 8 je Monat (Aug–Okt) | |

Was die Zahlen aussagen:

1. **„N Release-Stände" ist als Einheit unbrauchbar.** Eine Woche bringt zwischen 2 und über 10 core-Releases,
   der Oktober allein 40. Ein Fenster von „5 Releases" wären 3 Wochen im ruhigen Sommer und 4 Tage im Oktober.
2. **Der Monatsstand (`YY.MM`) ist die stabile Einheit.** Die Version hat das Format `YY.MM.INDEX`, der Index
   springt im neuen Monat auf 1 zurück (`tools/scripts/bump-version.mjs`). Ein Monatsstand ist also immer ein
   Kalendermonat, unabhängig von der Release-Frequenz.
3. **Schema- und Vertragsänderungen sind der Normalfall:** rund 16 Schema-Commits und 8 Migrationen im Monat.
   Das Fenster hat also nicht zu sagen, ob Brüche vorkommen, sondern wie lange die Cloud sie alten Ständen
   gegenüber abfedert.
4. **Der reale Rückstand war schon einmal über einen Monat und blieb unbemerkt.** Ein Fenster, das kleiner
   ist als dieser Fall, macht aus einem stillen Ausfall einen Sperr-Ausfall.

**Nicht messbar (ehrlich benannt):**

- **Edge-Rückstand im Betrieb.** `cloud_edges.edgeVersion` ist der Pairing-Stand, kein Laufzeitwert. Eine
  belastbare Zahl gibt es erst nach dem ersten Folge-Issue (Heartbeat-`edgeVersion` persistieren). Die 31 und
  38 Tage oben sind zwei zufällig entdeckte Fälle, keine Verteilung.
- **POS-Rückstand.** Es gibt keinen Schreiber für `posClientVersion`, die Cloud sieht keine POS-Version. Die
  Zahl lässt sich nur an den Pilot-Terminals von Hand erheben.
- **Dauer eines Release-Fensters Cloud → Edge.** Die Cloud-Prod-Releases (`v*`) laufen werktäglich im
  Staging (ADR 0034 der Cloud), Prod-Tags kommen 4 bis 8 im Monat. Wie viele Stunden oder Tage zwischen
  „Cloud auf Prod" und „Edge-Image veröffentlicht" liegen, ist nicht erhoben.

## Entscheidung

### 1. Release-Reihenfolge: Cloud → Edge → POS, dauerhaft (Michael, 2026-11-15)

Die Cloud ist zu **älteren Edges und Kassen abwärtskompatibel**, ein Edge ist nie neuer als die Cloud, ein POS
nie neuer als sein Edge. Begründung ist der Vorfall `v26.8.21` oben: Die Cloud muss ein neues Pflicht- oder
Zusatzfeld kennen, bevor der erste Edge es schickt. Die Reihenfolge ist keine Übergangsregel.

Folgen für die Umsetzung (Prüfpunkte der Folge-Issues, hier nicht gebaut):

- Neue Felder im Sync-Vertrag erscheinen erst in der Cloud, dann im Edge, mit eigenem Release je Seite.
- Die Richtung Cloud → Edge (Pull-Payloads an einen **älteren** Edge) ist hier nicht belegt: Ob ein alter Edge
  Felder, die er nicht kennt, toleriert, ist Gegenstand des Kompatibilitätstests (Folge-Issue).

### 2. Mindestversion: von Hand, nie abgeleitet (Michael, 2026-11-15)

Die Mindestversion ist eine **Plattform-Einstellung**, die Michael bewusst anhebt. Sie wird nie automatisch
aus einem Release, einem Tag oder einem Heartbeat abgeleitet. Ein `v*`-Tag belegt einen Build, keinen Rollout
(panary/panary-workbench#214), und `edgeVersion` ist Selbstauskunft.

### 3. Der POS wird nie im laufenden Betrieb gesperrt (Michael, 2026-11-15)

Während einer Schicht gibt es nur einen **Warnhinweis**. Gesperrt wird frühestens beim nächsten **Login** oder
**Schichtstart** und nur gegen die von Hand gesetzte Mindestversion. Ein laufender Verkauf scheitert nie an
der Versionsprüfung. Offline-Betrieb bleibt unberührt: Die Prüfung braucht den Edge, nie die Cloud.

### 4. Die Browser-Strecke (Michael, 2026-11-15)

Zur Strecke „Browser-Client" gehören **Admin-Dashboard** (ausgeliefert von der Cloud), **core-Admin-Client**
und **Setup-Client** (ausgeliefert vom Edge). **Storefront und Beleg-Portal sind ausgenommen:** Sie sind
öffentlich, haben keinen angemeldeten Dauer-Tab, und eine Reload-Pflicht hat dort keinen Sinn.

### Fenster je Strecke

> Einheit ist der Monatsstand `YY.MM`. „M" ist der Monatsstand des
> Referenzteils (bei Edge ↔ Cloud die Cloud, bei POS ↔ Edge der Edge). Ein Rückstand von 2 heißt:
> Der ältere Teil steht auf `M−2` oder neuer. Weil der Index im Monatswechsel zurückspringt, entspricht
> das je nach Stichtag etwa 60 bis 90 Kalendertagen.

| Strecke | Garantie (der neuere Teil trägt den älteren) | Warnung ab | Verhalten bei Überschreitung | Erkennungsort |
| --- | --- | --- | --- | --- |
| Browser ↔ ausliefernder Server | Gleichstand. Es gibt kein Fenster: Ein offener Tab ist nach einem Deploy sofort veraltet. | jede Abweichung | Banner mit Reload-Knopf (Bestand in der Cloud, neu im core-Admin-Client und Setup-Client). Reload-Pflicht nur über die manuelle Mindestversion. | Browser, durch Vergleich der eigenen Version mit `/health` |
| POS ↔ Edge | Der Edge versteht POS-Stände bis `M−2`. | POS steht auf `M−1` oder älter | Warnhinweis in der Schicht. **Keine Sperre im Betrieb.** Login oder Schichtstart nur gegen die manuelle Mindestversion verweigert. | POS (kennt seine Version) gegen die Edge-Version aus `/health`; Edge erfasst die POS-Version im Socket-`auth` |
| Edge ↔ Cloud | Die Cloud versteht Edge-Stände bis `M−2`. Ein Edge neuer als die Cloud ist ein Fehler im Ablauf. | Edge steht auf `M−1` oder älter, oder ist **neuer** als die Cloud | Alarm und Anzeige in der Edge-Verwaltung der Cloud. **Die Cloud sperrt den Sync eines zu alten Edges nie, auch nicht über die manuelle Mindestversion:** Bei einer Mindestversion bekommt der Edge-Admin einen Hinweis, der Sync läuft weiter. | Cloud, aus dem persistierten Heartbeat-`edgeVersion` |

Warum **2 Monatsstände** und nicht 1 oder 3:

- **1 ist zu eng.** Der Watchtower-Ausfall war 31 bis 38 Tage lang unbemerkt. Ein Fenster von einem
  Monatsstand hätte genau diese Edges beim Monatswechsel ausgesperrt, ohne dass jemand vorher gewarnt war.
- **2 deckt diesen Fall ab** und lässt Zeit, den Ausfall nach der Warnung zu beheben, bevor die Garantie
  endet.
- **3 trägt die Rückwärtskompatibilität der Cloud zu lange.** Bei rund 16 Schema-Änderungen im Monat sind das
  etwa 50 Änderungen, die jede einzeln gegen einen alten Stand getestet sein müssten.
- **POS und Edge bekommen dasselbe Fenster,** weil der POS laut panary/panary-workbench#214 nie selbst
  aktualisiert; ein engeres Fenster träfe Geräte, die nicht ohne Hand aktualisieren können.

## Verworfene Alternativen

| Alternative | Warum nicht |
| --- | --- |
| (c) Gleichstand erzwingen, überall | Der POS ist offline-fähig und aktualisiert nicht selbst. Gleichstand heißt: Nach jedem Release steht jede nicht aktualisierte Kasse still. |
| (b) Harte Mindestversion mit automatischer Sperre, abgeleitet aus dem Release | Ein Tag belegt keinen Rollout, `edgeVersion` ist fälschbar, und eine Sperre ist für Terminals, die nicht selbst aktualisieren können, ein Point of no Return. Ein Watchtower-Ausfall sperrte unbemerkt alle veralteten Edges auf einmal. |
| Fenster in „N Release-Ständen" | Unbrauchbare Einheit, siehe Datenbasis 1. |
| Versionsfeld in jedem Sync-Payload | Ändert den geschlossenen Vertrag in jedem Schema, löst aber das Problem nicht: Die Cloud muss den älteren Stand ohnehin verstehen. Die Versionserkennung gehört in Heartbeat und Handshake. |
| Edge-Rückstand aus `cloud_edges.edgeVersion` ablesen | Pairing-Stand, nicht Laufzeit. Vor dem ersten Folge-Issue wäre die Zahl falsch, nicht fehlend. |

## Konsequenzen

- ✅ Jede Strecke hat eine Regel: Rückstand, Verhalten, Erkennungsort. Das „kein Mechanismus" von heute ist
  eine bewusste Zwischenstufe mit festgelegtem Ziel.
- ✅ Ein laufender Verkauf scheitert nie an der Versionsprüfung.
- ⚠️ **Der Mechanismus ist noch nicht gebaut.** Bis die Folge-Issues fertig sind, gilt die Reihenfolge
  Cloud → Edge → POS als Betriebsregel ohne Prüfung. Der Pin-Bump-Ablauf (cloud ADR 0018) bleibt der einzige
  Schutz.
- ⚠️ **Die Garantie „Cloud versteht Edges bis `M−2`" ist eine Zusage, keine Messung.** Der Kompatibilitätstest
  mit alten Edge-Images (Folge-Issue) ist die Voraussetzung, sie wirklich zu geben.
- ⚠️ **Die Selbstauskunft bleibt Selbstauskunft.** Die Prüfung erkennt Drift ehrlicher Edges, nicht Edges, die
  eine falsche Version melden.
- ⚠️ Eine manuelle Mindestversion kann einen Edge oder POS sperren, den niemand aktualisieren kann. Das
  Anheben ist deshalb ein Schritt für Michael, mit vorheriger Drift-Anzeige (Folge-Issue).

## Folge-Issues

Je PR-groß, als Unter-Issues von panary/panary-core#1411 mit blocked-by-Reihenfolge angelegt (Nummern stehen
im Issue). Reihenfolge nach Abhängigkeit:

1. Heartbeat-`edgeVersion` in der Cloud persistieren (cloud) — liefert die erste echte Messung.
2. Versionsvergleich `YY.MM.INDEX` mit Monatsstand-Differenz als geteilte Hilfsfunktion (core, `shared-common`), dazu die additiven Felder `requiredEdgeMinVersion` und `requiredPosMinVersion` in der **Heartbeat-Antwort**, nicht im Sync-Status-Schema (core#1437, Nachtrag unten).
3. Mindestversion je Strecke als Plattform-Einstellung von Hand (cloud, Feature-Flag-Abstimmung nötig).
4. Drift-Anzeige und Alarm für veraltete oder zu neue Edges in der Edge-Verwaltung (cloud).
5. Versions-Handshake POS ↔ Edge: Version im Socket-`auth`, Erfassung am Edge, tote Spalten
   `posClientVersion`/`edgeAppVersion` entweder befüllen oder entfernen (core).
6. `requiredEdgeMinVersion` und `requiredPosMinVersion` verdrahten: erst liefert die Cloud, dann wertet der Edge aus und reicht die POS-Mindestversion weiter (je ein Issue in cloud und core).
7. POS: Warnhinweis in der Schicht, Prüfung bei Login und Schichtstart gegen die Mindestversion (core).
8. Update-Hinweis im core-Admin-Client und Setup-Client (core).
9. Kompatibilitätsgate in der Cloud-CI: Sync-Payloads der letzten zwei Monatsstände aus den publizierten Paketen gegen die aktuellen Validatoren, beide Richtungen (cloud).

### Nachtrag: Umsetzung der geteilten Bausteine (core#1437)

- **Übertragungsweg der Mindestversionen ist die Heartbeat-Antwort** (`syncHeartbeatResponseSchema`,
  `/sync-heartbeat`), nicht `/sync-status`: Der Edge liest die Heartbeat-Antwort schon heute, `/sync-status`
  ruft er nirgends auf. Beide Felder sind optional und höchstens 50 Zeichen lang; ältere Edges lesen die
  Antwort ohne Schemaprüfung und ignorieren sie. `requiredEdgeMinVersion` im Status-Schema bleibt unangetastet.
- **Die Funktionen leben in `@panary/shared-common`** (`libs/shared/common/src/lib/utils/panary-version.ts`):
  `parsePanaryVersion`, `compareVersions`, `monthsBehind(referenz, kandidat)`. Alles, was nicht `YY.MM.INDEX`
  ist, ist `null` („unbekannt"), nie ein Rückstand: `staging-<sha>`, `pr-check`, `smoke`, `0.0.0` und
  gewöhnliches Semver wie `1.2.3` (zweistelliges Jahr verlangt).
- **Vorzeichen von `monthsBehind`:** positiv = der Kandidat liegt hinter der Referenz zurück, negativ = er ist
  **neuer** als die Referenz. Der zweite Fall ist der Datenverlust-Pfad (Edge neuer als die Cloud-Libs) und
  braucht deshalb ein eigenes Zeichen statt eines Betrags. Verglichen wird nur der Monatsstand, nie der Index.
- **Ohne Verhaltensänderung.** Cloud und core nutzen die Bausteine erst in den Folge-Issues, nach dem
  Core-Release der Libs und dem Pin-Bump der Cloud.

### Nachtrag: Client-Version im Handshake (core#1438)

- **`clientVersion` im Socket-`auth`** der Geräteverbindung, gesendet von POS, KDS, Tablet und Kiosk. Der Edge
  liest sie tolerant: fehlend, kein Text oder über 50 Zeichen heißt „unbekannt", nie Abweisung. Ältere POS
  ohne Feld und ältere Edges ohne Kenntnis des Feldes verbinden unverändert, die Release-Reihenfolge
  Cloud → Edge → POS bleibt gedeckt.
- **Ausgabe nur über `device-connections`** (`connectedDevices: { deviceId, clientVersion }[]`), also mit
  Anmeldung und RBAC. Die öffentliche `/health` zeigt höchstens Zähler.
- Die Auswertung (Rückstand in Monatsständen mit `monthsBehind` aus core#1437, Hinweise in den Oberflächen)
  folgt in den Folge-Issues, u. a. core#1439.

### Nachtrag: Update-Hinweis im Admin-Client (core#1439)

- **Teil 1 von 2: nur der Admin-Client.** `UpdateMonitorService` (`apps/admin-client/src/app/core/`) fragt die
  Version des Edge über den bestehenden `EdgeVersionService` (`GET /health`) beim Start, im 60-s-Takt und bei
  jeder Rückkehr in den Tab. Weicht sie von der Build-Version des geladenen Clients ab (beide stammen aus
  derselben Root-`package.json`), zeigt `app-update-banner` einen Hinweis „Neu laden" oder „Später". Reine
  Auskunft, nie eine Sperre.
- **Maßgeblich ist jede Abweichung**, nicht der Monatsrückstand: `isVersionDrift(build, server)` in
  `@panary/shared-common`. Nach dem Neuladen liefert der Edge ohnehin den autoritativen Client. Ist eine Seite
  keine `YY.MM.INDEX`-Version (`staging-<sha>`, `0.0.0`, leer), ist das Ergebnis `false`.
- **Keine Antwort ist kein neuer Zustand.** Antwortet `/health` nicht (der Edge startet im Update gerade neu),
  bleibt der letzte bekannte Stand: Ein gezeigter Hinweis verschwindet nicht, ohne Antwort erscheint keiner.
  „Später" gilt für genau die gemeldete Edge-Version; eine noch neuere zeigt den Hinweis wieder.
- **Setup-Client offen (Plan-Annahme gebrochen).** Der Plan ging davon aus, dass auch der Setup-Client die
  Edge-Version aus `/health` liest. Im Setup-Modus bedient der Edge aber nur `/api/system-info`, `/api/setup`
  und den SPA-Fallback; `/health` gibt es dort nicht, und die Version ist mit core#323 bewusst verborgen. Ohne
  Entscheidung (Version im Setup-Modus freigeben oder dort keinen Hinweis zeigen) setzt dieser Schritt nichts
  um; das Issue bleibt offen.

### Nachtrag: Edge wertet die Mindestversionen aus (core#1440)

- **Speicher:** Zwei Spalten `requiredEdgeMinVersion` und `requiredPosMinVersion` (Text, höchstens 50 Zeichen,
  nullable) an der `cloud-connection` (Edge-Migration `20261116130000_…`, ohne Domain-Import). Gesetzt werden sie
  nur vom Heartbeat; extern gefiltert wie die übrigen Befunde der Cloud.
- **Auswertung** in `runHeartbeat` (`heartbeat-min-versions.ts`), nach einer **erfolgreichen** Antwort, als eigener
  fehler-isolierter Patch: Er wirft nie, zählt nie in `consecutiveHeartbeatFailures` und berührt den Notfall-Modus
  nicht. Geschrieben wird nur bei Änderung.
- **Fehlt ein Feld in einer erfolgreichen Antwort, wird der Wert gelöscht.** Das ist die Aussage „keine
  Mindestversion": Hat Michael sie in der Cloud zurückgenommen, soll der Hinweis verschwinden; eine ältere Cloud
  ohne die Felder verhält sich genauso. Der Cast der Antwort ist ungeprüft, deshalb zählt alles außer einem
  nichtleeren Text bis 50 Zeichen als „keine".
- **Cloud nicht erreichbar: der letzte Wert bleibt.** Ohne Antwort gibt es keinen Aufruf; der Hinweis gilt offline
  weiter. Bestands-Edges haben nach dem Update leere Felder, bis der erste Heartbeat die Werte bringt.
- **Bereitstellung:** `GET /health` (öffentlich) nennt beide Werte als Text, fehlend = keine bekannt. Es sind reine
  Versionsangaben ohne Gerätedaten, die Auth-Lage ändert sich nicht. Der POS liest `requiredPosMinVersion` dort
  (core#1441, siehe Nachtrag unten).
- **Admin-Client:** Die Statuszeile zeigt „Edge unter Mindestversion", wenn die Edge-Version kleiner ist
  (`compareVersions`, volle Version, nicht nur der Monatsstand); nicht vergleichbare Versionen (`staging-<sha>`)
  zeigen nichts. Das Dashboard nennt beide Mindestversionen. Beides reine Auskunft: **der Edge sperrt nichts und
  stoppt den Sync nie.**

### Nachtrag: Prüfung im POS (core#1441)

- **Datenquelle ist der bestehende `/health`-Poll des `ConnectionService`** (60 s). Er liest zusätzlich `version`
  (Edge) und `requiredPosMinVersion` in zwei Signale. Fehlt ein Feld oder ist es leer, wird der Wert `null`, der
  alte Wert bleibt **nicht** stehen: Eine in der Cloud zurückgenommene Mindestversion muss den Login wieder freigeben.
- **Bewertung als reine Funktion** (`evaluatePosVersion`, `libs/shared/data-access/src/lib/services/pos-version-policy.ts`),
  bewusst nicht in `@panary/shared-common`: Das ist ein veröffentlichtes Paket, eine Änderung dort zöge die
  Cloud-Pins mit. Zwei getrennte Aussagen:
  - **Warnung** (`behindEdge`): `monthsBehind(edge, pos) >= 1`, also `M−1` oder älter. Nur ein Streifen oben in der
    App (`app.ts`, eigener Streifen statt Cloud-Banner: Der zeigt genau eine Meldung und würde die
    Versionswarnung verdrängen oder von Offline-Hinweisen verdeckt werden). Der Verkauf läuft weiter.
  - **Sperre** (`belowMinimum`): `compareVersions(pos, requiredPosMinVersion) === -1`, volle Version mit Index, nie
    nur der Monatsstand: Die Mindestversion ist ein exakter Stand.
- **Was nicht prüfbar ist, sperrt und warnt nie:** fehlende Angabe (älterer Edge, noch kein Health-Roundtrip),
  `staging-<sha>`, `0.0.0`, jeder Wert außerhalb von `YY.MM.INDEX`.
- **Wo die Sperre sitzt, genau zwei Stellen:**
  1. **Login** (`LoginComponent.verifyPin`, nach der richtigen PIN und **vor** dem erzwungenen PIN-Wechsel und
     vor jeder Sitzung). Verweigert wird nur ohne offene Kasse des Kassierers: Wer nach dem Inaktivitäts-Logout
     mitten in der Schicht wieder einsteigt, bleibt drin. Die Kasse wird nur nachgeschlagen, wenn überhaupt eine
     Sperre droht, und mit dem Bediener-Token des **soeben** angemeldeten Kassierers (der Edge zeigt am Gerät nur
     die Laden des Token-Inhabers). Scheitert die Abfrage, wird der Login durchgelassen.
  2. **Start der Kassensitzung im Menüweg** (`PosDayActionsService.manageCashSession`, nur im Zweig ohne offene
     eigene Lade). Vor beiden Entscheidungen holt der POS einen frischen `/health`-Stand.
- **Der laufende Verkauf fragt die Version nie.** Die Kassen-Freigabe mitten im Bezahlen und der Outbox-Replay öffnen
  die Kasse über `promptCashSessionAuthorization`, nicht über den Menüweg. Eine Spec liest die Quellen dieser Pfade
  und scheitert, sobald sie die Versionspolitik anfassen.
- **Auslegung für `orders-only`:** Dort gibt es keine Kassensitzung. Wörtlich nach Plan wird jeder Login unter der
  Mindestversion verweigert, auch mitten im Tag. Das ist die Folge der manuellen Mindestversion (eine bewusste
  Handlung in der Cloud) und nicht abgeschwächt.
- **Zeitverzug:** Die Mindestversion erreicht den Edge nur über den Heartbeat (Standard alle 30 Minuten), den POS dann
  über `/health`. Nach dem Setzen in der Cloud gilt sie am POS also erst nach dem nächsten Heartbeat.

## Nachtrag: Update-Status je Kasse über den Heartbeat (#1612)

Die Cloud zeigt je Kasse, ob die Update-Prüfung (#1611) läuft und was sie meldet (panary/panary-cloud#2517). Der Weg
folgt der Selbstauskunft aus cloud ADR 0014 und bleibt wie diese **reine Anzeige**, nie ein Gate (cloud ADR 0032):

1. Der POS sendet seinen Zustand per `create` an den Edge-Service `device-update-status` (nach jeder Prüfung und bei
   jeder Anmeldung am Socket).
2. Der Edge hält ihn **nur im Speicher**, je Tenant und Gerät, höchstens 100 Geräte, und reicht ihn im nächsten
   Heartbeat als Feld `deviceUpdateStatus` weiter. Ein Neustart des Edge leert den Speicher, die Kassen melden sich
   bei der nächsten Anmeldung neu. Ein Eintrag älter als 24 h geht nicht mit.
3. Die Geräte-ID kommt aus der Anmeldung (API-Key), nie aus dem Body. Nur ein Gerät mit Strategie `apiKey` darf
   melden, ein JWT-Mensch nicht, auch nicht mit `deviceId` im Token.

Der Heartbeat darf wegen dieses Felds nie scheitern: Der Sammler fängt jeden Fehler und lässt das Feld weg
(`undefined`), und prüft die Einträge von Hand gegen den Cloud-Vertrag, ohne `validateData` auf dem Heartbeat-Pfad.
Das Feld fehlt bei einem Fehler des Sammlers und wenn keine frische Meldung vorliegt: Wer nichts weiß, stempelt der
Cloud nichts. Eine leere Liste würde dort den alten Stand ersetzen, auch nach jedem Neustart des Edge. Aufbau und Grenzen: [Update-Status der Kassen](../domains/update-status-kassen.md).

## Referenzen

- panary/panary-core#1411 (Entscheidung), panary/panary-workbench#214 (Tag ≠ Rollout)
- ADR 0002 (Library-Publishing, Vorfall `v26.8.21`), cloud ADR 0018 (Schema-Sharing), cloud ADR 0014
  (Selbstauskunft), cloud ADR 0032 (kein Gate auf Selbstauskunft)
- `docs/infrastructure/edge-auto-update-watchtower.md`
