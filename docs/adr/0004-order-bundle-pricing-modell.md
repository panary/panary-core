---
type: ADR
title: Order-Bundle-Preismodell — generische Komponenten + kanonische Preis-/Steuer-Engine
description: Generisches components-Modell auf der Order-Zeile und die kanonische Engine computeOrderTax vereinheitlichen Brutto- und Steuer-Split inklusive FIXED_PROPORTIONAL-Festpreisverteilung.
tags: [orders, products, businessdays, pricing, tax]
status: stable
decision: accepted
generated: { by: claude-code/historic, at: 2026-05-25T00:00:00Z }
---

# Order-Bundle-Preismodell — generische Komponenten + kanonische Preis-/Steuer-Engine

ADR zur Modernisierung des Order-Zeilen-Modells (Bundles/Menüs) und zur
Vereinheitlichung der Preis-/Steuer-Berechnung. Fiskal-relevant (KassenSichV /
korrekter MwSt-Split).

## Problem

Der Tagesabschluss schlug mit `financials.tax_split_mismatch` fehl
(`Σ taxes.gross 10,90 € ≠ grossTotal 7,00 €`). Drei strukturelle Ursachen:

1. **Zwei divergente Gesamtsummen.** Der POS-Checkout stempelte
   `payment.totalAmount` über `active-orders.calculateTotal` = `Σ price × amount`
   — **ohne** Modifier/Menü-Komponenten (→ 7,00 €). Die kanonische Engine
   `computeOrderTax` (→ `taxSnapshot`) addierte alle Komponenten (→ 10,90 €). Der
   Aggregator nahm `grossTotal` aus `payment`, den Steuer-Split aus `taxSnapshot`
   → Mismatch.
2. **Legacy-Order-Shape.** Ein Menü wurde über `isMenu` + `menuDrink` +
   `menuSideDish` abgebildet — zwei hartkodierte Slots, kein generisches
   Komponenten-Array, **kein** Steuersatz je Komponente, **kein**
   `bundlePricingMode` auf der Zeile.
3. **Festpreis-Menüs (FIXED_PROPORTIONAL) waren in der Order-Preislogik nicht
   abgebildet.** Der Katalog kennt `bundlePricingMode` ROLLUP /
   FIXED_PROPORTIONAL, die Order-Zeile rollte aber immer alle Teile auf (10,90 €
   statt Festpreis 7,00 €).

## Entscheidung

### 1. Generisches Komponenten-Modell auf der Order-Zeile (Phase 1)

`orderLineItemSchema` erhält:

- `components?: LineComponent[]` — `lineComponentSchema = genericLineItemSchema +
  { optionGroupId?, role?: 'main'|'drink'|'side'|'sauce'|'extra' }`. Jede
  Komponente trägt ihren **eigenen** `taxInside`/`taxOutside`.
- `bundlePricingMode?: 'ROLLUP' | 'FIXED_PROPORTIONAL'` auf der Zeile.
- `isMenu`/`menuDrink`/`menuSideDish` bleiben optional (deprecated) für
  Rückwärtskompatibilität bestehender Orders + alter Reader. Sunset später.

### 2. Eine kanonische Engine für Brutto UND Steuer-Split (Phase 2/3)

`computeOrderTax` (`@panary/orders/domain`) ist **Single Source of Truth**:

- `price`-Felder sind BRUTTO; MwSt wird fiskalisch korrekt EXTRAHIERT
  (`netFromGross`). Invariante pro Satz: `netto + steuer === brutto` (cent-genau).
- **Beide** Seiten der Mismatch-Gleichung laufen jetzt über diese Engine:
  - Backend stempelt `taxSnapshot = computeOrderTax(order)` (Hook
    `calculate-tax-details.ts`).
  - POS stempelt `payment.totalAmount = calculateTaxSummary(order).brutto`
    (= `computeOrderTax`), statt `Σ price × amount`.
  → `payment.totalAmount === taxSnapshot.brutto` ist damit **strukturell
  garantiert**; `tax_split_mismatch` kann für neue Orders nicht mehr entstehen.

### 3. FIXED_PROPORTIONAL: Marktwert-Verteilung in der Engine (Phase 2/4)

