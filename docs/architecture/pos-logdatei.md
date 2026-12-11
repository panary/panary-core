---
type: Architecture
title: 'POS-Logdatei — was hineinkommt, wie Fehler genau einmal landen, Rust-Panics, Android-Wrapper'
description: 'Der Tauri-POS schreibt Konsole, unbehandelte Webview-Fehler (ab dem ersten Modul, jeden genau einmal) und Rust-Panics ab dem setup-Closure in panary-pos.log; der Android-Wrapper (Sunmi) dieselben Webview-Zeilen über @capacitor/filesystem, Export dort per Teilen-Menü.'
tags: [pos-client, logging, tauri, android, capacitor, diagnose]
status: stable
generated: { by: claude-code/opus-5.5, at: 2026-11-08T11:30:00Z }
sources:
  - { id: adr-0069, resource: docs/adr/0069-pos-fehlerberichte-bleiben-lokal.md, title: 'ADR 0069 — POS-Fehlerberichte bleiben lokal' }
  - { id: issue-1343, resource: 'https://github.com/panary/panary-core/issues/1343', title: 'panary/panary-core#1343' }
  - { id: issue-1344, resource: 'https://github.com/panary/panary-core/issues/1344', title: 'panary/panary-core#1344' }
  - { id: issue-1374, resource: 'https://github.com/panary/panary-core/issues/1374', title: 'panary/panary-core#1374' }
  - { id: issue-1371, resource: 'https://github.com/panary/panary-core/issues/1371', title: 'panary/panary-core#1371' }
  - { id: adr-0057, resource: docs/adr/0057-android-wrapper-capacitor-http-scheme.md, title: 'ADR 0057 — Android-Wrapper mit Capacitor' }
---

# POS-Logdatei

Der Tauri-POS und der Android-Wrapper (Sunmi, [ADR 0057](../adr/0057-android-wrapper-capacitor-http-scheme.md)) führen je eine Logdatei auf dem Gerät. Sie wird nicht hochgeladen ([ADR 0069](../adr/0069-pos-fehlerberichte-bleiben-lokal.md)),
der Betreiber schickt sie über **Einstellungen → Logs exportieren** an den Support. Was darin nie stehen
darf, regelt `.claude/rules/pos-logging.md`.

## Datei

| Eigenschaft | Wert                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------- |
| Name, Ort   | `panary-pos.log` im App-Log-Verzeichnis des Betriebssystems                                  |
| Schreiber   | `tauri-plugin-log`, Level `Info`, registriert als erstes Plugin in `run()` (`src-tauri/src/lib.rs`) |
| Deckel      | 5 MB je Datei, eine rotierte Datei (`KeepOne`), zusammen etwa 10 MB                          |
| Einsehen    | Einstellungen → Logs einsehen (letzte 200 KB, Kommando `read_logs`)                          |

