import '@angular/compiler'
import { describe, expect, it } from 'vitest'
import type { ModifierLineItem, OrderLineItem } from '@panary/orders/domain'
import { buildHistoryLineVm } from './history-line'

const SIDE = '01a19000-0000-7000-8000-000000000001'
const DRINK = '01a19000-0000-7000-8000-000000000002'

function mod(partial: Partial<ModifierLineItem>): ModifierLineItem {
  return { _id: 'm', name: 'Extra', price: 0, amount: 1, ...partial } as ModifierLineItem
}

function line(partial: Partial<OrderLineItem>): OrderLineItem {
  return { _id: 'l', name: 'Burger', price: 10, amount: 1, modifiers: [], ...partial } as OrderLineItem
}

// core#1235: Die Historie zeigt Extras bei der Komponente, zu der sie gehören (wie „Offen“ und Warenkorb).
describe('buildHistoryLineVm (core#1235)', () => {
  const menu = line({
    isMenu: true,
    menuSideDish: { externalId: SIDE, name: 'Pommes' },
    menuDrink: { externalId: DRINK, name: 'Cola' },
    modifiers: [
      mod({ _id: 'bacon', name: 'Bacon', price: 1 }),
      mod({ _id: 'mayo', name: 'Mayonaise', price: 0.7, componentExternalId: SIDE }),
      mod({ _id: 'zitrone', name: 'Zitrone', price: 0, componentExternalId: DRINK }),
    ],
  } as Partial<OrderLineItem>)

  it('ordnet Extras Hauptartikel, Beilage und Getränk zu', () => {
    const vm = buildHistoryLineVm(menu)
    expect(vm.modifiers.map(m => m.name)).toEqual(['Bacon'])
    expect(vm.menuParts.map(p => [p.name, p.modifiers.map(m => m.name)])).toEqual([
      ['Pommes', ['Mayonaise']],
      ['Cola', ['Zitrone']],
    ])
  })

  it('zeigt zwei Beilagen mit je eigenen Extras (core#1570)', () => {
    const vm = buildHistoryLineVm(
      line({
        isMenu: true,
        menuSideDish: { externalId: 'salat', name: 'Salat' },
        components: [
          { externalId: SIDE, name: 'Pommes', role: 'side', optionGroupName: 'Beilage 1' },
          { externalId: 'salat', name: 'Salat', role: 'side', optionGroupName: 'Beilage 2' },
        ],
        modifiers: [
          mod({ _id: 'mayo', name: 'Mayonaise', price: 0.7, componentExternalId: SIDE }),
          mod({ _id: 'dressing', name: 'Dressing', price: 0, componentExternalId: 'salat' }),
        ],
      } as Partial<OrderLineItem>),
    )
    expect(vm.menuParts.map(p => [p.name, p.modifiers.map(m => m.name)])).toEqual([
      ['Pommes', ['Mayonaise']],
      ['Salat', ['Dressing']],
    ])
  })

  it('zeigt den gespeicherten Betrag, bei 0 keinen', () => {
    const vm = buildHistoryLineVm(menu)
    expect(vm.menuParts[0].modifiers[0].price).toBe(0.7)
    expect(vm.menuParts[1].modifiers[0].price).toBeNull()
  })

  it('lässt Extras ohne Zuordnung am Hauptartikel (Bestandsbestellung)', () => {
    const vm = buildHistoryLineVm(line({ modifiers: [mod({ name: 'Mayonaise', price: 0.7 })] }))
    expect(vm.modifiers.map(m => m.name)).toEqual(['Mayonaise'])
    expect(vm.menuParts.flatMap(p => p.modifiers)).toEqual([])
  })

  it('führt eine abgewählte Zutat und einen Minus-Marker als „ohne“, nicht als „+“', () => {
    const vm = buildHistoryLineVm(
      line({
        modifiers: [mod({ _id: 'a', name: 'Ohne Zwiebeln' }), mod({ _id: 'b', name: 'Käse', amount: -1 })],
      }),
    )
    expect(vm.modifiers.map(m => [m.kind, m.name])).toEqual([
      ['removed', 'Zwiebeln'],
      ['without', 'Käse'],
    ])
  })

  it('zeigt die Menge eines Extras (+ 2x Name) und bei Je-Stück-Modifiern die Menge je Stück mit „je“ (core#1589)', () => {
    const einzeln = buildHistoryLineVm(line({ modifiers: [mod({ amount: 2 })] })).modifiers[0]
    expect([einzeln.amount, einzeln.perUnit]).toEqual([2, false])
    const perUnit = buildHistoryLineVm(
      line({ amount: 3, modifierScope: 'unit', modifiers: [mod({ amount: 1, price: 0.7 })] } as Partial<OrderLineItem>),
    )
    expect([perUnit.modifiers[0].amount, perUnit.modifiers[0].perUnit]).toEqual([1, true])
    // Der Betrag bleibt der für alle Stück.
    expect(perUnit.modifiers[0].price).toBeCloseTo(2.1)
  })

  it('führt bei mehreren Stück und Menge 2 je Stück „je 2x“, den Betrag aber für alle Stück (core#1589)', () => {
    const vm = buildHistoryLineVm(
      line({ amount: 2, modifierScope: 'unit', modifiers: [mod({ amount: 2, price: 0.7 })] } as Partial<OrderLineItem>),
    )
    expect([vm.modifiers[0].amount, vm.modifiers[0].perUnit]).toEqual([2, true])
    expect(vm.modifiers[0].price).toBeCloseTo(2.8)
  })

  it('trägt bei abgewählter Zutat und Minus-Marker nie „je“, auch bei mehreren Stück (core#1589)', () => {
    const vm = buildHistoryLineVm(
      line({
        amount: 2,
        modifierScope: 'unit',
        modifiers: [mod({ _id: 'a', name: 'Ohne Zwiebeln' }), mod({ _id: 'b', name: 'Käse', amount: -1 })],
      } as Partial<OrderLineItem>),
    )
    expect(vm.modifiers.map(m => [m.kind, m.perUnit])).toEqual([
      ['removed', false],
      ['without', false],
    ])
  })

  it('lässt Extras einer reinen components[]-Komponente am Hauptartikel statt sie zu verlieren', () => {
    const X = '01a19000-0000-7000-8000-000000000003'
    const vm = buildHistoryLineVm(
      line({
        components: [{ externalId: X, role: 'extra', name: 'Dip' }],
        modifiers: [mod({ name: 'Dressing', componentExternalId: X })],
      } as Partial<OrderLineItem>),
    )
    expect(vm.modifiers.map(m => m.name)).toEqual(['Dressing'])
  })

  it('zeigt den Betrag einer abgewählten Zutat mit Abzug, den eines Minus-Markers nicht', () => {
    const vm = buildHistoryLineVm(
      line({
        modifiers: [
          mod({ _id: 'a', name: 'Ohne Zwiebeln', price: -0.5 }),
          mod({ _id: 'b', name: 'Käse', amount: -1, price: 0.3 }),
        ],
      }),
    )
    expect(vm.modifiers[0].price).toBe(-0.5)
    expect(vm.modifiers[1].price).toBeNull()
    expect(vm.modifiers[1].amount).toBe(1)
  })
})