Bei `bundlePricingMode === 'FIXED_PROPORTIONAL'` ist `line.price` der **Festpreis**
(Verteilungs-Ziel). Die Engine verteilt diesen Festpreis summen-exakt
(`distributeByLargestRemainder`) über die **Normalpreise** der Komponenten — jede
Komponente behält ihren eigenen Steuersatz (Marktwertmethode). Das Hauptgericht
ist eine Komponente mit `role: 'main'` und eigenem Normalpreis-Gewicht.
Ad-hoc-Modifier liegen ON TOP (à-la-carte, am Zeilensatz).

**Herkunft des Haupt-Normalpreises:** neues optionales Katalogfeld
`product.mainPrice`. Fehlt der Wert, trägt der Order-Writer den **Restbetrag**
(Festpreis − Σ übrige Komponenten) als Hauptgewicht ein — die Verteilung bleibt in
jedem Fall summen-exakt == Festpreis (dann „Hauptgericht absorbiert die Ersparnis"
statt echt-proportional). Die Restgewicht-Logik lebt als reine Domain-Funktion
(`fixedBundleMainWeight`/`withFixedBundleMainComponent`, cents-intern, idempotent
gegen Doppel-`main`) in `@panary/orders/domain`; der POS-Writer ruft sie nur noch auf.

> Verworfene Alternative: den Festpreis-Vorteil als `appliedDiscount` (Menü-Rabatt)
> abbilden. Dagegen: würde als Pseudo-Rabatt in der Rabatt-Statistik auftauchen,
> bräuchte Order-Dialog-Bookkeeping (Anlage/Entfernung mit der Zeile) und kollidiert
> mit echten Rabatten. Der Engine-Pfad liefert dasselbe Ergebnis ohne diese Nachteile.

### 4. Reader-Strategie: components[] bevorzugt, Legacy-Fallback (Phase 5)

- **Bon** (`order-receipt.renderer.ts`): Gesamtsumme kanonisch über
  `computeOrderTax` (== Snapshot/Payment); Zeilen-/Kombipreise über die geteilte
  Quelle `lineItemGrossCents` (== Engine == POS-Anzeige, seit 2026-07-06).
  Beilage/Getränk/Modifier bei FIXED ohne Aufschlag (im Festpreis enthalten);
  der Aufpreis-Ausweis druckt seit core#1452 den an der Zeile festgeschriebenen `surcharge`
  ([ADR 0071](0071-menue-aufschlag-wird-beim-buchen-festgeschrieben.md)), nicht mehr
  `menuSideDish.price − generalPrice`; er bleibt rein optisch.
- **Order-Total-Fallback** (`order-total.ts`, Prio 3 hinter payment → taxSnapshot):
  summiert seit core#634 `lineItemGrossCents` je Zeile und rechnet damit exakt wie
  die Engine (Tabelle unten). Vorher hatte er eine eigene Formel, die Modifier im
  Legacy-Pfad mit der Zeilen-Menge skalierte und HIGHEST-Gruppen selbst auswertete.
- **COGS** (`cogs.ts`): Der Material-Verbrauch liest Beilagen und Getränke seit core#1571 über `menuConsumptionPartsOf`
  (`components[]` mit Rolle side/drink plus der Slot, den keine Komponente abdeckt, nie dieselbe Wahl doppelt), siehe das Update vom 2026-12-03. Bis dahin
  blieb er bewusst auf den Legacy-Slots, weil `components[]` auch Hauptgericht, Extras und Soßen trägt.

## Berechnungsregeln (Engine `collectLineGrosses`)

| Zeilen-Form | Brutto-Atome |
|---|---|
| Ohne `components[]` (Legacy) | `lineGrossCents` = price×amount + Modifier + menuDrink×amount×Zeilen-Menge + menuSideDish×amount×Zeilen-Menge, alles am Zeilensatz |
| `components[]`, kein FIXED (ROLLUP/à-la-carte) | Hauptartikel (`line.price`) + Modifier am Zeilensatz; jede Komponente am EIGENEN Satz (parent-skaliert) |
| `bundlePricingMode = FIXED_PROPORTIONAL` | `line.price` (Festpreis) per Largest-Remainder über die Komponenten-Normalpreise verteilt, jede am eigenen Satz; Ad-hoc-Modifier on top am Zeilensatz |

### Update 2026-07-06 — Legacy-Menü: Beilage/Getränk zählen PRO Menü

