import { describe, expect, it } from 'vitest'

import type { DeviceUpdateStatusReport } from '@panary/devices/domain'

import { createDeviceUpdateStatusStore } from './device-update-status.store'

const report = (installedVersion = '26.12.5'): DeviceUpdateStatusReport => ({
  installedVersion,
  lastCheckAt: '2026-12-12T01:00:00.000Z',
  result: 'up-to-date',
})

describe('createDeviceUpdateStatusStore', () => {
  it('hält je Tenant und Kasse nur die letzte Meldung', () => {
    const store = createDeviceUpdateStatusStore()
    store.record('t1', 'pos-1', report('26.12.4'), 1000)
    store.record('t1', 'pos-1', report('26.12.5'), 2000)

    const list = store.list('t1')
    expect(list).toHaveLength(1)
    expect(list[0]).toEqual({ deviceId: 'pos-1', report: report('26.12.5'), receivedAt: 2000 })
  })

  it('trennt die Tenants: ein fremder Tenant sieht nichts', () => {
    const store = createDeviceUpdateStatusStore()
    store.record('t1', 'pos-1', report(), 1000)
    store.record('t2', 'pos-2', report(), 1000)

    expect(store.list('t1').map(e => e.deviceId)).toEqual(['pos-1'])
    expect(store.list('t3')).toEqual([])
  })

  it('Deckel je Tenant: eine neue Kasse verdrängt die Meldung mit dem ältesten Eingang', () => {
    const store = createDeviceUpdateStatusStore(3)
    store.record('t1', 'a', report(), 100)
    store.record('t1', 'b', report(), 200)
    store.record('t1', 'c', report(), 300)
    store.record('t1', 'd', report(), 400)

    expect(
      store
        .list('t1')
        .map(e => e.deviceId)
        .sort(),
    ).toEqual(['b', 'c', 'd'])
  })

  it('Deckel je Tenant: eine bekannte Kasse kann bei vollem Speicher immer aktualisieren', () => {
    const store = createDeviceUpdateStatusStore(2)
    store.record('t1', 'a', report('1.0.0'), 100)
    store.record('t1', 'b', report(), 200)
    store.record('t1', 'a', report('2.0.0'), 300)

    const byId = Object.fromEntries(store.list('t1').map(e => [e.deviceId, e.report.installedVersion]))
    expect(byId).toEqual({ a: '2.0.0', b: '26.12.5' })
  })

  it('Deckel gilt je Tenant, nicht insgesamt', () => {
    const store = createDeviceUpdateStatusStore(1)
    store.record('t1', 'a', report(), 100)
    store.record('t2', 'b', report(), 100)

    expect(store.list('t1')).toHaveLength(1)
    expect(store.list('t2')).toHaveLength(1)
  })
})