// core#1453: Hauptzeile = Positionsbetrag, Komponenten nur mit dem festgeschriebenen Aufschlag.
describe('buildHistoryLineVm — Positionsbetrag und Aufschlag (core#1453)', () => {
  const menu = (over: Record<string, unknown> = {}) =>
    line({
      price: 10,
      isMenu: true,
      menuSideDish: { externalId: SIDE, name: 'Pommes', price: 3, amount: 1 },
      menuDrink: { externalId: DRINK, name: 'Cola', price: 5.5, amount: 1 },
      ...over,
    } as Partial<OrderLineItem>)

  it('nimmt für die Hauptzeile den Positionsbetrag samt Extras, nicht Preis × Menge', () => {
    const vm = buildHistoryLineVm(menu({ amount: 2, modifiers: [mod({ price: 0.5 })] }))
    expect(vm.lineTotal).toBeGreaterThan(20)
    expect(vm.lineTotal).not.toBe(20)
  })

  it('zeigt an einer Komponente nur den festgeschriebenen Aufschlag, nicht ihren Preis', () => {
    const vm = buildHistoryLineVm(
      menu({
        menuSideDish: { externalId: SIDE, name: 'Pommes', price: 3, amount: 1, surcharge: 0.6 },
        menuDrink: { externalId: DRINK, name: 'Cola', price: 5.5, amount: 1 },
      }),
    )
    expect(vm.menuParts.map(p => p.surcharge)).toEqual([0.6, null])
  })

  it('zeigt ohne Feld (Bestandsbestellung) keinen Betrag', () => {
    const vm = buildHistoryLineVm(menu())
    expect(vm.menuParts.map(p => p.surcharge)).toEqual([null, null])
  })

  it('skaliert den Aufschlag mit der Zeilenmenge und lässt ihn beim Festpreis-Menü weg', () => {
    const slot = { externalId: DRINK, name: 'Cola', price: 5.5, amount: 1, surcharge: 0.6 }
    expect(buildHistoryLineVm(menu({ amount: 2, menuDrink: slot })).menuParts[1].surcharge).toBe(1.2)
    expect(
      buildHistoryLineVm(menu({ amount: 2, bundlePricingMode: 'FIXED_PROPORTIONAL', menuDrink: slot })).menuParts[1]
        .surcharge,
    ).toBeNull()
  })
})
