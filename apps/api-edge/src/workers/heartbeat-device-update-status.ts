import {
  DEVICE_UPDATE_STATUS_ERROR_KINDS,
  DEVICE_UPDATE_STATUS_ERROR_PHASES,
  DEVICE_UPDATE_STATUS_LIMITS,
  DEVICE_UPDATE_STATUS_MAX_ENTRIES,
  DEVICE_UPDATE_STATUS_RESULTS,
  type DeviceUpdateStatusHeartbeatEntry,
} from '@panary/devices/domain'
import { logger } from '@panary/shared-backend'

import type { Application } from '../declarations'
import {
  getDeviceUpdateStatusStore,
  type StoredDeviceUpdateStatus,
} from '../services/device-update-status/device-update-status.store'

/** Eine Meldung, die älter ist, stammt von einer Kasse, die sich seit einem Tag nicht mehr gemeldet hat. */
export const DEVICE_UPDATE_STATUS_MAX_AGE_MS = 24 * 60 * 60 * 1000

const L = DEVICE_UPDATE_STATUS_LIMITS

interface DeviceNameRow {
  deviceId?: string
  name?: string
}

const isOneOf = <T extends string>(allowed: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value)

const inRange = (value: unknown, min: number, max: number): value is string =>
  typeof value === 'string' && value.length >= min && value.length <= max

// Zeitpunkt mit Zeitzone, wie ihn `toISOString()` liefert. Die Cloud verwirft den Eintrag sonst einzeln.
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

/**
 * Baut EINEN Eintrag für den Heartbeat. `null` heißt: weglassen.
 *
 * Gekürzt werden nur `errorMessage` und `deviceName` (Text, bei dem ein Abschnitt noch etwas aussagt). Alles
 * andere, das eine Grenze verletzt, lässt den Eintrag fallen, denn eine auf die Grenze gekappte Version oder ein
 * erfundener Wert sähe in der Cloud wie ein echter Messwert aus. Die Meldung kam zwar schon durch das Schema des
 * Service, aber dieser Sammler hängt am Heartbeat und prüft deshalb selbst.
 */
const toHeartbeatEntry = (
  stored: StoredDeviceUpdateStatus,
  deviceName: string,
): DeviceUpdateStatusHeartbeatEntry | null => {
  const { deviceId, report } = stored
  if (!inRange(deviceId, L.deviceId.min, L.deviceId.max)) return null
  if (!inRange(report.installedVersion, L.version.min, L.version.max)) return null
  if (
    typeof report.lastCheckAt !== 'string' ||
    report.lastCheckAt.length > L.lastCheckAt.max ||
    !ISO_8601.test(report.lastCheckAt) ||
    Number.isNaN(Date.parse(report.lastCheckAt))
  ) {
    return null
  }
  if (!isOneOf(DEVICE_UPDATE_STATUS_RESULTS, report.result)) return null

  const { availableVersion, errorKind, errorPhase, errorMessage } = report
  // Ein leerer Wert ist „nicht gesetzt": Die Cloud würde wegen eines leeren `availableVersion` den ganzen Eintrag verwerfen.
  const availableVersionSet = typeof availableVersion === 'string' && availableVersion.length > 0
  if (availableVersionSet && !inRange(availableVersion, L.version.min, L.version.max)) return null
  if (errorKind !== undefined && !isOneOf(DEVICE_UPDATE_STATUS_ERROR_KINDS, errorKind)) return null
  if (errorPhase !== undefined && !isOneOf(DEVICE_UPDATE_STATUS_ERROR_PHASES, errorPhase)) return null
  if (errorMessage !== undefined && typeof errorMessage !== 'string') return null

  return {
    deviceId,
    deviceName: deviceName.slice(0, L.deviceName.max),
    installedVersion: report.installedVersion,
    lastCheckAt: report.lastCheckAt,
    result: report.result,
    ...(availableVersionSet ? { availableVersion } : {}),
    ...(errorKind !== undefined ? { errorKind } : {}),
    ...(errorPhase !== undefined ? { errorPhase } : {}),
    ...(typeof errorMessage === 'string' && errorMessage.length > 0
      ? { errorMessage: errorMessage.slice(0, L.errorMessage.max) }
      : {}),
  }
}

