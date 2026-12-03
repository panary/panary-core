import { describe, expect, it } from 'vitest'
import type { ProductSchema } from '@panary/products/domain'
import type { OrderLineItem } from '@panary/orders/data-access'
import { BundleFlow, BundleFlowCatalog } from './bundle-flow'

// Charakterisierungs-Specs: locken das aus order-dialog.component.ts extrahierte
// Verhalten (God-Component-Logik-Extraktion, Review-Stufe 3). Testdaten als
// Partial-Casts — die Klasse liest nur die hier gesetzten Felder.
const product = (p: Record<string, unknown>): ProductSchema => p as unknown as ProductSchema
const lineItem = (li: Record<string, unknown>): OrderLineItem => li as unknown as OrderLineItem

const catalog = (products: ProductSchema[] = []): BundleFlowCatalog => ({
  findProductById: id => products.find(p => p._id === id),
  findProductByExternalId: ext => products.find(p => p.externalId === ext),
  topicForProduct: () => 'Testgruppe',
})

describe('BundleFlow.isBundleProduct', () => {
  const flow = new BundleFlow(catalog())

  it('erkennt BUNDLE mit OptionGroups', () => {
    expect(flow.isBundleProduct(product({ productType: 'BUNDLE', optionGroups: [{ id: 'g1' }] }))).toBe(true)
  })

  it('BUNDLE ohne OptionGroups zählt nur mit Legacy-isMenu-Flag', () => {
    expect(flow.isBundleProduct(product({ productType: 'BUNDLE', optionGroups: [] }))).toBe(false)
    expect(flow.isBundleProduct(product({ productType: 'BUNDLE', isMenu: true }))).toBe(true)
  })

  it('normales PRODUCT ist kein Bundle', () => {
    expect(flow.isBundleProduct(product({ productType: 'PRODUCT' }))).toBe(false)
  })
})

describe('BundleFlow.findOptionGroupByTopic', () => {
  // Die Aufloesung Zeile→Produkt haengt seit #230 an `externalId`: `lineItem._id` ist
  // die Zeilen-Identitaet (uuidv7) und findet im Katalog nichts mehr. Der `_id`-Zweig
  // bleibt fuer BESTANDS-Zeilen, die noch die Produkt-ID tragen.
  const burger = product({
    _id: 'prod-burger',
    externalId: 'ext-burger',
    optionGroups: [{ id: 'g1', name: 'Dips', pricingMode: 'HIGHEST', freeQuantity: 1 }],
  })
  const pommes = product({
    _id: 'prod-pommes',
    externalId: 'ext-pommes',
    optionGroups: [{ id: 'g2', name: 'Dips', pricingMode: 'SUM', freeQuantity: 0 }],
  })

  it('loest ueber externalId auf, wenn `_id` eine Zeilen-uuid ist', () => {
    const flow = new BundleFlow(catalog([burger, pommes]))
    const zeile = lineItem({ _id: '019853a0-0000-7000-8000-000000000001', externalId: 'ext-burger', modifiers: [] })

    expect(flow.findOptionGroupByTopic(zeile, 'Dips')).toMatchObject({ pricingMode: 'HIGHEST', freeQuantity: 1 })
  })

  it('faellt auf `_id` zurueck, wenn die Zeile keine externalId traegt (Bestand)', () => {
    const flow = new BundleFlow(catalog([burger, pommes]))
    const bestandszeile = lineItem({ _id: 'prod-pommes', externalId: '', modifiers: [] })

    expect(flow.findOptionGroupByTopic(bestandszeile, 'Dips')).toMatchObject({ pricingMode: 'SUM' })
  })

  it('externalId gewinnt, wenn `_id` auf ein ANDERES Produkt zeigt', () => {
    // Der Fall, den die Reihenfolge entscheidet: Eine Zeilen-uuid kann theoretisch die
    // `_id` eines fremden Produkts treffen. Massgeblich ist die Produkt-Identitaet
    // der Zeile, nicht ein Zufallstreffer.
    const flow = new BundleFlow(catalog([burger, pommes]))
    const zeile = lineItem({ _id: 'prod-pommes', externalId: 'ext-burger', modifiers: [] })

    expect(flow.findOptionGroupByTopic(zeile, 'Dips')).toMatchObject({ pricingMode: 'HIGHEST' })
  })

  it('liefert undefined, wenn weder externalId noch `_id` ein Produkt treffen', () => {
    const flow = new BundleFlow(catalog([burger]))
    const zeile = lineItem({ _id: 'unbekannt', externalId: 'auch-unbekannt', modifiers: [] })

    expect(flow.findOptionGroupByTopic(zeile, 'Dips')).toBeUndefined()
  })
})

