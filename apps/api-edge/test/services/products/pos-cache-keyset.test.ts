// Vertrag mit dem Offline-Cache der Kasse (panary/panary-core#1721): Um verpasste Löschungen nachzuziehen, liest
// `PosCacheSyncService` Produkte, Produktgruppen und Rabatte seitenweise über `_id > letzte`. Lehnt der
// Query-Validator das ab, bliebe das Nachziehen still aus — die Kasse liefe weiter, nur mit gelöschten Artikeln.
import assert from 'assert'
import { uuidv7 } from 'uuidv7'
import { describe, it, onTestFinished } from 'vitest'
import { app } from '../../../src/app'

interface Page {
  total: number
  data: { _id: string }[]
}

const find = (path: string, tenantId: string, locationId: string, query: Record<string, unknown>) =>
  (app.service(path as 'products') as unknown as { find: (params: unknown) => Promise<Page> }).find({
    provider: 'socketio',
    authenticated: true,
    user: { _id: uuidv7(), role: 'tenant:owner', tenantId, activeLocationId: locationId },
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
    const table = () => (app.get('sqliteClient') as any)('product-groups')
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
})