**Problem:** Der Legacy-Pfad addierte `menuSideDish`/`menuDrink` **einmalig** pro
Zeile — bei Menü-Menge > 1 war der `taxSnapshot` fiskal zu niedrig (2× Menü
5,00 + 1,50 + 2,00 → Engine 13,50 € statt 17,00 €), während POS-Anzeige und
Reporting-Fallback (`order-total.ts`) korrekt PRO Menü rechneten.

**Entscheidung (User, 2026-07-04):** Die Cents-Engine ist überall führend;
einzige Engine-Korrektur ist dieser Legacy-Menü-Fall: Beilage/Getränk skalieren
mit `komponenten-amount × zeilen-amount` — identisch zu `order-total.ts`.
Nicht-Menü-Fälle bleiben bitgenau unverändert (Modifier weiterhin
`price × modifier.amount`, ohne Parent-Skalierung).

**Konsequenz:** Fiskal wirksam für neue Orders (gewollt). Kein Backfill —
Bestands-Orders behalten ihren gestempelten Snapshot.

**Geteilte Zeilenpreis-Quelle `lineItemGrossCents`:** Die POS-Anzeige
(`prices-and-taxes.ts`) rechnet nicht mehr float-basiert, sondern delegiert an
den exportierten Cents-Zeilenpreis der Engine (identische Brutto-Atome wie
`computeOrderTax` vor Rabatten). Damit entfallen die dokumentierten Drift-Fälle:
FIXED-Modifier zählen on top, Halbcent-Rabatte runden wie die Engine, und die
General-Menü-Preise (`generalSideDishPrice`/`generalDrinkPrice`) werden nicht
mehr auf den Zeilenpreis aufgeschlagen (der fakturierte Betrag enthielt sie
nie). Der Aufpreis-Ausweis im Order-Dialog (`menuSideDish.price − generalPrice`)
bleibt bis core#1453 unverändert; der Bon druckt seit core#1452 den festgeschriebenen
`surcharge` ([ADR 0071](0071-menue-aufschlag-wird-beim-buchen-festgeschrieben.md)).

### Update 2026-11-16 — Kasse schreibt `components[]` auch für Menüs ohne Festpreis (core#1450)

**Problem:** Beilage und Getränk eines ROLLUP-Menüs standen nur als Legacy-Slots auf der Zeile. Die Engine
versteuert Legacy-Zeilen am Satz der Zeile, das Getränk eines 7-%-Menüs lief damit zu 7 % statt zu 19 %.
Der ROLLUP-Zweig mit eigenem Satz je Komponente existierte seit Phase 3, die Kasse speiste ihn nie.

**Entscheidung (Michael, 2026-11-15):** `selectOptionGroupItem` schreibt für jede Beilagen- und
Getränkewahl zusätzlich eine Komponente (`BundleFlow.recordSlotComponent`): Rolle aus dem Gruppennamen,
eigene Sätze, voller Normalpreis. Die Legacy-Slots bleiben gefüllt, denn Verbrauch (`cogs.ts`), die
Gruppierung der Extras und alte Leser lesen sie weiter. Eine neue Wahl in derselben Gruppe ersetzt den
Eintrag mit gleicher `optionGroupId`, ein angehängter zweiter würde in der Engine doppelt zählen.
Soßen und Extras bleiben Modifier am Satz der Zeile.

