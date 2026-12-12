import type { DeviceUpdateStatusReport } from '@panary/devices/domain'
import { DEVICE_UPDATE_STATUS_ERROR_KINDS, DEVICE_UPDATE_STATUS_LIMITS } from '@panary/devices/domain'
import type { UpdateCheckResult, UpdateErrorState, UpdateInfo } from '@panary/shared/data-access-updater'

export interface UpdateStatusSnapshot {
  /** Version laut Tauri; `null` außerhalb von Tauri oder solange sie nicht gelesen ist. */
  installedVersion: string | null
  lastCheckAt: string | null
  lastResult: UpdateCheckResult | null
  lastError: UpdateErrorState | null
  updateAvailable: UpdateInfo | null
}

const nonEmpty = (value: string | null | undefined): string | undefined => (value ? value : undefined)

/**
 * Baut den Meldesatz für den Edge aus dem Zustand des `UpdateService`. Der Edge verwirft ungültige Einträge
 * einzeln, deshalb füllt der Sender Lücken auf (Browser-Betrieb ohne Tauri) statt Pflichtfelder wegzulassen.
 * `cause` und `chain` der Netzwerkdiagnose reisen nie mit: Sie enthalten Endpoint-Details, die der Support
 * aus der Logdatei bekommt (ADR 0069).
 */
export function buildUpdateStatusReport(
  snapshot: UpdateStatusSnapshot,
  fallbackVersion: string,
  now: Date,
): DeviceUpdateStatusReport {
  const { lastError, updateAvailable } = snapshot
  const maxVersion = DEVICE_UPDATE_STATUS_LIMITS.version.max
  const maxMessage = DEVICE_UPDATE_STATUS_LIMITS.errorMessage.max
  const errorKind = lastError
    ? (DEVICE_UPDATE_STATUS_ERROR_KINDS as readonly string[]).includes(lastError.kind)
      ? lastError.kind
      : 'unknown'
    : undefined
  const availableVersion = nonEmpty(updateAvailable?.version.slice(0, maxVersion))
  const errorMessage = nonEmpty(lastError?.message.slice(0, maxMessage))

  return {
    installedVersion: (snapshot.installedVersion || fallbackVersion).slice(0, maxVersion),
    lastCheckAt: snapshot.lastCheckAt || now.toISOString(),
    result: snapshot.lastResult ?? 'unsupported',
    ...(availableVersion ? { availableVersion } : {}),
    ...(lastError && errorKind ? { errorKind, errorPhase: lastError.phase } : {}),
    ...(errorMessage ? { errorMessage } : {}),
  }
}
