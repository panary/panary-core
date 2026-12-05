import { calculateArticlePrice, calculateModifierPrice, menuComponentSurcharge } from '@panary/orders/data-access'
import {
  groupModifiersByMenuPart,
  type MenuPart,
  type ModifierLineItem,
  modifierQuantity,
  type OrderLineItem,
} from '@panary/orders/domain'

/** Wie `REMOVED_INGREDIENT_PREFIX` im Bestelldialog: eine abgewählte Zutat wird als „Ohne X" gebucht. */
const REMOVED_INGREDIENT_PREFIX = 'Ohne '

export interface HistoryModifierVm {
  id: string
  /** `extra`: „+ Name", `removed`: abgewählte Zutat, `without`: Modifier mit Menge unter 0. */
  kind: 'extra' | 'removed' | 'without'
  name: string
  icon?: string
  /** Menge ohne Vorzeichen; bei `perUnit` die Menge je Stück, der Betrag daneben gilt für alle Stück (wie der Bon). */
  amount: number
  /** Gilt die Menge je Stück der Zeile? Dann steht „je" davor, auch bei 1 (core#1589). */
  perUnit: boolean
  /** Gespeicherter Betrag, `null` bei 0. */
  price: number | null
}

export interface HistoryLineVm {
  item: OrderLineItem
  /** Positionsbetrag der Hauptzeile (`lineItemGrossCents`: Artikel, Komponenten und Extras), wie auf dem Bon. */
  lineTotal: number
  modifiers: HistoryModifierVm[]
  /** Beilagen und Getränke des Menüs in Bestellreihenfolge, je mit ihren Extras (core#1570). */
  menuParts: HistoryMenuPartVm[]
}

export interface HistoryMenuPartVm {
  key: string
  name: string
  /** Festgeschriebener Aufschlag für alle Stück der Zeile, `null` ohne Aufschlag (core#1453). */
  surcharge: number | null
  modifiers: HistoryModifierVm[]
}

function modifierVm(item: OrderLineItem, extra: ModifierLineItem): HistoryModifierVm {
  const removed = extra.amount > 0 && extra.name.startsWith(REMOVED_INGREDIENT_PREFIX)
  const kind = removed ? 'removed' : extra.amount < 0 ? 'without' : 'extra'
  const { amount, perUnit } = modifierQuantity(item, extra)
  const priced = removed ? extra.price !== 0 : extra.amount > 0 && extra.price > 0
  return {
    id: extra._id,
    kind,
    name: removed ? extra.name.slice(REMOVED_INGREDIENT_PREFIX.length) : extra.name,
    icon: extra.icon,
    amount,
    perUnit,
    price: priced ? calculateModifierPrice(item, extra) : null,
  }
}

/**
 * Ansicht einer Position der Historie: Extras beim Hauptartikel und bei Beilage bzw. Getränk — dieselbe Zuordnung wie
 * „Offen" und Warenkorb (core#1127, core#1570). Nur Anzeige: gespeicherte Werte, der Positionsbetrag kommt aus der
 * geteilten Engine-Quelle. Der Aufschlag der Komponenten ist der beim Buchen an der Zeile festgeschriebene
 * (core#1452/#1453); eine Bestandszeile ohne das Feld zeigt keinen Betrag. Aus der aktuellen Standort-Konfiguration
 * wird nichts abgeleitet, das wäre für alte Bestellungen falsch (core#1235).
 */
export function buildHistoryLineVm(item: OrderLineItem): HistoryLineVm {
  // Extras ohne Zuordnung zu einem Bestandteil bleiben am Hauptartikel statt zu verschwinden.
  const groups = groupModifiersByMenuPart(item)
  const vm = (list: ModifierLineItem[]) => list.map(extra => modifierVm(item, extra))
  const surcharge = (component: MenuPart['component']): number | null => {
    const value = menuComponentSurcharge(item, component)
    return value > 0 ? value : null
  }
  return {
    item,
    lineTotal: calculateArticlePrice(item),
    modifiers: vm(groups.main),
    menuParts: groups.parts.map(({ part, modifiers }, index) => ({
      key: `${part.role}-${index}`,
      name: part.name,
      surcharge: surcharge(part.component),
      modifiers: vm(modifiers),
    })),
  }
}
