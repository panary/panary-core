import { DEVICE_UPDATE_STATUS_MAX_ENTRIES, type DeviceUpdateStatusReport } from '@panary/devices/domain'

import type { Application } from '../../declarations'

export interface StoredDeviceUpdateStatus {
  deviceId: string
  report: DeviceUpdateStatusReport
  /** Eingang am Edge (Edge-Uhr), nie die `lastCheckAt` des Geräts: Sie ist Selbstauskunft. */
  receivedAt: number
}

/**
 * Letzte Meldung je Kasse, je Tenant, nur im Speicher (core#1612).
 *
 * Bewusst keine Tabelle: Der Stand ändert sich alle 30 min und ist nach einem Edge-Neustart höchstens bis zur
 * nächsten Anmeldung der Kasse weg. Die Kasse sendet bei jeder (Wieder-)Anmeldung neu. Damit gibt es keine Migration,
 * keinen Outbox- und keinen Audit-Eintrag.
 *
 * Je Tenant höchstens {@link DEVICE_UPDATE_STATUS_MAX_ENTRIES} Einträge. Eine bekannte Kasse kann immer
 * aktualisieren; kommt eine neue hinzu, verdrängt sie die Meldung mit dem ältesten Eingang. Das ist meist ein
 * Gerät, das längst nicht mehr existiert, und eine voll gelaufene Map würde sonst neue Kassen aussperren.
 */
export interface DeviceUpdateStatusStore {
  record(tenantId: string, deviceId: string, report: DeviceUpdateStatusReport, now?: number): void
  list(tenantId: string): StoredDeviceUpdateStatus[]
  clear(): void
}

export const createDeviceUpdateStatusStore = (
  maxEntries: number = DEVICE_UPDATE_STATUS_MAX_ENTRIES,
): DeviceUpdateStatusStore => {
  const byTenant = new Map<string, Map<string, StoredDeviceUpdateStatus>>()

  return {
    record(tenantId, deviceId, report, now = Date.now()) {
      let devices = byTenant.get(tenantId)
      if (!devices) {
        devices = new Map()
        byTenant.set(tenantId, devices)
      }
      if (!devices.has(deviceId) && devices.size >= maxEntries) {
        let oldestId: string | undefined
        let oldestAt = Infinity
        for (const [id, entry] of devices) {
          if (entry.receivedAt < oldestAt) {
            oldestAt = entry.receivedAt
            oldestId = id
          }
        }
        if (oldestId !== undefined) devices.delete(oldestId)
      }
      devices.set(deviceId, { deviceId, report, receivedAt: now })
    },
    list(tenantId) {
      return [...(byTenant.get(tenantId)?.values() ?? [])]
    },
    clear() {
      byTenant.clear()
    },
  }
}

const stores = new WeakMap<object, DeviceUpdateStatusStore>()

/** Der Speicher gehört zur App-Instanz: Der Service schreibt, der Heartbeat-Sammler liest. */
export const getDeviceUpdateStatusStore = (app: Application): DeviceUpdateStatusStore => {
  let store = stores.get(app)
  if (!store) {
    store = createDeviceUpdateStatusStore()
    stores.set(app, store)
  }
  return store
}