describe('BundleFlow.getNextMandatoryGroup / pendingGroups / reset', () => {
  const bundle = product({
    productType: 'BUNDLE',
    optionGroups: [
      { id: 'optional-1', name: 'Dips', minSelections: 0 },
      { id: 'pflicht-1', name: 'Beilage', minSelections: 1 },
      { id: 'pflicht-2', name: 'Getränk', minSelections: 1 },
    ],
  })

  it('fragt die Gruppen in der Reihenfolge des Produkts ab, optionale an ihrer Stelle (core#1572)', () => {
    const flow = new BundleFlow(catalog())
    expect(flow.getNextMandatoryGroup(bundle)?.id).toBe('optional-1')
    flow.markCompleted('optional-1')
    expect(flow.getNextMandatoryGroup(bundle)?.id).toBe('pflicht-1')
    flow.markCompleted('pflicht-1')
    expect(flow.getNextMandatoryGroup(bundle)?.id).toBe('pflicht-2')
    flow.markCompleted('pflicht-2')
    expect(flow.getNextMandatoryGroup(bundle)).toBeNull()
  })

  it('eine optionale Gruppe zwischen Pflichtgruppen wird dort abgefragt, nicht am Ende', () => {
    const flow = new BundleFlow(catalog())
    const menu = product({
      optionGroups: [
        { id: 'beilage', name: 'Beilage', minSelections: 1 },
        { id: 'beilage-2', name: 'Beilage 2', minSelections: 0 },
        { id: 'getraenk', name: 'Getränk', minSelections: 1 },
      ],
    })
    flow.markCompleted('beilage')
    expect(flow.getNextMandatoryGroup(menu)?.id).toBe('beilage-2')
    flow.markCompleted('beilage-2')
    expect(flow.getNextMandatoryGroup(menu)?.id).toBe('getraenk')
  })

  it('reset() vergisst abgeschlossene Gruppen (neuer Bundle-Durchlauf)', () => {
    const flow = new BundleFlow(catalog())
    flow.markCompleted('optional-1')
    flow.reset()
    expect(flow.getNextMandatoryGroup(bundle)?.id).toBe('optional-1')
  })

  it('pendingGroups filtert abgeschlossene Gruppen', () => {
    const flow = new BundleFlow(catalog())
    flow.markCompleted('optional-1')
    expect(flow.pendingGroups(bundle).map(g => g.id)).toEqual(['pflicht-1', 'pflicht-2'])
  })

  it('Produkt ohne OptionGroups liefert null bzw. leere Liste', () => {
    const flow = new BundleFlow(catalog())
    expect(flow.getNextMandatoryGroup(product({}))).toBeNull()
    expect(flow.pendingGroups(product({}))).toEqual([])
  })
})

describe('BundleFlow.applyHighestPricingToGroup', () => {
  const mods = () => [
    { _id: 'a', topic: 'Soßen', price: 2 },
    { _id: 'b', topic: 'Soßen', price: 3 },
    { _id: 'x', topic: 'Extras', price: 9 },
  ]
  const soßen = [product({ _id: 'a', price: 2 }), product({ _id: 'b', price: 3 }), product({ _id: 'c', price: 5 })]

  it('nur der höchste Katalog-Aufpreis der Gruppe bleibt wirksam, andere Topics unberührt', () => {
    const flow = new BundleFlow(catalog(soßen))
    const li = lineItem({ modifiers: mods() })
    flow.applyHighestPricingToGroup(li, 'Soßen', 0)
    expect(li.modifiers.map(m => m.price)).toEqual([0, 3, 9])
  })

  it('freeQuantity nullt die ersten N in Auswahl-Reihenfolge', () => {
    const flow = new BundleFlow(catalog(soßen))
    const li = lineItem({ modifiers: mods() })
    flow.applyHighestPricingToGroup(li, 'Soßen', 1)
    // a ist Freimenge → 0; b ist einziger kostenpflichtiger → behält 3
    expect(li.modifiers.map(m => m.price)).toEqual([0, 3, 9])
    flow.applyHighestPricingToGroup(li, 'Soßen', 2)
    expect(li.modifiers.map(m => m.price)).toEqual([0, 0, 9])
  })

  it('bepreist ein zuvor genulltes Item wieder, wenn sich der Sieger verschiebt (Katalog-Quelle)', () => {
    const flow = new BundleFlow(catalog(soßen))
    const li = lineItem({ modifiers: mods() })
    flow.applyHighestPricingToGroup(li, 'Soßen', 0) // a → 0, b → 3
    li.modifiers.push({ _id: 'c', topic: 'Soßen', price: 5 } as OrderLineItem['modifiers'][number])
    flow.applyHighestPricingToGroup(li, 'Soßen', 0)
    expect(li.modifiers.map(m => m.price)).toEqual([0, 0, 9, 5])
    li.modifiers.splice(3, 1) // c entfernt → b muss seinen Katalogpreis zurückbekommen
    flow.applyHighestPricingToGroup(li, 'Soßen', 0)
    expect(li.modifiers.map(m => m.price)).toEqual([0, 3, 9])
  })

  it('fällt auf den Item-Preis zurück, wenn der Katalog-Lookup fehlt', () => {
    const flow = new BundleFlow(catalog([]))
    const li = lineItem({
      modifiers: [
        { _id: 'a', topic: 'Soßen', price: 2 },
        { _id: 'b', topic: 'Soßen', price: 3 },
      ],
    })
    flow.applyHighestPricingToGroup(li, 'Soßen', 0)
    expect(li.modifiers.map(m => m.price)).toEqual([0, 3])
  })
})