/**
 * Ermittelt den Update-Status der Kassen für den Cloud-Heartbeat (`deviceUpdateStatus`, Vertrag mit
 * panary/panary-cloud#2517).
 *
 * Rückgabe: ein nicht leeres Array, oder `undefined`, wenn nichts Frisches vorliegt oder der Sammler scheitert (dann fehlt
 * das Feld, und die Cloud lässt den letzten Stand stehen). Nie eine leere Liste: Sie stempelte der Cloud „keine Kasse
 * meldet", etwa nach jedem Neustart des Edge, bevor sich die Kassen neu verbunden haben.
 *
 * ⚠️ FAILURE-ISOLATION IST PFLICHT, nicht Höflichkeit (wie `collectDeviceCountsForHeartbeat`). `runHeartbeat` trägt
 * die Token-Rotation, und drei Fehlschläge in Folge aktivieren den Notfall-Modus der Edge. Diese Funktion wirft nie.
 * Sie nutzt auch keinen `validateData`-Hook: Ein 400 auf dem Heartbeat-Pfad ist genau der Fehler, den es zu
 * vermeiden gilt, Grenzen werden hier von Hand geprüft.
 *
 * Der Speicher bleibt nach dem Senden stehen: Der nächste Heartbeat meldet denselben Stand erneut, bis die Kasse
 * einen neuen sendet oder die Meldung die 24 Stunden überschreitet.
 */
export const collectDeviceUpdateStatusForHeartbeat = async (
  app: Application,
  tenantId: string | undefined,
  now: number = Date.now(),
): Promise<DeviceUpdateStatusHeartbeatEntry[] | undefined> => {
  if (!tenantId) return undefined
  try {
    const fresh = getDeviceUpdateStatusStore(app)
      .list(tenantId)
      .filter(entry => now - entry.receivedAt <= DEVICE_UPDATE_STATUS_MAX_AGE_MS)
      // Neueste zuerst: Greift der Deckel, bleiben die Kassen, die sich zuletzt gemeldet haben.
      .sort((a, b) => b.receivedAt - a.receivedAt)
      .slice(0, DEVICE_UPDATE_STATUS_MAX_ENTRIES)
    // Nichts Frisches: Feld weglassen. Eine leere Liste stempelte der Cloud „keine Kasse meldet“, und nach jedem
    // Neustart des Edge (leerer Speicher, die Kassen verbinden sich erst Sekunden später neu) wäre der Stand weg.
    if (fresh.length === 0) return undefined

    // Die Edge-Kassen stehen nur in der Edge-SQLite (nicht in der Cloud), deshalb der Name aus `devices`. Ein Aufruf
    // für alle Kassen, intern (`provider: undefined`, damit `multiTenancy` nicht filtert, daher `tenantId` explizit).
    // ⚠️ Die Geräte-ID der Anmeldung ist das FELD `deviceId`, nicht `_id` (apikeys.schema.ts `findDeviceType`).
    const found = (await (app as any).service('devices').find({
      query: { tenantId, deviceId: { $in: fresh.map(entry => entry.deviceId) } },
      paginate: false,
      provider: undefined,
    })) as DeviceNameRow[] | { data?: DeviceNameRow[] }
    const rows = Array.isArray(found) ? found : (found?.data ?? [])
    const names = new Map(rows.map(row => [row.deviceId, typeof row.name === 'string' ? row.name : '']))

    const entries: DeviceUpdateStatusHeartbeatEntry[] = []
    for (const stored of fresh) {
      const entry = toHeartbeatEntry(stored, names.get(stored.deviceId) ?? '')
      if (entry) entries.push(entry)
    }
    return entries.length > 0 ? entries : undefined
  } catch (err) {
    logger.warn({
      message: 'Update-Status der Kassen fuer Heartbeat nicht ermittelbar — Heartbeat laeuft ohne',
      event: 'sync.heartbeat.device_update_status_failed',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    return undefined
  }
}
