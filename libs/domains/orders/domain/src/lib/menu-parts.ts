import type { LineComponent, ModifierLineItem, OrderLineItem } from './order.schema'

type MenuSlot = NonNullable<OrderLineItem['menuSideDish']>

/**
 * Ein Bestandteil eines Menüs, wie ihn Warenkorb, „Offen", Verlauf und Bon ausgeben: eine Beilage oder ein Getränk.
 * Ein Menü kann mehrere haben (zwei Beilagen-Gruppen, core#1568).
 */
export interface MenuPart {
  role: 'side' | 'drink'
  name: string
  /** Name der Optionsgruppe zum Buchungszeitpunkt (`optionGroupName`), `null` bei Bestand und Legacy-Slots. */
  groupName: string | null
  /** Produkt-`externalId` des Bestandteils — darüber hängen sich Modifier an (`componentExternalId`). */
  externalId: string
  /** Träger von Menge und festgeschriebenem Aufschlag (`menuComponentSurcharge`). */
  component: MenuSlot | LineComponent
}

export interface MenuPartModifiers {
  part: MenuPart
  modifiers: ModifierLineItem[]
}

export interface MenuPartGroups {
  /** Ohne `componentExternalId` oder mit einer Referenz, die kein Bestandteil auflöst. */
  main: ModifierLineItem[]
  /** Alle Bestandteile in Anzeigereihenfolge, auch ohne Modifier. */
  parts: MenuPartModifiers[]
}

type PartSource = Pick<OrderLineItem, 'menuSideDish' | 'menuDrink' | 'components'>

const partOf = (role: MenuPart['role'], component: MenuSlot | LineComponent, groupName: string | null): MenuPart => ({
  role,
  name: component.name,
  groupName,
  externalId: component.externalId,
  component,
})

/**
 * Beilagen und Getränke einer Menü-Zeile, in dieser Reihenfolge:
 * 1. `components[]` mit `role` `side`/`drink` in Bestellreihenfolge (core#1450: eine Komponente je gewählter Gruppe),
 * 2. dazu der Legacy-Slot (`menuSideDish`, `menuDrink`), den keine solche Komponente mit gleicher `externalId` und
 *    Rolle abdeckt: ein Beilagen-Slot davor, ein Getränke-Slot dahinter. So stehen Bestandszeilen mit nur Slots wie
 *    bisher (Beilage, dann Getränk), und eine Wahl, die Slot **und** Komponente trägt, erscheint genau einmal.
 *
 * Komponenten mit anderer Rolle (`main`, `sauce`, `extra`) sind keine Bestandteile; ihre Extras bleiben am
 * Hauptartikel. Reine Anzeige: Preis, Steuer und Verbrauch lesen die Zeile selbst.
 */
export function menuPartsOf(line: PartSource): MenuPart[] {
  const fromComponents = (line.components ?? []).filter(
    (c): c is LineComponent & { role: 'side' | 'drink' } => c.role === 'side' || c.role === 'drink',
  )
  const parts = fromComponents.map(c => partOf(c.role, c, c.optionGroupName || null))
  const uncovered: Record<MenuPart['role'], MenuPart[]> = { side: [], drink: [] }
  const slots: Array<[MenuPart['role'], MenuSlot | null | undefined]> = [
    ['side', line.menuSideDish],
    ['drink', line.menuDrink],
  ]
  for (const [role, slot] of slots) {
    if (!slot) continue
    const covering = fromComponents.find(c => c.role === role && c.externalId === slot.externalId)
    // Beide Wege tragen denselben Aufschlag; fehlt er an der Komponente, gilt der des Slots.
    if (covering) {
      if (covering.surcharge == null && slot.surcharge != null) {
        const index = fromComponents.indexOf(covering)
        parts[index] = partOf(role, { ...covering, surcharge: slot.surcharge }, covering.optionGroupName || null)
      }
      continue
    }
    uncovered[role].push(partOf(role, slot, null))
  }
  return [...uncovered.side, ...parts, ...uncovered.drink]
}

/**
 * Ordnet die Modifier einer Zeile ihrem Bestandteil zu (`componentExternalId`). Bei gleicher `externalId` an mehreren
 * Bestandteilen gewinnt der erste. Eine Referenz ohne Treffer, auch auf Komponenten mit Rolle `main`/`sauce`/`extra`,
 * fällt auf den Hauptartikel zurück: So verschwindet nichts, und Bestandszeilen sehen aus wie vorher.
 */
export function groupModifiersByMenuPart(line: PartSource & Pick<OrderLineItem, 'modifiers'>): MenuPartGroups {
  const parts = menuPartsOf(line).map<MenuPartModifiers>(part => ({ part, modifiers: [] }))
  const main: ModifierLineItem[] = []
  for (const mod of line.modifiers ?? []) {
    const ref = mod.componentExternalId
    const target = ref ? parts.find(p => p.part.externalId === ref) : undefined
    if (target) target.modifiers.push(mod)
    else main.push(mod)
  }
  return { main, parts }
}

/** Trägt mindestens ein Modifier eine aufgelöste Zuordnung zu einem Bestandteil? Sonst bleibt die Bestandsdarstellung. */
export function hasMenuPartModifiers(groups: MenuPartGroups): boolean {
  return groups.parts.some(p => p.modifiers.length > 0)
}
