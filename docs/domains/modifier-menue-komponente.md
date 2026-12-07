---
type: Domain Concept
title: Modifier je Menü-Komponente (componentExternalId)
description: 'Wie ein Modifier, der im Bestelldialog zu einer Menü-Komponente gewählt wurde (Mayonnaise zur Pommes), diese Zuordnung als componentExternalId trägt, wie menuPartsOf und groupModifiersByMenuPart sie für Bon-Karte, Warenkorb, Historie und Druck auflösen und warum Preis, Steuer, Verbrauch und Bestandsbestellungen unverändert bleiben. Dazu die Prüfung der Steuer-Konfiguration eines Menüs und ihre Anzeige im Edge-Admin.'
tags: [orders, pos, printing, sync, products, tax]
status: stable
generated: { by: claude-code/opus-5.5, at: 2026-10-26T21:50:00Z }
---

# Modifier je Menü-Komponente

Seit [core#1127](https://github.com/panary/panary-core/issues/1127). Vorher hingen bei einem Menü **alle** Modifier
flach an der Hauptzeile: Die Mayonnaise, die im Unterschritt „Pommes → Soßen“ gewählt wurde, stand auf Bon-Karte,
Bon und Küchenbon unter dem Burger.

## Das Feld

`modifierLineItemSchema.componentExternalId` (`libs/domains/orders/domain/src/lib/order.schema.ts`), optional,
`format: 'uuid'`. Es trägt die `externalId` der Komponente derselben Zeile, zu der der Modifier gewählt wurde:
`menuSideDish`, `menuDrink` oder ein `components[]`-Eintrag. **Fehlt das Feld, gehört der Modifier zum
Hauptartikel** — so lesen sich auch alle Bestandsbestellungen. Es gibt keinen Backfill, die Information existierte
vorher nicht.

`parentId` taugt nicht als Relation: Es wird an drei Stellen mit drei Bedeutungen befüllt (eigene `externalId`,
`externalId` der Zeile, Kategorie-ID).

Das Feld ist **reine Anzeige-Zuordnung**. `calculateModifierPrice`, `computeOrderTax` und `explodeOrderConsumption`
lesen es nicht; Modifier bleiben an derselben Zeile, Summen und Steuer sind bitgenau wie vorher. Die HIGHEST- und
Freimengen-Logik zählt weiter je `topic` über alle Modifier der Zeile.

### Zeilenidentität

`lineConfigKey` (`line-identity.ts`) nimmt das Feld in den Modifier-Schlüssel auf: Dieselbe Soße an Pommes und am
Burger ist eine andere Konfiguration. Praktisch wirkt das heute nicht, weil Menüs nie zusammengeführt werden
(`isMergeableLine`); es hält den Schlüssel aber ehrlich, falls Komponenten-Modifier einmal an anderen Zeilen auftauchen.

## Wer es setzt

Nur der Bestelldialog (`order-dialog.component.ts`): `selectOptionGroupItem` reicht die gewählte Komponente an den
Unterschritt weiter (`showOptionGroupButtons(subGroup, parent, selected.externalId)`). Modifier aus diesem Unterschritt
bekommen `componentExternalId`; direkt getippte Extras und Modifier aus den Gruppen des Menüs selbst bleiben ohne Feld.

- **Nur UUIDs.** Trägt die Komponente keine UUID als `externalId`, bleibt das Feld weg. Ein anderer Wert würde nach dem
  `@panary/orders`-Bump in der Cloud abgelehnt — als TERMINAL-Fehler in der Outbox.
- **Komponente ersetzt** (andere Beilage bzw. anderes Getränk): Die zugeordneten Modifier der alten Komponente fallen
  mit weg (`BundleFlow.recordSlotChoice`). Ersetzt wird je Gruppe (`optionGroupId`): Die zweite Beilagen-Gruppe
  lässt die Extras der ersten stehen (core#1572). Steht dasselbe Produkt in zwei Gruppen, bleiben auch die Extras
  des ersetzten Eintrags.
  Beilage und Getränk stehen dabei zugleich als Legacy-Slot und als `components[]`-Eintrag mit eigenem Steuersatz
  (core#1450, [ADR 0004](../adr/0004-order-bundle-pricing-modell.md)); der Eintrag mit gleicher `optionGroupId`
  wird ersetzt, nicht ergänzt.
- **Extras-Raster und Anpassen-Sheet** passen nur den Hauptartikel an: `increaseExtra`/`decreaseExtra` und die
  Mengen im Sheet übergehen Modifier mit `componentExternalId`. Eine Mayo per Raster neben der Pommes-Mayo ist ein
  zweiter Eintrag ohne Zuordnung, Minus nimmt nie die Mayo der Pommes zurück.
- Der Legacy-Menüfluss (`setMenuSideDishSauce` → `increaseExtra`) setzt das Feld **nicht**; seine Soßen stehen weiter
  am Hauptartikel.
- Split: Menüs wandern als ganze Zeile, Teilmengen kopieren Modifier per Spread — das Feld reist in beiden Fällen mit.

## Wie es gelesen wird

`groupModifiersByComponent(line, { components? })` in `@panary/orders/domain` (`modifier-groups.ts`) ist die eine
Gruppierung für POS, Druck und Cloud:

| Gruppe | Auflösung |
|---|---|
| `sideDish` | Referenz = `menuSideDish.externalId` |
| `drink` | Referenz = `menuDrink.externalId` |
| `components[]` | Referenz = `externalId` eines Eintrags außer `role: 'main'`, in der Reihenfolge von `components[]` |
| `main` | kein Feld, oder eine Referenz, die die Zeile nicht auflöst |

Beilage und Getränk werden zuerst aufgelöst: Ein FIXED_PROPORTIONAL-Menü trägt sie in beiden Wegen mit derselben
`externalId`. Mit `{ components: false }` fallen Modifier reiner `components[]`-Komponenten auf den Hauptartikel —
für Leser, die `components[]` nicht ausgeben, sonst verschwänden sie still. `hasComponentModifiers` sagt, ob eine
Zeile überhaupt zugeordnete Modifier trägt.

- **Bon-Karte** (`active-orders`): Modifier je Komponente unter Beilage bzw. Getränk, `pl-6`, Preis in der
  Preisspalte ([Bon-Karte](pos-offene-bestellungen-bon-karte.md)).
- **Druck** (`order-receipt.renderer.ts`, `full` und `kitchen`): Ein Menü druckt immer
  Burger → Burger-Modifier → Beilage → deren Modifier (zwei Zeichen weiter eingerückt, Preisspalte unverändert) →
  Getränk → deren Modifier. Das gilt auch ohne zugeordnete Modifier (core#1579): Dann sind alle Modifier
  Hauptartikel-Modifier und stehen vor den Bestandteilen. Vorher stand das Getränk dort vor dem Hauptgericht, wenn
  dieses als Modifier läuft.
- Karte, Warenkorb, Historie und Bon lesen seit [core#1570](https://github.com/panary/panary-core/issues/1570) nicht
  mehr die festen Slots, sondern `menuPartsOf` und `groupModifiersByMenuPart` (siehe unten); `groupModifiersByComponent`
  bleibt für Leser, die `components[]` selbst ausgeben (Cloud-Admin).

### Bestandteile eines Menüs (`menuPartsOf`)

`menuPartsOf(line)` (`menu-parts.ts`, `@panary/orders/domain`) liefert die Beilagen und Getränke einer Zeile als Liste,
je mit `role`, `name`, `groupName` (Snapshot `optionGroupName`), `externalId` und der Komponente für den Aufschlag:

1. `components[]` mit `role` `side`/`drink` in Bestellreihenfolge,
2. dazu der Legacy-Slot (`menuSideDish`, `menuDrink`), den keine solche Komponente mit gleicher `externalId` und Rolle
   abdeckt (Beilagen-Slot davor, Getränke-Slot dahinter). Eine Wahl, die Slot **und** Komponente trägt (Normalfall seit
   core#1450), erscheint genau einmal; ein Menü mit zwei Beilagen-Gruppen zeigt beide.

Komponenten mit `main`, `sauce` oder `extra` sind keine Bestandteile; ihre Extras bleiben am Hauptartikel.
`groupModifiersByMenuPart(line)` hängt die Modifier über `componentExternalId` an den ersten Bestandteil mit dieser
`externalId`, der Rest bleibt in `main`. Der Warenkorb setzt vor die Zeile `optionGroupName`, sonst „Beilage“ bzw.
„Getränk“, und zeigt „ohne“, wenn die Zeile keinen Bestandteil der Art trägt; „Offen“, Verlauf und Bon geben nur den Namen
aus.

**Buchen mehrerer Beilagen (core#1572).** Die Kasse fragt die Gruppen eines Menüs in der Reihenfolge des Produkts ab,
optionale Gruppen an ihrer Stelle (überspringbar). Jede Wahl einer Beilagen- oder Getränkegruppe wird eine Komponente mit
`optionGroupName` (Gruppenname zum Buchungszeitpunkt, höchstens 120 Zeichen) und der Rolle der Gruppe: `kind`, sonst der
Name (`roleOfGroup`; Bestandsgruppen ohne Art behalten `sauce` für Soße/Dip). Die Legacy-Slots `menuSideDish` und
`menuDrink` tragen die **erste gewählte** Wahl der Art und bleiben für alte Leser gefüllt. Eine weitere Gruppe derselben
Art überschreibt sie nicht, eine Neuwahl derselben Gruppe ersetzt sie.

⚠️ **Bekannte Grenze:** Dasselbe Produkt in zwei Beilagen-Gruppen (Pommes in „Beilage“ und „Beilage 2“) teilt sich die
`componentExternalId`, die Extras landen beim ersten Eintrag (`groupModifiersByMenuPart`). Eine Zuordnung je Gruppe
bräuchte ein neues Feld am Modifier.

- **Warenkorb des Bestelldialogs** (`order-dialog.component.html`, core#1218): `modifierGroups` ruft den Helfer mit
  `{ components: false }`. Hauptartikel-Extras stehen direkt unter dem Artikel, Beilage- und Getränk-Extras eine Stufe
  eingerückt (`pl-3`) unter ihrer Komponente, auch in der Kombination. Positionspreis und Summen bleiben unberührt.
  Seit [core#1234](https://github.com/panary/panary-core/issues/1234) tragen alle positiven Extras ein „+“ vor dem
  Namen („+ 2x Mayonaise“), „ohne“-Zeilen bleiben unverändert. Beim Einzelartikel stehen auch die
  Hauptartikel-Extras eingerückt (`pl-3`, wie in „Offen“); beim Menü bleibt die Anordnung wie oben.

- **Historie** (`order-history.component.html`, `history-line.ts`,
  [core#1235](https://github.com/panary/panary-core/issues/1235)): `buildHistoryLineVm` ruft den Helfer mit
  `{ components: false }`. Eine Vorlage für freie Positionen und Kombinationen zeigt den Hauptartikel mit „+ Name“,
  darunter Beilage und Getränk mit ihren Extras (eingerückt). „ohne“-Zeilen und −1-Marker bleiben ohne „+“, die Menge
  steht als „+ 2x Name“. Gespeicherte Werte, nichts wird aus der Standort-Konfiguration abgeleitet. Seit
  [core#1453](https://github.com/panary/panary-core/issues/1453) steht an der Hauptzeile der Positionsbetrag
  (`calculateArticlePrice`, wie auf dem Bon), an Beilage und Getränk nur der beim Buchen festgeschriebene Aufschlag
  (`surcharge`, [ADR 0071](../adr/0071-menue-aufschlag-wird-beim-buchen-festgeschrieben.md)) und am Extra sein Preis
  ohne „+“. Bestandszeilen ohne das Feld zeigen an Komponenten keinen Betrag.
  Die Historie liest weiter das rohe `order.lineItems` (nicht `effectiveLineItems` wie „Offen“), bei
  gesplitteten Bestellungen weichen beide bewusst voneinander ab.

- **Aufschlag beim Buchen** ([core#1454](https://github.com/panary/panary-core/issues/1454),
  [ADR 0071](../adr/0071-menue-aufschlag-wird-beim-buchen-festgeschrieben.md) Punkt 6): `selectOptionGroupItem` stempelt
  für Beilage und Getränk `surcharge` (Euro brutto je Stück) an den Legacy-Slot und an die Komponente in `components[]`.
  Pflichtgruppe: Preis der Wahl minus günstigste Option der Gruppe (Cola 2,30 / Weizenbier 2,90 → 0 / 0,60), freiwillige
  Gruppe: voller Preis. `BundleFlow.surchargeOfChoice` sammelt die Preise über den Katalog, die Rechnung steht in
  `menuComponentSurchargeOfChoiceCents` (`@panary/orders/domain`). Bei `FIXED_PROPORTIONAL` wird nichts gestempelt; der
  Betrag geht nie in Positionsbetrag oder Steuer ein.

Nicht umgestellt (zeigen weiter flach): Split-Dialog.

## Sync und Cloud

Die Cloud importiert das Order-Schema aus `@panary/orders` und validiert ohne `removeAdditional`; die Modifier-Ebene
hat kein `additionalProperties: false`. Vor dem Pin-Bump reicht sie das Feld ungeprüft durch, danach prüft sie es als
UUID. Die Cloud-Detailansicht zieht in [cloud#1468](https://github.com/panary/panary-cloud/issues/1468) nach.
Ob ein Edge mit dem Feld gegen eine Cloud mit altem Paket sauber synchronisiert, ist über die offene Modifier-Ebene
begründet, nicht in CI gemessen.

## Prüfung der Steuer-Konfiguration

Ob Beilage und Getränk eines Menüs als Komponente mit eigenem Satz oder als Extra am Satz der Zeile gebucht werden,
entscheidet die Art der Gruppe: das Feld `kind` (`side`, `drink`, `extra`), wo es fehlt der Gruppenname
(`menuOptionGroupKind` über `menuOptionGroupSlot`, `@panary/products/domain`, [ADR 0073](../adr/0073-art-einer-optionsgruppe-statt-namenserkennung.md)). `checkMenuTax` prüft die
Konfiguration nach sieben festen Regeln gegen diese Rechnung: [ADR 0072](../adr/0072-menue-steuerregeln-als-feste-pruefung.md).

### Anzeige im Edge-Admin (core#1456)

Das Produktformular des Edge-Admins (`apps/admin-client/src/app/features/products/product-form.ts`) ruft `checkMenuTax`
über den Formularstand auf und zeigt die Befunde als Hinweisblock über den Optionsgruppen. Der Block erscheint und
verschwindet beim Bearbeiten (Gruppenname, Satz, Preis, Optionen), er blockiert nie das Speichern. Die Texte stehen je
Befund-Code (`PRODUCTS.TAX_FINDING.*`) und Empfehlungsschlüssel (`PRODUCTS.TAX_RECOMMENDATION.*`) in den i18n-Dateien
des Admin-Clients (de, en, tr). Grenzen:

- Die Steuersätze der Filiale kommen aus `taxSettings` der einen Filiale des Edge. Ist sie nicht geladen, entfällt
  Regel 5 statt jeden Satz zu bemängeln.
- Die Produktliste wird mit Preis, aber ohne `optionGroups` der Options-Produkte geladen. Verschachtelte
  Untergruppen sieht die Prüfung hier deshalb nicht, `checkMenuTax` im Cloud-Katalog schon.
- **Die Steuersätze der Optionen kommen nicht aus der Produktliste.** `taxInside` und `taxOutside` gehören nicht zu
  `productQueryProperties`: Ein `$select` darauf lehnt der Edge mit 400 ab, und das Formular blieb ohne Produktliste
  und Produktgruppen ([core#1485](https://github.com/panary/panary-core/issues/1485)). Eine zweite Abfrage
  `_id: { $in: [...] }` ohne `$select` holt sie je Option-Produkt einmal und bei neu gewählten Optionen nach. Solange
  sie unterwegs ist, zeigt das Formular keine Hinweise. Scheitert eine der beiden Abfragen, steht an ihrer Stelle ein
  Fehlerhinweis, und die Steuer-Hinweise entfallen. Das Query-Schema blieb unverändert.
- `mainPrice` und der `pricingMode` der Gruppen bearbeitet das Formular nicht. Es merkt sich beim Laden die gespeicherten
  Werte, damit Regeln 1, 3 und 4 mit dem tatsächlichen Stand rechnen.