describe('BundleFlow.roleFromGroupName', () => {
  const flow = new BundleFlow(catalog())

  it('mappt Gruppennamen auf Bon-Rollen', () => {
    expect(flow.roleFromGroupName('Beilagen')).toBe('side')
    expect(flow.roleFromGroupName('Side Dishes')).toBe('side')
    expect(flow.roleFromGroupName('Getränke')).toBe('drink')
    expect(flow.roleFromGroupName('Getraenke')).toBe('drink')
    expect(flow.roleFromGroupName('Soßen')).toBe('sauce')
    expect(flow.roleFromGroupName('Dips')).toBe('sauce')
    expect(flow.roleFromGroupName('Extras')).toBe('extra')
    expect(flow.roleFromGroupName('')).toBe('extra')
  })
})

describe('BundleFlow.roleOfGroup (core#1572)', () => {
  const flow = new BundleFlow(catalog())

  it('die gesetzte Art gewinnt gegen den Namen', () => {
    expect(flow.roleOfGroup({ name: 'Salat', kind: 'side' })).toBe('side')
    expect(flow.roleOfGroup({ name: 'Beilage', kind: 'extra' })).toBe('extra')
    expect(flow.roleOfGroup({ name: 'Soße', kind: 'drink' })).toBe('drink')
  })

  it('ohne Art (Bestand) gilt der Name wie vorher: Soße bleibt sauce, Getraenke bleibt drink', () => {
    expect(flow.roleOfGroup({ name: 'Soße' })).toBe('sauce')
    expect(flow.roleOfGroup({ name: 'Getraenke' })).toBe('drink')
    expect(flow.roleOfGroup({ name: 'Salat', kind: null })).toBe('extra')
  })

  it('ein unbekannter Wert in kind zählt als nicht gesetzt', () => {
    expect(flow.roleOfGroup({ name: 'Beilage', kind: 'futuristisch' })).toBe('side')
  })
})

describe('BundleFlow.toGenericLineItem / toComponent', () => {
  const flow = new BundleFlow(catalog())

  it('setzt Defaults (amount 1, Steuern 19/7) und topic aus dem Katalog', () => {
    const item = flow.toGenericLineItem(product({ _id: 'p1', name: 'Pommes', price: 3.5 }))
    expect(item).toMatchObject({ _id: 'p1', amount: 1, price: 3.5, taxInside: 19, taxOutside: 7, topic: 'Testgruppe' })
  })

  it('toComponent führt den vollen Normalpreis und die Gruppen-Rolle', () => {
    const component = flow.toComponent(product({ _id: 'p1', name: 'Cola', price: 2.5 }), {
      id: 'g-drinks',
      name: 'Getränke',
    })
    expect(component).toMatchObject({ price: 2.5, optionGroupId: 'g-drinks', role: 'drink' })
  })

  it('toComponent hält den Gruppennamen als Snapshot fest (core#1572)', () => {
    const component = flow.toComponent(product({ _id: 'p1', name: 'Krautsalat' }), { id: 'g2', name: 'Beilage 2' })
    expect(component.optionGroupName).toBe('Beilage 2')
  })

  it('toComponent kürzt einen überlangen Gruppennamen auf die Schemagrenze', () => {
    const component = flow.toComponent(product({ _id: 'p1' }), { id: 'g', name: 'x'.repeat(200) })
    expect(component.optionGroupName).toHaveLength(120)
  })

  it('toComponent liest die Rolle aus der Art, nicht allein aus dem Namen', () => {
    const component = flow.toComponent(product({ _id: 'p1' }), { id: 'g', name: 'Salat', kind: 'side' })
    expect(component.role).toBe('side')
  })
})

