---
type: Domain Concept
title: POS-Kasse — Schließen, Kombinationen mit Stückzahl, Steuerleiste
description: 'Wie die Kasse das Schließen absichert, Kombinationen stückweise bildet und auflöst, Modifier-Mengen anzeigt, beim Hinzufügen zur Zeile scrollt und sie hervorhebt, die markierte Zeile über die Steuerleiste bearbeitet und ihre Zonen auf breiten wie schmalen Kassen anordnet und mit Maus einen Hover zeigt.'
tags: [orders, pos, ui]
status: stable
generated: { by: claude-code/sonnet-5.6, at: 2026-12-28T21:58:00Z }
---

# POS-Bestelldialog — Bedienung

Seit [#795](https://github.com/panary/panary-core/issues/795). Anlass: Rückmeldungen von einem Kunden
mit breiten Bildschirmen. Ein Fehltipp auf das X verwarf die Bestellung. Positionen in einer
Kombination ließen sich nicht anpassen. Aus „3× Schnitzel" ging immer alles oder nichts in eine
Kombination. Zwei rote Mülleimer ließen offen, welcher was löscht. Der Code liegt in
`libs/domains/orders/feature-pos-order-dialog/src/lib/` (`order-dialog.component.*`,
`product-customize-panel.component.ts`).

## Schließen und Leeren

| Aktion | Verhalten |
| --- | --- |
| „Übersicht" (bis core#828 das X), nichts gebucht | zurück zum Dashboard |
| „Übersicht", je ein Artikel gebucht (auch wenn alles wieder gelöscht ist) | Rückfrage „Bestellung verwerfen?" |
| Browser-Zurück oder anderer Menüpunkt | wie „Übersicht" ([Kasse als Route](pos-kasse-route.md#verlassen-der-kasse)) |
| Mehr → „Bestellung leeren" mit Positionen | Rückfrage „Bestellung leeren?" (kein Rückgängig) |

Beide Rückfragen öffnen mit `disableClose: true`. Ein Tipp daneben oder ESC schließt sie nicht, nur
die zwei Tasten. Gemerkt wird das gebuchte Artikel in `#hadInput`. Der Merker fällt nie zurück, denn
wer getippt hat, war mitten in einer Bestellung. Der Dialog selbst ist `ConfirmDialogComponent` aus
`@panary/shared/ui-common`, aus der Vorbestellungsliste dorthin gehoben (optional `cancelText`).

## Kombinationen

| Tipp auf | Wirkung |
| --- | --- |
| Kopf der Kombination | markiert die ganze Kombination (auch von einer markierten Position aus). Darunter die Steuerleiste mit −, +, „Kombi lösen" und Löschen (mit Rückgängig). Zweiter Tipp hebt die Markierung auf. |
| Position in der Kombination | markiert sie wie eine freie Zeile; „Anpassen" in der Steuerleiste öffnet das Panel, Löschen trifft nur sie |

Seit [core#829](https://github.com/panary/panary-core/issues/829) sitzen Lösen und Löschen in der
Steuerleiste unter der Kombination. Die Funktionstasten über dem Raster sind entfallen, das Raster bleibt
stehen, und ein Kacheltap legt in die markierte Kombination ([#271](https://github.com/panary/panary-core/issues/271)).

### Stückzahl beim Kombinieren

Im Kombi-Menü zählt jeder Tipp auf eine Kachel ein Stück hoch: 1/3 → 2/3 → 3/3 → aus. Die Zahl steht
als Abzeichen an der Kachel (`PosButtonUiState.countLabel`), nicht im Namen, denn lange Namen füllen
die Kachel schon. „Kombinieren" spaltet die gezählten Stück per `splitOffPieces` ab
(`@panary/orders/domain`, `line-identity.ts`) und gibt nur ihnen die `bundleNumber`. Der Rest bleibt
freie Zeile. „Alle Artikel kombinieren" nimmt weiter ganze Zeilen.

### Herauslösen

An einer markierten Position einer Kombination erscheint „n herauslösen", im Panel-Fuß oder (ohne
Panel) als Funktionstaste. `n` ist der Multiplikator, ohne Eingabe 1, höchstens die Stückzahl der
Position. Die Beschriftung zieht mit jedem Ziffernblock-Tipp mit. Das gelöste Stück wird freie
Zeile und geht über `mergeIdenticalLines` in einer gleichen freien Zeile auf, weil die
`bundleNumber` Teil des Zeilenschlüssels ist. Bleibt nur eine Position übrig, löst sich die
Kombination auf.

**Grenze:** Eine Zeile mit Modifiern „je Zeile" (`modifierScope` nicht `unit`) ist nicht teilbar
(`isSplittableLine`). Beim Kombinieren geht sie dann als Ganzes, beim Herauslösen kommt die Meldung
„nur als Ganzes herauslösen".

## Produktraster folgt dem Katalog (core#1717)

Die Kacheln einer Produktgruppe sind aus dem Katalog abgeleitet (`#gridSource` und `#gridButtons`), auch in der
Nachfolger-Gruppe eines Menüs. Löschen, Deaktivieren, Umbenennen und eine Preisänderung aus dem Abgleich wirken auf
das offene Raster, ohne Neuladen. Vorher kopierte das Raster die Produkte beim Öffnen der Gruppe: Die Kachel blieb
stehen, bis jemand die Gruppe neu öffnete, und ein Tipp buchte den alten Preis. Gebuchte Zeilen behalten Name und
Preis. `clearButtons()` setzt die Quelle zurück, ein Ablauf (Menü, Pager, Tisch, Kombination) zeigt nur seine
Tasten. Optionsgruppen, Extra- und Soßen-Raster kopieren weiter beim Öffnen des Schritts.

## Warenkorb-Anzeige

- **Menge 1** zeigt kein „1×". Die Spalte bleibt reserviert, damit die Namen bündig stehen. Der Bon
  zeigt „1×" weiterhin.
- **Modifier-Menge je Stück mit „je“** ([core#1589](https://github.com/panary/panary-core/issues/1589), löst die
  Gesamtzahl aus core#795 Punkt 2 ab). Zählt die Zeile ihre Extras je Stück und hat mehrere Stück, steht die Menge
  je Stück davor: „2× Pommes / + je 2x Mayonaise +2,80 €“. Die Menge ist die je Stück, der Betrag der für alle
  Stück, wie der Bon. Mit „je“ bleibt auch „je 1x“ stehen. Eine Zeile mit einem Stück zeigt „2x Mayonaise“ ohne
  „je“, Menge 1 zeigt keine Angabe. Abgewählte Zutaten („ohne Eier“) und Minus-Marker zeigen nie eine Menge.
  Dieselbe Regel gilt im Warenkorb (auch in der Kombination), unter „Offen“ (freie Position, Kombination, Extras an
  Beilage und Getränk) und im Verlauf. Sie liegt in `modifierQuantity` (`libs/domains/orders/domain`, neben
  `modifiersCountPerUnit`, derselben Quelle wie das „je“ auf dem Bon); das Wort „je“ steht als
  `COMMON.PER_UNIT` in den Sprachdateien. Die Summe rechnet weiter allein `compute-order-tax`.
- **Durchstrich heißt Rabatt** ([core#1583](https://github.com/panary/panary-core/issues/1583)). Die Zeile
  zeigt ihren Betrag (`calculateArticlePrice`) ohne Durchstrich, auch mit Extras, abgewählten Zutaten oder
  Menü-Aufschlägen. Vorher stand der Grundpreis ohne Extras durchgestrichen davor und las sich wie ein
  Rabatt, obwohl Extras den Preis erhöhen. Wie der Betrag entsteht, zeigen die Extras-Zeilen darunter mit
  ihren Auf- und Abpreisen. Durchgestrichen bleiben nur der Bestellrabatt in der Summe („Ohne Rabatt“) und
  die Namen abgewählter Zutaten. Die Funktion `calculateArticlePriceWithoutExtras` bleibt Teil von
  `@panary/orders`, der Dialog nutzt sie nicht mehr. Gegenstelle: [Rabatte](rabatte.md).

### Beim Hinzufügen (core#1116)

Nach jedem Produkt-Tipp zeigt der Warenkorb die betroffene Zeile und hebt sie kurz hervor
([core#1116](https://github.com/panary/panary-core/issues/1116), Variante A).

| Fall | Scrollziel | Hervorhebung |
| --- | --- | --- |
| neue Position | die neue, letzte Zeile | fährt in 200 ms 8 px von oben ein, leuchtet danach 900 ms in Mint (`--accent-soft`) aus |
| dasselbe Produkt nochmal | die hochgezählte Zeile | Anzahl hüpft (scale 1.15, 180 ms), Zeile leuchtet 900 ms |

- **Ein Weg zum Scrollen.** `revealCartLine` in `cart-scroll.ts` scrollt mit derselben Bewegung wie die
  Steuerleiste (`block: 'nearest'`, sanft), ebenfalls per `afterRenderEffect`. Öffnet das Hinzufügen zugleich
  eine Steuerleiste (Anpassen, Menü-Ablauf), läuft deren Effekt danach und hat das letzte Wort.
  Unten bleibt Platz für Außenabstand und Listenrand (`scroll-margin-bottom` 0,75rem). Eine neue Zeile bekommt
  8px dazu, denn `scrollIntoView` misst sie, während sie noch einfährt und um diesen Versatz höher steht. Ohne
  den Zuschlag blieb sie danach 8px angeschnitten ([core#1121](https://github.com/panary/panary-core/issues/1121),
  im Sichttest #1119 gemessen).
- **Eigenes Wischen geht vor.** Hat die Bedienung in den letzten 1,5 s selbst in der Liste gewischt
  (`touchmove`, `wheel`; passive Listener außerhalb der Change Detection), springt sie nicht. Das
  `scroll`-Ereignis taugt dafür nicht, es feuert auch beim Scrollen von selbst. Die Hervorhebung kommt trotzdem.
- **Neustart statt Stapeln.** Ziel ist das Signal `cartPing` (`lineId`, `kind`, `seq`). Die Klasse wechselt
  mit jedem Tippen zwischen `kasse-line-<kind>-0` und `-1`, und die SCSS legt jede Animation doppelt an: Nur ein
  neuer Animationsname startet sie neu. Nach 1,2 s räumt ein Timer `cartPing` ab, sonst spielte ein Umbau der
  Liste (Kombinieren, Herauslösen) die Animation erneut ab.
- **Nur `transform` und `opacity`.** Das Mint liegt als Fläche in `::before` hinter dem Inhalt und blendet über
  `opacity` aus. Hell und dunkel kommen aus dem Token. Bei „Bewegung reduzieren" entfallen Einfahren und
  Hüpfen, das Aufleuchten bleibt.
- Öffnet die neue Zeile sofort das Anpassen-Sheet, läuft der Hinweis-Impuls „wird angepasst" neben dem
  Einfahren weiter; beide setzen `animation` auf dasselbe Element und müssen deshalb gemeinsam deklariert sein.
- Gilt für Einzelzeilen und Positionen einer markierten Kombination. `+` in der Steuerleiste ist kein
  Hinzufügen: Die Zeile ist dort schon markiert und sichtbar.

## Steuerleiste und Optionen (seit core#829)

Spalte 2 ist entfallen ([ADR 0059](../adr/0059-pos-layout-b-zonen-steuerleiste-spiegelung.md)).

| Was | Wo |
| --- | --- |
| Auswählen, Abwählen | Tipp auf die Zeile, zweiter Tipp hebt auf |
| −, Menge, +, Anpassen bzw. Kombi lösen, Löschen | Steuerleiste direkt unter der markierten Zeile, Position oder Kombination, je 3,5rem; − bei Menge 1 aus, Menge und Löschen mit Rückgängig. Nach dem Markieren scrollt der Warenkorb die Leiste samt Außenabstand in den Sichtbereich (`block: 'nearest'`, nur so weit wie nötig; `cart-scroll.ts`, [core#1021](https://github.com/panary/panary-core/issues/1021)), direkt nach dem Rendern per `afterRenderEffect` ([core#1047](https://github.com/panary/panary-core/issues/1047): ein `effect` lief erst im nächsten Uhr-Takt, ≈ 1,6 s später) |
| Rabatt, Kombination, Optionen | Reihe mit der Primärtaste unter dem Warenkorb (seit [core#1067](https://github.com/panary/panary-core/issues/1067), vorher Leiste unter der Summe); Kombination öffnet die Kombinationsansicht (core#965) |
| Pos.-Rab. (nur mit Auswahl), Personalessen, Firmenkunde, Rabattcode, Preise ein/aus, Weitere Aktionen | „Optionen" in der Reihe unter dem Warenkorb, öffnet nach oben; „Weitere Aktionen" öffnet „Bestellung leeren" und „Kunde entfernen"; ein geprüfter Code steht am Eintrag ([core#908](https://github.com/panary/panary-core/issues/908)) |
| Funktionstasten über dem Raster | keine im Hauptbereich; nur laufende Abläufe setzen welche (`boardFunctionButtons`, core#965) |
| Meldungen | Hinweis über dem unteren Rasterrand, 4 s, Fehler 6 s, nimmt keine Tipps an; ohne Leerlauf-Text und ohne Echo von Gruppe oder Funktionsblock (`notice`, core#908) |
| Kanal Kasse/Telefon | Schalter im Warenkorbkopf, Zustand ohne Antippen ablesbar. Vorbelegt mit der Standard-Bestellart des Terminals, sonst mit dem Kanal des Standort-Betriebsmodus (core#1166); der Umschalter gilt nur für diese Bestellung |

## Layout

| Bereich | Regel |
| --- | --- |
| Zonen | Grid aus Gruppenleiste, Warenkorb, Raster, Primärtaste, Ziffernleiste; `data-hand` aus `posHandedness` spiegelt Warenkorb ↔ Raster und Primärtaste ↔ Ziffernleiste, ohne Wahl links ([ADR 0059](../adr/0059-pos-layout-b-zonen-steuerleiste-spiegelung.md)) |
| Warenkorb | fest 25rem |
| Gruppenleiste | eine Zeile, Gruppen mit gleichem Grundmaß (`--pnry-group-chip` an `.kasse`, 5,25rem; danach wird gezählt), die freien Platz bis 8,5rem unter sich teilen ([core#1046](https://github.com/panary/panary-core/issues/1046)), lange Namen brechen in zwei Zeilen um, mit Silbentrennung (`lang="de"`, nur hier — Kacheln trennen nicht); Farbe als 0,25rem-Kante oben über die volle Tastenbreite (`--group-color`, `.kasse__group-edge`), die Gruppe im Raster mit Tönung, Rand in Gruppenfarbe, kräftigerer Kante und `aria-current` (`activeProductGroupId`; `clearButtons()` nimmt die Hervorhebung mit, der Rückweg `setProductButtonsByGroupId` setzt sie wieder; liegt die Gruppe hinter dem Burger, trägt er ihre Kante und der Menüeintrag einen Haken; [core#1068](https://github.com/panary/panary-core/issues/1068), vorher Farbpunkt im Textfluss, der bei 84 px Taste 16 px der ersten Zeile kostete), im Burger-Menü weiter der Punkt; der Rest hinter dem Burger am Zeilenende ([core#1019](https://github.com/panary/panary-core/issues/1019), vorher Inhaltsbreite 4,5–13rem einzeilig gekürzt). `group-bar.ts` teilt nach den Breiten einer unsichtbaren Messzeile auf; Abstand (`gap-2`) und Burger-Breite (`w-12`) stehen dort mit, beide zusammen ändern ([core#908](https://github.com/panary/panary-core/issues/908)) |
| Produkt-/Funktionskacheln | Mindestbreite 9,5rem (`--pnry-tile-min` an `.kasse`), 5,25rem hoch (`--pnry-tile-h`), Namen bis drei Zeilen, ohne Silbentrennung; der Treffer der Ziffernleiste trägt ein Mint-Abzeichen. Funktionstasten der Abläufe (Abbrechen, „Weiter ohne …", Sofort, Pager) im selben Maß. Bis [core#1020](https://github.com/panary/panary-core/issues/1020) 12,5 × 6,5rem |
| Panel-Kopf | Umschalter „1 Stück · alle n" neben dem Titel, Zusammenfassung einzeilig |
| Extras im Panel | je Gruppe ein Raster gleich breiter Spalten (`repeat(auto-fill, minmax(16rem, 1fr))`), Überschrift über die volle Breite, senkrecht scrollbar ([core#909](https://github.com/panary/panary-core/issues/909); vorher Spalten-Liste mit `column-fill: auto`) |
| Panel-Fuß | Container-Query: unter 42rem Panelbreite werden Abbrechen, Modifier und „n lösen" zu 64-px-Tasten, „Fertig" füllt den Rest |
| Ziffernleiste | unter dem Raster, am Rand gegenüber dem Warenkorb (`.kasse__keys-row`, spiegelt mit `data-hand`, die Folge nie); Container-Query auf der Leiste selbst: Multiplier-Feld (8rem), 0–9 und `C` inline ab 44rem Inhaltsbreite, darunter `C` und das Ziffern-Popup. Die Ziffern sind 3,5rem breit und schrumpfen bei Platzmangel bis 3rem (48px bei Dichte 1), Lücken 0,25rem: Mindestsumme 43,75rem. Gemessen bei Dichte 1: Zone 48,5rem bei 1280px, 53,9rem bei 1366px, 88,5rem bei 1920px; die Sunmi D3 Pro meldet 1280 × 672 CSS-px (1920 × 1080 bei DPR 1,5, Chrome 155, Dichte 1 am Login), also den 1280er-Fall; bei Dichte 1,1 fällt 1280px aufs Popup zurück, ohne Überlauf. Bis [core#1126](https://github.com/panary/panary-core/issues/1126) feste Breiten und Schwelle 53,25rem, bei 1280px also immer Popup. Die Schwelle wächst über rem mit der Dichte. Das `fixed` Popup steht außerhalb der Leiste ([#798](https://github.com/panary/panary-core/issues/798)) |
| Primärtaste | unter dem Warenkorb, 3,5rem hoch wie die Ziffern, Mint mit Navy-Schrift, zweizeilig: Beschriftung oben, gültiger Gesamtbetrag groß darunter. Davor in derselben Reihe Rabatt, Kombination und Optionen à 4,5rem. Die Taste liegt zum Raster hin (`.kasse__pay`, `order: -1` bei `data-hand='right'`), die drei Tasten behalten ihre Folge. Die Summe steht nur hier, die Artikelanzahl im Warenkorb-Kopf neben der Uhrzeit; Rabattzeilen und der durchgestrichene Betrag „Ohne Rabatt“ erscheinen nur bei aktivem Rabatt über dem Kartenende ([core#1067](https://github.com/panary/panary-core/issues/1067), vorher Summenzeile und Aktionsleiste im Warenkorb: 9 statt 12 Positionen bei 1366 × 768). „Bestellen" in beiden Betriebsarten bis [core#830](https://github.com/panary/panary-core/issues/830) |

## Maus-Hover (core#959)

Kassen mit Maus oder Trackpad (MacBook, Windows) zeigten auf Produktkacheln, Funktionstasten und der Rail
keinen Hover ([core#959](https://github.com/panary/panary-core/issues/959), Befund aus Sichttest core#938).
Alle drei tragen jetzt die globale Klasse `pnry-hover` aus `apps/pos-client/src/styles.scss`:

| Regel | Warum |
| --- | --- |
| nur unter `@media (hover: hover) and (pointer: fine)` | Auf Touch (Sunmi) bliebe der Hover nach dem Antippen kleben. Tailwinds `hover:` prüft nur `(hover: hover)`, deshalb trägt die Farbmatrix der Funktionstasten (`functionButtonClasses()`) kein `hover:` mehr; im Dunkelmodus färbte es die getönten Tasten zudem hell ein |
| Tönung als `background-image` mit `color-mix(var(--text-primary) 7 %)` | liegt über jeder Grundfarbe, auch der Inline-Farbe einer Produktkachel und den Tönungen der Funktionstasten; hell dunkelt sie ab, dunkel hellt sie auf; kein Layout-Sprung |
| Regel in eigenem `@supports (color: color-mix(in oklab, red, red))` | Steht `color-mix` mit `var()` frei, erzeugt Tailwind einen Rückfall ohne `color-mix`, der die Kachel mit voller Textfarbe deckt ([core#1156](https://github.com/panary/panary-core/issues/1156)). Im eigenen `@supports` unterlässt Tailwind das; Engines ohne `color-mix` (Chromium < 111, Safari < 16.2) zeigen keinen Hover |
| `pos-rail.css` setzt Flächen per `background-color` | eine `background`-Kurzform setzt das Bild zurück. Nur `.is-active` und `:active` überdecken den Hover bewusst |

Gesperrte Tasten (`:disabled`) bekommen keinen Hover. Gesperrte Rail-Einträge mit Hinweis (`.is-blocked`) behalten ihn, weil sie antippbar bleiben, damit der Hinweis erscheint. Andere Bedienelemente der Kasse (Gruppenleiste,
Warenkorb-Zeilen, Ziffern) behalten ihr bisheriges Verhalten.

## Designstudie Bestellen (core#1062)

Nach dem zweiten Kassentest am 2026-10-25 mit einer Erstnutzerin. Studie mit Varianten und Messung:
[Artifact](https://claude.ai/artifact/TK8VzRs5s23Cc3BXuKCEAu). Michael hat je Thema gewählt, umgesetzt
wird in eigenen Issues unter dem Anker [core#1027](https://github.com/panary/panary-core/issues/1027).

| Thema | Befund (1366 × 768, Sandbox) | Wahl | Umsetzung |
| --- | --- | --- | --- |
| Warenkorb-Fuß | Karte 600 px, Liste 413 px: 9 Positionen sichtbar, mit markierter Zeile 7. Summenzeile (53 px) und Aktionsleiste (68 px) unter der Liste, die Summe steht ein zweites Mal auf der Primärtaste | A „Eine Reihe": Rabatt, Kombination, Optionen und Bezahlen in der Primärzone, Summe nur auf der Taste, Anzahl im Kopf. Liste 534 px, 12 Positionen, markiert 10 | [core#1067](https://github.com/panary/panary-core/issues/1067) |
| Gruppen-Markierung | Punkt im Textfluss kostet bei 84 px Taste 16 px der ersten Zeile, lange Namen brechen um. Die aktive Gruppe ist nicht erkennbar | B „Farbkante oben" über die volle Breite, aktive Gruppe mit getönter Fläche und Rand in Gruppenfarbe | [core#1068](https://github.com/panary/panary-core/issues/1068) |
| Dialogwechsel | Pager- und Tischkacheln tragen nur eine Zahl, der Schritt steht in 10 px neben den Funktionstasten | Schrittkopf mit gewählten Werten, großer Titel, beschriftete Kacheln, dazu 220 ms Einschieben und einmaliges Aufleuchten; bei „Bewegung reduzieren" nur Einblenden | [core#1069](https://github.com/panary/panary-core/issues/1069) |
| Modifier-Sheet | Das Sheet füllt seinen Bereich bis oben, an den gerundeten Ecken scheint der Scrim als graue Zwickel durch | 20 px Abstand oben, Griffleiste, Einfahren wie bisher | [core#1066](https://github.com/panary/panary-core/issues/1066) |

Gemessen wurden Zeilenhöhe 39 px plus 4 px Abstand, eine zweizeilige Position 56 px und die Steuerleiste
80 px. Eine Position mit Extras ist höher, sie kostet je nach Anzahl eine weitere Zeile. Dass das Sheet
auf der Sunmi nicht hereinfuhr, lag vermutlich an der Android-Einstellung „Animationen entfernen": Dann
meldet der WebView `prefers-reduced-motion: reduce`, und die Kasse blendet nur ein. Am Gerät ist das
noch nicht geprüft.

## Nicht abgedeckt

Nach einem Verbindungsabbruch zwischen Kasse und Edge lädt die Kasse Produkte und Gruppen neu
([ADR 0008](../adr/0008-offline-cache-architecture.md), core#1718) und entfernt Gelöschtes auch aus dem Offline-Cache
(core#1721). Ausnahme: Wurde während des Abbruchs der letzte Artikel oder die letzte Gruppe gelöscht, kann die Kachel
nach einem Neustart ohne erreichbaren Edge wieder erscheinen. Verschwindet eine Kachel,
rücken die folgenden auf; ein Tipp genau in diesem Moment bucht das nachgerückte Produkt.

Die Breiten sind im Browser in der Sandbox bei 1920 und 1280 px geprüft, nicht auf Kundenhardware
und nicht im Tauri-WebView. Die untere Leiste lief bei 1280 px über, behoben mit
[#798](https://github.com/panary/panary-core/issues/798). „Alle Artikel kombinieren" nimmt auch
Zeilen mit, die schon in einer Kombination stehen. Das war vorher schon so und ist hier nicht
geändert.

Ob die Hervorhebung beim Hinzufügen (core#1116) auf der Sunmi ruckelfrei läuft, zeigt nur das Gerät;
geprüft sind Verdrahtung und Stylesheet an der Quelle, nicht das Rendern. Ist die hochgezählte Zeile
markiert, trägt sie schon `bg-accent-soft`, und ihr Aufleuchten ist kaum zu sehen; dort bleibt das Hüpfen
der Anzahl.
