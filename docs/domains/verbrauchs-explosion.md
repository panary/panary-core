---
type: Domain Concept
title: Verbrauchs-Explosion (computeCogs / explodeOrderConsumption)
description: 'Single Source of Truth der Material-Verbrauchsrechnung: explodeOrderConsumption und computeCogs zerlegen Orders proportional in Zutatenverbrauch, bewusst ohne Einheiten-Umrechnung.'
tags: [businessdays, orders, recipes, ingredients, inventory]
status: stable
generated: { by: claude-code/opus-5, at: 2026-10-13T21:00:00Z }
---

# Verbrauchs-Explosion — `@panary/businessdays/aggregator`

Die Datei `libs/domains/businessdays/aggregator/src/lib/cogs.ts` ist die **Single
Source of Truth** dafür, welche Zutaten ein Verkauf in welcher Menge verbraucht.
Sie wird sowohl vom panary-cloud Live-Stock-Hook als auch vom Tagesabschluss
benutzt — strukturelle Konsistenz-Garantie. Reine Funktionen, keine I/O,
Cent-Integer-Arithmetik.

## Funktionen

### `explodeOrderConsumption(order, recipeMap)`

Zerlegt **eine** Order in den Material-Verbrauch pro Zutat — **ohne**
Klassifizierungs-Filter (regulär/Personal/Firma) und ohne Preis-Bewertung. Die
gemeinsame Primitive für:

- `computeCogs` (filtert reguläre Verkäufe + bewertet) und
- den Cloud-Stock-Hook (bucht je Order eine Bewegung mit dem zur Klassifizierung
  passenden Movement-Typ — auch Personal-/Firmenessen, deren Material das Lager
  verlässt).

Liefert `{ lines, unresolvedRecipes }`.

