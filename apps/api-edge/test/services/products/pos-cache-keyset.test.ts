// Vertrag mit dem Offline-Cache der Kasse (panary/panary-core#1721): Um verpasste Löschungen nachzuziehen, liest
// `PosCacheSyncService` Produkte, Produktgruppen und Rabatte seitenweise über `_id > letzte`. Lehnt der
// Query-Validator das ab, bliebe das Nachziehen still aus — die Kasse liefe weiter, nur mit gelöschten Artikeln.
import assert from 'assert'
import type { Knex } from 'knex'
import { uuidv7 } from 'uuidv7'
import { describe, it, onTestFinished } from 'vitest'
import { app } from '../../../src/app'

interface Page {
  total: number
  data: { _id: string }[]
}

const find = (
  path: string,
  tenantId: string,
  locationId: string,
  query: Record<string, unknown>,
  role = 'tenant:owner',
) =>
  (app.service(path as 'products') as unknown as { find: (params: unknown) => Promise<Page> }).find({
    provider: 'socketio',
    authenticated: true,
    user: { _id: uuidv7(), role, tenantId, locationId, activeLocationId: locationId },
    query,
  })

describe('Keyset-Abfrage des Kassen-Abgleichs (#1721)', () => {
  it.each(['products', 'product-groups', 'discounts'])('%s nimmt $sort, $limit und _id > letzte an', async path => {
    const page = await find(path, uuidv7(), uuidv7(), { $sort: { _id: 1 }, $limit: 200, _id: { $gt: uuidv7() } })

    assert.strictEqual(typeof page.total, 'number')
    assert.ok(Array.isArray(page.data))
  })

  it('total zählt ab der letzten gelesenen ID, nicht den ganzen Bestand', async () => {
    const tenantId = uuidv7()
    const locationId = uuidv7()
    const ids = [uuidv7(), uuidv7(), uuidv7()].sort()
    const table = () => (app.get('sqliteClient') as Knex)('product-groups')
    const createdAt = new Date().toISOString()
    onTestFinished(async () => {
      await table().where({ tenantId }).del()
    })
    await table().insert(
      ids.map((_id, index) => ({
        _id,
        tenantId,
        locationId,
        name: `Keyset ${index}`,
        index,
        color: '#000000',
        taxInside: 19,
        taxOutside: 7,
        status: 'ACTIVE',
        createdAt,
        updatedAt: createdAt,
      })),
    )

    const page = await find('product-groups', tenantId, locationId, {
      $sort: { _id: 1 },
      $limit: 1,
      _id: { $gt: ids[0] },
    })

    assert.strictEqual(page.total, 2)
    assert.deepStrictEqual(
      page.data.map(record => record._id),
      [ids[1]],
    )
  })

  // Die Kasse fragt als Gerät: `multiTenancy` hängt dort ein `$or` aus eigenem Standort und global an. Fielen
  // globale Datensätze mit dem Keyset heraus, entfernte die Kasse sie.
  it('liefert der Kasse über alle Seiten eigene und globale Datensätze', async () => {
    const tenantId = uuidv7()
    const locationId = uuidv7()
    const ids = [uuidv7(), uuidv7(), uuidv7()].sort()
    const table = () => (app.get('sqliteClient') as Knex)('product-groups')
    const createdAt = new Date().toISOString()
    onTestFinished(async () => {
      await table().where({ tenantId }).del()
    })
    await table().insert(
      ids.map((_id, index) => ({
        _id,
        tenantId,
        locationId: index === 1 ? null : locationId,
        name: `Keyset ${index}`,
        index,
        color: '#000000',
        taxInside: 19,
        taxOutside: 7,
        status: 'ACTIVE',
        createdAt,
        updatedAt: createdAt,
      })),
    )

    const seen: string[] = []
    let lastId: string | undefined
    for (let page = 0; page < ids.length; page++) {
      const result = await find(
        'product-groups',
        tenantId,
        locationId,
        { $sort: { _id: 1 }, $limit: 1, ...(lastId ? { _id: { $gt: lastId } } : {}) },
        'device:pos-client',
      )
      lastId = result.data[0]._id
      seen.push(lastId)
    }

    assert.deepStrictEqual(seen, ids)
  })
})