**Konsequenz:** Der Positionsbetrag ändert sich nicht. Die Komponente trägt denselben Preis wie der Slot,
`lineComponents` bevorzugt `components[]` vor den Slots (keine Doppelzählung), und Modifier skalieren in
beiden Formen mit der Zeilenmenge (`modifierScale`), weil die Kasse neue Zeilen immer mit `modifierScope: 'unit'` bucht. Nur die Verteilung auf Steuersätze ändert sich, bei
Menüs mit Beilage oder Getränk zu abweichendem Satz. Kein Backfill: Bereits gebuchte Zeilen behalten ihren
Snapshot. Der Bon druckt `components[]` weiter nicht, Karte und Historie ebenso.
Voraussetzung für die Betragsgleichheit ist höchstens eine Beilagen- und eine Getränkegruppe je Menü: Der
Legacy-Slot hält nur die letzte Wahl, `recordSlotComponent` ersetzt nach `optionGroupId`, zwei Getränkegruppen
ergäben also zwei Komponenten und einen höheren Betrag als der Slot. Die Prüfregeln aus
[ADR 0072](0072-menue-steuerregeln-als-feste-pruefung.md) (core#1455) fangen diese Konfiguration nicht ab; eine
achte Regel dafür braucht die Bestätigung von Michael.
Die Zuordnung zu Beilage oder Getränk hängt am Gruppennamen. Eine anders benannte Gruppe bucht ihre Wahl
als Modifier und bleibt am Satz der Zeile; die Prüfung solcher Konfigurationen ist core#1455. Seit
[ADR 0073](0073-art-einer-optionsgruppe-statt-namenserkennung.md) kann die Gruppe ihre Art im Feld `kind` tragen; der Name gilt nur noch, wo das Feld fehlt.

### Update 2026-12-03 — Verbrauch liest Menü-Bestandteile aus `components[]` (core#1571)

**Problem:** Mit mehreren Beilagen je Menü (Anker core#1568) steht die zweite Beilage nur in `components[]`, der
Slot `menuSideDish` trägt die zuletzt gewählte. Der Verbrauch las bisher ausschließlich die Slots und ließ die
zweite Beilage ohne Fehlermeldung weg. Die Rückstellung bis zum Legacy-Sunset (§4) hatte einen Grund: `components[]`
trägt mehr als Beilage und Getränk, und der Slot steht zusätzlich neben der gleichen Komponente.

**Entscheidung:** Verbrauch und Rezept-Referenzen lesen die Menü-Bestandteile über `menuConsumptionPartsOf`
(`libs/domains/orders/domain/src/lib/menu-consumption-parts.ts`). Es baut auf `menuPartsOf` auf, dem Leser der
Anzeige (`menu-parts.ts`, core#1570), und lässt weg, was der Verbrauch nicht doppelt zählen darf:

- Es zählen nur Komponenten mit `role` `side` oder `drink`. `main` ist die Zeile selbst, `extra` und `sauce`
  stehen bei FIXED_PROPORTIONAL zusätzlich als Modifier und zählen dort. Damit entsteht der Doppelverbrauch nicht,
  vor dem §4 warnte.
- Es zählen die Komponenten dieser Rollen plus jeder Slot, den keine Komponente mit gleicher Rolle und gleicher
  `externalId` abdeckt. Slot und Komponente derselben Wahl zählen nie beide, denn die Kasse schreibt sie seit
  core#1450 an beide Stellen.
- **Bestandszeilen bleiben bitgenau.** Zeilen ohne `components[]` und Zeilen, deren Komponenten keine Rolle
  `side`/`drink` tragen, lesen wie bisher die Slots. Bei Slot plus gleicher Komponente kommt dasselbe Produkt mit
  denselben Rezept-Referenzen und `amount 1` heraus, der Verbrauch ist derselbe. Die Reihenfolge der Zutaten
  (Getränk vor Beilage) bleibt erhalten. Kein Backfill.
- **Einzige Abweichung:** Eine Zeile aus der Zeit seit core#1450, deren Menü zwei Beilagen-Gruppen hatte, trägt
  beide Beilagen in `components[]` und eine im Slot. Sie rechnet künftig beide ein, denn beide wurden ausgegeben.
  Eine Neuberechnung eines solchen Tages liefert dort mehr Verbrauch als früher.
- **Rolle und Platz können abweichen.** Die Kasse setzt die Rolle der Komponente allein am Gruppennamen
  (`roleFromGroupName`), den Slot dagegen nach `kind` oder Namen (`menuOptionGroupKind`). Weichen beide ab (Gruppe
  „Getraenk“ ohne Umlaut, `kind` gegen Namen), steht dieselbe Wahl als Modifier oder im Slot der anderen Rolle und
  zusätzlich als Komponente. Eine Komponente zählt deshalb nicht, wenn dasselbe Produkt (`_id` und `externalId`)
  schon als Modifier mit Menge über 0 oder als Slot der anderen Rolle gebucht ist. Die Rolle der Kasse am `kind`
  auszurichten bleibt core#1455.
- `cogs.ts` prüft `isMenu` nicht (wie vorher bei den Slots), `order-functions.ts` schon. Komponenten tragen nur
  Bundle-Zeilen, die die Kasse mit `isMenu` schreibt; die Abweichung ist daher ohne Wirkung.
- Ob zwei Beilagen aus einer Gruppe gewählt werden dürfen, entscheidet die Kasse (core#1572), nicht der Leser.

**Steuer und Preis:** `computeOrderTax` bevorzugte `components[]` schon und zählt jede Komponente mit eigenem
Satz, der Slot zählt dort nicht mit. Bei ROLLUP zählen zwei Beilagen beide zum Normalpreis (`product.price`); das
ist die Entscheidung am Anker, per Spec belegt (`compute-order-tax.spec.ts`).

**Konsequenzen:** Edge und Cloud rechnen bis zum cloud-Pin-Bump mit verschiedenen Aggregatoren. Die cloud-Skripte
`repair-order-consumption-snapshots.helper.ts` und `bestandsnachweis/*` lesen weiter nur Slots und zählen eine zweite
Beilage nicht, ein Folge-Issue in panary-cloud folgt, wenn der POS-Schritt ausgerollt ist.

### Beispiel — Festpreis-Menü „Hamburger 100gr" (7,00 € fix, take-out)

Komponenten (Normalpreis · Außer-Haus-Satz): Hauptgericht 4,40 € @7 %, Getränk
2,30 € @19 %, Beilage 0,90 € @7 % → Σ Normalpreise 7,60 €.

`distributeByLargestRemainder(700ct, [440, 230, 90])` → `[405, 212, 83]` (Σ 700).

- 7 %: 4,05 € (Haupt) + 0,83 € (Beilage) = 4,88 €
- 19 %: 2,12 € (Getränk)
- **Brutto = 7,00 € == Festpreis == payment == taxSnapshot.brutto** ✓

Ist `mainPrice` nicht gesetzt: Hauptgewicht = 7,00 − (2,30 + 0,90) = 3,80 €; Σ
Gewichte = Festpreis → Komponenten zum vollen Normalpreis, Haupt trägt den Rest.

## MwSt-Extraktion — Korrektur & Probeberechnung

`price`-Felder sind **Brutto** (inkl. MwSt). Die enthaltene Steuer wird
fiskalisch korrekt **herausgerechnet** (`money.ts → netFromGross`):

```
netto  = round( brutto × 100 / (100 + satz) )
steuer = brutto − netto
```

Das entspricht exakt der MwSt-Ausweisung auf einem deutschen Kassenbon
(„enthaltene MwSt"). Die **frühere, fehlerhafte** Variante rechnete den
Prozentsatz fälschlich vom Brutto ab (`brutto × (100 − satz)/100`) — dabei wird
die Steuer **überzeichnet** und der Netto-Umsatz unterzeichnet.

**Probeberechnung (NEU korrekt vs. ALT falsch):**

| Bon | Brutto | NEU netto / steuer | ALT netto / steuer | Δ Steuer (ALT−NEU) |
|---|---|---|---|---|
| Kaffee im Haus (19 %) | 1,19 € | 1,00 / 0,19 | 0,96 / 0,23 | +0,04 € |
| Brötchen außer Haus (7 %) | 1,07 € | 1,00 / 0,07 | 1,00 / 0,07 | ±0,00 € |
| Mittagsteller im Haus (19 %) | 11,90 € | 10,00 / 1,90 | 9,64 / 2,26 | +0,36 € |
| Großbestellung (19 %) | 119,00 € | 100,00 / 19,00 | 96,39 / 22,61 | +3,61 € |
| Catering (7 %) | 107,00 € | 100,00 / 7,00 | 99,51 / 7,49 | +0,49 € |

Der Fehler skaliert mit Betrag und Satz: bei 119,00 € @ 19 % wies ALT 22,61 €
statt 19,00 € MwSt aus (+3,61 €). NEU liefert die fiskalisch korrekten 19,00 €.

**Maschinelle Verifikation:** `compute-order-tax.spec.ts` (22 Tests, alle grün)
prüft die kanonische Extraktion (`1,19 € @19 % → 1,00 / 0,19`) und die Invariante
`netto + steuer === brutto` (cent-genau) über viele Positions-/Satz-/Rabatt-
Kombinationen (property-style) — inkl. Mehrsatz-Splits und Largest-Remainder-
Verteilung. Damit ist die Korrektur gegen Rundungs- und Reihenfolge-Drift
abgesichert.

## Konsequenzen

- **`payment.totalAmount === taxSnapshot.brutto`** strukturell garantiert (Single
  Engine) → Tagesabschluss-Mismatch für neue Orders behoben.
- **Kein Backfill.** Bestehende Orders behalten ihre (ggf. fehlerhafte) Shape; ihre
  bereits fehlgeschlagenen Tagesabschlüsse werden hierdurch NICHT automatisch grün.
- **Transitions-Zustand:** Der POS-Writer füllt für FIXED-Bundles `components[]`
  **und** die Legacy-Slots (Dialog-Anzeige, COGS, alte Reader). Seit core#1450
  schreibt er Beilage und Getränk auch für ROLLUP-Menüs und Menüs ohne
  `bundlePricingMode` als Komponente (siehe Update 2026-11-16). Zeilen davor
  bleiben bei der Legacy-Shape.
- **Echt-proportionaler Split** greift, sobald `product.mainPrice` gepflegt ist.
  Der Produkt-Editor liegt in **panary-cloud** (admin-dashboard) → mainPrice-Eingabe
  + `PANARY_CORE_REF`-Bump sind Phase 6. Bis dahin: Restbetrags-Fallback (korrekte
  Summe, „Haupt absorbiert"-Split).
- **SQLite-Migration** `20260525000003_products_add_main_price` (nullable, additiv).
  MongoDB/Cloud schemalos → Feld reist über Sync mit, sobald Cloud den Core-Pin zieht.
- **Sunset (späterer Schritt):** Legacy-Slots entfernen; dann müssen Bon, COGS und
  Dialog-Anzeige vollständig auf `components[]` umgestellt werden (heute teils noch
  Legacy-Pfad).

## Code-Pfade

| Bereich | Datei |
|---|---|
| Order-Schema (components/bundlePricingMode/role) | `libs/domains/orders/domain/src/lib/order.schema.ts` |
| Engine (Brutto + Steuer-Split, FIXED-Pfad) | `libs/domains/orders/domain/src/lib/pricing/compute-order-tax.ts` |
| Money-Helfer (Largest-Remainder) | `libs/domains/orders/domain/src/lib/pricing/money.ts` |
| Restgewicht/main-Komponente (FIXED-Abschluss) | `libs/domains/orders/domain/src/lib/pricing/fixed-bundle-main.ts` |
| POS-Total (payment-Stempel) | `libs/domains/orders/feature-pos-active/src/lib/active-orders.component.ts` |
| POS-Writer (Bundle → components[]) | `libs/domains/orders/feature-pos-order-dialog/src/lib/order-dialog.component.ts` |
| Dialog-Preis-Anzeige (delegiert an `lineItemGrossCents`) | `libs/domains/orders/data-access/src/lib/utils/prices-and-taxes.ts` |
| taxSnapshot-Stempel (Backend) | `apps/api-edge/src/hooks/calculate-tax-details.ts` |
| Bon-Renderer | `apps/api-edge/src/print-server/order-receipt.renderer.ts` |
| Order-Total-Fallback | `libs/domains/businessdays/aggregator/src/lib/order-total.ts` |
| COGS (`menuConsumptionPartsOf`) | `libs/domains/businessdays/aggregator/src/lib/cogs.ts` |
| Menü-Bestandteile (Leser Anzeige) | `libs/domains/orders/domain/src/lib/menu-parts.ts` |
| Menü-Bestandteile (Leser Verbrauch) | `libs/domains/orders/domain/src/lib/menu-consumption-parts.ts` |
| Katalog-Feld `mainPrice` | `libs/domains/products/domain/src/lib/product.schema.ts` |
| Migration | `apps/api-edge/migrations/20260525000003_products_add_main_price.ts` |

## Tests

- `compute-order-tax.spec.ts` — ROLLUP (mehrsatzig), FIXED_PROPORTIONAL
  (proportional, Restbetrags-Fallback, Modifier-on-top, Mengen-Skalierung),
  Invariante `netto+steuer==brutto`, Rabatte. 22 Tests.
- `order-total.spec.ts` — FIXED-Fallback (Festpreis, keine Doppelzählung),
  components[]-ROLLUP-Fallback. +2 Tests.
- `fixed-bundle-main.spec.ts` — Restbetrags-Hauptgewicht (Writer-Logik): Restbetrag/
  mainPrice-Vorrang, Klemmen auf 0 bei Σ Komponenten > Festpreis (Verteilung kippt
  auf die übrigen Komponenten — gelockt), Idempotenz (kein Doppel-`main`),
  Float-Kanten cents-exakt, Integration mit `computeOrderTax` (Brutto == Festpreis).
  11 Tests.