🚨 **Gezählt wird, was der Vorgang noch trägt — `effectiveLineItems(order)`, nicht
`order.lineItems`.** Nach einem Split ([ADR 0049](../adr/0049-split-als-gegenbuchung.md))
behält die Quelle ihre `lineItems` unverändert; das Abgegebene steht in `splitOff` und
verbraucht die Zielbestellung. Mit `lineItems` zählte die gewanderte Menge doppelt — in
der Bestandsbuchung der Cloud wie im Wareneinsatz. Dieselbe Regel gilt für `computeStats`
(Top-Produkte, Warengruppen) und den Positions-Fallback von `getOrderGrossCents`
([#391](https://github.com/panary/panary-core/issues/391)).

### `computeCogs(orders, pricing, recipeMap)`

Filtert via `isRegularSale` (schließt Personal-/Firmenessen, Stornos, Refunds
aus), summiert `explodeOrderConsumption` und bewertet mit der Pricing-Map.
Liefert `consumptionLines`, `pricedLines`, `totalFoodCostCents`,
`unresolvedRecipes`.

### `priceConsumptionLines(lines, pricing)`

Aggregiert pro `ingredientId`, sortiert deterministisch, bewertet mit
`multiplyCents`.

## Rechenregeln

### Proportionaler Faktor

```
Verbrauch je Rezept-Zutat
  = Zutatenmenge × (recipeReference.quantity / recipe.baseQuantity) × lineItem.amount
```

- **Modifier** (Extras): `lineItem.amount × modifier.amount` (multiplikativ).
- **Menü-Bestandteile** (Beilagen und Getränke): `lineItem.amount × child.amount`. Gelesen über `menuConsumptionPartsOf`
  (core#1571): die Einträge aus `components[]` mit Rolle `side`/`drink` plus der Legacy-Slot
  `menuSideDish`/`menuDrink`, den keine solche Komponente abdeckt, nie dieselbe Wahl doppelt (auch nicht, wenn sie
  zugleich als Modifier gebucht ist). `main`, `extra` und `sauce` aus `components[]` zählen nicht (Hauptgericht
  ist die Zeile, Extras und Soßen stehen zusätzlich als Modifier). Bestandszeilen rechnen bitgenau wie zuvor
  ([ADR 0004](../adr/0004-order-bundle-pricing-modell.md), Update 2026-12-03).
- **Direkte Zutaten** (`ingredientReferences`): `Menge × amount` (ohne Rezept-Faktor).

> **Keine Einheiten-Umrechnung.** Alle Mengen (Rezept-Zutat, `recipe.baseQuantity`,
> Bestands-/Preis-Basiseinheit) müssen in derselben Einheit vorliegen. Das
> Ingredient-Feld `conversionFactor` ist ein **Einkaufs**-Referenzwert (z. B.
> 25 kg-Sack → 25000 g) und fließt NICHT in den Verbrauch ein.

### Rezept-Auflösung (Embedded-Snapshot bevorzugt)

1. **Eingebetteter Snapshot** `recipeReference.recipeIngredients[]` +
   `recipeBaseQuantity` (RAW: rohe Mengen, Faktor zur Buchungszeit) — versionsgenau,
   selbstständig.
2. **Externe `RecipeIngredientMap`** (Fallback, versioniert `<id>:v<version>`) —
   `quantityPerOutputUnit` ist bereits `Menge / baseQuantity` normalisiert.
3. Sonst → `unresolvedRecipes` (kein stiller 0-Verbrauch). Caller loggen das laut.

### `onlyOutsideConsumption`

Zutaten mit diesem Flag zählen nur bei `order.dineLocation !== 'dine-in'`
(Außer-Haus, z. B. Tüten/Verpackung). Greift in allen drei Pfaden.

### Abgewählte Zutaten (`removesIngredientExternalId`)

Seit [#640](https://github.com/panary/panary-core/issues/640) verbucht `explodeOrderConsumption`
eine am POS abgewählte Zutat nicht mehr. Der Modifier „Ohne X" (siehe
[POS-Anpassen-Panel](pos-anpassen-panel.md)) trägt `removesIngredientExternalId`, also die
`externalId` der `ingredientReference` der Position. Genau diese Referenz überspringt der Pfad
der direkten Zutaten. Die übrigen Zutaten der Position zählen voll.

- **Verglichen wird die `externalId` der Referenz**, nicht `ingredientId`. In echten Daten
  unterscheiden sich beide, und der POS schreibt die `externalId` in den Modifier.
- **Die Abwahl gilt für alle Stück der Zeile.** „3× Burger ohne Ketchup" verbucht null Ketchup.
  Der Preis zieht den Abzug dagegen nur bei `modifierScope: 'unit'` je Stück ab
  ([ADR 0056](../adr/0056-modifier-je-stueck-per-zeilenmerkmal.md)). Bestandszeilen ohne das
  Merkmal kosten weniger Abzug, als sie Verbrauch sparen; korrigiert wird das bewusst nicht.
- **Abwählbar sind direkte `ingredientReferences` und ganze Rezepturen** ([core#1626](https://github.com/panary/panary-core/issues/1626)):
  Liegt die `externalId` eines `recipeReferences`-Eintrags in den abgewählten IDs, bucht weder
  er noch seine Unterzutaten, im Snapshot- wie im Map-Zweig, und er zählt auch nicht als
  unaufgelöst. Einzelne Rezept-Zutaten (`recipeReferences[].recipeIngredients`) tragen kein
  `isRemovable`, das der POS auswertet. Die cloud rechnet das erst nach dem Pin-Bump.
- **Bestandsbestellungen** mit einem „Ohne X"-Modifier ohne das Feld verbuchen weiter wie vorher.
  Das Namenspräfix wird bewusst nicht ausgewertet, damit sich alte Tagesabschlüsse beim
  Neuberechnen nicht verschieben.

### Ausschlüsse (`computeCogs`, via `isRegularSale`)

Personalessen (`staffPaymentInfo`), Firmenessen (`customerPaymentInfo`), Stornos
(`ABORTED`/`cancellation`) und Refunds (`payment.state = REFUNDED`) fließen NICHT
in COGS. Ihr Material-Verbrauch wird in panary-cloud separat gebucht
(STAFF_MEAL/CORPORATE_MEAL bzw. Reversal).

## Bestand-Snapshot — `inventory-snapshot.ts`

```
theoreticalUsage  = consumption + wasteRaw + wasteFinished
calculatedClosing = openingStock + addedStock − theoreticalUsage
variance          = physicalStock − calculatedClosing   (falls gemessen)
```

## Tests

`cogs.spec.ts` (39) + `inventory-snapshot.spec.ts` (12) decken alle verschachtelten
Fälle ab: Modifier, Menü, Extras, Rezept mit Faktor, direkte Zutat, Storno-/
Staff-/Refund-Ausschluss, Embedded-vs-Map-Vorrang, `onlyOutsideConsumption`,
`unresolvedRecipes`, Determinismus. Konsumenten-Details (Cloud) siehe
`panary-cloud/docs/domains/warenbewegung-bestandslogik.md`.

`split-consistency.spec.ts` sperrt die Invariante „Quelle + Ziel = Ursprung" für
Verbrauch, Top-Produkte, Warengruppen und Brutto-Fallback. Quelle und Ziel entstehen dort
mit dem echten `planOrderSplit`, nicht mit einem von Hand gesetzten `splitOff`.
