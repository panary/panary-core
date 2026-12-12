import { beforeEach, describe, expect, it, vi } from 'vitest'

import { deviceUpdateStatusReportSchema, type DeviceUpdateStatusReport } from '@panary/devices/domain'
import { logger } from '@panary/shared-backend'
import { syncHeartbeatRequestSchema } from '@panary/sync/domain'

import { getDeviceUpdateStatusStore } from '../services/device-update-status/device-update-status.store'
import {
  collectDeviceUpdateStatusForHeartbeat,
  DEVICE_UPDATE_STATUS_MAX_AGE_MS,
} from './heartbeat-device-update-status'

vi.mock('@panary/shared-backend', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

const NOW = Date.parse('2026-12-12T12:00:00.000Z')

const report = (over: Partial<DeviceUpdateStatusReport> = {}): DeviceUpdateStatusReport => ({
  installedVersion: '26.12.5',
  lastCheckAt: '2026-12-12T11:30:00.000Z',
  result: 'up-to-date',
  ...over,
})

type DeviceRow = { deviceId: string; name: string }

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Test-Mock der Feathers-App.
const makeApp = (rows: DeviceRow[] | (() => never) = []): any => {
  const find = vi.fn(async (..._args: unknown[]) => {
    if (typeof rows === 'function') return rows()
    return rows
  })
  return { find, service: (path: string) => (path === 'devices' ? { find } : undefined) }
}

describe('collectDeviceUpdateStatusForHeartbeat', () => {
  beforeEach(() => vi.clearAllMocks())

  it('lässt das Feld weg, wenn keine Kasse gemeldet hat (nach einem Neustart sonst: „keine Kasse meldet")', async () => {
    const app = makeApp()
    expect(await collectDeviceUpdateStatusForHeartbeat(app, 't1', NOW)).toBeUndefined()
    // Ohne Meldung gibt es nichts nachzuschlagen.
    expect(app.find).not.toHaveBeenCalled()
  })

  it('liefert undefined ohne tenantId, ohne etwas anzufassen', async () => {
    const app = makeApp()
    expect(await collectDeviceUpdateStatusForHeartbeat(app, undefined, NOW)).toBeUndefined()
    expect(app.find).not.toHaveBeenCalled()
  })

  it('hängt den Gerätenamen aus der Edge-Tabelle an, gesucht über das Feld deviceId', async () => {
    const app = makeApp([{ deviceId: 'pos-1', name: 'Kasse Theke' }])
    getDeviceUpdateStatusStore(app).record(
      't1',
      'pos-1',
      report({ result: 'update-available', availableVersion: '26.12.6' }),
      NOW,
    )

    const entries = await collectDeviceUpdateStatusForHeartbeat(app, 't1', NOW)

    expect(entries).toEqual([
      {
        deviceId: 'pos-1',
        deviceName: 'Kasse Theke',
        installedVersion: '26.12.5',
        lastCheckAt: '2026-12-12T11:30:00.000Z',
        result: 'update-available',
        availableVersion: '26.12.6',
      },
    ])
    // Intern (`provider: undefined`), ein Aufruf für alle Kassen, Tenant explizit.
    expect(app.find).toHaveBeenCalledTimes(1)
    expect(app.find).toHaveBeenCalledWith({
      query: { tenantId: 't1', deviceId: { $in: ['pos-1'] } },
      paginate: false,
      provider: undefined,
    })
  })

  it('kennt der Edge das Gerät nicht, steht der Name leer da und die Meldung bleibt', async () => {
    const app = makeApp([])
    getDeviceUpdateStatusStore(app).record('t1', 'pos-weg', report(), NOW)

    const entries = await collectDeviceUpdateStatusForHeartbeat(app, 't1', NOW)

    expect(entries?.map(e => [e.deviceId, e.deviceName])).toEqual([['pos-weg', '']])
  })

  it('nur Kassen des angefragten Tenants', async () => {
    const app = makeApp([{ deviceId: 'pos-1', name: 'A' }])
    const store = getDeviceUpdateStatusStore(app)
    store.record('t1', 'pos-1', report(), NOW)
    store.record('t2', 'pos-2', report(), NOW)

    const entries = await collectDeviceUpdateStatusForHeartbeat(app, 't1', NOW)

    expect(entries?.map(e => e.deviceId)).toEqual(['pos-1'])
  })

  it('lässt Meldungen weg, die älter als 24 Stunden sind (Altersgrenze nach Eingang am Edge, nicht nach lastCheckAt)', async () => {
    const app = makeApp([
      { deviceId: 'alt', name: 'Alt' },
      { deviceId: 'frisch', name: 'Frisch' },
    ])
    const store = getDeviceUpdateStatusStore(app)
    store.record('t1', 'alt', report(), NOW - DEVICE_UPDATE_STATUS_MAX_AGE_MS - 1)
    store.record('t1', 'frisch', report(), NOW - DEVICE_UPDATE_STATUS_MAX_AGE_MS)

    const entries = await collectDeviceUpdateStatusForHeartbeat(app, 't1', NOW)

    expect(entries?.map(e => e.deviceId)).toEqual(['frisch'])
  })

  it('kürzt nur errorMessage (300) und deviceName (100), alles andere verletzt die Grenze und fällt weg', async () => {
    const app = makeApp([{ deviceId: 'pos-1', name: 'N'.repeat(150) }])
    const store = getDeviceUpdateStatusStore(app)
    store.record(
      't1',
      'pos-1',
      report({ result: 'error', errorKind: 'network', errorPhase: 'check', errorMessage: 'e'.repeat(400) }),
      NOW,
    )

    const entries = await collectDeviceUpdateStatusForHeartbeat(app, 't1', NOW)

    expect(entries).toHaveLength(1)
    expect(entries?.[0].deviceName).toHaveLength(100)
    expect(entries?.[0].errorMessage).toHaveLength(300)
    expect(entries?.[0]).toMatchObject({ errorKind: 'network', errorPhase: 'check' })
  })

  it.each([
    ['leere Version', { installedVersion: '' }],
    ['zu lange Version', { installedVersion: 'v'.repeat(33) }],
    ['unbekanntes Ergebnis', { result: 'kaputt' }],
    ['unbekannte Fehlerart', { errorKind: 'unbekannt-x' }],
    ['unbekannte Phase', { errorPhase: 'download' }],
    ['kein ISO-Zeitpunkt', { lastCheckAt: '2026-12-12 11:30:00' }],
    ['zu lange verfügbare Version', { availableVersion: 'v'.repeat(33) }],
  ])('lässt einen Eintrag mit %s einzeln weg, die übrigen bleiben', async (_name, bad) => {
    const app = makeApp([
      { deviceId: 'gut', name: 'Gut' },
      { deviceId: 'schlecht', name: 'Schlecht' },
    ])
    const store = getDeviceUpdateStatusStore(app)
    store.record('t1', 'gut', report(), NOW)
    store.record('t1', 'schlecht', report(bad as Partial<DeviceUpdateStatusReport>), NOW)

    const entries = await collectDeviceUpdateStatusForHeartbeat(app, 't1', NOW)

    expect(entries?.map(e => e.deviceId)).toEqual(['gut'])
  })

  it('lässt leere optionale Texte weg, statt dem Eintrag die Gültigkeit zu nehmen', async () => {
    const app = makeApp([{ deviceId: 'pos-1', name: 'A' }])
    getDeviceUpdateStatusStore(app).record('t1', 'pos-1', report({ availableVersion: '', errorMessage: '' }), NOW)

    const entries = await collectDeviceUpdateStatusForHeartbeat(app, 't1', NOW)

    expect(entries).toHaveLength(1)
    expect(entries?.[0]).not.toHaveProperty('availableVersion')
    expect(entries?.[0]).not.toHaveProperty('errorMessage')
  })

  it('der Speicher bleibt nach dem Senden stehen: Der nächste Heartbeat meldet denselben Stand erneut', async () => {
    const app = makeApp([{ deviceId: 'pos-1', name: 'A' }])
    getDeviceUpdateStatusStore(app).record('t1', 'pos-1', report(), NOW)

    const first = await collectDeviceUpdateStatusForHeartbeat(app, 't1', NOW)
    const second = await collectDeviceUpdateStatusForHeartbeat(app, 't1', NOW + 1000)

    expect(second).toEqual(first)
    expect(second).toHaveLength(1)
  })

  it('FAILURE-ISOLATION: wirft nie, sondern liefert undefined (Feld fehlt) und loggt', async () => {
    // Der wichtigste Test dieser Datei: `runHeartbeat` trägt die Token-Rotation, drei Fehlschläge in Folge
    // aktivieren den Notfall-Modus der Edge. Eine Anzeige-Nebensache darf das nie auslösen.
    const app = makeApp(() => {
      throw new Error('SQLITE_BUSY')
    })
    getDeviceUpdateStatusStore(app).record('t1', 'pos-1', report(), NOW)

    await expect(collectDeviceUpdateStatusForHeartbeat(app, 't1', NOW)).resolves.toBeUndefined()
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'sync.heartbeat.device_update_status_failed' }),
    )
  })
})

describe('Vertrag: Heartbeat-Eintrag und Report-Schema bleiben gleich', () => {
  // Die sync-Domain führt die Grenzen als Zahlen, die devices-Domain als Konstanten (zwei Libs, kein Import
  // dazwischen). Läuft eine Seite auseinander, verwirft die Cloud Einträge einzeln und still.
  const entrySchema = (
    syncHeartbeatRequestSchema.properties.deviceUpdateStatus as unknown as {
      items: { properties: Record<string, unknown>; required?: string[] }
    }
  ).items

  it('jedes Feld der Meldung steht im Heartbeat-Eintrag mit denselben Grenzen', () => {
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value))
    for (const [name, schema] of Object.entries(deviceUpdateStatusReportSchema.properties)) {
      expect(plain(entrySchema.properties[name]), name).toEqual(plain(schema))
    }
  })

  it('der Heartbeat-Eintrag fügt genau deviceId und deviceName hinzu', () => {
    const extra = Object.keys(entrySchema.properties).filter(k => !(k in deviceUpdateStatusReportSchema.properties))
    expect(extra.sort()).toEqual(['deviceId', 'deviceName'])
  })
})