describe('BundleFlow.finalizeFixedBundle', () => {
  const flow = new BundleFlow(catalog())

  it('lässt Nicht-FIXED_PROPORTIONAL-Zeilen unangetastet', () => {
    const li = lineItem({ modifiers: [] })
    flow.finalizeFixedBundle(li, product({ bundlePricingMode: 'ROLLUP', price: 10 }))
    expect(li.components).toBeUndefined()
  })

  it('ergänzt das Hauptgericht mit mainPrice-Gewicht an erster Stelle', () => {
    const li = lineItem({
      components: [{ _id: 's', name: 'Pommes', amount: 1, price: 2, role: 'side' }],
      modifiers: [],
    })
    flow.finalizeFixedBundle(li, product({ bundlePricingMode: 'FIXED_PROPORTIONAL', price: 10, mainPrice: 6 }))
    expect(li.components?.[0]).toMatchObject({ role: 'main', price: 6, topic: 'main' })
    expect(li.components).toHaveLength(2)
  })

  it('nutzt ohne mainPrice den Restbetrag (Festpreis − Σ Komponenten) und bleibt idempotent', () => {
    const li = lineItem({
      components: [
        { _id: 's', name: 'Pommes', amount: 1, price: 2, role: 'side' },
        { _id: 'd', name: 'Cola', amount: 1, price: 3, role: 'drink' },
      ],
      modifiers: [],
    })
    const bundle = product({ bundlePricingMode: 'FIXED_PROPORTIONAL', price: 10 })
    flow.finalizeFixedBundle(li, bundle)
    expect(li.components?.[0]).toMatchObject({ role: 'main', price: 5 })
    flow.finalizeFixedBundle(li, bundle)
    expect(li.components?.filter(c => c.role === 'main')).toHaveLength(1)
  })
})

describe('BundleFlow.recordSlotComponent (core#1450)', () => {
  const flow = new BundleFlow(catalog())
  const cola = product({ _id: 'p-cola', name: 'Cola', price: 3, taxInside: 19, taxOutside: 19 })
  const wasser = product({ _id: 'p-wasser', name: 'Wasser', price: 2, taxInside: 19, taxOutside: 7 })
  const drinks = { id: 'g-drinks', name: 'Getränke' }
  const sides = { id: 'g-sides', name: 'Beilagen' }

  it('legt die Komponente mit Rolle, eigenen Steuersätzen und Normalpreis an', () => {
    const li = lineItem({ modifiers: [] })
    flow.recordSlotComponent(li, cola, drinks)
    expect(li.components).toHaveLength(1)
    expect(li.components?.[0]).toMatchObject({
      _id: 'p-cola',
      price: 3,
      taxInside: 19,
      taxOutside: 19,
      optionGroupId: 'g-drinks',
      role: 'drink',
    })
  })

  it('ersetzt bei einer neuen Wahl den Eintrag derselben Gruppe statt einen zweiten anzuhängen', () => {
    const li = lineItem({ modifiers: [] })
    flow.recordSlotComponent(li, cola, drinks)
    flow.recordSlotComponent(li, wasser, drinks)
    expect(li.components).toHaveLength(1)
    expect(li.components?.[0]).toMatchObject({ _id: 'p-wasser', taxOutside: 7 })
  })

  it('lässt die Komponente einer anderen Gruppe stehen', () => {
    const li = lineItem({ modifiers: [] })
    flow.recordSlotComponent(li, product({ _id: 'p-pommes', price: 2, taxInside: 7, taxOutside: 7 }), sides)
    flow.recordSlotComponent(li, cola, drinks)
    flow.recordSlotComponent(li, wasser, drinks)
    expect(li.components?.map(c => c._id)).toEqual(['p-pommes', 'p-wasser'])
  })
})

