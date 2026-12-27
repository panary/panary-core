---
type: Reference
title: Print-Server-API
description: Referenz der Print-Server-Schnittstelle am Edge — Aufrufer, Ziel-Host und Fehler-Events, der mitgelieferte MQTT-Broker, die ESC/POS-Encoder-Library samt der in Dots gemessenen Zentrierungsfalle bei Font B, das Rendern je Zieldrucker, die Druckerrolle, die über Küchenbon oder vollständige Quittung entscheidet, der Zeichensatz je Drucker samt Transliteration typografischer Zeichen die abschaltbare Währungsangabe auf dem Bestellbon, die Betragsspalte in Font-B-Tabellen und die Mengen- und Nummernspalte der Bon-Positionen.
tags: [locations, print-server, esc-pos, mqtt]
status: stable
generated: { by: claude-code/historic, at: 2025-03-28T00:00:00Z }
---

# Print-Server & ESC/POS Dokumentation

## 0. Wer ruft den Print-Server — und unter welcher Adresse?

Die Endpunkte liegen unter `/print-server/*` am **Edge** (`api-edge`,
`print-server.router.ts`) und sind rohe Koa-Routen, keine Feathers-Services.
Zwei Clients rufen sie:

| Client | Endpunkte | Basis-URL |
|---|---|---|
| Edge-Admin (`apps/admin-client`) | `/status`, `/start`, `/stop`, `/restart`, `/test-print` | `window.location.origin` — korrekt, weil der Edge diesen Client selbst ausliefert (`dist/apps/admin-client/browser`) |
| POS (`OrderPrintService`) | `/print-order` | `resolveEdgeBaseUrl()` aus `libs/domains/orders/data-access/src/lib/utils/edge-base-url.ts` |

> ⚠️ **Der POS darf `window.location.origin` NICHT verwenden.** Er wird nicht vom
> Edge ausgeliefert und läuft unter eigener Herkunft — bei Tauri
> `http://tauri.localhost`. Bis 2026-08-04 stand genau das im
> `OrderPrintService`: Bestellbons gingen an das Gerät selbst, der Edge sah nie
> eine Anfrage. Der Testdruck aus dem Edge-Admin funktionierte die ganze Zeit
> und verdeckte den Fehler.
>
> `resolveEdgeBaseUrl()` liest dieselben Quellen in derselben Reihenfolge wie
> `ConnectionService.createSocket` (Device-Config `serverUrl` vor
> `AppConfigService.apiUrl`, beides über `Utils.getBaseUrl` normalisiert), damit
> Druck und Socket nicht auf verschiedene Hosts zeigen können.

**Fehlersuche:** Jeder Versuch schreibt ein Wide-Event —
`print.order_success`, `print.order_error` (Drucker nicht erreichbar),
`print.order_no_printers` (kein Ziel nach `active && type === 'ip'`),
`print-server.forbidden` / `print-server.unauthenticated`. Fehlt zu einer
Bestellung **jedes** dieser Events, ist die Anfrage nie am Edge angekommen —
dann liegt es am Client, nicht am Drucker.

Beachte: `/print-order` antwortet bei Teil- und Totalausfällen mit **HTTP 200**
und `{ success: false, results: [...] }`. Aufrufer müssen den Body auswerten.

### Testdruck aus der Cloud

Der Testdruck geht **nicht** über diese Endpunkte, sondern über die Kommando-Queue
`printer-commands` in der Cloud — der Edge sitzt hinter NAT und holt ab. Angestoßen
wird das Abholen seit 2026-08-04 per Push über den vom Edge aufgebauten Socket:

1. Cloud legt den Job an → after-Hook `notifyEdgesForLocation(…, ['printer-commands'])`
2. `cloud-realtime.worker.ts` empfängt `changed`, `runServicePull` routet auf
   `pullPrinterCommandsOnce` (Trailing-Debounce 1 s)
3. Edge claimt per PATCH, ruft `printServerManager.testPrint(pid)`, meldet `DONE`/`FAILED`

> ⚠️ **Der Sync-Tick taugt hierfür nicht** und ist nur noch Rückfallweg für einen
> getrennten Socket: seine Untergrenze liegt bei 60 s, `syncIntervalSec` erlaubt bis
> zu 3600 s, und im Modus `scheduled` läuft ein Cycle überhaupt nur im fälligen Slot.
> Die Cloud-UI gibt nach 60 s auf.

`printServerManager.testPrint` arbeitet auf der beim letzten `start()` eingefrorenen
Druckerliste — ein in der Cloud **neu angelegter** Drucker ist dort erst nach einem
Print-Server-Neustart bekannt. Der Bon-Druck über `/print-order` ist davon nicht
betroffen, er liest die Drucker frisch aus der Location.

## 0.1 MQTT-Drucker — der Broker läuft auf dem Edge

Drucker mit `type: 'mqtt'` laufen **nicht** über die Endpunkte oben. Sie sind ein
reiner Client-Pfad: `OrderPrintService.printViaMqtt` verbindet sich per
MQTT-over-WebSocket zum Broker und publiziert fire-and-forget auf das
`mqttTopic` des Druckers (`mqtt-publish.ts`, `clean: true`, QoS 0). Das
Edge-Backend spricht selbst kein MQTT — `print-job.builder.ts` bedient bewusst
nur IP-Drucker.

Seit 2026-08-04 liefert das Edge-Deployment den Broker mit: `install.sh`
generiert einen Service `panary-mqtt` (`eclipse-mosquitto:2`) in die
`docker-compose.yml` beim Kunden, im Host-Netz wie der Edge selbst.
Entscheidung und Begründung:
[ADR 0018](../adr/0018-mqtt-broker-im-edge-deployment.md).

| | |
|---|---|
| Container | `panary-mqtt`, Host-Networking (kein Port-Mapping) |
| MQTT/TCP | `1883` — Drucker und native Clients |
| MQTT/WebSocket | `9001`, Pfad `/mqtt` — der POS |
| Authentifizierung | keine (`allow_anonymous true`) — Annahme geschlossenes Filialnetz |
| Persistenz | aus (`persistence false`, kein Volume) |
| Konfiguration | Inline-`configs`-Eintrag im Compose, braucht Compose 2.23.1+ |

**Zwei Wege, je nach Shell.** Im gepackten POS laeuft der Publish ueber den
Tauri-Command `mqtt_publish` im **Rust-Prozess** (`rumqttc`), nicht im Webview.
Ohne Tauri — Browser, `nx serve`, Edge-Admin — bleibt `mqtt.js` ueber WebSocket.
Beide Wege bauen ihre Broker-URL mit derselben Funktion (`buildBrokerUrl` in
`mqtt-publish.ts`); Protokoll, Host und Port kommen unveraendert aus den
Settings. Begruendung: [ADR 0036](../adr/0036-mqtt-publish-im-rust-prozess.md).

> ⚠️ **Der Rust-Weg spricht nur `ws`, nicht `wss`.** rumqttcs rustls-Kette ist
> abgeschaltet, weil sie eine verwundbare Version festhaelt (Begruendung in
> ADR 0036); der mitgelieferte Broker faehrt ohnehin Klartext im Filialnetz.
> Ein auf `wss` gestellter Broker wird im gepackten POS **mit Meldung
> abgewiesen** — der Druckdialog zeigt sie, es faellt nichts still aus.

