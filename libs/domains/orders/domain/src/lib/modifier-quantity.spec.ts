import { describe, expect, it } from 'vitest'

import { mergeIdenticalLines } from './line-identity'
import { modifierKind, modifierQuantity } from './modifier-quantity'
import type { GenericOrderLineItem, OrderLineItem } from './order.schema'
import { modifierLineGrossCents } from './pricing/compute-order-tax'

const extra = (amount: number, name = 'Mayonaise'): GenericOrderLineItem =>
  ({ _id: `extra-${name}`, name, amount, price: 0.7 }) as GenericOrderLineItem

const line = (amount: number, partial: Partial<OrderLineItem> = {}): OrderLineItem =>
  ({ amount, price: 4, modifiers: [], ...partial }) as OrderLineItem

describe('modifierQuantity (core#1589)', () => {
  it('Je-Stück-Zeile mit 2 Stück und Menge 2: je 2, nicht die Gesamtzahl 4', () => {
    const mayo = extra(2)
    expect(modifierQuantity(line(2, { modifierScope: 'unit', modifiers: [mayo] }), mayo)).toEqual({
      perUnit: true,
      amount: 2,
    })
  })

  it('Je-Stück-Zeile mit 2 Stück und Menge 1: „je 1x" bleibt stehen', () => {
    const mayo = extra(1)
    expect(modifierQuantity(line(2, { modifierScope: 'unit', modifiers: [mayo] }), mayo)).toEqual({
      perUnit: true,
      amount: 1,
    })
  })

  it('Zeile mit 1 Stück: kein „je", die Menge wie gebucht', () => {
    const mayo = extra(2)
    expect(modifierQuantity(line(1, { modifierScope: 'unit', modifiers: [mayo] }), mayo)).toEqual({
      perUnit: false,
      amount: 2,
    })
  })

  it('Bestandszeile ohne modifierScope zählt je Zeile: kein „je"', () => {
    const mayo = extra(2)
    expect(modifierQuantity(line(3, { modifiers: [mayo] }), mayo)).toEqual({ perUnit: false, amount: 2 })
  })

  it('Menü mit Komponenten zählt auch ohne modifierScope je Stück', () => {
    const mayo = extra(1)
    const menu = line(2, {
      components: [{ _id: 'c', name: 'Pommes', amount: 1, price: 0 } as GenericOrderLineItem],
      modifiers: [mayo],
    })
    expect(modifierQuantity(menu, mayo)).toEqual({ perUnit: true, amount: 1 })
  })

  it('abgewählte Zutat bei 2 Stück trägt nie „je"', () => {
    const ohneEier = extra(1, 'Ohne Eier')
    expect(modifierQuantity(line(2, { modifierScope: 'unit', modifiers: [ohneEier] }), ohneEier).perUnit).toBe(false)
  })

  it('Minus-Marker bei 2 Stück trägt nie „je" und zeigt die Menge ohne Vorzeichen', () => {
    const minus = extra(-1, 'Kein Salat')
    expect(modifierQuantity(line(2, { modifierScope: 'unit', modifiers: [minus] }), minus)).toEqual({
      perUnit: false,
      amount: 1,
    })
  })

  it('zwei Mal „Pommes mit 2 Mayo“ zusammengeführt: je 2x, der Betrag für alle vier Mayo', () => {
    const pommes = () =>
      line(1, {
        _id: 'p',
        externalId: 'pommes',
        price: 3,
        modifiers: [{ ...extra(2), externalId: 'mayo' } as GenericOrderLineItem],
      } as Partial<OrderLineItem>)
    const merged = mergeIdenticalLines([pommes(), pommes()]).lines[0]
    expect(merged.amount).toBe(2)
    expect(modifierQuantity(merged, merged.modifiers[0])).toEqual({ perUnit: true, amount: 2 })
    // 2 Pommes × 2 Mayo × 0,70 € = 2,80 €
    expect(modifierLineGrossCents(merged, merged.modifiers[0])).toBe(280)
  })

  it('modifierKind trennt Extra, abgewählte Zutat und Minus-Marker', () => {
    expect([extra(2), extra(1, 'Ohne Eier'), extra(-1, 'Salat'), extra(-1, 'Ohne Salat')].map(modifierKind)).toEqual([
      'extra',
      'removed',
      'without',
      'without',
    ])
  })
})
