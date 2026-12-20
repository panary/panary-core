---
type: Guide
title: Edge startet nicht ohne Token-Schlüssel — EDGE_TOKEN_ENCRYPTION_KEY
description: Der Edge startet nur mit einem EDGE_TOKEN_ENCRYPTION_KEY von mindestens 8 Zeichen und verschlüsselt damit den Cloud-Token in SQLite; dieser Guide nennt Meldung, Behebung (Installer oder von Hand, ohne den Token zu zerstören), was der Boot-Lauf nachverschlüsselt und meldet, und die Freigabebedingungen für das Release.
tags: [api-edge, security, boot, infra, deployment, cloud-connection]
status: stable
generated: { by: claude-code/sonnet-5.5, at: 2026-12-20T14:10:00.000Z }
sources:
  - { id: issue-1498, resource: 'https://github.com/panary/panary-core/issues/1498', title: 'Edge-Token-Schlüssel auf jede Edge bringen (Teil A)' }
  - { id: issue-1499, resource: 'https://github.com/panary/panary-core/issues/1499', title: 'Edge-Token-Schlüssel erzwingen (Teil B)' }
  - { id: issue-1499-entscheidung, resource: 'https://github.com/panary/panary-core/issues/1499', title: 'Kommentar vom 2026-11-19: A jetzt, C vor Teil B' }
  - { id: boot-guards, resource: apps/api-edge/src/utils/boot-guards.ts, title: 'Boot-Guard assertTokenEncryptionKey' }
  - { id: issue-1508, resource: 'https://github.com/panary/panary-core/issues/1508', title: 'Zustand des Edge-Token-Schlüssels im Heartbeat melden' }
  - { id: heartbeat-token-key, resource: apps/api-edge/src/workers/heartbeat-token-key.ts, title: Heartbeat-Block für den Schlüsselzustand }
  - { id: install-sh, resource: tools/hosting/get.panary.cloud/install.sh, title: Edge-Installationsskript }
  - { id: boot-migration, resource: apps/api-edge/src/utils/cloud-token-boot-migration.ts, title: Boot-Lauf für den cloudToken }
  - { id: cipher, resource: apps/api-edge/src/utils/cloud-token-cipher.ts, title: AES-256-GCM-Cipher für den cloudToken }
---

# Edge startet nicht ohne Token-Schlüssel — `EDGE_TOKEN_ENCRYPTION_KEY`

