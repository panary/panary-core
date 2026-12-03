import { describe, expect, it } from 'vitest'
import { OrderLineItem } from '@panary/orders/domain'
import { getRecipeItemReferences, getRecipeReferences } from './order-functions'

const recipe = (externalId: string) => ({ externalId }) as never
const ingredient = (externalId: string) => ({ externalId }) as never

function part(id: string, role?: string) {
  return {
    _id: id,
    recipeReferences: [recipe(`r-${id}`)],
    ingredientReferences: [ingredient(`i-${id}`)],
    ...(role ? { role } : {}),
  } as never
}

function line(partial: Partial<OrderLineItem>): OrderLineItem {
  return { recipeReferences: [], ingredientReferences: [], modifiers: [], isMenu: true, ...partial } as never
}

const recipeIds = (l: OrderLineItem) => getRecipeReferences(l).map(r => r.externalId)
const ingredientIds = (l: OrderLineItem) =>
  getRecipeItemReferences(l).map(r => (r as { externalId: string }).externalId)

describe('order-functions — Menü-Bestandteile über menuPartsOf (core#1571)', () => {
  it('Bestandszeile (nur Slots): Beilage vor Getränk, wie bisher', () => {
    const l = line({ menuSideDish: part('pommes'), menuDrink: part('cola') })
    expect(recipeIds(l)).toEqual(['r-pommes', 'r-cola'])
    expect(ingredientIds(l)).toEqual(['i-pommes', 'i-cola'])
  })

  it('Slot und gleiche Komponente: je einmal', () => {
    const l = line({
      menuSideDish: part('pommes'),
      menuDrink: part('cola'),
      components: [part('pommes', 'side'), part('cola', 'drink')] as never,
    })
    expect(recipeIds(l)).toEqual(['r-pommes', 'r-cola'])
    expect(ingredientIds(l)).toEqual(['i-pommes', 'i-cola'])
  })

  it('zwei Beilagen-Komponenten: beide, Getränk danach', () => {
    const l = line({
      menuSideDish: part('salat'),
      menuDrink: part('cola'),
      components: [part('pommes', 'side'), part('salat', 'side'), part('cola', 'drink')] as never,
    })
    expect(recipeIds(l)).toEqual(['r-pommes', 'r-salat', 'r-cola'])
  })

  it('Komponenten main/extra/sauce zählen nicht, Zeile ohne isMenu liefert nichts', () => {
    const l = line({
      menuSideDish: part('pommes'),
      components: [part('burger', 'main'), part('mayo', 'sauce')] as never,
    })
    expect(recipeIds(l)).toEqual(['r-pommes'])
    expect(recipeIds(line({ isMenu: false, menuSideDish: part('pommes') }))).toEqual([])
  })

  it('Modus update: Rezepte jeder Komponente kommen aus dem Katalog (productService)', () => {
    const catalog = new Map([
      ['main', { recipeReferences: [recipe('r-main')] }],
      ['pommes', { recipeReferences: [recipe('r-katalog-pommes')] }],
      ['salat', { recipeReferences: [recipe('r-katalog-salat')] }],
    ])
    const productService = { findProductById: (id: string) => catalog.get(id) } as never
    const l = line({
      _id: 'main',
      components: [part('pommes', 'side'), part('salat', 'side')] as never,
    })
    expect(getRecipeReferences(l, 'update', productService).map(r => r.externalId)).toEqual([
      'r-main',
      'r-katalog-pommes',
      'r-katalog-salat',
    ])
  })
})
