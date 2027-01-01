// Seit core#1719 ist bei einer Löschung aus dem Pull nur `NotFound` ein Erfolg. Die Cloud schickt Löschungen auch
// für Datensätze, die der Edge nie hatte. Antwortete ein gepullter Dienst darauf mit einem anderen Fehler, stünde
// jeder solche Lauf als teilweise gescheitert da. Geprüft wird deshalb die volle App, je Dienst.
import assert from 'assert'
import { SyncableMasterDataService } from '@panary/edge-pairing/domain'
import { SyncOp, SyncRunRecordStatus } from '@panary/sync/domain'
import { uuidv7 } from 'uuidv7'
import { app } from '../../src/app'
import { applyPulledRecords } from '../../src/workers/sync-apply'

describe('Pull-Apply: Löschung eines unbekannten Datensatzes je gepulltem Dienst (#1719)', () => {
  beforeAll(async () => {
    await app.setup()
  })

  afterAll(async () => {
    await app.teardown()
  })

  it.each(Object.values(SyncableMasterDataService))('%s führt sie als angenommen', async service => {
    const _id = uuidv7()
    const deletedAt = new Date().toISOString()

    const result = await applyPulledRecords(app, service, [{ _id, updatedAt: deletedAt, deletedAt }] as never)

    assert.deepStrictEqual(
      result.details.map(d => [d.entityId, d.op, d.status, d.reason]),
      [[_id, SyncOp.REMOVE, SyncRunRecordStatus.ACCEPTED, undefined]],
    )
  })
})
