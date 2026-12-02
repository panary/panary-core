import { describe, expect, it } from 'vitest'

import { groupModifiersByMenuPart, hasMenuPartModifiers, menuPartsOf } from './menu-parts'
import type { LineComponent, OrderLineItem } from './order.schema'

const item = (externalId: string) => ({
  _id: externalId,
  externalId,
  name: externalId,
  amount: 1,
  price: 1,
  topic: '',
  taxInside: 19,
  taxOutside: 7,
  recipeReferences: [],
  ingredientReferences: [],
})

const mod = (name: string, componentExternalId?: string) =>
  ({ ...item(name), ...(componentExternalId ? { componentExternalId } : {}) }) as OrderLineItem['modifiers'][number]

const component = (
  externalId: string,
  role: LineComponent['role'],
  extra: Partial<LineComponent> = {},
): LineComponent => ({ ...item(externalId), role, ...extra })

const summary = (line: Parameters<typeof menuPartsOf>[0]) =>
  menuPartsOf(line).map(p => [p.role, p.externalId, p.groupName])

const names = (mods: { name: string }[]) => mods.map(m => m.name)

describe('menuPartsOf (core#1570)', () => {
  it('liest eine Bestandszeile mit nur Slots als Beilage, dann Getränk', () => {
    expect(summary({ menuSideDish: item('pommes'), menuDrink: item('cola') })).toEqual([
      ['side', 'pommes', null],
      ['drink', 'cola', null],
    ])
  })

  it('zählt Slot und gleiche Komponente nur einmal und nimmt den Gruppennamen der Komponente', () => {
    const parts = menuPartsOf({
      menuSideDish: item('pommes'),
      menuDrink: item('cola'),
      components: [
        component('pommes', 'side', { optionGroupName: 'Beilage wählen' }),
        component('cola', 'drink', { optionGroupName: 'Getränk' }),
      ],
    })
    expect(parts.map(p => [p.role, p.externalId, p.groupName])).toEqual([
      ['side', 'pommes', 'Beilage wählen'],
      ['drink', 'cola', 'Getränk'],
    ])
  })

  it('zeigt bei zwei Beilagen-Komponenten beide, der Slot trägt nur eine (Bestand seit core#1450)', () => {
    expect(
      summary({
        menuSideDish: item('salat'),
        components: [
          component('pommes', 'side', { optionGroupName: 'Beilage 1' }),
          component('salat', 'side', { optionGroupName: 'Beilage 2' }),
        ],
      }),
    ).toEqual([
      ['side', 'pommes', 'Beilage 1'],
      ['side', 'salat', 'Beilage 2'],
    ])
  })

  it('stellt einen Beilagen-Slot ohne Komponente vor, einen Getränke-Slot hinter die Komponenten', () => {
    expect(
      summary({
        menuSideDish: item('salat'),
        menuDrink: item('wasser'),
        components: [component('pommes', 'side', { optionGroupName: 'Beilage' })],
      }),
    ).toEqual([
      ['side', 'salat', null],
      ['side', 'pommes', 'Beilage'],
      ['drink', 'wasser', null],
    ])
  })

  it('gibt Hauptgericht, Soße und Extra nicht als Bestandteil aus (FIXED_PROPORTIONAL)', () => {
    expect(
      summary({
        menuSideDish: item('pommes'),
        components: [
          component('burger', 'main'),
          component('pommes', 'side'),
          component('mayo', 'sauce'),
          component('speck', 'extra'),
        ],
      }),
    ).toEqual([['side', 'pommes', null]])
  })

  it('übernimmt den Aufschlag des Slots, wenn die Komponente keinen trägt', () => {
    const parts = menuPartsOf({
      menuDrink: { ...item('cola'), surcharge: 1.5 },
      components: [component('cola', 'drink')],
    })
    expect(parts[0].component.surcharge).toBe(1.5)
  })

  it('liefert für eine Zeile ohne Bestandteile eine leere Liste', () => {
    expect(menuPartsOf({})).toEqual([])
    expect(menuPartsOf({ menuSideDish: null, menuDrink: null, components: [] })).toEqual([])
  })
})

describe('groupModifiersByMenuPart (core#1570)', () => {
  it('hängt Extras an ihren Bestandteil, auch an einen zweiten', () => {
    const groups = groupModifiersByMenuPart({
      components: [component('pommes', 'side'), component('salat', 'side'), component('cola', 'drink')],
      modifiers: [mod('bacon'), mod('mayo', 'pommes'), mod('dressing', 'salat'), mod('eis', 'cola')],
    })
    expect(names(groups.main)).toEqual(['bacon'])
    expect(groups.parts.map(g => [g.part.externalId, names(g.modifiers)])).toEqual([
      ['pommes', ['mayo']],
      ['salat', ['dressing']],
      ['cola', ['eis']],
    ])
    expect(hasMenuPartModifiers(groups)).toBe(true)
  })

  it('ordnet wie vorher zu, wenn die Zeile nur Slots trägt', () => {
    const groups = groupModifiersByMenuPart({
      menuSideDish: item('pommes'),
      menuDrink: item('cola'),
      modifiers: [mod('bacon'), mod('mayo', 'pommes'), mod('eis', 'cola'), mod('ketchup', 'pommes')],
    })
    expect(names(groups.main)).toEqual(['bacon'])
    expect(groups.parts.map(g => names(g.modifiers))).toEqual([['mayo', 'ketchup'], ['eis']])
  })

  it('lässt eine unbekannte Referenz und die Referenz auf ein Extra am Hauptartikel', () => {
    const groups = groupModifiersByMenuPart({
      menuSideDish: item('pommes'),
      components: [component('speck', 'extra'), component('burger', 'main')],
      modifiers: [mod('a', 'salat'), mod('b', 'speck'), mod('c', 'burger')],
    })
    expect(names(groups.main)).toEqual(['a', 'b', 'c'])
    expect(hasMenuPartModifiers(groups)).toBe(false)
  })

  it('gibt bei gleicher externalId an zwei Bestandteilen dem ersten die Extras', () => {
    const groups = groupModifiersByMenuPart({
      components: [component('pommes', 'side'), component('pommes', 'side')],
      modifiers: [mod('mayo', 'pommes')],
    })
    expect(groups.parts.map(g => names(g.modifiers))).toEqual([['mayo'], []])
  })
})
