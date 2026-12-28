// Der Sync-Lauf eines Pulls muss jede Ablehnung zählen, auch hinter der Kappung der Detail-Liste (#1719). Aus den
// Details gezählt, stand eine gescheiterte Löschung nach dem 500. Datensatz als voller Erfolg in der Historie.
//
// Kein App-Boot: gemockt werden die berührten Services und `globalThis.fetch`.
import assert from 'assert'
import { NotFound } from '@feathersjs/errors'
import { SyncRunOutcome } from '@panary/sync/domain'
import { afterEach, describe, it } from 'vitest'

import type { Application } from '../../src/declarations'
import { pullMasterDataServiceOnce } from '../../src/workers/cloud-sync-scheduler.worker'

const connection = { _id: 'conn-1', cloudUrl: 'https://cloud.test', cloudToken: 'test-token', tenantId: 'tenant-1' }
const originalFetch = globalThis.fetch
/** Kappung der Detail-Liste im Scheduler (`MAX_SYNC_RUN_DETAILS`). */
const DETAIL_CAP = 500

/** Eigene App je Test: Ein Datensatz lässt sich nicht löschen, alle anderen fehlen schon. */
const createApp = (stuckId: string, runs: Array<Record<string, unknown>>): Application => {
  const settings = new Map<string, unknown>()
  const services: Record<string, unknown> = {
    'cloud-connection': { find: async () => [connection], _patch: async () => connection },
    'sync-cursor': {
      get: async () => {
        throw new NotFound('kein Cursor')
      },
      create: async (data: unknown) => data,
    },
    'sync-runs': {
      create: async (data: Record<string, unknown>) => {
        runs.push(data)
        return data
      },
    },
    products: {
      remove: async (id: string) => {
        throw id === stuckId ? new Error('SQLITE_BUSY') : new NotFound(id)
      },
    },
  }
  return {
    get: (key: string) => settings.get(key),
    set: (key: string, value: unknown) => settings.set(key, value),
    service: (path: string) => {
      const service = services[path]
      if (!service) throw new Error(`Unerwarteter Service-Zugriff im Test: ${path}`)
      return service
    },
  } as unknown as Application
}

describe('cloud-sync-scheduler worker: Ablehnungen im Sync-Lauf des Pulls (#1719)', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('zählt eine gescheiterte Löschung hinter der Detail-Kappung', async () => {
    const deletedAt = '2026-12-29T08:00:00.000Z'
    const records = Array.from({ length: DETAIL_CAP + 1 }, (_, i) => ({
      _id: `p-${i}`,
      updatedAt: deletedAt,
      deletedAt,
    }))
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ records, hasMore: false, serverTimestamp: deletedAt }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch
    const runs: Array<Record<string, unknown>> = []
    const app = createApp(`p-${DETAIL_CAP}`, runs)

    await pullMasterDataServiceOnce(app, 'products')

    assert.deepStrictEqual(
      runs.map(run => [run['rejected'], run['outcome']]),
      [[1, SyncRunOutcome.PARTIAL]],
    )
  })
})