Den Android-Wrapper beschreibt der [eigene Abschnitt](#android-wrapper-sunmi).

## Quellen

Alles aus dem Webview läuft über das Kommando `js_log` und steht mit dem Präfix `[webview]` in der Datei.
`debug` fällt am Level `Info` weg.

| Quelle                                   | Weg                                                                | Text nach dem Präfix                                 |
| ---------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------- |
| `console.error/warn/info` im Webview     | Console-Patch                                                      | die Argumente, Fehler als `Name: Meldung` + Stack    |
| unbehandelter Fehler nach dem Bootstrap  | Angulars Listener → `ErrorHandler` → `console.error('ERROR', err)` | `ERROR Error: …` mit Stack                           |
| unbehandelte Ablehnung nach dem Bootstrap | ebenso                                                             | `ERROR …`                                            |
| unbehandelter Fehler vor dem Bootstrap   | eigener `error`-Listener                                           | `window.onerror: Error: …` mit Stack, `@ Datei:Zeile` |
| unbehandelte Ablehnung vor dem Bootstrap | eigener `unhandledrejection`-Listener                              | `unhandledrejection: …`                              |
| `LogService.error/warn/info`             | direkt                                                             | Text                                                 |

Aus dem Rust-Prozess, ohne Präfix `[webview]`:

| Quelle                             | Zeile                                                |
| ---------------------------------- | ---------------------------------------------------- |
| Rust-Panic ab dem `.setup`-Closure | `[panic] Thread '…' bei Datei:Zeile:Spalte: Meldung` |
| Rust-Code (`log::info!` usw.)      | z. B. `[kiosk] …`                                    |

Die Update-Prüfung des POS schreibt `[update] …`-Zeilen über `console.info`/`console.error`
(Ergebnis, Fehlerklasse und Meldung, siehe [Tauri-Update, Zustand und Fehlerklassen](../integrations/tauri-update-server-einrichtung.md#zustand-und-fehlerklassen)).
Suche nach `Prüfung fehlgeschlagen`; ältere Builds schreiben `Update-Prüfung fehlgeschlagen:`.

### Verbindungsausfall: eine kleine, feste Zahl an Zeilen

Ohne erreichbaren Server versucht der Socket es mit `reconnectionAttempts: Infinity` etwa alle 5 s erneut. Eine Zeile je
Versuch machte gemessen 81 % einer 152-KB-Datei aus und hätte sie nach gut einem Tag allein gefüllt
(panary/panary-core#1374). `ConnectOutageLog` (`libs/shared/data-access/src/lib/services/connect-outage-log.ts`)
verdichtet `connect_error` im `ConnectionService`:

| Anlass                                    | Zeile                                                              |
| ----------------------------------------- | ------------------------------------------------------------------ |
| erster Fehler nach einem `connect`        | `[WARN] [WS] Verbindung fehlgeschlagen: <Name>: <Meldung>`          |
| Meldung ändert sich während des Ausfalls  | dieselbe Zeile noch einmal                                         |
| Ausfall dauert an                         | höchstens alle 10 min `[WS] Server weiter nicht erreichbar seit …`  |
| `connect` nach einem Ausfall              | `[INFO] [WS] Wieder verbunden nach <s> s und <n> Versuchen`         |

Die Zeile trägt weder Stack noch `data` (`describeErrorForLog`). Die Statusanzeige (`#connectionError`) bleibt
unverändert. Ein Ausfall ist am Offline-First-POS erwartet, deshalb `warn` statt `error`. Das Health-Polling
(`#fetchHealth`) schreibt bei Fehlern nichts und braucht keine Verdichtung.

## Webview: ab dem ersten Modul, jeder Fehler genau einmal

`installGlobalLogCapture()` (`libs/shared/data-access-updater/src/lib/services/log.service.ts`) läuft in
`apps/pos-client/src/log-capture.ts`, das `main.ts` als **erstes** importiert. ES-Importe werden vor dem
Rumpf von `main.ts` ausgewertet; stünde der Aufruf dort, liefe ein Fehler beim Laden von `app.config` am
Mitschnitt vorbei. So landet auch das `.catch` von `bootstrapApplication` in der Datei.

Bis panary/panary-core#1343 stand ein Fehler nach dem Bootstrap **zweimal** in der Datei, und
unbehandelte Ablehnungen ebenso: `provideBrowserGlobalErrorListeners()` reicht `error` und
`unhandledrejection` an den Angular-`ErrorHandler`, der `console.error('ERROR', err)` ruft, und der
Console-Patch schrieb das mit Stack. Zusätzlich schrieben die eigenen Listener eine zweite Zeile. Der
Mechanismus steht im Angular-Quelltext (`@angular/core`, `globalErrorListeners`): Beide Listener rufen
nach der Übergabe `e.preventDefault()`, auch für ein `error`-Event ohne `e.error`.

Daran entscheiden die eigenen Listener jetzt: Sie lesen `event.defaultPrevented` **nach** dem Dispatch
(`setTimeout(…, 0)`) und schreiben nur, wenn kein anderer Listener das Event übernommen hat. Das deckt
ohne eigenes Flag die Zeit vor dem Bootstrap, einen gescheiterten Bootstrap und einen zerstörten
Injector ab. Ein Microtask reicht für das Nachlesen nicht: Der eigene Listener hängt vor dem von Angular
und läuft zuerst, und der Browser arbeitet Microtasks schon nach jedem einzelnen Listener ab.

Der Mitschnitt ist **modulweit** idempotent. Ein Flag je `LogService`-Instanz hätte den Console-Patch
verkettet, sobald der Root-Injector neben dem frühen Aufruf eine eigene Instanz baut.

## Rust: Panic-Hook

`panic_log::install()` (`apps/pos-client/src-tauri/src/panic_log.rs`) ist die erste Anweisung im
`.setup`-Closure. Dann ist das Log-Plugin schon registriert, und auch ein Panic in
`kiosk::create_main_window` erreicht die Datei. Der Hook schreibt Thread, Ort und Meldung und ruft danach
den bisherigen Hook, damit stderr erhalten bleibt. Windows-Release-Builds haben kein Konsolenfenster
(`windows_subsystem = "windows"`), dort war ein Panic vorher unsichtbar.

## Android-Wrapper (Sunmi)

Seit panary/panary-core#1344. Ohne Tauri gibt es keinen Rust-Prozess und kein `tauri-plugin-log`; die Zeilen
schreibt `AndroidLogSink` (`libs/shared/data-access-updater/src/lib/services/android-log-sink.ts`) über
`@capacitor/filesystem`. Quellen und Mitschnitt sind dieselben wie oben, ohne die Rust-Zeilen.

| Eigenschaft | Wert                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------ |
| Name, Ort   | `logs/panary-pos.log` unter `Directory.Data` (`context.filesDir`), app-privat, übersteht Neustarts     |
| Zeile       | `[JJJJ-MM-TT][hh:mm:ss.mmm][webview][LEVEL] Text`, Zeit in UTC; `debug` fällt weg wie unter Tauri       |
| Deckel      | 5 MB, danach wird sie zu `logs/panary-pos.1.log` (eine rotierte Datei), zusammen etwa 10 MB             |
| Einsehen    | Einstellungen → Logs einsehen (letzte 200 KB der aktuellen Datei)                                       |
| Export      | „Exportieren (Teilen)“ öffnet das Android-Teilen-Menü mit beiden Dateien (`@capacitor/share`)           |

- **Woher die Plugins kommen.** Die Lib importiert kein `@capacitor/*`. `apps/pos-client/src/log-capture.ts`
  übergibt `Filesystem` und `Share` an `installGlobalLogCapture({ android })`. Die Senke entsteht nur, wenn
  kein Tauri läuft und `window.Capacitor.isNativePlatform()` wahr ist; im Browser bleiben die Plugins
  unbenutzt. Die Senke ist modulweit, damit auch die `LogService`-Instanz des Root-Injectors sie sieht.
- **Schreiben.** Zeilen werden gepuffert und im nächsten Microtask mit einem `appendFile` geschrieben. Die
  Größe kommt einmal per `stat` und wird danach mitgezählt. Scheitert das Umbenennen beim Rotieren, wird
  die aktuelle Datei gelöscht: lieber Zeilen verlieren als ohne Deckel weiterwachsen.
- **Fehler der Senke** werden verschluckt und nie über `console.*` gemeldet, sonst schriebe der
  Console-Patch sie wieder in die Senke.
- **Bridge-Meldungen der Senke bleiben draußen** (panary/panary-core#1371). In Debug-Builds, und die Sunmi
  läuft mit Debug-APKs, loggt die Capacitor-Bridge jeden fehlgeschlagenen Plugin-Aufruf selbst:
  `console.groupCollapsed('%cresult %c<Plugin>.<Methode> (#id)')`, `console.error(result.error)`,
  `console.groupEnd()` (`native-bridge.js`, `createLogFromNative`). Für `Filesystem` und `Share` stand so
  jeder erwartete Fehlschlag in der Datei (`stat` vor dem ersten Schreiben, `stat` auf die fehlende
  rotierte Datei, `Share canceled`). Ein dauerhaft scheiterndes `appendFile` erzeugte sich so ohne Ende
  neue Zeilen. Der Mitschnitt verfolgt deshalb die Konsolengruppen und spiegelt ein `console.error`
  innerhalb einer solchen Gruppe dieser beiden Plugins nicht. Bridge-Fehler anderer Plugins
  (z. B. `CapacitorHttp`) stehen weiter in der Datei.
- **Teilen.** `@capacitor/share` reicht die Dateien über den FileProvider `${applicationId}.fileprovider`
  weiter. Dafür gibt `res/xml/file_paths.xml` den Ordner `logs/` unter `files-path` frei. Schließt der
  Nutzer das Menü, ist das kein Fehler.

## Grenzen

- Ein Panic **vor** dem `.setup`-Closure (Plugin-Initialisierung, `.build(…)`) erreicht die Datei nicht,
  der Hook hängt dann noch nicht.
- Ob die Panic-Zeile vor dem Prozessende auf der Platte steht, zeigt nur ein echter Panic. Die Tests
  prüfen die Formatierung, nicht das Schreiben.
- Ein Absturz des Webview-Prozesses selbst (WebKit/WebView2) und ein Kill durch das Betriebssystem
  erzeugen weder ein JS-Event noch einen Panic.
- Im Browser ist der Mitschnitt ein No-Op.
- Android: Was im Puffer steht, wenn das System den Prozess beendet oder die WebView abstürzt, ist
  verloren — höchstens die Zeilen eines Microtasks. Ob die rotierte Datei auf einem echten Gerät entsteht,
  prüft nur ein Gerät mit 5 MB Log; die Specs prüfen die Logik gegen ein Dateisystem im Speicher.