describe('BundleFlow.surchargeOfChoice / recordSlotComponent mit Aufschlag (core#1454)', () => {
  // Kötters Fritte: Getränke Cola 2,30 / Weizenbier 2,90, Beilagen Pommes 0,00 / Kroketten 0,90.
  const cola = product({ _id: 'p-cola', name: 'Cola', price: 2.3, taxInside: 19, taxOutside: 19 })
  const bier = product({ _id: 'p-bier', name: 'Weizenbier', price: 2.9, taxInside: 19, taxOutside: 19 })
  const pommes = product({ _id: 'p-pommes', name: 'Pommes', price: 0, taxInside: 7, taxOutside: 7 })
  const kroketten = product({ _id: 'p-kroketten', name: 'Kroketten', price: 0.9, taxInside: 7, taxOutside: 7 })
  const drinks = {
    id: 'g-drinks',
    name: 'Getränke',
    minSelections: 1,
    options: [{ productId: 'p-cola' }, { productId: 'p-bier' }],
  }
  const sides = {
    id: 'g-sides',
    name: 'Beilagen',
    minSelections: 1,
    options: [{ productId: 'p-pommes' }, { productId: 'p-kroketten' }],
  }
  const flow = () => new BundleFlow(catalog([cola, bier, pommes, kroketten]))

  it('Pflichtgruppe: günstigste Option 0, teurere die Differenz in Euro', () => {
    const f = flow()
    expect(f.surchargeOfChoice(cola, drinks)).toBe(0)
    expect(f.surchargeOfChoice(bier, drinks)).toBe(0.6)
    expect(f.surchargeOfChoice(pommes, sides)).toBe(0)
    expect(f.surchargeOfChoice(kroketten, sides)).toBe(0.9)
  })

  it('freiwillige Gruppe: der volle Preis der Wahl', () => {
    const f = flow()
    const optional = { ...drinks, minSelections: 0 }
    expect(f.surchargeOfChoice(cola, optional)).toBe(2.3)
    expect(f.surchargeOfChoice(bier, optional)).toBe(2.9)
  })

  it('eine nicht auflösbare Option zählt nicht als Messlatte', () => {
    const f = flow()
    const mitLuecke = {
      ...drinks,
      options: [{ productId: 'p-fehlt' }, { productId: 'p-cola' }, { productId: 'p-bier' }],
    }
    expect(f.surchargeOfChoice(bier, mitLuecke)).toBe(0.6)
  })

  it('recordSlotComponent stempelt den Aufschlag an die Komponente, ohne Aufschlag bleibt das Feld weg', () => {
    const f = flow()
    const li = lineItem({ modifiers: [] })
    f.recordSlotComponent(li, bier, drinks, 0.6)
    f.recordSlotComponent(li, pommes, sides)
    expect(li.components?.find(c => c.optionGroupId === 'g-drinks')?.surcharge).toBe(0.6)
    expect(li.components?.find(c => c.optionGroupId === 'g-sides')).not.toHaveProperty('surcharge')
  })

  it('eine neue Wahl ersetzt den Aufschlag der früheren, er bleibt nicht stehen', () => {
    const f = flow()
    const li = lineItem({ modifiers: [] })
    f.recordSlotComponent(li, bier, drinks, 0.6)
    f.recordSlotComponent(li, cola, drinks, 0)
    expect(li.components).toHaveLength(1)
    expect(li.components?.[0]).not.toHaveProperty('surcharge')
  })
})

