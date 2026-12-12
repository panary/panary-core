import { feathers } from '@feathersjs/feathers'
import { channels } from '@feathersjs/transport-commons'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { allowApiKey } from '@panary/shared-backend'

import type { Application } from '../../declarations'
import { deviceUpdateStatus, deviceUpdateStatusPath } from './device-update-status'
import { getDeviceUpdateStatusStore } from './device-update-status.store'

vi.mock('@panary/shared-backend', async importOriginal => {
  const actual = await importOriginal<typeof import('@panary/shared-backend')>()
  return { ...actual, logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }
})

// Eine Funktion, kein Objekt: `multiTenancy()` stempelt `tenantId` in den Body, ein geteiltes Objekt trüge den
// Stempel in den nächsten Test.
const body = () => ({
  installedVersion: '26.12.5',
  lastCheckAt: '2026-12-12T01:00:00.000Z',
  result: 'update-available',
  availableVersion: '26.12.6',
})

/** Der Edge nach `channels.ts`: Eine API-Key-Verbindung trägt Gerät, Rolle und Tenant. */
const deviceConnection = (over: Record<string, unknown> = {}) => ({
  apiKey: true,
  deviceRole: 'device:pos-client',
  tenantId: 'tenant-a',
  locationId: 'loc-1',
  deviceId: 'pos-1',
  ...over,
})

/**
 * Echte Hook-Kette (`authenticate`, `authorize`, `multiTenancy`, `validateData`, App-Hook `allowApiKey`), nur der
 * Authentifizierungsdienst ist ein Stub: Er stellt einen Menschen mit JWT dar (`humanUser`).
 */
const makeApp = (humanUser?: Record<string, unknown>) => {
  const app = feathers() as unknown as Application
  ;(app as any).defaultAuthentication = () => ({
    authenticate: async () => ({
      // Der schlimmste Fall: Das Token trägt Tenant UND Geräte-ID. Dann schützt allein die Strategie.
      authentication: { strategy: 'jwt', payload: { sub: 'user-1', tenantId: 'tenant-a', deviceId: 'pos-1' } },
      user: humanUser,
    }),
  })
  app.configure(channels())
  app.hooks({ around: { all: [allowApiKey()] } })
  app.configure(deviceUpdateStatus)
  const service = (app as any).service(deviceUpdateStatusPath)
  return { app, service, store: getDeviceUpdateStatusStore(app) }
}

describe('device-update-status: Gerät meldet', () => {
  it('speichert die Meldung unter Tenant und Geräte-ID aus der Anmeldung', async () => {
    const { service, store } = makeApp()
    const res = await service.create(body(), { provider: 'socketio', connection: deviceConnection() })

    expect(res).toEqual({ received: true })
    const list = store.list('tenant-a')
    expect(list).toHaveLength(1)
    expect(list[0].deviceId).toBe('pos-1')
    // `tenantId` ist der Stempel von multiTenancy(), kein Teil der Meldung.
    expect(list[0].report).toEqual(body())
  })

  it('nimmt auch ein Tablet an, lehnt aber ein KDS ab (Rolle ohne Recht)', async () => {
    const { service, store } = makeApp()
    await service.create(body(), {
      provider: 'socketio',
      connection: deviceConnection({ deviceRole: 'device:tablet', deviceId: 'tab-1' }),
    })
    await expect(
      service.create(body(), {
        provider: 'socketio',
        connection: deviceConnection({ deviceRole: 'device:kds', deviceId: 'kds-1' }),
      }),
    ).rejects.toMatchObject({ code: 403 })

    expect(store.list('tenant-a').map(e => e.deviceId)).toEqual(['tab-1'])
  })

  it('ein fremder Tenant sieht die Meldung nicht', async () => {
    const { service, store } = makeApp()
    await service.create(body(), { provider: 'socketio', connection: deviceConnection() })
    await service.create(body(), {
      provider: 'socketio',
      connection: deviceConnection({ tenantId: 'tenant-b', deviceId: 'pos-9' }),
    })

    expect(store.list('tenant-a').map(e => e.deviceId)).toEqual(['pos-1'])
    expect(store.list('tenant-b').map(e => e.deviceId)).toEqual(['pos-9'])
  })

  it('weist eine Geräte-ID im Body mit 400 ab: Die Identität kommt nie aus dem Body', async () => {
    const { service, store } = makeApp()
    await expect(
      service.create({ ...body(), deviceId: 'pos-fremd' }, { provider: 'socketio', connection: deviceConnection() }),
    ).rejects.toMatchObject({ code: 400 })
    expect(store.list('tenant-a')).toEqual([])
  })

  it.each([
    ['unbekanntes Ergebnis', { ...body(), result: 'kaputt' }],
    ['zu lange Fehlermeldung', { ...body(), errorMessage: 'x'.repeat(301) }],
    ['leere Version', { ...body(), installedVersion: '' }],
    ['kein ISO-Zeitpunkt', { ...body(), lastCheckAt: 'gestern' }],
    ['ein Array als Body', [body()]],
  ])('weist %s mit 400 ab', async (_name, body) => {
    const { service, store } = makeApp()
    await expect(service.create(body, { provider: 'socketio', connection: deviceConnection() })).rejects.toMatchObject({
      code: 400,
    })
    expect(store.list('tenant-a')).toEqual([])
  })

  it('veröffentlicht kein Service-Event: Die Fehlermeldung einer Kasse erreicht keinen anderen Client des Mandanten', async () => {
    const { app, service } = makeApp()
    // `app.publish` ist die Stelle, an der channels.ts jedes Ereignis an die Verbindungen des Mandanten schickt.
    const publisher = vi.fn(() => undefined)
    app.publish(publisher as never)

    await service.create(body(), { provider: 'socketio', connection: deviceConnection() })

    expect(publisher).not.toHaveBeenCalled()
  })
})

describe('device-update-status: kein Gerät, keine Meldung', () => {
  const human = (role: string) => ({ _id: 'user-1', role, tenantId: 'tenant-a', locationId: 'loc-1' })

  it.each(['tenant:owner', 'tenant:technician', 'platform:owner'])(
    'ein Mensch mit JWT (%s) bekommt 403, auch mit passender Rolle',
    async role => {
      const { service, store } = makeApp(human(role))
      await expect(
        service.create(body(), {
          provider: 'rest',
          authentication: { strategy: 'jwt', accessToken: 'egal' },
        }),
      ).rejects.toMatchObject({ code: 403 })
      expect(store.list('tenant-a')).toEqual([])
    },
  )

  it('ein REST-Aufruf ohne Anmeldung bekommt 401', async () => {
    const { service, store } = makeApp()
    await expect(service.create(body(), { provider: 'rest' })).rejects.toMatchObject({ code: 401 })
    expect(store.list('tenant-a')).toEqual([])
  })

  it('ein interner Aufruf ohne Gerät bekommt 403', async () => {
    const { service, store } = makeApp()
    await expect(service.create(body(), {})).rejects.toMatchObject({ code: 403 })
    expect(store.list('tenant-a')).toEqual([])
  })

  it('es gibt nur `create`: Lesen ist über den Service nicht möglich', () => {
    const { service } = makeApp()
    expect(service.find).toBeUndefined()
    expect(service.get).toBeUndefined()
  })
})

beforeEach(() => vi.clearAllMocks())