Grund fuer die Verlagerung: Ein Publish aus dem Webview unterliegt der
`connect-src`-Direktive aus `apps/pos-client/src-tauri/tauri.conf.json`. Die ist
statisch, die Broker-Adresse dagegen Betreiber-Konfiguration (Port 1–65535) —
beides ist nicht in Deckung zu bringen. Bis
[#296](https://github.com/panary/panary-core/issues/296) kannte `connect-src` an
WebSockets nur Port 3030, der Broker lauscht auf 9001; MQTT-Druck aus einem
gepackten POS hat seit `pos-v26.4.10` nie funktioniert.

> 🚨 **Eine CSP-Luecke faellt im Dev-Modus NICHT auf.** Tauri setzt den
> CSP-Header ausschliesslich im `tauri://`-Asset-Handler (`protocol/tauri.rs`).
> Unter `#[cfg(dev)]` liefert `AppManager::get_app_url()` die `devUrl`, der
> Webview navigiert direkt auf `http://localhost:4200` — **es gibt gar keine
> CSP**. `pnpm tauri:dev` und der Browser sind deshalb **kein Beleg** fuer den
> gepackten Build. Bewacht wird die Direktive seit ADR 0036 von
> `pnpm csp:gate` (`scripts/csp-connect-src.mjs`), und zwar in beide Richtungen:
> kein gebrauchtes Ziel darf herausfallen, keine Pauschal-Quelle (`ws:`, `https:`,
> `*`) zurueckkehren, und der Broker-Port darf **nicht** wieder gedeckt sein.

Die Tauri-**Capabilities** (`capabilities/default.json`) sind unbeteiligt: Eigene
App-Commands aus `tauri::generate_handler!` unterliegen nicht dem
Permission-System. Ein Eintrag dort waere wirkungslos.

**Ziel-Host:** Dieselbe Falle wie beim HTTP-Pfad, nur eine Ebene tiefer.
`printSettings.mqttServerUrl` steht per Default auf `localhost`
(`generateDefaultLocationSettings`) — auf einem Tablet zeigt das auf das Tablet.
`resolveMqttBrokerHost()`
(`libs/domains/orders/data-access/src/lib/utils/mqtt-broker-host.ts`) fängt das
ab: Ein leerer oder selbstbezüglicher Eintrag (`localhost`, `127.0.0.1`,
`0.0.0.0`, `::1`) fällt **still** auf den Host des gepairten Edge zurück, wo der
Broker per Definition läuft. Ein explizit gepflegter, abweichender Host gewinnt
weiterhin. Aufgelöst wird nur der Host — Protokoll und Port bleiben Sache der
Settings, und der Edge-Port (3030) ist nicht der Broker-Port.

**Fehlersuche:** Dieser Pfad hinterlässt am Edge *keine* Spur — er läuft nicht
über den Edge. Wenn ein MQTT-Drucker nichts ausgibt, gehört die Prüfung auf den
Broker, nicht ins Edge-Log:

```bash
docker logs panary-mqtt
```

```bash
mosquitto_sub -h <edge-ip> -p 1883 -t '#' -v
```

Kommt beim `-t '#'`-Mitschnitt beim Auslösen eines Drucks nichts an, ist der
Publish nie rausgegangen (Client-Seite). Kommt etwas an, aber der Drucker
reagiert nicht, liegt es am Subscriber oder am Topic.

Auf der Client-Seite entscheidet zuerst die Shell, wo zu suchen ist. Im
**gepackten POS** laeuft der Publish im Rust-Prozess: Fehler stehen in der
nativen Logdatei (Einstellungen → „Logs einsehen", oder `panary-pos.log` im
App-Log-Verzeichnis), **nicht** in den Devtools. Im **Browser/Dev** laeuft er
ueber `mqtt.js`; dort ist eine
`Refused to connect to 'ws://…' … violates … connect-src`-Meldung ein
CSP-Befund — im Dev-Modus allerdings unmoeglich, weil es dort keine CSP gibt
(siehe oben).

Bleibt beides still und meldet der Dialog trotzdem Erfolg, war es einer der drei
stummen Abbrueche in `OrderPrintService.printViaMqtt`: kein `mqttServerPort`,
kein aufloesbarer Host, oder der Drucker traegt kein `mqttTopic` — alle drei
enden in einem `return` bzw. einem leeren `Promise.all([])` ohne Fehler.

## Library: `@point-of-sale/receipt-printer-encoder` v3

Erzeugt ESC/POS-Befehle als `Uint8Array`, die an jeden Thermodrucker gesendet werden.
Unterstützt ESC/POS, StarLine und StarPRNT.

---

## 1. Schriftarten & Schriftgroessen

### Zwei eingebaute Fonts

| Font | Zeichengroesse | Zeichen/Zeile (80mm) | Zeichen/Zeile (58mm) | Einsatz |
|------|---------------|---------------------|---------------------|---------|
| **A** (Standard) | 12x24 px | 48 | 32 | Produkte, Preise, Ueberschriften |
| **B** (Schmal) | 9x17 px | 64 | 42 | Meta-Infos, Datum, Extras, Kleingedrucktes |

```typescript
encoder.font('A').line('Normaler Text')        // Standard
encoder.font('B').line('Kleiner, schmaler Text') // Fein
```

### Groessen-Multiplikatoren (width x height)

Jeder Font kann mit `width(1-8)` und `height(1-8)` skaliert werden.
Bei `width: 2` halbiert sich die verfuegbare Zeichenanzahl pro Zeile.

| Kombination | Effektive Groesse | Zeichen/Zeile (80mm, Font A) | Einsatz |
|-------------|------------------|------------------------------|---------|
| `1x1` | Normal | 48 | Produkte, Preise |
| `1x2` | Doppelte Hoehe | 48 | Gruppen-Ueberschriften |
| `2x2` | Doppelt | 24 | Tisch, Fertigstellung |
| `3x3` | Dreifach | 16 | Bestellnummer |
| `4x4` | Vierfach | 12 | Extrem gross (selten) |
| Font B `1x1` | Klein | 64 | Extras, Datum, Kleingedrucktes |
| Font B `1x2` | Klein + hoch | 64 | Hervorgehobene Infos |

```typescript
encoder.size(3, 3).line('RIESIG').size(1, 1)
encoder.width(2).height(1).line('Breit aber normal hoch').width(1)
```

### Schriftstile

| Methode | Beschreibung | ESC/POS Support |
|---------|-------------|-----------------|
| `bold(true/false)` | Fettdruck | Alle Drucker |
| `italic(true/false)` | Kursiv | Einige ESC/POS |
| `underline(true/false)` | Unterstrichen | Alle Drucker |
| `invert(true/false)` | Weiss auf Schwarz | Alle Drucker |

**Wichtig:** `italic()` wird nicht von allen Druckern unterstuetzt.
Fettdruck ist die zuverlaessigste Hervorhebung.

---

## 2. Layout & Positionierung

### Ausrichtung

```typescript
encoder.align('left').line('Links')
encoder.align('center').line('Zentriert')
encoder.align('right').line('Rechts')
```

### Tabellen (Mehrspalten-Layout)

**Das ist die Antwort auf "Zwei-Spalten-Layout"** — `table()` ermoeglicht beliebig viele Spalten.

```typescript
encoder.table(
  [
    { width: 36, marginRight: 2, align: 'left' },   // Spalte 1: Produktname
    { width: 10, align: 'right' }                    // Spalte 2: Preis
  ],
  [
    ['2x Doener Teller', '12,00 EUR'],
    ['1x Cola 0,3l', '2,50 EUR'],
    ['', '--------'],
    ['Summe', (enc) => enc.bold().text('14,50 EUR')], // Callback fuer Styling
  ]
)
```

**Spalten-Optionen:**

| Option | Typ | Beschreibung |
|--------|-----|-------------|
| `width` | number | Spaltenbreite in Zeichen (Pflicht) |
| `align` | `'left'` / `'right'` | Textausrichtung in der Spalte |
| `marginLeft` | number | Abstand links aussen |
| `marginRight` | number | Abstand rechts aussen |
| `verticalAlign` | `'top'` / `'bottom'` | Vertikale Ausrichtung bei mehrzeiligem Text |

**Zell-Werte:** String oder Callback `(encoder) => encoder.bold().text('styled')` fuer Inline-Styling.

### Boxen (Umrahmter Bereich)

Ideal fuer hervorgehobene Bloecke (Bestellnummer, Summe, etc.):

```typescript
encoder.box(
  { style: 'double', width: 30, align: 'center' },
  'Bestellung Nr. 245'
)

// Mit Callback fuer Styling
encoder.box(
  { style: 'single', width: 40 },
  (enc) => enc.bold().size(2, 2).text('SUMME: 18,50 EUR').size(1, 1).bold(false)
)
```

**Box-Optionen:**

| Option | Typ | Beschreibung |
|--------|-----|-------------|
| `style` | `'none'` / `'single'` / `'double'` | Rahmenart |
| `width` | number | Boxbreite (Standard: Papierbreite) |
| `align` | `'left'` / `'right'` | Textausrichtung im Inneren |
| `marginLeft/Right` | number | Aussenabstand |
| `paddingLeft/Right` | number | Innenabstand |

### Linien (Rules)

```typescript
encoder.rule()                              // Einfache Linie ueber gesamte Breite
encoder.rule({ style: 'single' })           // Einfach (-)
encoder.rule({ style: 'double' })           // Doppelt (=)
encoder.rule({ style: 'single', width: 20 })// Kurze Linie
```

---

## 3. Barcodes & QR-Codes

### QR-Code

```typescript
encoder.qrcode('https://panary.de')
encoder.qrcode('https://panary.de', { model: 2, size: 6, errorlevel: 'h' })
```

| Option | Werte | Standard |
|--------|-------|----------|
| `model` | 1, 2 | 2 |
| `size` | 1-8 | 6 |
| `errorlevel` | `'l'`, `'m'`, `'q'`, `'h'` | `'m'` |

### Barcode

```typescript
encoder.barcode('4015400346860', 'ean13')
encoder.barcode('4015400346860', 'ean13', { height: 80, width: 2, text: true })
```

**Unterstuetzte Symbologien:** `upca`, `upce`, `ean13`, `ean8`, `code39`, `itf`,
`code93`, `code128`, `codabar`, `gs1-128`, `gs1-databar-omni`, `code128-auto`

### PDF417

```typescript
encoder.pdf417('Daten', { width: 3, height: 3, errorlevel: 4 })
```

---

## 4. Bilder & Logos

```typescript
// Node.js mit Sharp
import sharp from 'sharp'
const { data, info } = await sharp('logo.png')
  .resize(200)
  .raw()
  .toBuffer({ resolveWithObject: true })

encoder.image(data, info.width, info.height, 'atkinson')
```

**Dithering-Algorithmen:**

| Algorithmus | Qualitaet | Geschwindigkeit | Einsatz |
|-------------|----------|----------------|---------|
| `threshold` | Niedrig | Schnell | Einfache Icons |
| `bayer` | Mittel | Schnell | Logos mit Graustufen |
| `floydsteinberg` | Hoch | Mittel | Fotos |
| `atkinson` | Hoch | Mittel | Beste Qualitaet fuer Bons |

---

## 5. Geraetesteuerung

### Papier schneiden

```typescript
encoder.cut()           // Vollschnitt
encoder.cut('partial')  // Teilschnitt (Papier haengt noch)
```

### Kassenschublade / Piepser

```typescript
encoder.pulse()                 // Standard: Geraet 0, 100ms, 500ms Pause
encoder.pulse(0, 200, 1000)     // Geraet 0, 200ms Puls, 1000ms Pause
```

### Rohe ESC/POS-Befehle

```typescript
encoder.raw([0x1b, 0x40])  // ESC @ = Initialize
```

---

## 6. Was wir aktuell nutzen vs. was moeglich ist

### Aktuell genutzt

| Feature | Status |
|---------|--------|
| `text()`, `line()`, `newline()` | Ja |
| `bold()`, `underline()` | Ja |
| `italic()`, `invert()` | Ja (neu) |
| `font('A'/'B')` | Ja (neu) |
| `size(w, h)`, `width()`, `height()` | Ja |
| `align('left'/'center'/'right')` | Ja |
| `rule({ style })` | Ja (neu) |
| `qrcode()` | Ja (im Testdruck) |
| `cut()` | Ja |

### Noch nicht genutzt — Potenzial

| Feature | Potenzial | Einsatz |
|---------|----------|---------|
| **`table()`** | **Hoch** | Zweispalten-Layout: Produkt links, Preis rechts. Sauberes Alignment ohne manuelles `padEnd()` |
| **`box()`** | **Hoch** | Bestellnummer umrahmt, Summe umrahmt, Fertigstellungs-Block |
| **`image()`** | Mittel | Logo auf dem Bon, Produkt-Icons |
| **`barcode()`** | Mittel | Bestellnummer als Barcode fuer Scanner |
| **`pdf417()`** | Niedrig | Rechnungsdaten |
| **`invert()`** | Mittel | Hervorgehobene Bloecke (z.B. "AUSSEN" invertiert) |
| **`pulse()`** | Niedrig | Kassenschublade oeffnen |
| **`raw()`** | Niedrig | Drucker-spezifische Befehle |

---

## 7. Beispiel: Professionelles Bon-Layout mit table() und box()

```typescript
const encoder = new ReceiptPrinterEncoder({ columns: 48, language: 'esc-pos' })

encoder
  .initialize()
  .newline(2)

  // Bestellnummer in Box
  .box({ style: 'double', align: 'center' },
    (enc) => enc.size(3, 3).bold().text(`Nr. 245`).bold(false).size(1, 1)
  )
  .font('B').align('center').line('28.03.2026, 14:20 Uhr').font('A').align('left')
  .newline()

  // Fertigstellung in Box
  .box({ style: 'double' },
    (enc) => enc.size(2, 2).bold()
      .text('14:35')
      .bold(false).size(1, 1).text('      ')
      .size(2, 2).bold().text('INNEN')
      .bold(false).size(1, 1)
  )
  .newline()

  // Produktgruppe
  .bold().height(2).line('Speisen').height(1).bold(false)
  .rule({ style: 'single' })

  // Produkte als Tabelle — sauberes Zwei-Spalten-Layout
  .table(
    [
      { width: 38, marginRight: 1, align: 'left' },
      { width: 9, align: 'right' }
    ],
    [
      [(enc) => enc.bold().text('2x Doener Teller'), (enc) => enc.bold().text('12,00,-')],
      [(enc) => enc.font('B').text('    1x Extra Kaese'), (enc) => enc.font('B').text('1,50,-')],
      [(enc) => enc.bold().text('1x Lahmacun'), (enc) => enc.bold().text('5,00,-')],
    ]
  )
  .newline()

  // Summe
  .rule({ style: 'double' })
  .align('center').size(2, 2).bold().line('SUMME: 18,50 EUR').bold(false).size(1, 1).align('left')
  .rule({ style: 'double' })

  .newline(6)
  .cut()
  .encode()
```

---

## 8. Vergleich: Manuelles padEnd vs. table()

### Aktuell (manuell):
```typescript
// Wir berechnen Abstande selbst
const name = '2x Doener Teller'
const price = '  12,00,-'
el.push({ type: 'text', text: name.padEnd(39, '.') + price, bold: true })
```

**Nachteile:**
- Abhaengig von `cols`-Konfiguration
- Bricht bei langen Namen oder Preisen
- Font B hat andere Zeichenbreite → Berechnung stimmt nicht mehr

### Besser (table):
```typescript
encoder.table(
  [{ width: 38, align: 'left' }, { width: 10, align: 'right' }],
  [[(enc) => enc.bold().text('2x Doener Teller'), (enc) => enc.bold().text('12,00,-')]]
)
```

**Vorteile:**
- Library berechnet Abstande automatisch
- Funktioniert mit Font A und Font B
- Sauberes Alignment auch bei unterschiedlichen Textlaengen
- Kein manuelles `padEnd()` oder `padStart()` noetig

---

## 9. Limitierungen

- **Keine echten "Schriftarten"**: Thermodrucker haben nur Font A und Font B eingebaut. Keine TrueType/OpenType-Fonts.
- **Keine Pixel-Positionierung**: Text wird Zeichen-fuer-Zeichen gesetzt, nicht Pixel-fuer-Pixel. Position wird ueber Spaltenbreite und Alignment gesteuert.
- **Kein CSS-Grid**: Aber `table()` und `box()` decken die meisten Layout-Beduerfnisse ab.
- **Schriftstärke**: Nur `bold()` (ein/aus). Keine Abstufungen wie `font-weight: 300/400/700`.
- **Italic**: Wird nicht von allen Druckern unterstuetzt.
- **Bilder**: Immer Schwarz-Weiss, Dithering fuer Graustufen.

---

## 10. Zentrierung: Font-B-Zeilen rutschen nach rechts

`align('center')` ist in `@point-of-sale/receipt-printer-encoder` v3.0.3 **keine
Hardware-Ausrichtung**. Die Sprachklasse kennt zwar den ESC/POS-Befehl `ESC a n`,
über die öffentliche API ist er aber nicht erreichbar: Der Composer polstert mit
Leerzeichen. Das ist die Grundlage der folgenden Falle.

### Der Fehler

Eine zentrierte Zeile wird als `[space(n), ...style, ...inhalt]` in den Bytestrom
geschrieben — **die Polsterung steht vor der Font-Umschaltung derselben Zeile**.
`n` rechnet der Composer aber in den Spalten des Fonts, der für den *Text* gilt:
Font B hat bei 80 mm 64 statt 48 Spalten. Gedruckt werden die Leerzeichen dann
noch in der Zelle des *alten* Fonts — 12 statt 9 Dots.

Gemessen an der Verkäufer-Anschrift des fiskalischen Belegs (80 mm, 30 Zeichen):

| | Leerzeichen | Zellenbreite | Einzug | Versatz zur Papiermitte |
|---|---|---|---|---|
| vorher | 17 | 12 Dots (Font A) | 204 Dots | **+51 Dots ≈ 4 Zeichen** |
| nachher | 17 | 9 Dots (Font B) | 153 Dots | 0 |

Auf 58 mm sind es +15 Dots. Die Anzahl der Leerzeichen war in beiden Fällen
identisch — **falsch war ihre Breite**. Eine Assertion auf `'   Text'` hätte den
Fehler durchgewunken; deshalb misst `apps/api-edge/test/escpos-layout.ts` in Dots.

Die *zweite* Font-B-Zeile in Folge sitzt richtig: Beim Umbruch der ersten ist
Font B bereits aktiv, ihre Polsterung wird also in der richtigen Zelle gedruckt.
Genau daran war der Fehler am Papier zu erkennen — eine von drei Kopfzeilen stand
versetzt, die beiden darunter fluchteten.

### Die Regel

> **Ein Font-Wechsel muss mit dem Umbruch der VORZEILE abgeschlossen sein.**

`font()` innerhalb einer Zeile wirft (`Changing fonts is not supported in the
middle of a line`), der Wechsel braucht also einen eigenen Umbruch:

```ts
// falsch — Polsterung in Font A, Textbreite in Font-B-Spalten
enc.align('center').font('B').line(adresse)

// richtig — Font B ist aktiv, wenn die Polsterung ausgestellt wird
enc.font('B').newline()
enc.line(adresse)
enc.font('A')
```

Die Leerzeile ist der Preis dafür; sie lohnt sich nur, wenn tatsächlich ein
Font-B-Block folgt (`receipt-escpos.renderer.ts` schaltet deshalb bedingt).

### Was nicht betroffen ist

`size(2, 2)` und `size(4, 4)` sind es **nicht** — gemessen. Der Composer stellt
dort die Polsterung in einfacher Breite aus und verdoppelt die Anzahl passend
(18 einfache Leerzeichen vor einem doppelt breiten `AUSSEN`, nicht 9 doppelte).
Bestellnummer, Bestellart-Badge und Abholzeit auf dem Bestellbon standen deshalb
immer mittig.

### Selbst nachmessen

`apps/api-edge/test/escpos-layout.ts` zerlegt einen gerenderten Strom in Zeilen
und gibt je Zeile Einzug und Textbreite **in Dots** zurück; `centerOffsetDots()`
liefert den Abstand zur Papiermitte. Unbekannte Steuersequenzen lässt der Decoder
auflaufen, statt sie still als Text zu zählen — ein Layout-Test, der sich selbst
verrechnet, meldet „mittig", ohne hingesehen zu haben.

---

## 11. Bestellbon: Kopfbereich

Der Kopf hängt seit [panary/panary-core#347](https://github.com/panary/panary-core/issues/347)
an der **Bon-Variante** (§13):

| Variante | Kopfbereich |
|---|---|
| `full` | Filialname (fett, Font A), Straße, PLZ/Ort, `Tel. …` (Font B), alle zentriert |
| `kitchen` | „Panary-Bestellsystem" (Font B, zentriert) — seit [#1257](https://github.com/panary/panary-core/issues/1257), davor kein Kopf |

**Font-Sequenz der Systemzeile** (`appendKitchenHeader`): Beide Wechsel brauchen
eine eigene Zeile (§10). Der Wechsel auf Font B sitzt in der führenden Leerzeile,
die ohnehin `initialize()` abschließt; der Rückwechsel auf Font A in einer
Leerzeile vor „Bestellnummer". Ohne die zweite rechnete der Composer die
Polsterung von „Bestellnummer" in Font-A-Spalten und druckte sie in
9-Dot-Zellen, die Zeile säße links der Mitte. Beide Zeilen misst der Spec in Dots.

### Badge, Metablock, Gesamt, Menge (#1257)

| Element | Seit #1257 | Vorher |
|---|---|---|
| `INNEN`/`AUSSEN` | doppelt groß, fett, **schwarz auf weiß** | invertiert (weiß auf schwarz) |
| Kasse / Datum / Bestellzeit | **eine** Zeile in Font B, links/Mitte/rechts | drei Zeilen |
| „Gesamt" + Betrag | Positionsgröße: Font A, einfach, fett | doppelt hoch, wenn passend doppelt breit (#758) |
| Mengenangabe `Nx` | erst ab Menge 2 (`amountPrefix`, `@panary/orders/domain`) | immer, auch `1x` |

Invertiert bleiben bewusst die Sonderfälle Personalessen, Firmenkunde und
`STORNIERT` — sie sollen auffallen.

**Metablock-Regel** (`appendMetaLine`): Font B wird **vor** `table()` gesetzt, weil
`font()` in Tabellenzellen wirft. Die Spaltenzahl ist die des Font-B-Composers,
`cols / 42 · 56`: 64 auf 80 mm, abgerundet 42 auf 58 mm. Linke und rechte Spalte
sind gleich breit (`w = max(len links, len rechts)`), sonst säße die Mitte nicht
in der Papiermitte. Passt `2·w + len Mitte + 2` nicht, fallen die Angaben auf je
eine Zeile zurück. Ohne Kassennamen gibt es zwei Spalten (Datum links,
Bestellzeit rechts).

| Papier | `Kasse: Kasse` / `Datum: 1.11.2026` / `Bestellzeit: 18:44 Uhr` | Ergebnis |
|---|---|---|
| 80 mm | 2·22 + 16 + 2 = 62 ≤ 64 | eine Zeile |
| 58 mm | 2·22 = 44 > 42 | drei Zeilen (Regelfall auf 58 mm) |

Ein langer Kassenname erzwingt den Rückfall auch auf 80 mm.

**Mengenangabe bei Modifiern:** Gilt der Modifier je Stück (`je`, #698), bleibt
`je 1x` stehen, „je Käse 2,00" läse sich wie ein Stückpreis. `OHNE`-Zeilen tragen
keine Menge mehr. Dieselbe Regel gilt im POS unter „Offene Bestellungen", im
Verlauf und im Aufteilen-Dialog; der Bestelldialog hatte sie seit #795.

Zwischen [#342](https://github.com/panary/panary-core/issues/342) und #347 gab es
den Kopf auf **keinem** Ausdruck. Das war eine Zwischenlösung mit rechtlicher
Kante: Der Bon druckt Preise, Nachlässe, Gesamtsumme und — bei gesetztem
`order.tse` — einen TSE-Block, und wo er als Kundenbeleg dient, sind Name und
Anschrift des leistenden Unternehmers Pflichtangaben. Die Kette ist damit
abgearbeitet, bis auf den Cloud-Teil:

1. ✅ [core#346](https://github.com/panary/panary-core/issues/346) — Bon je
   Zieldrucker rendern (§12)
2. ✅ [core#347](https://github.com/panary/panary-core/issues/347) — Druckerrolle
   + zwei Rendervarianten (§13)
3. ⏳ [cloud#487](https://github.com/panary/panary-cloud/issues/487) — Rolle im
   Cloud-Admin pflegbar. **Bis dahin läuft jede Filiale auf `both`**, weil
   Drucker unter Cloud-Hoheit stehen ([ADR 0001](../adr/0001-emergency-override.md)).

🚨 **Der Kopf ist neu gebaut, nicht wiederhergestellt.** Der alte Block von vor
#342 lautete `enc.align('center').font('B').line(strasse)` und lief damit genau
in die Falle aus §10: Polsterung vor der Font-Umschaltung, Straßenzeile 51 Dots
zu weit rechts. Die neue Fassung folgt der Sequenz des fiskalischen Belegs
(`font('B').newline()` **vor** den Zeilen) und wird im Spec in **Dots** gemessen,
nicht am Text — eine Text-Assertion hätte den alten Fehler durchgewunken, weil
die Anzahl der Leerzeichen stimmte und nur ihre Breite falsch war.

Neu gegenüber dem alten Kopf ist die **Namenszeile** (`location.name`, dieselbe
Quelle wie `ReceiptSeller.name` im fiskalischen Beleg). Fehlende Bestandteile
fallen weg statt eine Leerzeile oder ein nacktes `Tel.` zu erzeugen; eine Filiale
ganz ohne Stammdaten bekommt gar keinen Kopf statt eines leeren.

Der fiskalische Beleg (`receipt-escpos.renderer.ts`) ist davon **nicht** betroffen
— er behält seinen eigenen Verkäufer-Kopf. Er wird vom Edge aus weiterhin gar
nicht aufgerufen (nur exportiert), siehe
[ADR 0007](../adr/0007-beleg-bon-system.md).

### Mengen- und Nummernspalte der Positionen (#1707)

Menge, Artikelnummer und Name stehen nicht mehr als ein Text in der Namensspalte, sondern in eigenen Spalten. Die
Klammern und Namen beginnen so unabhängig von der Menge an derselben Stelle.

```
12x (P   1) Salami         114,00 EUR
 2x (P  12) Hawaii          24,00 EUR
        Extra Käse           3,00 EUR
    (P 123) Diavolo         11,00 EUR
```

| Regel | Umsetzung |
|---|---|
| Mengenspalte | rechtsbündig, so breit wie die größte **gedruckte** Menge des ganzen Bons plus ein Leerzeichen (`2x ` = 3, `12x ` = 4, `120x ` = 5 Zeichen). Quelle der Regel „erst ab 2" bleibt `amountPrefix`; die Menge kommt aus `effectiveLineItems`, nach einem Split zählen die abgegebenen Mengen nicht mit |
| Nur Menge 1 | Die Spalte entfällt, links entsteht keine Lücke |
| Artikelnummer | Die Nummer steht rechtsbündig **in** der Klammer: `(P   1)`, `(P  12)`, `(P 123)`. Die Breite gilt **je Block** (Warengruppe bzw. Kombination) und richtet sich nach dem längsten `<Kürzel> <Nummer>`, auch bei verschieden langen Kürzeln. Getränke ohne Nummer rücken so nicht wegen der Pizzen ein |
| Artikel ohne Nummer in einem Block mit Nummern | Der Name steht unter den Namen der anderen, die Klammer bleibt leer |
| Umbruch langer Namen | Die Fortsetzungszeile beginnt unter dem ersten gedruckten Zeichen des Artikels (Klammer, ohne Nummer der Name), nicht unter der Menge und nicht unter dem Namen. Auf 58 mm blieben neben `12x (P 123) ` sonst nur 8 Zeichen |
| Unterzeilen (Extras, Menü-Bestandteile, Font B) | rücken um die Mengenspalte ein, in Dots auf ganze Font-B-Zeichen **aufgerundet** (`2x ` = 36 Dots = 4 Zeichen, `12x ` = 48 Dots = 6 Zeichen). Die Namensspalte ist um denselben Betrag schmaler, die Betragsspalte endet an der Kante der Hauptzeile |

Menge und leere Nummer stehen in eigenen Tabellenzellen: `table()` des Encoders verwirft führende Leerzeichen einer
Zelle beim Umbruch, ein aufgefüllter Name stünde sonst nicht mehr untereinander. Die Leerzeichen **in** der Klammer
(`(P   1)`) bleiben erhalten; sie können nur umbrechen, wenn die Namensspalte schmaler als die Klammer wäre.

### Abholzeit statt Registrierungszeit

Unter dem `INNEN`/`AUSSEN`-Badge steht die **Abholzeit** — nach der Bestellnummer
die größte Zeile des Bons:

| `estimatedDuration` | Ausgabe |
|---|---|
| > 0 | `Abholung <hh:mm>` aus `recordingDate + estimatedDuration`, formatiert über `formatPrintTime` |
| 0 oder fehlend | `SOFORT` — ohne Präfix; „Abholung SOFORT" wäre eine Zeitangabe, die keine ist |

**Die Schriftbreite richtet sich danach, was noch in eine Zeile passt** (`pickupWidth()`).
Die Höhe ist immer dreifach — sie macht den Bon aus zwei Metern lesbar und kostet
keine Spalten. Gemessen:

| Papier | Spalten | `Abholung 12:15` (14 Zeichen) | gewählt |
|---|---|---|---|
| 80 mm | 48 | dreifach = 16 Spalten, passt | `size(3, 3)` |
| 58 mm | 32 | dreifach = 10 Spalten, bräche um | `size(2, 3)` |

Ohne diese Fallunterscheidung stünde auf 58 mm „Abholung" über „12:15" — ein
Umbruch, der wie ein Versehen aussieht.

Die Fertigungszeit ist `estimatedDuration` (Minuten, aus der Kachelauswahl des
Bestelldialogs) — **nicht** `Order.targetCompletionAt`. Das Feld steht im Schema
und in der Migration, wird aber nirgends im Produktivcode geschrieben oder
gelesen. Dieselbe Rechnung liegt in `order.service.ts` für die Restzeit-Anzeige.

⚠️ Auf **Bestandsdaten** ist `estimatedDuration = 0` nicht von „nie gefragt" zu
unterscheiden — dort kann `SOFORT` stehen, wo nie eine Zeit gewählt wurde.

Der Metablock behält den Registrierungszeitpunkt, jetzt als **`Bestellzeit:`**
statt `Uhrzeit:` — der Bon trägt seit #342 zwei Zeitangaben.

🚨 Beide Zeitangaben laufen über `print-date-format.ts`. `toLocale*` ohne
`timeZone` druckt im Container UTC
([ADR 0035](../adr/0035-druckvorlagen-formatieren-in-der-filialzeitzone.md)).

⚠️ **Nur der IP-Druckpfad rendert serverseitig.** MQTT-Drucker bekommen ihre
Nutzlast vom POS-Client (`order-print.service.ts`) und sehen von alledem nichts.

---

## 12. Ein Render je Zieldrucker — nicht ein Buffer für alle

Seit [panary/panary-core#346](https://github.com/panary/panary-core/issues/346)
rendert der Bestellbon-Pfad **für jeden Zieldrucker einzeln**, mit dessen eigener
Papierbreite. Die Schleife liegt in
[`print-job.builder.ts`](../../apps/api-edge/src/print-server/print-job.builder.ts)
als `executeOrderReceiptJob` — direkt neben `executePrintJob`, dem generischen
Druckpfad.

### Was vorher falsch war

`/print-order` nahm die Papierbreite vom **ersten** aktiven IP-Drucker, renderte
einmal und schickte genau diesen Buffer an alle Ziele:

| Konfiguration | vor #346 | seit #346 |
|---|---|---|
| ein Drucker | korrekt | unverändert |
| zwei × 80 mm | korrekt | unverändert (byte-identische Bons) |
| 80 mm **und** 58 mm | der zweite bekam das Layout des ersten — Tabellen brachen um, Beträge rutschten aus der Spalte | jeder bekommt seine Spaltenzahl (`COLUMNS_MAP`: 58mm=32, 80mm=48) |

Die Reihenfolge entschied also über das Layout: Derselbe 58-mm-Drucker druckte
richtig oder falsch, je nachdem, wer in `printSettings.printers[]` vor ihm stand.

### Warum die beiden Druckpfade in einer Datei liegen

`executePrintJob` (generischer Druck, `/print`) machte es von Anfang an richtig —
es baute den Buffer innerhalb der Drucker-Schleife. Der Bestellbon-Pfad tat es
nicht, und der Unterschied fiel über Monate niemandem auf, weil die beiden
Schleifen in verschiedenen Dateien standen. Sie stehen jetzt bewusst
nebeneinander.

### Fehler bleiben pro Drucker

Der `try` umschließt **Rendern und Senden**. Ein Fehlschlag für ein Ziel reißt die
übrigen nicht mit; `results` trägt weiterhin einen Eintrag je Drucker, und die
Events `print.order_success` / `print.order_error` feuern je Drucker — ergänzt um
`paperWidth`, damit im Edge-Log nachweisbar ist, mit welcher Breite tatsächlich
gerendert wurde, und beim Fehler-Event um `phase: 'render' | 'send'`. Die Trennung
der beiden Hälften entsteht mit #346 überhaupt erst; ohne das Feld sähe ein
Renderfehler im Log aus wie ein abgezogenes Kabel.

🚨 **Verhaltensänderung:** Ein **Render**fehler beantwortete den Auftrag früher mit
HTTP 500; jetzt antwortet er mit HTTP 200 und `success: false` am betroffenen
Drucker — dieselbe Form, die der „keine Drucker"-Zweig schon nutzt und die §0 als
Vertrag nennt.

Der einzige bekannte Aufrufer ist davon **nicht** betroffen: `OrderPrintService`
prüft `response.success === false` und wirft
(`libs/domains/orders/data-access/src/lib/services/order-print.service.ts:86`).
Die Änderung trifft nur einen Aufrufer, der allein auf den Statuscode sieht —
heute gibt es keinen, künftige gibt es vielleicht.

### Kein Buffer-Cache über gleiche Papierbreiten

Zwei Drucker gleicher Breite ergeben denselben Buffer — gecacht wird er trotzdem
nicht. Ein geteilter Buffer ist genau die Form des Fehlers, den #346 behebt, und
seit #347 hängt die Vorlage **zusätzlich an der Druckerrolle** (§13): Ein
Cache-Schlüssel aus der Breite allein wäre still falsch und gäbe dem
Küchendrucker den Bon des Kassendruckers. Gemessener Preis des zweiten Renders:
**~1,5 ms** (Bon mit 12 Positionen, 80 mm, n=500).

### `encoding` wirkt seit #376

Bis [panary/panary-core#376](https://github.com/panary/panary-core/issues/376)
wurde `PrinterConfig.encoding` gelesen und weitergereicht, aber nirgends
ausgewertet. Es wird jetzt **in der Drucker-Schleife** aufgelöst, wie die
Papierbreite — zwei Drucker mit verschiedenem Zeichensatz bekommen zwei
verschiedene Bons. Details in §14.

### Nachweis

[`print-job.builder.spec.ts`](../../apps/api-edge/src/print-server/print-job.builder.spec.ts)
fährt echte TCP-Listener auf `127.0.0.1` statt eines Modul-Mocks von
`sendToNetworkPrinter` — gemessen wird, was auf der Leitung landet. Geprüft:
zwei Breiten ergeben zwei verschiedene Buffer mit je 48 bzw. 32 Spalten, zwei
gleiche Breiten ergeben identische, und ein unerreichbares Ziel lässt das andere
drucken. Die Mutationsprobe (alter Fehler wieder eingesetzt) lässt zwei der vier
Tests fallen.

⚠️ **Nur der IP-Pfad ist betroffen.** MQTT-Drucker bekommen ihre Nutzlast vom
POS-Client (`order-print.service.ts`); dort rendert das Backend gar nicht.

---

## 13. Druckerrolle: welcher Bon an welches Ziel

Seit [panary/panary-core#347](https://github.com/panary/panary-core/issues/347)
trägt jeder Drucker eine Rolle, und `renderOrderReceipt` kennt dazu zwei
Varianten. Die Ableitung steht in
[`order-receipt.renderer.ts`](../../apps/api-edge/src/print-server/order-receipt.renderer.ts)
als `receiptVariantForRole`, die Auswertung in
[`print-job.builder.ts`](../../apps/api-edge/src/print-server/print-job.builder.ts)
innerhalb der Drucker-Schleife aus §12.

| `printer.role` | Variante | Filialkopf | TSE-Block | Positionen, Nachlässe, Gesamt |
|---|---|---|---|---|
| `kitchen` | `kitchen` | — („Panary-Bestellsystem", §11) | — | ✅ |
| `receipt` | `full` | ✅ | ✅ (bei `order.tse`) | ✅ |
| `both` | `full` | ✅ | ✅ (bei `order.tse`) | ✅ |
| **fehlend** | `full` | ✅ | ✅ (bei `order.tse`) | ✅ |

**Der Küchenbon behält Preise und Summen.** Das ist eine Entscheidung, keine
Auslassung: Die Küche soll sehen, was der Gast zahlt. Unterschied sind
ausschließlich die beiden Blöcke oben — bei einer Order ohne TSE sind beide
Varianten **ab „Bestellnummer" byte-identisch**, und genau das prüft ein Test.
Davor steht seit #1257 der jeweilige Kopf (Filiale bzw. Systemzeile, §11).

### Der Bestands-Default entscheidet über den Schaden

🚨 **Ein Drucker ohne `role` ist `both`, nie `kitchen`.** Würde es umgekehrt
gewertet, verlöre jede Bestandsinstallation beim Update still Filialkopf und
TSE-Block vom Kundenbeleg — ohne Fehler, ohne Log, sichtbar erst auf Papier.

`receiptVariantForRole` liefert `kitchen` deshalb **nur** für exakt `'kitchen'`.
`undefined`, `null`, `''`, `'KITCHEN'`, ein Tippfehler und jede künftige Rolle
fallen auf den Vollbon. Der `default: 'both'` im TypeBox-Schema ist
**dokumentierend, nicht wirksam** — der geteilte `dataValidator` läuft ohne
`useDefaults`, AJV füllt nichts nach (dieselbe Lage wie bei `port` und
`encoding`).

### `primaryTopics` war tot, nicht ungenutzt

Das Feld stand bis #347 im Schema, im Edge-`PrinterConfig` und im
Admin-Formulartyp — mit **keinem** Eingabefeld und **keiner** Leseposition. Der
Name passt zu `lineItem.topic`; gedacht war eine Zuordnung Warengruppe→Drucker,
gebaut wurde sie nie. Es ist entfernt, nicht verdrahtet: Der Unterschied
zwischen Küchenzettel und Quittung liegt nicht im Sortiment, sondern im
Belegcharakter (Begründung und verworfene Alternative:
[ADR 0045](../adr/0045-druckerrollen-statt-stations-routing.md)).

Bestandsdaten dürfen den Schlüssel behalten — das Schema setzt kein
`additionalProperties: false`, eine Migration gibt es deshalb nicht.

### Was das Log zeigt

`print.order_success` und `print.order_error` tragen neben `paperWidth` jetzt
`variant`. `/print-server/*` sind rohe Koa-Routen und laufen nicht durch
`canonicalLog` (§0) — ohne das Feld sähe ein falsch gerollter Drucker im
Edge-Log aus wie ein richtig gerollter.

### Wo die Rolle gepflegt wird

Im Edge-Admin: Auswahlfeld im Drucker-Dialog, Spalte in der Liste. Beides erbt
die Cloud-Hoheit-Sperre der Druckerverwaltung über `readOnly` — in einer
gepairten Filiale ist das Feld sichtbar, aber nur im Notfall-Modus editierbar
([ADR 0001](../adr/0001-emergency-override.md)). Der reguläre Pflegeort ist die
Cloud, und dort fehlt das Feld bis
[cloud#487](https://github.com/panary/panary-cloud/issues/487) — **ohne den
Cloud-Teil kann ein Kunde die Rolle faktisch nicht setzen**.

Der Notfall-Override-Pfad im Sync
(`panary-cloud/apps/api-cloud/src/services/sync/sync.ts`, Zweig
`printSettings.printers/<pid>`) zieht das Feld ohne Änderung mit: Er ersetzt den
Drucker-Datensatz als Ganzes und kennt außer `pid` kein Feld namentlich.
Geprüft 2026-09-21.

⚠️ **Nur der IP-Pfad kennt die Rolle.** MQTT-Drucker bekommen ihre Nutzlast vom
POS-Client (`order-print.service.ts`); dort rendert das Backend nicht und die
Variante existiert nicht. Wer die Trennung dort erwartet, irrt.

---

## 14. Zeichensatz je Drucker

Seit [panary/panary-core#376](https://github.com/panary/panary-core/issues/376)
wirkt `printSettings.printers[].encoding`. Vorher gab es das Feld als Freitext in
beiden Admin-Oberflächen, und kein Wert änderte den Bon.

### Ein Ort für den Encoder

Alle drei Renderpfade (Vorlage `buildEscposBuffer`, Bestellbon
`renderOrderReceipt`, fiskalischer Beleg `renderReceiptEscPos`) erzeugen den
Encoder über `createEscposEncoder(columns, encoding)` in
[`escpos.adapter.ts`](../../apps/api-edge/src/print-server/escpos.adapter.ts).
Dort wird der Wert auf eine Codepage der Library abgebildet und per `codepage()`
gesetzt.

| Gepflegter Wert | Codepage | `ESC t` (Epson) | Zusätzlich gegenüber CP437 |
|---|---|---|---|
| leer, `CP437` | `cp437` | 0 | — |
| `CP850` | `cp850` | 2 | weitere westeuropäische Akzente |
| `CP858` | `cp858` | 19 | **€** |
| `WINDOWS-1252` | `windows1252` | 16 | **€, „ " ' und – —** |

Die Liste steht als `PRINTER_ENCODINGS` in `@panary/locations/domain`
([`printer-encoding.ts`](../../libs/domains/locations/domain/src/lib/printer-encoding.ts)).
Angeboten wird nur, was die voreingestellte Zuordnung `epson` der Library kennt.
Ein Wert außerhalb davon ließe `codepage()` werfen („Codepage not supported by
printer"), und der Drucker bekäme gar keinen Bon.

### Byte-Gleichheit ist die Regressionsgrenze

🚨 **Ein Drucker ohne Angabe oder mit `CP437` druckt byte-identisch zum Stand vor
#376.** Gemessen an Encoder 3.0.3: `codepage('cp437')` und kein Aufruf schreiben
beide genau ein `ESC t 0` vor den ersten Text. Ein Default, der auf eine andere
Codepage zöge, änderte jeden Bon der Flotte auf einmal.
[`escpos.adapter.spec.ts`](../../apps/api-edge/src/print-server/escpos.adapter.spec.ts)
vergleicht dafür gegen einen Encoder, der **direkt aus der Library** ohne
Codepage gebaut ist. Ein Vergleich über `createEscposEncoder` prüfte den neuen
Code nur gegen sich selbst.

### Unbekannte Werte drucken trotzdem

Bestandswerte stammen aus dem Freitextfeld. Die Auflösung
(`resolvePrinterCodepage`) ignoriert Groß-/Kleinschreibung und Trennzeichen
(`cp858`, `CP-858`, `Windows 1252`). Was danach nicht passt (`CP9999`, `UTF-8`),
druckt in CP437 und schreibt ein Event:

```
event: print.encoding_unknown   printer: <Name>   encoding: <gepflegter Wert>   codepage: cp437
```

Das Event ist nötig, weil `/print-server/*` nicht durch `canonicalLog` läuft (§0).
Ohne es sähe ein Tippfehler im Log aus wie ein bewusst gewähltes CP437.
`print.order_success` trägt zusätzlich `codepage`.

Das Schema bleibt `Type.String` und wird **nicht** auf die vier Werte verengt:
Ein engeres Schema wiese die Filiale mit einem alten Freitextwert beim nächsten
Speichern oder Sync ab. Eine Migration gibt es deshalb nicht.

### Wo das Encoding gepflegt wird

Im Edge-Admin ist es eine Auswahlliste neben der Papierbreite. Ein unbekannter
Bestandswert erscheint dort als eigene Option („… — unbekannt, druckt als
CP437") und wird beim Öffnen und Speichern nicht still ersetzt. Bekannte
Schreibweisen (`cp858`) werden auf die kanonische Option (`CP858`) gezogen
(`canonicalPrinterEncoding`).

Wie die Rolle (§13) erbt das Feld die Cloud-Hoheit-Sperre. Der reguläre
Pflegeort ist die Cloud, und dort ist das Feld bis
[cloud#840](https://github.com/panary/panary-cloud/issues/840) weiter Freitext. Der Edge wertet beide Formen gleich aus.

### Was kein Encoding repariert: Transliteration seit #517

Halbgeviertstrich und typografische Anführungszeichen gibt es in **keiner** der
DOS-Codepages (437/850/858). Nur `WINDOWS-1252` enthält sie, setzt aber einen
Drucker voraus, der `ESC t 16` befolgt. Bis
[panary/panary-core#517](https://github.com/panary/panary-core/issues/517) wurden
sie deshalb zu `?` — in Produkt-, Modifier- und Rabattnamen, in die sie per
Copy-Paste geraten.

Seit #517 hängt `createEscposEncoder` eine Ersetzung an den Encoder
([`escpos-transliteration.ts`](../../apps/api-edge/src/print-server/escpos-transliteration.ts)),
also an dieselbe eine Stelle wie die Codepage. Sie greift für `text()` und damit
`line()`, für Text-Zellen von `table()` und für Callback-Zellen, die einen
eigenen Zellen-Encoder bekommen.

| Zeichen | Ersatz |
|---|---|
| `–` `—` `‒` `‐` `−` | `-` |
| `„` `“` `”` `«` `»` `″` | `"` |
| `‚` `‘` `’` `‹` `›` `′` | `'` |
| `…` | `...` |
| `€` | `EUR` |
| `→` `←` `×` `·` `•` | `->` `<-` `x` `.` `*` |
| `™` `©` `®` | `(TM)` `(C)` `(R)` |
| schmale / geschützte Leerzeichen | Leerzeichen |
| weiches Trennzeichen, Nullbreite-Zeichen | entfällt |

🚨 **Ersetzt wird nur, was die Codepage des Druckers nicht darstellen kann.**
Gemessen wird das an der Library selbst, nicht an einer eigenen Liste: `€`
bleibt unter `CP858` das Eurozeichen (0xD5), `–` und `„` bleiben unter
`WINDOWS-1252` stehen, `·` und `«` unter CP437. Eine pauschale Ersetzung nähme
#376 sein Ergebnis wieder weg. `€` → `EUR` unter CP437/CP850 ist eine
inhaltliche Entscheidung (Michael, 2026-10-03): lesbar statt `?`, auch wenn der
Name dadurch anders auf dem Bon steht.

**Steuerbytes zählen als nicht darstellbar.** CP437 bildet in der Library `♥`
auf 0x03 und `→` auf 0x1A ab — am Bildschirm Glyphen, im ESC/POS-Strom
Steuerzeichen. Vor #517 gingen solche Bytes unverändert an den Drucker; jetzt
wird `→` zu `->` und `♥` zu `?`.

**Byte-Gleichheit bleibt die Regressionsgrenze.** Reines ASCII kehrt ohne
Prüfung unverändert zurück; Umlaute und Akzente stehen in jeder angebotenen
Codepage und bleiben. Ein Bon ohne typografische Zeichen ist byte-identisch zu
einem Encoder direkt aus der Library — der Test vergleicht Text, `line()` und
eine Tabelle mit Text- und Callback-Zelle unter CP437, CP858 und Windows-1252.
Vorher zerlegte Umlaute (`u` + U+0308, macOS-Copy-Paste) werden per NFC
zusammengesetzt.

Was weder Codepage noch Tabelle trägt, wird `?` und meldet sich **einmal je
Bon** beim `encode()`:

```
event: print.unmappable_chars   codepage: cp437   chars: [{ char: ♥, codepoint: U+2665, count: 1 }]
```

Die Tabelle ist eine Annahme über Copy-Paste-Quellen (Word, Web), kein Auszug
aus Katalogdaten. Statt eines einmaligen Bestands-Scans zeigt das Event laufend,
welche Zeichen in der Praxis fehlen. Ob ein Drucker das Ersetzte auch druckt,
zeigt erst das Papier: Die Tests messen den Bytestrom.

⚠️ **Nur der IP-Pfad wertet das Feld aus.** MQTT-Drucker bekommen ihre Nutzlast
vom POS-Client; dort rendert das Backend nicht.

---

## 15. Währung auf dem Bestellbon abschaltbar

Seit [panary/panary-core#1258](https://github.com/panary/panary-core/issues/1258)
entscheidet `location.settings.receiptSettings.showCurrency`, ob hinter den
Beträgen des Bestellbons `EUR` steht. Gepflegt wird es in panary-cloud unter den
Bon-Einstellungen ([cloud#1654](https://github.com/panary/panary-cloud/issues/1654)).

| `showCurrency` | Ausgabe |
|---|---|
| fehlt | `12,30 EUR` — wie vor #1258 |
| `true` | `12,30 EUR` (byte-identisch zum fehlenden Feld) |
| `false` | `12,30` |

Der Schalter gilt an **jeder** Betragsstelle und in beiden Varianten (§13):
Positionen, Menü-Aufpreise, Modifier, Kombinationssumme, Nachlass und „Gesamt".
Formatiert wird über eine Funktion (`fmtAmount`); der Wert wird einmal in
`renderOrderReceipt` gelesen und durchgereicht.

**Menü-Aufschlag an Komponenten (core#1452):** Die Betragsspalte einer Menü-Beilage oder eines Menü-Getränks
druckt nur den beim Buchen an der Zeile festgeschriebenen `surcharge` (Euro brutto je Stück der Komponente),
mengen-skaliert über `menuComponentSurchargeLineCents` (`component.amount × line.amount`). Fehlt das Feld
(Bestand, ältere Kassen) oder ist das Menü ein `FIXED_PROPORTIONAL`-Festpreis, bleibt die Spalte leer. Ein
General-Preis der Filiale (`genericProductSettings`) liest der Bon nicht mehr; der Positionsbetrag
(`lineItemGrossCents`) bleibt davon unberührt. Ein Nachdruck einer Bestandsbestellung zeigt deshalb an den
Komponenten keinen Betrag mehr, die Summe bleibt gleich. Begründung: [ADR 0071](../adr/0071-menue-aufschlag-wird-beim-buchen-festgeschrieben.md).

🚨 **Der Bestands-Default sitzt allein im Renderer:**
`settings?.receiptSettings?.showCurrency !== false`. Eine Prüfung auf Truthiness
nähme jeder Bestandsfiliale beim Update still die Währung, denn keine trägt das
Feld. Das Schema hat bewusst **kein** `default` — es wäre ohnehin nur
dokumentierend, weil der `dataValidator` ohne `useDefaults` läuft (dieselbe Lage
wie bei der Druckerrolle, §13).

Die **Trennlinie über der Kombinationssumme** folgt der Betragsbreite
(`'-'.repeat(betrag.length)`), rechtsbündig über dem Betrag. Vorher stand dort
fest `--------`, acht Zeichen wie `x,xx EUR`. Mit `EUR` ist die Linie bei
Summen ab 10,00 seit #1258 deshalb länger als vorher, bei einstelligen gleich.

**Kein Sync-Umbau:** Die Edge speichert `settings` als ganze JSON-Spalte
(`LOCATION_JSON_FIELDS` in `services/locations/locations.ts`), `receiptSettings`
hat kein `additionalProperties: false`. Das Feld reist mit dem bestehenden
Cloud→Edge-Sync.

⚠️ Bis cloud#1654 gemergt ist, baut die cloud-Seite „Belege" `receiptSettings`
beim Speichern aus festen Feldern neu auf. Ein per API gesetztes `false` geht dann
still verloren, und der Bon druckt wieder `EUR` — die sichere Richtung.

Nicht betroffen ist der fiskalische Beleg (`receipt-escpos.renderer.ts`, Währung
aus `receipt.currency`); er wird vom Edge nicht aufgerufen
([ADR 0007](../adr/0007-beleg-bon-system.md)). Und wie überall in diesem Dokument
gilt: **Nur der IP-Pfad** rendert serverseitig, MQTT-Drucker bekommen ihre
Nutzlast vom POS-Client und sehen den Schalter nicht.

---

## 16. Betragsspalte in Font-B-Tabellen

Eine `table()` rechnet ihre Spaltenbreiten in den Zeichen des **aktiven Fonts**. `font('B')` stellt den Composer auf
`chars / 42 * 56` Spalten um (`fontBColumns()` in `escpos.adapter.ts`): 64 auf 80 mm, abgerundet 42 auf 58 mm, je
Zeichen 9 statt 12 Dots. Der Font steht vor der Tabelle (§10, `font()` wirft in Zellen).

**Der Fehler** ([#1444](https://github.com/panary/panary-core/issues/1444), Drucktest am 2026-11-15): Die Unterzeilen
des Bestellbons (Menü-Komponenten, Modifier, Extras) und die MwSt-Zeilen des Belegs druckten in Font B, rechneten
aber mit den Font-A-Breiten der Hauptzeile. `marginLeft` zählt zur Spaltensumme dazu, nicht in sie hinein:

| | Zeichen Font B | Dots (80 mm) | Dots (58 mm) |
|---|---|---|---|
| Hauptzeile (Font A, 48 bzw. 32 Zeichen) | – | 576 | 384 |
| Unterzeile vorher: 4 + 32 + 12 | 48 bzw. 32 | 432 (**−144**) | 288 (**−96**) |
| Unterzeile nachher: 4 + 44 + 16 | 64 bzw. 42 | 576 | 378 |

Die Betragsspalte behält die Breite der Hauptzeile **in Dots** (12 Zeichen Font A = 16 Zeichen Font B), die
Namensspalte nimmt den Rest. Auf 58 mm bleiben 6 Dots Rundung, weil 42 × 9 nicht 384 ergibt. Die Namensspalte der
Unterzeilen ist dadurch breiter (44 statt 32 Zeichen auf 80 mm, 22 statt 16 auf 58 mm), lange Namen brechen später um.

**Die Regel:** Jede Tabelle in Font B bekommt ihre Breiten über `fontBColumns()`, nie die Zahlen der Font-A-Zeile.

**Messung:** `order-receipt.renderer.spec.ts` und `receipt-escpos.renderer.spec.ts` vergleichen die rechte Kante der
Zeilen in Dots (`leadDots + contentDots` aus `test/escpos-layout.ts`) mit der der Hauptzeile, je 80 mm und 58 mm,
mit und ohne `EUR`. Der Test misst die Zellenbreite, die der Encoder annimmt, nicht das Papier: Ob ein Druckermodell
Font B mit 9 Dots druckt, zeigt nur der Ausdruck.
