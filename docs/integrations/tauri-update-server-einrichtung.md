---
type: Guide
title: Tauri Update-Server-Einrichtung
description: 'Einrichtung des Tauri-Auto-Update-Systems für Windows und macOS: Ed25519-Signatur-Schlüsselpaar, Apple-Signing und Notarisierung, GitHub-Actions-Release-Workflow mit latest.json und Update-Prüfung samt Installation in der POS-App.'
tags: [tauri, pos, updater, release]
status: stable
generated: { by: claude-code/historic, at: 2025-03-28T00:00:00Z }
---

# Tauri Auto-Update — Einrichtung & Release-Prozess

> **Geltungsbereich: Windows und macOS.** Seit panary/panary-core#1229 bekommt auch das
> Apple-Silicon-Bundle Updater-Artefakte (`.app.tar.gz` + `.sig`), und `latest.json` trägt neben
> `windows-x86_64` die Schlüssel `darwin-aarch64` und `darwin-aarch64-app`. Voraussetzung ist
> Developer-ID-Signatur und Notarisierung, eingerichtet nach
> [§ macOS](#macos-signing-und-notarisierung-einrichten). Entscheidung:
> [ADR 0068](../adr/0068-macos-pos-signing-notarisierung-updater.md).

## Architektur-Übersicht

```
Tag-Push (pos-v2026.x.x)
  → GitHub Actions Workflow
    → Angular Build (Production)
    → Tauri Build (NSIS-Installer, signiert)
    → latest.json generiert (Update-Manifest)
  → GitHub Release erstellt
    → Panary POS_2026.x.x_x64-setup.exe
    → Panary POS_2026.x.x_x64-setup.nsis.zip
    → Panary POS_2026.x.x_x64-setup.nsis.zip.sig
    → latest.json

Tauri-App (installiert beim Kunden)
  → Prüft alle 30 Min: GET https://github.com/panary/panary-core/releases/latest/download/latest.json
  → Vergleicht Version → zeigt Update-Badge auf Login-Seite und Status in den Einstellungen (Info → Updates)
  → Benutzer klickt "Aktualisieren & Neustarten"
    → Download + Signatur-Prüfung + Installation + Neustart
```

---

## Voraussetzungen

- **Rust** (stable, >= 1.77.2): https://rustup.rs
- **Tauri CLI** v2: `pnpm add -w -D @tauri-apps/cli`
- **pnpm** als Paketmanager
- **GitHub Repository**: `panary/panary-core` (öffentlich)

---

## 1. Schlüsselpaar generieren (einmalig)

Das Tauri-Update-System verwendet Ed25519-Signaturen. Jedes Release wird signiert, die App prüft die Signatur vor der Installation.

```bash
cd panary-core/apps/pos-client
pnpm tauri signer generate -w ~/.tauri/panary-pos.key
```

**Ausgabe:**
- **Private Key**: `~/.tauri/panary-pos.key` (NIEMALS committen!)
- **Public Key**: wird in der Konsole angezeigt (langer Base64-String)
- **Passwort**: wird abgefragt — sicher aufbewahren

### Public Key eintragen

Den angezeigten Public Key in `apps/pos-client/src-tauri/tauri.conf.json` eintragen:

```json
"plugins": {
  "updater": {
    "endpoints": [
      "https://github.com/panary/panary-core/releases/latest/download/latest.json"
    ],
    "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbm... <HIER DEN PUBLIC KEY EINFÜGEN>"
  }
}
```

---

## 2. GitHub Secrets konfigurieren

Im Repository unter **Settings → Secrets and variables → Actions** zwei Secrets anlegen:

| Secret | Wert |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Inhalt der Datei `~/.tauri/panary-pos.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Das Passwort, das bei der Generierung gewählt wurde |

**Private Key auslesen:**

```bash
cat ~/.tauri/panary-pos.key
```

Den gesamten Inhalt (inkl. `-----BEGIN PRIVATE KEY-----` und `-----END PRIVATE KEY-----`) als Secret speichern.

---

## 3. Release-Prozess

### Version bumpen

Die Version in `apps/pos-client/src-tauri/tauri.conf.json` ist die **Source of Truth**:

```json
{
  "version": "2026.4.0"
}
```

Die in der App angezeigte Version (`APP_CONFIG.appVersion`) liest `apps/pos-client/src/app/app.config.ts` aus
`version` der **Root-`package.json`**, nicht aus `tauri.conf.json`. Beide müssen deshalb gemeinsam gebumpt werden;
`pnpm version:bump` (`tools/scripts/bump-version.mjs`) schreibt beide in einem Schritt. Einen eigenen Versionstext im
Login-Template gibt es nicht mehr: Der Login zeigt `appVersion` nur im Footer links unten (panary/panary-core#1169).

### Tag erstellen und pushen

```bash
git add -A
git commit -m "Release Panary POS v2026.4.0"
git tag pos-v2026.4.0
git push origin main --tags
```

### Automatischer Workflow

Der Push des Tags `pos-v2026.4.0` löst den Workflow `.github/workflows/release-pos.yml` aus:

1. Angular-App wird für Production gebaut
2. Tauri baut den NSIS-Installer und signiert ihn
3. `latest.json` wird automatisch generiert
4. Ein GitHub Release wird erstellt mit allen Artefakten
5. Der Job `release-sbom` hängt die Stückliste an dasselbe Release

### Release prüfen

Unter https://github.com/panary/panary-core/releases sollte das neue Release erscheinen mit:
- `Panary POS_2026.4.0_x64-setup.exe` — der Installer
- `Panary POS_2026.4.0_x64-setup.nsis.zip` — das Update-Paket
- `Panary POS_2026.4.0_x64-setup.nsis.zip.sig` — die Signatur
- `latest.json` — das Update-Manifest
- `panary-pos-2026.4.0.cdx.json` — die CycloneDX-Stückliste (npm und Cargo), angehängt vom Job `release-sbom` ([ADR 0051](../adr/0051-stueckliste-je-release-cyclonedx.md#pos-paket-pos-v-core421))

---

## 4. Update-Verhalten in der App

### Automatische Prüfung

Der `UpdateService` (`libs/shared/data-access-updater`) prüft:
- **Erster Check**: 5 Sekunden nach dem App-Start
- **Danach**: alle 30 Minuten
- **Von Hand**: über die Karte „Updates“ in den Einstellungen (siehe unten)

Beide Netzwerkzugriffe haben ein Zeitlimit, weil `tauri-plugin-updater` 2.14.1 sonst keines setzt und eine hängende
Verbindung jede weitere Prüfung bis zum Neustart blockiert hätte: **30 s** für `check()` (auch der zweite
`check()` innerhalb der Installation), **10 min** für den Download.

### Zustand und Fehlerklassen

Der Service hält als Signale fest: installierte Version (aus Tauri, `plugin:app|version`), Zeitpunkt der letzten
Prüfung, Zeitpunkt der letzten **erfolgreichen** Prüfung (überlebt den Neustart, `localStorage`-Schlüssel
`pos_update_last_success`), das Ergebnis und bei einem Fehler Phase, Klasse und Rohmeldung.

| Ergebnis           | Bedeutung                                              |
| ------------------ | ------------------------------------------------------ |
| `up-to-date`       | Prüfung erfolgreich, kein neueres Release              |
| `update-available` | Prüfung erfolgreich, neuere Version gefunden           |
| `error`            | Prüfung oder Installation gescheitert                  |
| `unsupported`      | Browser oder Android-Wrapper: kein Tauri-Updater       |

Der Updater reicht Fehler nur als Text (`Error::to_string()`) an JavaScript. `classifyUpdaterError` ordnet ihn
nach dem Wortlaut von `tauri-plugin-updater` 2.14.1 ein; die Rohmeldung bleibt immer erhalten:

| Klasse              | Beispiel der Meldung                                                    |
| ------------------- | ----------------------------------------------------------------------- |
| `network`           | `error sending request for url (…)`, `error decoding response body`    |
| `release-not-found` | `Could not fetch a valid release JSON from the remote`, kaputtes JSON   |
| `platform`          | ``the platform `windows-x86_64` was not found …``                       |
| `signature`         | `The signature verification failed`, Minisign-/Base64-Fehler            |
| `install`           | jeder andere Fehler beim Herunterladen und Installieren (nach Phase)    |
| `unknown`           | nicht erkannter Fehler bei der Prüfung                                  |

`install` ergibt sich aus der **Phase**, nicht aus dem Text: Dateifehler sind im Plugin `transparent` und unter
deutschem Windows lokalisiert. `network` sagt allein nicht, ob DNS, TLS, Proxy oder Zeitüberschreitung schuld ist, denn
reqwest lässt die Fehlerkette im `Display` weg; die Ursache steht im nächsten Abschnitt. ⚠️ Die Texte hängen am Plugin: Bei jedem Bump von
`tauri-plugin-updater` die Fixtures in `update-error.spec.ts` gegen die neue `src/error.rs` prüfen.

### Ursache eines Netzwerkfehlers

Bei der Klasse `network` fragt der `UpdateService` einmal den Rust-Befehl `diagnose_update_endpoint`
(`apps/pos-client/src-tauri/src/update_diagnose.rs`). Er liest den **ersten Updater-Endpoint aus der Konfiguration**
(nie aus einem JS-Parameter), schickt denselben GET mit 30 s Zeitlimit, in derselben TLS-Variante wie das Plugin (rustls
mit ring-Provider und Plattform-Verifier) und mit System-Proxy, und gibt `{ ok, status, chain }` zurück. Die Kette
entsteht aus `Error::source()`, höchstens 8 Stufen zu je 300 Zeichen. Er lädt nichts herunter.

`deriveNetworkCause` leitet daraus die Ursache ab:

| Ursache           | Erkennung in der Kette (Auszug)                                                     |
| ----------------- | ----------------------------------------------------------------------------------- |
| `http-status`     | Der Endpoint antwortet, aber nicht mit 2xx                                          |
| `proxy`           | `proxy`, `tunnel`, `socks`                                                          |
| `tls`             | `certificate`, `tls`, `handshake`, `invalid peer`                                   |
| `timeout`         | `timed out`, `timeout`, `os error 10060`                                            |
| `dns`             | `dns error`, `failed to lookup address`, `no such host`, `os error 11001`           |
| `connect-refused` | `connection refused`, `actively refused`, `os error 61/111/10061`                   |
| `unknown`         | alles andere, auch eine Kette ohne Treffer (z. B. `Network is unreachable`)         |

Die Karte zeigt „Fehler: Netzwerk · DNS“ und darunter Rohmeldung und Kette. Die Ursache kommt **nachträglich**: Der
Befehl hält die Prüfung nicht auf, und scheitert er selbst, bleibt die Anzeige bei „Netzwerk“. Die Zeile
`[update] Netzwerkursache: dns (… > …)` steht ebenfalls in der Logdatei.

⚠️ **Grenzen.** Antwortet der Endpoint beim Nachprüfen, war der Fehler flüchtig: Es gibt keine Ursache, die Karte bleibt bei „Netzwerk“. Die Kette in der Logdatei kann Proxy-Adressen enthalten. Die Ursache stammt aus einem **eigenen** Request des Befehls, nicht aus dem des Plugins. Ein Proxy mit
Anmeldung ist ohne Kundenumgebung nicht nachstellbar, und der Befehl prüft nur den Endpoint, nicht die Download-URL des
Installers (Umleitung auf `objects.githubusercontent.com`). `reqwest` ist direkte Abhängigkeit von `src-tauri` mit genau
den Features, die `tauri-plugin-updater` schon einschaltet (`rustls-no-provider`, `system-proxy`), damit `Cargo.lock`
keine neue Crate-Version bekommt: Bei einem Bump des Plugins die Feature-Liste dort gegenlesen.

### Benutzer-Interaktion

**Einstellungen → Info → Updates.** Den Status sieht jeder: installierte Version, letzte Prüfung (relativ und
absolut), Ergebnis, bei einem Fehler die Klasse und die Rohmeldung. „Jetzt nach Updates suchen“ und „Installieren
und neu starten“ gibt es nur für `UPDATE_CHECK_ALLOWED_ROLES` (Owner, Filialleitung, Technik, ohne zusätzliche PIN).
Die Rolle kommt aus dem frisch vom Edge geladenen Profil; solange es fehlt, bleibt der Status sichtbar, die Knöpfe
fehlen. Die Sperre schützt vor versehentlichem Bedienen, nicht vor Absicht: Das Update ist signiert.

**Hinweis im laufenden Betrieb.** Ein dezenter Punkt sitzt am „Mehr“-Knopf der Navigation und am Eintrag
„Einstellungen“ im Menü. Er erscheint

- sofort, wenn ein Update gefunden wurde,
- bei einem Fehler erst, wenn die letzte erfolgreiche Prüfung älter als 24 h ist oder fehlt. Ein kurzer Netzaussetzer
  trägt so keinen Dauerpunkt.

Er unterbricht den Verkauf nicht, es gibt keinen Dialog.

**Login-Seite.** Wenn ein Update verfügbar ist, erscheint dort ein dezenter Amber-Badge:

```
[v2026.4.0 verfügbar] [Aktualisieren & Neustarten]
```

- Der Benutzer wird **nicht** durch Popups oder erzwungene Neustarts unterbrochen
- Hier darf **jeder** ein gefundenes Update installieren (Michaels Entscheidung, core#1611)
- Klick auf "Aktualisieren & Neustarten" lädt das Update herunter, installiert es und startet die App neu
- Scheitert die Installation, steht „Installation fehlgeschlagen“ neben dem Knopf (Details in den Einstellungen)

Das Auto-Update bleibt **Erkennen plus Bestätigen**, es installiert nie still.

### Logzeilen

Jede Prüfung schreibt eine Zeile in die [POS-Logdatei](../architecture/pos-logdatei.md), ohne Fehlerobjekt, nur mit
Phase, Klasse und Meldung:

```
[update] Prüfung abgeschlossen: up-to-date
[update] Prüfung abgeschlossen: update-available (26.12.6)
[update] Prüfung fehlgeschlagen (network): error sending request for url (https://github.com/…)
[update] Installation fehlgeschlagen (install): …
[update] Netzwerkursache: dns (error sending request … > client error (Connect) > dns error)
```

### Kein Update-Server nötig

Da das Repository öffentlich ist, nutzt die App direkt die GitHub Releases API. Die URL:

```
https://github.com/panary/panary-core/releases/latest/download/latest.json
```

liefert immer das Manifest des neuesten Releases.

---

## 5. Manueller Build (ohne Release)

Für lokale Tests oder manuelle Builds ohne Release:

```bash
cd panary-core
pnpm nx build pos-client --configuration=production
cd apps/pos-client
pnpm tauri build
```

Der Installer liegt dann unter `apps/pos-client/src-tauri/target/release/bundle/nsis/`.
Auf einem Mac entstehen stattdessen `bundle/macos/*.app` und `bundle/dmg/*.dmg` — der
Angular-Build muss dort vorher separat laufen (`pnpm nx build pos-client --configuration=production`),
weil `beforeBuildCommand` bewusst leer ist.

Alternativ kann der bestehende Workflow `build-pos.yml` manuell über GitHub Actions ausgelöst werden (Workflow Dispatch). Er baut beide Plattformen und legt die Artefakte als Workflow-Artifacts ab, ohne ein Release zu erzeugen.

---

## macOS-Signing und Notarisierung einrichten

Einmalig, von Michael. Ohne diese Schritte bricht `release-macos` (und der macOS-Job von
`build-pos.yml`) mit `Apple-Signing nicht eingerichtet` ab — gewollt, damit kein unsigniertes
Bundle ins Manifest kommt ([ADR 0068](../adr/0068-macos-pos-signing-notarisierung-updater.md)).

**Bei Apple**

1. Apple Developer Program abschließen (99 USD/Jahr) und warten, bis es aktiv ist.
2. Team-ID ablesen: developer.apple.com → Membership (10 Zeichen).
3. Zertifikat **Developer ID Application** anlegen, am einfachsten in Xcode → Settings →
   Accounts → Manage Certificates → + → Developer ID Application.
4. In der Schlüsselbundverwaltung Zertifikat **mit** privatem Schlüssel als `.p12` exportieren,
   mit eigenem Exportpasswort.
5. `base64 -i zertifikat.p12 | pbcopy`
6. Identität ablesen: `security find-identity -v -p codesigning`, z. B.
   `Developer ID Application: Michael Ratke (ABCDE12345)`.
7. App-spezifisches Passwort anlegen: account.apple.com → Anmeldung und Sicherheit.

**In Bitwarden** (Projekt der `TAURI_SIGNING_*`-Einträge, lesbar für den Machine-Account hinter
`BW_ACCESS_TOKEN`):

| Eintrag | Inhalt | Kommt im Job an als |
|---|---|---|
| `POS_APPLE_CERTIFICATE` | Base64 der `.p12` (Schritt 5) | `APPLE_CERTIFICATE` |
| `POS_APPLE_CERTIFICATE_PASSWORD` | Exportpasswort (Schritt 4) | `APPLE_CERTIFICATE_PASSWORD` |
| `POS_APPLE_SIGNING_IDENTITY` | voller Name (Schritt 6) | `APPLE_SIGNING_IDENTITY` |
| `POS_APPLE_ID` | E-Mail der Apple-ID | `APPLE_ID` |
| `POS_APPLE_PASSWORD` | App-spezifisches Passwort (Schritt 7) | `APPLE_PASSWORD` |
| `POS_APPLE_TEAM_ID` | Team-ID (Schritt 2) | `APPLE_TEAM_ID` |

**In GitHub** je Eintrag die Bitwarden-Secret-ID als Repo-Variable (keine Geheimnisse):

```bash
gh variable set BWS_ID_POS_APPLE_CERTIFICATE --repo panary/panary-core --body <uuid>
# ebenso BWS_ID_POS_APPLE_CERTIFICATE_PASSWORD, _SIGNING_IDENTITY, _ID, _PASSWORD, _TEAM_ID
```

**Prüfen ohne Release:** `build-pos.yml` per Dispatch starten. Der macOS-Job signiert,
notarisiert und prüft mit `codesign`, `stapler validate` und `spctl`. Die Updater-Artefakte und
den `darwin-aarch64`-Eintrag zeigt erst ein `pos-v*`-Release.

**Lokal auf dem Mac** braucht `pnpm tauri build` seitdem `TAURI_SIGNING_PRIVATE_KEY` oder
`--config '{"bundle":{"createUpdaterArtifacts":false}}'` — wie unter Windows.

---

## 6. Troubleshooting

### Signatur-Mismatch

**Symptom:** Update-Download schlägt mit Signatur-Fehler fehl.

**Ursache:** Der Public Key in `tauri.conf.json` stimmt nicht mit dem Private Key überein, mit dem signiert wurde.

**Lösung:**
- Prüfen, ob `TAURI_SIGNING_PRIVATE_KEY` in GitHub Secrets korrekt ist
- Prüfen, ob der `pubkey` in `tauri.conf.json` zum gleichen Schlüsselpaar gehört

### CSP-Fehler

**Symptom:** Update-Check schlägt fehl, Konsole zeigt CSP-Fehler.

**Lösung:** In `tauri.conf.json` prüfen, ob `connect-src` die GitHub-Domains enthält:
```
https://github.com https://*.github.com https://*.githubusercontent.com
```

### Update wird nicht erkannt

**Symptom:** App zeigt kein Update an, obwohl ein neues Release existiert.

**Prüfschritte:**
1. Ist die Version in `tauri.conf.json` des Releases **höher** als die installierte Version?
2. Ist `latest.json` im GitHub Release vorhanden?
3. Ist die URL `https://github.com/panary/panary-core/releases/latest/download/latest.json` erreichbar?
4. Hat der Installer Netzwerkzugriff (Firewall)?

### Update im Browser-Dev-Modus

Im Browser-Entwicklungsmodus (`nx serve pos-client`) ist der UpdateService inaktiv — er prüft `__TAURI_INTERNALS__` und überspringt alle Operationen, wenn die App nicht in Tauri läuft.

---

## 7. App-Name „Panary Terminal“ (seit panary/panary-core#1106)

Bis `pos-v26.10.33` hieß die App `Panary — Terminal`. Seit #1106 tragen `productName` und Fenstertitel
in `apps/pos-client/src-tauri/tauri.conf.json` den Namen `Panary Terminal`, ohne Gedankenstrich
(Regel: `.claude/rules/code-style.md` §9.2). Michael hat die Umbenennung trotz der folgenden Folgen
freigegeben (2026-10-26). Der `identifier` `de.panary.pos` bleibt unverändert.

### Was die Umbenennung auf Windows auslöst

Tauris NSIS-Vorlage (`tauri-bundler`, `installer.nsi`) leitet drei Dinge aus `PRODUCTNAME` ab:

| Wert | Bisher | Neu |
|---|---|---|
| Uninstall-Schlüssel | `…\CurrentVersion\Uninstall\Panary — Terminal` | `…\CurrentVersion\Uninstall\Panary Terminal` |
| Schlüssel, unter dem der Installer die vorige Installation sucht (`MANUPRODUCTKEY`) | `…\Panary — Terminal` | `…\Panary Terminal` |
| Standard-Installationsordner (`installMode: perMachine`) | `C:\Program Files\Panary — Terminal` | `C:\Program Files\Panary Terminal` |

Das erste Update auf den neuen Namen, ob über den Updater oder als Installer von Hand, findet die alte
Installation deshalb nicht. Es installiert **zusätzlich** in den neuen Ordner. Unter „Apps“ stehen danach
zwei Einträge, und die alte Verknüpfung startet weiter die alte Version.

**Was nach dem Update am Windows-Gerät zu tun ist:**

1. Prüfen, ob `Panary Terminal` startet und die neue Version zeigt.
2. Unter „Einstellungen → Apps“ den Eintrag **`Panary — Terminal`** deinstallieren.
   🚨 **Im Deinstaller das Häkchen „App-Daten löschen“ NICHT setzen.** Es löscht
   `%APPDATA%\de.panary.pos` und `%LOCALAPPDATA%\de.panary.pos` (`installer.nsi`, Abschnitt
   `DeleteAppDataCheckboxState`). Diese Ordner hängen am `identifier`, nicht am Produktnamen. Die
   neue Installation benutzt dieselben Ordner. Mit dem Häkchen gehen Kopplung, Offline-Cache und die
   **Outbox mit noch nicht übertragenen Bestellungen** verloren.
3. Alte Verknüpfungen (Desktop, Taskleiste, Autostart) entfernen bzw. auf `Panary Terminal` setzen.

**Was erhalten bleibt:** Die App-Daten (Kopplung, Offline-Cache, Outbox) liegen unter dem
`identifier` `de.panary.pos`, nicht unter dem Produktnamen. Die neue Installation findet sie wieder,
solange beim Deinstallieren der alten App das Häkchen oben nicht gesetzt wird.

**Nicht betroffen:**

- **Sunmi:** Die Android-APK ist der Capacitor-Wrapper mit `appName: 'Panary POS'`
  (`apps/pos-client/capacitor.config.ts`). Der Tauri-`productName` spielt dort keine Rolle.
- **Updater-Manifest:** `release-pos.yml` liest den Namen des `-setup.exe`-Assets aus dem
  tatsächlich hochgeladenen Release, statt ihn aus dem `productName` zu bilden. Der Endpunkt
  (`latest.json`) bleibt gleich.
- **macOS:** Damals ohne Auto-Updater. Das neue Bundle heißt `Panary Terminal.app`, die alte
  `Panary — Terminal.app` muss von Hand aus `/Applications` gelöscht werden.

Ein NSIS-Hook, der die Altinstallation selbst entfernt, wurde bewusst nicht gebaut (Entscheidung
Orchestrierung/Michael, 2026-10-26): Es betrifft genau ein Update je Gerät.