describe('BundleFlow.recordSlotChoice: mehrere Gruppen einer Art (core#1572)', () => {
  const flow = new BundleFlow(catalog())
  const prod = (id: string, ext: string, name: string) =>
    product({ _id: id, externalId: ext, name, price: 2, taxInside: 7, taxOutside: 7 })
  const pommes = prod('p-pommes', 'ext-pommes', 'Pommes')
  const salat = prod('p-salat', 'ext-salat', 'Krautsalat')
  const cola = prod('p-cola', 'ext-cola', 'Cola')
  const beilage = { id: 'g-beilage', name: 'Beilage' }
  const beilage2 = { id: 'g-beilage-2', name: 'Beilage 2' }
  const getraenk = { id: 'g-getraenk', name: 'Getränk' }
  const mod = (ext: string, name: string) => ({
    _id: `m-${name}`,
    externalId: `m-${name}`,
    name,
    componentExternalId: ext,
  })
  const choose = (li: OrderLineItem, kind: 'side' | 'drink', p: ProductSchema, group: { id: string; name: string }) =>
    flow.recordSlotChoice(li, kind, p, flow.toGenericLineItem(p), group)

  it('zwei Beilagen-Gruppen und ein Getränk ergeben drei Komponenten; der Slot trägt die erste Beilage', () => {
    const li = lineItem({ modifiers: [] })
    choose(li, 'side', pommes, beilage)
    choose(li, 'side', salat, beilage2)
    choose(li, 'drink', cola, getraenk)

    expect(li.components?.map(c => [c.role, c.name, c.optionGroupName])).toEqual([
      ['side', 'Pommes', 'Beilage'],
      ['side', 'Krautsalat', 'Beilage 2'],
      ['drink', 'Cola', 'Getränk'],
    ])
    expect(li.menuSideDish?.name).toBe('Pommes')
    expect(li.menuDrink?.name).toBe('Cola')
  })

  it('die zweite Beilage löscht die Extras der ersten nicht', () => {
    const li = lineItem({ modifiers: [] })
    choose(li, 'side', pommes, beilage)
    li.modifiers.push(mod('ext-pommes', 'Mayo') as never)
    choose(li, 'side', salat, beilage2)

    expect(li.modifiers.map(m => m.name)).toEqual(['Mayo'])
  })

  it('wurde die erste optionale Gruppe übersprungen, trägt die zweite den Slot', () => {
    const li = lineItem({ modifiers: [] })
    choose(li, 'side', salat, beilage2)
    expect(li.menuSideDish?.name).toBe('Krautsalat')
  })

  it('eine Neuwahl derselben Gruppe ersetzt Slot und Komponente und verwirft nur deren Extras', () => {
    const li = lineItem({ modifiers: [] })
    choose(li, 'side', pommes, beilage)
    choose(li, 'side', salat, beilage2)
    li.modifiers.push(mod('ext-pommes', 'Mayo') as never, mod('ext-salat', 'Essig') as never)

    choose(li, 'side', prod('p-kroketten', 'ext-kroketten', 'Kroketten'), beilage)

    expect(li.menuSideDish?.name).toBe('Kroketten')
    expect(li.components?.map(c => c.name)).toEqual(['Kroketten', 'Krautsalat'])
    expect(li.modifiers.map(m => m.name)).toEqual(['Essig'])
  })

  it('dasselbe Produkt in zwei Beilagen-Gruppen: der Tausch in einer Gruppe verwirft die Extras nicht', () => {
    const li = lineItem({ modifiers: [] })
    choose(li, 'side', pommes, beilage)
    choose(li, 'side', pommes, beilage2)
    li.modifiers.push(mod('ext-pommes', 'Mayo') as never)

    choose(li, 'side', salat, beilage2)

    expect(li.modifiers.map(m => m.name)).toEqual(['Mayo'])
  })

  it('dasselbe Produkt in zwei Gruppen: die Neuwahl der zweiten Gruppe lässt den Slot der ersten Wahl stehen', () => {
    const li = lineItem({ modifiers: [] })
    choose(li, 'side', pommes, beilage)
    choose(li, 'side', pommes, beilage2)

    choose(li, 'side', salat, beilage2)

    expect(li.menuSideDish?.name).toBe('Pommes')
    expect(li.components?.map(c => c.name)).toEqual(['Pommes', 'Krautsalat'])
  })

  it('ein Tausch gegen dasselbe Produkt behält die Extras', () => {
    const li = lineItem({ modifiers: [] })
    choose(li, 'side', pommes, beilage)
    li.modifiers.push(mod('ext-pommes', 'Mayo') as never)
    choose(li, 'side', pommes, beilage)
    expect(li.modifiers.map(m => m.name)).toEqual(['Mayo'])
  })

  it('Bestandszeile nur mit Slot: eine Neuwahl ersetzt den Slot wie vorher', () => {
    const li = lineItem({ modifiers: [], menuSideDish: flow.toGenericLineItem(pommes) })
    li.modifiers.push(mod('ext-pommes', 'Mayo') as never)
    choose(li, 'side', salat, beilage)
    expect(li.menuSideDish?.name).toBe('Krautsalat')
    expect(li.modifiers).toEqual([])
  })

  it('der Getränke-Slot bleibt unabhängig vom Beilagen-Slot', () => {
    const li = lineItem({ modifiers: [] })
    choose(li, 'drink', cola, getraenk)
    choose(li, 'side', pommes, beilage)
    expect(li.menuDrink?.name).toBe('Cola')
    expect(li.menuSideDish?.name).toBe('Pommes')
  })
})