Schwester-Guide zu [Edge startet nicht — `FEATHERS_SECRET`](edge-feathers-secret-pflicht.md). Seit
[#1499](https://github.com/panary/panary-core/issues/1499) (Teil B) gilt dasselbe wie dort: **Ohne gültigen Schlüssel
startet der Edge nicht.** Der Guard `assertTokenEncryptionKey` läuft in `main.ts` direkt nach dem
`FEATHERS_SECRET`-Guard, vor jeder Modus-Entscheidung, auch vor dem Setup-Modus, und wirkt unbedingt.
Davor, mit Teil A ([#1498](https://github.com/panary/panary-core/issues/1498)), startete der Edge ohne Schlüssel und warnte
nur.

## Symptom

Der Container läuft an und beendet sich sofort; die Restart-Policy startet ihn in wachsenden Abständen neu. Im Log
steht **eine** Zeile mit der Ursache (Wert nie, nur Länge):

```
Fatal error during startup: EDGE_TOKEN_ENCRYPTION_KEY ist nicht gesetzt — der Edge startet ohne Schluessel
fuer den Cloud-Token nicht. Behebung (Normalfall, Edge war noch nie verschluesselt): Installer erneut
ausfuehren (`curl -fsSL https://get.panary.cloud | sudo bash`) …
```

| Meldung enthält | Bedeutung |
| --- | --- |
| `ist nicht gesetzt` | Umgebungsvariable fehlt oder ist leer |
| `ist zu kurz (n Zeichen, mindestens 8 noetig)` | unter 8 Zeichen |

```bash
docker logs panary-edge 2>&1 | grep -i EDGE_TOKEN_ENCRYPTION_KEY
```

Die Schwelle ist die des Ciphers (8 Zeichen), nicht 32: **Ein vorhandener Schlüssel mit 8 bis 31 Zeichen bleibt gültig**
und startet den Edge (Boot-Warnung `bootstrap.token_key_weak`). Gemessen wird die rohe Länge, ohne Trimmen, weil der
Cipher den Schlüssel aus dem rohen Wert ableitet.

## Was der Schlüssel schützt

`cloud-connection.cloudToken` ist das Zugangstoken des Edge zur Cloud. Mit gesetztem Schlüssel liegt es als
`enc:v1:<iv>:<ciphertext>:<tag>` (AES-256-GCM) in SQLite, ohne Schlüssel im Klartext. Der Schlüssel schützt
damit gegen den Abfluss von Datenbank oder Backup, **nicht** gegen Zugriff auf das laufende Gerät: Er liegt
als Klartext in der `.env` neben der Compose-Datei. Das ist eine Zwischenstufe bis zum OS-Keystore
([#413](https://github.com/panary/panary-core/issues/413)). Hintergrund: ADR 0109 in panary/panary-cloud.

## Wie der Schlüssel auf die Edge kommt

| Weg | Verhalten |
| --- | --- |
| Erstinstallation per `install.sh` | erzeugt `openssl rand -base64 32` (44 Zeichen), schreibt ihn in die `.env` **und** reicht ihn im Compose-Dienst `panary-edge` durch |
| Erneuter Installer-Lauf, `.env` ohne Schlüssel | erzeugt ihn nach, schreibt Compose neu, `docker compose up -d` startet den Container mit Schlüssel |
| Erneuter Installer-Lauf, `.env` mit Schlüssel | **ersetzt ihn nie** — auch nicht, wenn er kürzer als 32 Zeichen ist (dann nur ein Hinweis). Einzige Ausnahme: unter 8 Zeichen lehnt der Edge den Wert ab und verschlüsselt nichts damit, dort erzeugt der Installer einen neuen |
| Tests (`vitest.config.mts`) und Smoke-Test (`smoke-edge-image.sh`) | setzen einen festen Test- bzw. je Lauf neuen Schlüssel; der Smoke-Test prüft zusätzlich, dass ein Container ohne Schlüssel mit der Guard-Meldung endet |
| `tools/docker/docker-compose.edge.yml` und `…edge.dev.yml` | verlangen `FEATHERS_SECRET` und `EDGE_TOKEN_ENCRYPTION_KEY` aus Shell oder `.env` (`${…:?}`); kein fester Wert im Repo (seit Teil A, Teil B ändert sie nicht) |
| Watchtower-Update ohne Installer-Lauf | **bringt keinen Schlüssel** — Watchtower tauscht nur das Image, `.env` und Compose bleiben unberührt. Seit Teil B steht der Edge dann nach dem Update still (siehe [Release-Freigabe](#release-freigabe)) |

🚨 **Ein neuer Schlüssel zerstört Daten**, anders als beim `FEATHERS_SECRET`: Der bereits verschlüsselte Token
wäre unlesbar, der Edge müsste neu gekoppelt werden. Deshalb ersetzt der Installer einen vorhandenen Wert nie
und erzeugt nur, wenn gar keiner da ist. Der Schlüssel gehört in jedes Backup der `.env`.

## Was der Edge beim Boot tut

Nach dem Guard läuft `apps/api-edge/src/utils/cloud-token-boot-migration.ts` einmal je Boot, **vor** Bootstrap-Resume und
Sync-Scheduler (sonst könnte die Token-Rotation des Heartbeats einen frischen Token mit dem hier gelesenen
alten überschreiben). Er wirft nie; Schlüssel und Token stehen nie im Log. Der Cipher selbst schreibt seit Teil B nie mehr Klartext: `encryptCloudToken` wirft ohne Schlüssel, Lesen reicht einen Klartext-Token ohne `enc:`-Prefix weiter (Bestands-DB vor der Nachverschlüsselung).

| Zustand | Ergebnis | Log-Event |
| --- | --- | --- |
| Klartext-Token, Schlüssel gesetzt | wird verschlüsselt zurückgeschrieben | `bootstrap.token_encrypted` (info) |
| Verschlüsselter Token, Schlüssel passt | Probe-Entschlüsselung, keine Änderung | — |
| Verschlüsselter Token, **falscher** Schlüssel | **kein** Klartext-Fallback, nichts verändert | `bootstrap.token_key_mismatch` (error) |
| Schlüssel mit 8–31 Zeichen | wird benutzt, nicht ersetzt | `bootstrap.token_key_weak` (warn) |
| Schlüssel fehlt | im Betrieb unerreichbar (der Guard hat den Boot vorher beendet); der Lauf fasst nichts an | `bootstrap.token_key_missing` (error) |

```bash
docker logs panary-edge 2>&1 | grep -E 'token_key_(missing|mismatch|weak)|token_encrypted'
```

## Behebung

**Schlüssel fehlt oder ist zu kurz, es gab nie einen** (Normalfall, Klartext-Token oder noch nicht gekoppelt):
Installer erneut ausführen. Er ist idempotent, erzeugt den Schlüssel nach und startet den Container neu; der nächste
Boot verschlüsselt den Token.

```bash
curl -fsSL https://get.panary.cloud | sudo bash
```

Von Hand, wenn der Installer nicht in Frage kommt: `EDGE_TOKEN_ENCRYPTION_KEY=<Wert>` (z. B. aus
`openssl rand -base64 32`) in die `.env` neben der Compose-Datei eintragen, `docker compose up -d`.

🚨 **Gab es schon einmal einen Schlüssel** (Backup der `.env`, Vorgänger-Installation) und liegt der Token
verschlüsselt in der Datenbank (`enc:v1:`-Prefix in `cloud-connection`): den **ursprünglichen** Schlüssel eintragen.
Ein neuer macht den Token unlesbar, der Boot-Lauf meldet dann `bootstrap.token_key_mismatch`, und nur ein Re-Pairing der
Edge hilft.

**Falscher Schlüssel** (Fehler `bootstrap.token_key_mismatch`, der Edge startet, erreicht die Cloud aber nicht): den
**ursprünglichen** Schlüssel aus einem Backup der `.env` wieder eintragen und `docker compose up -d` ausführen. Ist er
verloren, hilft nur ein Re-Pairing.

## Release-Freigabe

Der Guard bricht jeden Edge ab, der ohne Schlüssel startet. Das ist auf einer Kasse ein Ausfall, deshalb ist die
Reihenfolge Teil der Entscheidung, nicht der Technik:

- Der Guard ist gemergt ([#1499](https://github.com/panary/panary-core/issues/1499)), aber **nicht ausgeliefert**. Erst ein `v*`-Release
  bringt ihn per Watchtower auf die Edges; das Release gibt Michael frei.
- **Vorher** muss die Cloud keine Edge mehr mit `tokenKey: missing` zeigen, oder eine ausdrücklich beschlossene Frist
  ist abgelaufen (Entscheidung vom 2026-11-19, siehe unten). Edges, die nie ein Installer-Lauf erreicht hat, melden
  `missing` (nur dann, wenn ihr Heartbeat den Klartext-Token noch lesen kann, siehe „Sichtbarkeit in der Cloud").
- Der Sichttest zu Teil A ([#1507](https://github.com/panary/panary-core/issues/1507)) belegt den Feld-Rollout des Schlüssels
  und die Nachverschlüsselung; er muss vor dem Release abgeschlossen sein.

## Feld-Edges ohne Installer-Lauf — Entscheidung vom 2026-11-19

Edges, die seit dem Update nur per Watchtower laufen, haben **keinen** Schlüssel und bekommen keinen, solange
niemand den Installer ausführt. Michael hat am 2026-11-19 im Kommentar zu
[#1499](https://github.com/panary/panary-core/issues/1499) entschieden: **A jetzt, C vor Teil B.**

- **A** (Teil A, [#1498](https://github.com/panary/panary-core/issues/1498)): Der Edge startet weiter, warnt aber
  laut mit dem Behebungsweg im Container-Log. Kein Zwang. Ein erzwingender Guard im selben Release wäre ein
  Kassenausfall auf jeder Feld-Edge ohne neuen Installer-Lauf gewesen.
- **C** ([#1508](https://github.com/panary/panary-core/issues/1508), dieser Stand): Die Edge meldet den Zustand
  ihres Schlüssels im Heartbeat, die Cloud zeigt, welche Edges noch ohne Schlüssel laufen. Erst mit dieser Messung,
  oder nach einer ausdrücklich beschlossenen Frist, darf der Guard von #1499 **ausgeliefert** werden (gemergt ist er).
- Schlüssel mit 8 bis 31 Zeichen bleiben gültig und werden nie ersetzt. Sie gelten nur als `weak`.

## Sichtbarkeit in der Cloud

Jeder Heartbeat trägt `tokenKey: 'missing' | 'weak' | 'ok'`
([`workers/heartbeat-token-key.ts`](../../apps/api-edge/src/workers/heartbeat-token-key.ts), abgeleitet aus
`getTokenKeyStatus()`): `missing` unter 8 Zeichen, `weak` unter 32, sonst `ok`.

- **Nur der Zustand.** Weder der Schlüssel noch seine Länge noch ein Hash verlassen die Edge.
- **Ungeprüfte Selbstauskunft.** Eine Edge kann auch `ok` behaupten. Der Wert ist ein Messwert für die Freigabe von #1499 und kein
  Gate: Er sperrt und gibt nichts frei.
- **Failure-Isolation.** Der Helper wirft nie und liefert im Zweifel `{}`, denn ein Fehler im Heartbeat zählt zu den
  drei Fehlversuchen bis zum Notfall-Modus der Edge.
- **Kein Laufzeit-Gate, keine Reihenfolge.** Das Feld ist optional im Schema. Die Cloud liest Heartbeat-Felder aus
  dem rohen Body und verwirft unbekannte still. Core und Cloud dürfen deshalb in beliebiger Reihenfolge gemergt
  werden, einen Pin-Bump braucht es nicht.
- **Alt-Edges senden das Feld nie.** Ob Feld-Edges den Stand wirklich ziehen, zeigt erst der Rollout eines
  `v*`-Release.

Zwei Fälle melden sich gar nicht: Ein **anderer Schlüssel** als beim Verschlüsseln (`mismatch`) und ein
**verschlüsselter Token bei fehlendem Schlüssel** lassen `decryptCloudToken` im Heartbeat werfen, bevor der Body
entsteht. Nach drei Fehlschlägen greift der Notfall-Modus, in der Cloud erscheinen solche Edges als stumm bzw.
„unbekannt/veraltet", nicht als `missing`. `missing` zählt also nur Edges mit Klartext-Token. Ein vierter Wert im
Heartbeat wäre wirkungslos.

## Nicht abgedeckt

- Backups von vor der Nachverschlüsselung enthalten den Klartext-Token weiter.
- Der Boot-Abbruch selbst (Aufruf in `main.ts`) ist nicht als Einheitentest abgedeckt, nur der Guard und der Smoke-Test des
  Images (`smoke-edge-image.sh`, dritter Lauf) in der CI.
- Lokale Entwickler-`.env`-Dateien: Wer `nx serve api-edge` ohne Schlüssel startet, wird jetzt abgewiesen und trägt ihn ein.
- Von Hand gepflegte `.env`-Dateien: Der Installer schreibt die `.env` bei jedem Lauf neu; Zeilen, die er
  nicht kennt, gehen dabei verloren (unverändert seit jeher).
- Die Live-Kopie von `install.sh` auf get.panary.cloud wird erst nach dem Merge nachgezogen
  (`scripts/installer-drift.spec.mjs` vergleicht sie mit dem Repo).
