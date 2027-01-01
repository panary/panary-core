// `/health` belegt der Kasse, dass der Stammdatenbestand vollständig ist (panary/panary-core#1721). Nur dann
// entfernt sie Gelöschtes aus ihrem Offline-Cache: Während eines Bootstraps sind die Tabellen erst teilweise
// gefüllt, nach einem Abbruch bleiben sie so.
import type { Server } from 'http'
import type { AddressInfo } from 'net'
import type { Knex } from 'knex'
import { uuidv7 } from 'uuidv7'
import { describe, expect, it, onTestFinished } from 'vitest'
import { app } from '../src/app'
import { readMasterDataState } from '../src/utils/cloud-connection-lookup'

const table = () => (app.get('sqliteClient') as Knex)('cloud-connection')

/** Genau diese Zeilen, andere Suiten räumen ihre Verbindungen selbst weg. */
async function connections(
  ...rows: { bootstrapStatus: string; pairingStatus?: string; bootstrapStartedAt?: string }[]
) {
  const createdAt = new Date().toISOString()
  await table().del()
  onTestFinished(async () => {
    await table().del()
  })
  for (const row of rows) {
    await table().insert({
      _id: uuidv7(),
      tenantId: uuidv7(),
      cloudUrl: 'https://cloud.example.test',
      pairingStatus: 'connected',
      syncEnabled: 1,
      createdAt,
      updatedAt: createdAt,
      ...row,
    })
  }
}

describe('/health — masterData (#1721)', () => {
  it('meldet eine Edge ohne Cloud-Verbindung als vollständig', async () => {
    await connections()

    expect(await readMasterDataState(app)).toEqual({ complete: true, bootstrapStartedAt: null })
  })

  it('meldet nach abgeschlossenem Bootstrap vollständig, mit dessen Startzeit', async () => {
    await connections({ bootstrapStatus: 'done', bootstrapStartedAt: '2026-01-02T03:04:05.000Z' })

    expect(await readMasterDataState(app)).toEqual({
      complete: true,
      bootstrapStartedAt: '2026-01-02T03:04:05.000Z',
    })
  })

  it.each(['in-progress', 'failed'])('meldet bei Bootstrap `%s` unvollständig', async bootstrapStatus => {
    await connections({ bootstrapStatus })

    expect((await readMasterDataState(app))?.complete).toBe(false)
  })

  it('meldet unvollständig, wenn die Cloud nach abgebrochenem Bootstrap getrennt hat', async () => {
    await connections({ bootstrapStatus: 'failed', pairingStatus: 'disconnected' })

    expect((await readMasterDataState(app))?.complete).toBe(false)
  })

  it('wertet die verbundene Zeile, nicht eine abgebrochene Altlast', async () => {
    await connections(
      { bootstrapStatus: 'failed', pairingStatus: 'disconnected' },
      { bootstrapStatus: 'done', pairingStatus: 'connected' },
    )

    expect((await readMasterDataState(app))?.complete).toBe(true)
  })

  it('liefert nichts, wenn die Verbindung nicht lesbar ist', async () => {
    const broken = {
      service: () => ({
        find: () => Promise.reject(new Error('SQLITE_BUSY')),
      }),
    }

    expect(await readMasterDataState(broken)).toBeUndefined()
  })

  it('steht in der Antwort von GET /health', async () => {
    await connections({ bootstrapStatus: 'in-progress' })
    const server: Server = await app.listen(0)
    onTestFinished(() => new Promise<void>(resolve => server.close(() => resolve())))

    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/health`)

    expect(((await response.json()) as { masterData?: unknown }).masterData).toEqual({
      complete: false,
      bootstrapStartedAt: null,
    })
  })
})
