import type { GenericOrderLineItem, OrderLineItem } from './order.schema'
import { modifiersCountPerUnit } from './pricing/compute-order-tax'

/** Eine abgewählte Zutat wird als „Ohne X" gebucht (wie `REMOVED_INGREDIENT_PREFIX` im Bestelldialog). */
const REMOVED_INGREDIENT_PREFIX = 'Ohne '

/** `extra`: „+ Name", `removed`: abgewählte Zutat („Ohne X"), `without`: Minus-Marker (Menge unter 0). */
export type ModifierKind = 'extra' | 'removed' | 'without'

export function modifierKind(extra: GenericOrderLineItem): ModifierKind {
  if (extra.amount > 0 && extra.name.startsWith(REMOVED_INGREDIENT_PREFIX)) return 'removed'
  return extra.amount < 0 ? 'without' : 'extra'
}

export interface ModifierQuantity {
  /** Gilt die Menge je Stück der Zeile? Dann steht davor „je", auch bei 1 (wie der Bon, core#1257). */
  perUnit: boolean
  /** Menge ohne Vorzeichen; bei `perUnit` die Menge je Stück, sonst die gebuchte Menge. */
  amount: number
}

/**
 * Mengenangabe eines Extras für Warenkorb, „Offen" und Verlauf, nach derselben Regel wie der Bon
 * (`order-receipt.renderer.ts`): Zählt die Zeile ihre Extras je Stück und hat sie mehrere Stück, ist die Menge
 * die je Stück („je 2x Mayonaise"), der Betrag daneben der für alle Stück. Die Gesamtzahl (Menge × Stück) las sich
 * neben „2×" der Zeile wie die Menge je Stück (core#1589, löst die Gesamtzahl aus core#795 ab).
 *
 * Abgewählte Zutaten und Minus-Marker tragen nie „je". Nur die Mengenangabe: Der Betrag kommt weiter aus
 * `modifierLineGrossCents` bzw. `calculateModifierPrice`.
 */
export function modifierQuantity(line: OrderLineItem, extra: GenericOrderLineItem): ModifierQuantity {
  const perUnit = modifierKind(extra) === 'extra' && extra.amount > 0 && modifiersCountPerUnit(line)
  return { perUnit, amount: Math.abs(extra.amount) }
}
