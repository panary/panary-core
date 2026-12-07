---
type: Domain Concept
title: „OHNE"-Modifier — Marker `amount −1`, entfernbare Zutaten und Preisregeln
description: 'Zwei OHNE-Mechanismen im POS: der Marker amount −1 (preisneutral) und entfernbare Zutaten oder ganze Rezepturen mit negativem priceAdjustment (Abzug) — beide brauchen Modifier-eigene Schema-Regeln, eine Klemme bei 0 und einen Bon, der sich aufrechnet.'
tags: [orders, pos, pricing, businessdays]
status: stable
generated: { by: claude-code/opus-5.5, at: 2026-10-14T12:00:00Z }
---

# „OHNE"-Modifier

## Der Marker

Bis [#639](https://github.com/panary/panary-core/issues/639) gab es im POS-Bestelldialog
einen OHNE-Toggle (`toggleWithoutExtra()`). War er aktiv und der Bediener tippte auf
einen Modifier, der noch **nicht** auf der Position lag, legte `decreaseExtra()` einen
Modifier mit **`amount: -1`** an. Das ist der kanonische Marker für „OHNE `<Extra>`".

**Seit #639 erzeugt der Dialog den Marker nicht mehr.** Die Taste ist entfallen, Minus
nimmt nur Gebuchtes zurück (siehe [POS-Anpassen-Panel](pos-anpassen-panel.md)).
Bestandsbestellungen tragen ihn weiter. Schema, Preisregel und Bon unten gelten deshalb
unverändert, ebenso `increaseExtra()`, das von einem negativen Wert direkt auf 1 springt.

## Der zweite Pfad: entfernbare Zutaten

Daneben gibt es einen **unabhängigen** Mechanismus: Für jede `ingredientReference` mit
`isRemovable: true` zeigt das Anpassen-Panel einen Chip. Antippen legt per
`toggleIngredientRemoval()` (`libs/domains/orders/feature-pos-order-dialog/src/lib/product-customize.ts`,
bis #639 `toggleRemovableIngredient()` im Dialog) einen Modifier mit `amount: 1`, dem Namen
`„Ohne <Zutat>"` und `price: ingredient.priceAdjustment` an. Der −1-Marker kommt hier **nicht** vor.
Erkannt wird der Modifier am Präfix `Ohne ` zusammen mit der `externalId` der Zutat.

Gepflegt wird das in panary-cloud im Produktdetail, in der Karte „Wareneinsatz"
(Zutaten-Editor am Produkt): Je Zutat-Zeile steht der Schalter „Abwählbar"
(`isRemovable`), und bei eingeschaltetem Schalter erscheint das Feld „Preisabzug (€)"
(`priceAdjustment`). `priceAdjustment` ist ein **Abzug** fürs Weglassen, kein Aufpreis:
Der Bediener gibt den Abzug dort als **positiven Betrag** ein (0,50), gespeichert wird er
**negativ** (`-0.5`), und genau diesen Wert bucht der POS als `price`. Ein Minus im Feld
lehnt die Eingabe ab, ein gespeicherter positiver Wert an einer abwählbaren Zutat
(Aufschlag) blockiert das Speichern, bis er korrigiert ist. Schaltet der Betreiber „Abwählbar"
wieder aus, bleibt der Betrag erhalten. Der Katalog führt das Feld als vorzeichenoffenes
`Type.Number()`. Der frühere Cloud-Dialog „Zutaten-Referenzen aktualisieren" ist seit
[panary-cloud#1791](https://github.com/panary/panary-cloud/issues/1791) entfallen; der
Zutaten-Editor stammt aus
[panary-cloud#2344](https://github.com/panary/panary-cloud/issues/2344). `priceAdjustment`
am Zutatenstamm ist ein anderes Feld und steuert den POS-Abzug nicht.

Bekannte Einschränkungen dieses Pfads:

* **Rezepturen sind seit [core#1626](https://github.com/panary/panary-core/issues/1626) abwählbar,
  nur als ganze.** `recipeReferenceSchema` trägt `isRemovable`, `priceAdjustment` und `displayName`
  (der Snapshot aus `Recipe.displayName`). Der POS zeigt eine Rezeptur mit `isRemovable: true` und
  uuid-`externalId` neben den Zutaten; der Modifier heißt „Ohne <recipeName>" und trägt deren
  `externalId` als `removesIngredientExternalId`. Einzelne Unterzutaten einer Rezeptur lassen sich
  nicht abwählen. Den Schalter im Zutaten-Editor der cloud liefert
  [panary-cloud#2543](https://github.com/panary/panary-cloud/issues/2543); bis dahin und bis zum
  Pin-Bump bucht die cloud eine abgewählte Rezeptur weiter voll.
* Der Bon druckt „1x Ohne Zwiebeln" (Name trägt das „Ohne" selbst), **nicht**
  die `OHNE …`-Großschreibung des −1-Marker-Pfads.

## Schema

Beide Pfade brauchen auf Modifier-Ebene Werte, die auf Positions-Ebene verboten
sind: **`amount` −1** (Marker) und **negativer `price`** (Abzug). Dafür existiert
`modifierLineItemSchema` in `libs/domains/orders/domain/src/lib/order.schema.ts`:

| Schema                   | `amount`      | `price`       | Verwendung                          |
| ------------------------ | ------------- | ------------- | ----------------------------------- |
| `genericLineItemSchema`  | `minimum: 0`  | `minimum: 0`  | Basis, `menuDrink`/`menuSideDish`   |
| `lineComponentSchema`    | `minimum: 0`  | `minimum: 0`  | Bundle-Komponenten (`components[]`) |
| `modifierLineItemSchema` | `minimum: -1` | vorzeichenoffen | `orderLineItem.modifiers[]`       |
| `orderLineItemSchema`    | `minimum: 0`  | `minimum: 0`  | Position selbst                     |

Auf Hauptartikel und Komponenten haben negative Werte keine Bedeutung — sie
würden nur negativen Verbrauch (`explodeOrderConsumption`, siehe
[Verbrauchs-Explosion](verbrauchs-explosion.md)) und negatives Brutto erzeugen.

`modifierLineItemSchema.price` bleibt bewusst **ohne** untere Schranke: der
Katalog führt `priceAdjustment` ebenfalls unbegrenzt, und eine engere Schranke
hier wäre genau die Schema-Drift, die diese Klasse von 400ern erzeugt. Die
Begrenzung passiert fachlich (Zeile nie negativ, siehe unten).

### Historie

Die Inline-Feld-Härtung vom 2026-05-22 (`3a502fe`) setzte `minimum: 0` auf
`genericLineItemSchema.amount` **und** `.price` und traf damit beide OHNE-Pfade:

* `/lineItems/0/modifiers/0/amount must be >= 0` — jede Bestellung mit
  −1-Marker-Modifier.
* `/lineItems/0/modifiers/0/price must be >= 0` — jede Bestellung mit einer
  entfernten Zutat, deren `priceAdjustment` negativ konfiguriert war (also genau
  der vom Admin-UI vorgeschlagene Fall).

Der `400` traf drei Stellen: den Edge, den POS-Offline-Outbox-Replay (400 =
`terminal` → Bestellung verworfen) und den Cloud-Sync-Push (`BadRequest` →
`classifyAcceptError` → `TERMINAL`, also `rejected` ohne Retry und ohne
`sync-conflicts`-Eintrag). Betroffen war identisch `pre-orders`, das dasselbe
`orderLineItemSchema` verwendet.

## Preisregeln

Die beiden Pfade werden bewusst **unterschiedlich** bepreist:

| Pfad | Preisregel | Begründung |
| --- | --- | --- |
| `amount: -1` (Modifier weglassen) | **preisneutral** | Das Extra wurde nie berechnet — fürs Weglassen gibt es keine Gutschrift. |
| negativer `price` (Zutat entfernen) | **Abzug wie konfiguriert** | Der Betreiber hat den Abzug pro Zutat explizit gepflegt (`priceAdjustment`, Feld „Preisabzug (€)" im Zutaten-Editor am Produkt). |

Vorher zog „Margherita 6,70 € ohne Bacon (1,90 €)" den Bacon-Aufpreis ab und
kostete 4,80 €, während der Bon die OHNE-Zeile **ohne Betrag** druckte — der
Beleg rechnete sich nicht auf.

### Je Zeile oder je Stück (`modifierScope`, #698)

Ein Modifier zählt im Legacy-Pfad **einmal je Zeile**, außer die Zeile trägt
`modifierScope: 'unit'`. Dann zählt er **je Stück** (`× line.amount`), wie im Verbrauch.
Komponenten-Zeilen skalierten schon vorher mit der Menge. Bestandsbestellungen tragen das
Feld nicht und rechnen unverändert, auch beim Nachdruck und beim Rabatt-Patch.
Entscheidung und Rollout-Reihenfolge: [ADR 0056](../adr/0056-modifier-je-stueck-per-zeilenmerkmal.md).

| Zeile | Beispiel 3× Burger 8,00 ohne Ketchup −0,30 |
| --- | --- |
| ohne Merkmal (Bestand) | 23,70 — Abzug einmal |
| `modifierScope: 'unit'` | 23,10 — Abzug je Stück |

### Klemme bei 0

Der summierte Modifier-Beitrag einer Zeile ist nach unten auf `−Basispreis`
geklemmt (`modifiersGrossCents`). Ohne die Klemme könnte eine fehlkonfigurierte
Zutat die Position ins Negative ziehen — `bucketize()` verwirft Steuer-Eimer
`<= 0` komplett, die Position verschwände also samt ihres **positiven** Anteils
lautlos aus dem Steuer-Split.

Bei `FIXED_PROPORTIONAL` mindert ein Abzug den Festpreis **vor** der Verteilung
auf die Komponenten (statt als eigenes Atom am Zeilensatz zu liegen) — sonst
könnte er einen einzelnen Steuer-Eimer ins Negative ziehen. Er wirkt dadurch
proportional auf alle Sätze des Menüs (Marktwertmethode). Aufpreise liegen
weiterhin on top am Zeilensatz.

Die Regeln sind an **einer** Stelle implementiert:
`computeOrderTax` / `lineItemGrossCents` (`libs/domains/orders/domain/src/lib/pricing/compute-order-tax.ts`),
die kanonische Engine für `order.taxSnapshot` und die POS-Anzeige, Helper
`modifierGrossCents()`. Der Reporting-Fallback `computeGrossFromLineItems`
(`libs/domains/businessdays/aggregator/src/lib/order-total.ts`, greift, wenn
`payment` und `taxSnapshot` fehlen) summiert seit core#634 nur noch
`lineItemGrossCents` und rechnet keine eigene Formel mehr. Vorher führte er die
Regeln doppelt und skalierte Modifier mit der Positionsmenge, deshalb wichen
Tagesumsatz und Zwischensumme bei offenen Bons ab (siehe
[Tagesabschluss-Architektur](tagesabschluss-architektur.md)).

## Bon

`order-receipt.renderer.ts` druckt einen Betrag genau dann, wenn der Modifier den
Zeilenpreis bewegt — die Bedingung spiegelt `modifierGrossCents`:

* `amount === -1` → `1x OHNE <Name>`, **kein** Betrag (preisneutral).
* `amount > 0 && price !== 0` → Betrag, **auch negativ** (`-1,00 EUR`).
* Der Betrag kommt seit #698 aus `modifierLineGrossCents` — bei `modifierScope: 'unit'` der
  Aufpreis für alle Stück, und die Mengenangabe trägt bei Zeilenmenge > 1 ein „je“
  („2x Burger / je 1x Käse 2,00 EUR“). POS-Warenkorb und Verlauf zeigen dieselbe Zahl.

Vorher war die Bedingung `price > 0`, der Abzug wurde also verschwiegen. Damit
rechnet sich der Bon jetzt in beiden Pfaden gegen die Summe auf.

## Verbrauch

`explodeOrderConsumption` reicht das Vorzeichen unverändert durch: ein
OHNE-Modifier **mit** `ingredientReferences` mindert den Materialverbrauch der
Position (Netting). Der POS erzeugt in diesem Pfad allerdings leere
`ingredientReferences`, der Effekt ist dort also 0.

Für entfernte Zutaten gilt seit [#640](https://github.com/panary/panary-core/issues/640):
Der Modifier trägt `removesIngredientExternalId`, und die abgewählte Referenz der Position wird
nicht verbucht (Details in [Verbrauchs-Explosion](verbrauchs-explosion.md#abgewählte-zutaten-removesingredientexternalid)).
Erkannt wird der Modifier seitdem über dieses Feld. Präfix `Ohne ` plus `externalId` bleibt
nur als Rückfall für Zeilen, die vor dem Feld entstanden sind.

## Rollout-Reihenfolge

`orderDataSchema` ist geteilter Code: `panary-cloud` validiert Sync-Pushes mit
demselben Schema aus dem gepinnten `@panary/orders`. Eine Schema-Lockerung im
Edge allein reicht nicht — sonst legt der Edge die Bestellung an, der
Cloud-Receiver lehnt sie mit `BadRequest` ab und der Outbox-Eintrag geht
**terminal** (kein Retry, kein Konflikt-Eintrag) verloren.

1. `panary-core` releasen (`@panary/orders` publizieren)
2. Pin in `panary-cloud/package.json` bumpen, `api-cloud` deployen
3. POS-Client-Release

`removesIngredientExternalId` (#640) ist ein **neues optionales Feld**, keine Lockerung. Die
Modifier-Ebene trägt kein `additionalProperties: false` (das steht nur auf `Order` und
`OrderData`). Ein Edge oder eine Cloud mit älterem Paket sollte den Modifier deshalb annehmen
und das Feld nur beim Verbrauch nicht kennen. Bestätigt ist das für die Cloud nicht, dort
prüft es [panary/panary-cloud#1103](https://github.com/panary/panary-cloud/issues/1103) vor dem
Pin-Bump. Die Reihenfolge oben bleibt deshalb die sichere.

Siehe auch [Rabatte](rabatte.md) für die übrige Preis-/Steuer-Arithmetik.
