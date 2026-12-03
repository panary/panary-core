import { describe, expect, it } from 'vitest'
import { menuConsumptionPartsOf } from './menu-consumption-parts'
import type { GenericOrderLineItem, LineComponent } from './order.schema'

function generic(id: string, partial: Partial<GenericOrderLineItem> = {}): GenericOrderLineItem {
  return {
    _id: id,
    externalId: `e-${id}`,
    amount: 1,
    name: id,
    price: 1,
    recipeReferences: [],
    ingredientReferences: [],
    taxInside: 19,
    taxOutside: 7,
    topic: '',
    ...partial,
  }
}

const component = (id: string, role: LineComponent['role']) => ({ ...generic(id), role }) as LineComponent
const ids = (line: Parameters<typeof menuConsumptionPartsOf>[0]) =>
  menuConsumptionPartsOf(line).map(p => `${p.role}:${p.component._id}`)

describe('menuConsumptionPartsOf — Menü-Bestandteile für den Verbrauch (core#1571)', () => {
  it('Bestandszeile ohne components[]: nur die Slots, Beilage vor Getränk', () => {
    expect(ids({ menuSideDish: generic('pommes'), menuDrink: generic('cola') })).toEqual(['side:pommes', 'drink:cola'])
  })

  it('ohne Slots und ohne Komponenten: nichts', () => {
    expect(ids({ menuSideDish: null, menuDrink: null })).toEqual([])
    expect(ids({})).toEqual([])
  })

  it('heutige Zeile (Slot plus gleiche Komponente): jede Rolle einmal', () => {
    expect(
      ids({
        menuSideDish: generic('pommes'),
        menuDrink: generic('cola'),
        components: [component('pommes', 'side'), component('cola', 'drink')],
      }),
    ).toEqual(['side:pommes', 'drink:cola'])
  })

  it('zwei Beilagen-Komponenten zählen beide, der Slot der einen nicht zusätzlich', () => {
    expect(
      ids({
        menuSideDish: generic('salat'),
        menuDrink: generic('cola'),
        components: [component('pommes', 'side'), component('salat', 'side'), component('cola', 'drink')],
      }),
    ).toEqual(['side:pommes', 'side:salat', 'drink:cola'])
  })

  it('Rolle nur im Slot (Komponente fehlt): der Slot springt ein', () => {
    expect(
      ids({
        menuSideDish: generic('pommes'),
        menuDrink: generic('cola'),
        components: [component('pommes', 'side')],
      }),
    ).toEqual(['side:pommes', 'drink:cola'])
  })

  it('main, sauce und extra zählen nie als Bestandteil', () => {
    expect(
      ids({
        menuSideDish: generic('pommes'),
        components: [component('burger', 'main'), component('mayo', 'sauce'), component('x', 'extra')],
      }),
    ).toEqual(['side:pommes'])
  })

  describe('Rolle der Komponente weicht vom Platz ab (Review-Befund, Doppelverbrauch)', () => {
    it('FIXED: Gruppe „Getraenk“ läuft als Modifier und zugleich als Komponente drink: nur der Modifier zählt', () => {
      expect(
        ids({
          menuSideDish: generic('pommes'),
          modifiers: [generic('cola')],
          components: [component('pommes', 'side'), component('cola', 'drink')],
        }),
      ).toEqual(['side:pommes'])
    })

    it('ein „OHNE“-Modifier (Menge -1) desselben Produkts verdrängt die Komponente nicht', () => {
      expect(ids({ modifiers: [generic('cola', { amount: -1 })], components: [component('cola', 'drink')] })).toEqual([
        'drink:cola',
      ])
    })

    it('kind gegen Namen: Slot Beilage, Komponente trägt die Rolle drink: einmal als Beilage', () => {
      expect(ids({ menuSideDish: generic('pommes'), components: [component('pommes', 'drink')] })).toEqual([
        'side:pommes',
      ])
    })

    it('verschiedene Produkte in beiden Rollen bleiben unberührt', () => {
      expect(
        ids({
          menuSideDish: generic('pommes'),
          menuDrink: generic('cola'),
          modifiers: [generic('mayo')],
          components: [component('pommes', 'side'), component('cola', 'drink')],
        }),
      ).toEqual(['side:pommes', 'drink:cola'])
    })
  })
})
