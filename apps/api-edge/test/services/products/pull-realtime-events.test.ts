// Kommt an der Kasse an, was der Cloud-Pull am Katalog ändert? (core#1717)
//
// Der Sync-Pull schreibt intern (`provider: undefined`), ohne angemeldeten Benutzer. Der Publisher leitet den
// Mandanten dann allein aus dem Datensatz ab und schweigt ohne `tenantId`. Geprüft wird die volle App: Was
// `applyPulledRecords` auslöst, muss als Ereignis an die Verbindungen des Mandanten gehen.
import assert from 'assert'
import { uuidv7 } from 'uuidv7'
import { app } from '../../../src/app'
import { applyPulledRecords } from '../../../src/workers/sync-apply'

interface Published {
  event: string
  data: { _id?: string; tenantId?: string; status?: string }
}

describe('Pull-Apply am Katalog erreicht die verbundenen Kassen (#1717)', () => {
  beforeAll(async () => {
    await app.setup()
  })

  afterAll(async () => {
    await app.teardown()
  })

  /** Kassen-Verbindung des Mandanten im Live-Channel plus Mitschnitt dessen, was an sie ginge. */
  const connectTill = (tenantId: string): Published[] => {
    const connection = { tenantId, deviceId: uuidv7() }
    const published: Published[] = []
    const record = (
      event: string,
      channel: { connections: unknown[] },
      hook: { dispatch?: unknown },
      data: unknown,
    ): void => {
      if (!channel.connections.includes(connection)) return
      published.push({ event, data: (hook.dispatch ?? data) as Published['data'] })
    }
    app.channel('authenticated').join(connection as never)
    // `publish` ist das interne Ereignis von transport-commons, an dem der Socket-Transport hängt: nicht typisiert.
    ;(app as any).on('publish', record)
    onTestFinished(() => {
      app.channel('authenticated').leave(connection as never)
      ;(app as any).removeListener('publish', record)
    })
    return published
  }

  const seedProduct = async (tenantId: string) => {
    const product = (await app.service('products').create(
      {
        name: 'Testprodukt',
        acronym: 'TEST',
        price: 3.5,
        status: 'ACTIVE',
        taxInside: 19,
        taxOutside: 7,
        tenantId,
        locationId: uuidv7(),
      } as never,
      { provider: undefined },
    )) as unknown as Record<string, unknown> & { _id: string }
    onTestFinished(async () => {
      // Der Client ist in den App-Typen kein Knex; `any` wie in den Nachbar-Suiten.
      await (app.get('sqliteClient') as any).table('products').where({ _id: product._id }).del()
    })
    return product
  }

  it('meldet eine Löschung aus dem Pull als `removed` mit dem Mandanten des Produkts', async () => {
    const tenantId = uuidv7()
    const product = await seedProduct(tenantId)
    const published = connectTill(tenantId)
    const deletedAt = new Date().toISOString()

    const result = await applyPulledRecords(app, 'products', [
      { _id: product._id, updatedAt: deletedAt, deletedAt, record: {} },
    ] as never)

    assert.strictEqual(result.rejected, 0)
    await vi.waitFor(() =>
      assert.deepStrictEqual(
        published.map(p => [p.event, p.data._id, p.data.tenantId]),
        [['removed', product._id, tenantId]],
      ),
    )
  })

  it('meldet ein Deaktivieren aus dem Pull als `patched` mit dem neuen Status', async () => {
    const tenantId = uuidv7()
    const product = await seedProduct(tenantId)
    const published = connectTill(tenantId)
    const updatedAt = new Date(Date.now() + 1000).toISOString()

    // Nur die Felder eines Cloud-Dokuments: Die SQLite-Zeile trägt `null` und 0/1, die die Validierung ablehnt.
    const { _id, tenantId: owner, locationId, externalId, name, acronym, price, taxInside, taxOutside } = product
    const record = { _id, tenantId: owner, locationId, externalId, name, acronym, price, taxInside, taxOutside }

    const result = await applyPulledRecords(app, 'products', [
      { _id: product._id, updatedAt, record: { ...record, status: 'DRAFT', updatedAt } },
    ] as never)

    assert.strictEqual(result.rejected, 0)
    await vi.waitFor(() =>
      assert.deepStrictEqual(
        published.map(p => [p.event, p.data._id, p.data.status]),
        [['patched', product._id, 'DRAFT']],
      ),
    )
  })
})
