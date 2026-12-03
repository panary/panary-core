import { menuPartsOf, type MenuPart } from './menu-parts'
import type { GenericOrderLineItem, OrderLineItem } from './order.schema'

type ConsumptionLine = Pick<OrderLineItem, 'menuSideDish' | 'menuDrink' | 'components'> & {
  modifiers?: ReadonlyArray<Pick<GenericOrderLineItem, '_id' | 'externalId' | 'amount'>> | null
}

const productKey = (item: Pick<GenericOrderLineItem, '_id' | 'externalId'>): string => `${item._id}|${item.externalId}`

/**
 * Menü-Bestandteile, die Verbrauch und Rezept-Referenzen zählen (core#1571, Anker core#1568): die Teile aus
 * `menuPartsOf` (Beilagen und Getränke, je Rolle `components[]` plus der Slot, den keine Komponente abdeckt), ohne
 * die, die schon an anderer Stelle gebucht sind.
 *
 * 🚨 Die Anzeige darf eine Wahl doppelt zeigen, der Verbrauch nicht. Die Kasse setzt die Rolle der Komponente
 * nach `kind`, sonst am Gruppennamen (`roleOfGroup`, `roleFromGroupName`), den Slot dagegen nach `kind` oder Namen
 * (`menuOptionGroupKind`); sie weichen nur bei Gruppen ohne Art ab.
 * Weichen beide ab (Gruppe „Getraenk“ ohne Umlaut, `kind` gegen Namen), steht dieselbe Wahl als Modifier oder im Slot
 * der anderen Rolle und zusätzlich als Komponente. Eine Komponente zählt deshalb nicht, wenn dasselbe Produkt
 * (`_id` und `externalId`) schon als Modifier mit Menge über 0 oder als Slot der anderen Rolle gebucht ist. Den Namen-Rückfall
 * der Rolle an den des Slots anzugleichen bleibt core#1455.
 *
 * `main`, `sauce` und `extra` sind nie Bestandteil: Das Hauptgericht ist die Zeile selbst, Soßen und Extras stehen
 * bei FIXED_PROPORTIONAL zusätzlich als Modifier. Bestandszeilen ohne `components[]` lesen die Slots wie bisher.
 */
export function menuConsumptionPartsOf(line: ConsumptionLine): MenuPart[] {
  const bookedAsModifier = new Set((line.modifiers ?? []).filter(m => m.amount > 0).map(productKey))
  const slotOf = { side: line.menuSideDish, drink: line.menuDrink }
  return menuPartsOf(line).filter(part => {
    // Ein Slot-Teil ist immer ein Verbrauch, den es schon vorher gab.
    if (part.component === slotOf.side || part.component === slotOf.drink) return true
    const otherSlot = part.role === 'side' ? slotOf.drink : slotOf.side
    return (
      !bookedAsModifier.has(productKey(part.component)) &&
      !(otherSlot && productKey(otherSlot) === productKey(part.component))
    )
  })
}
