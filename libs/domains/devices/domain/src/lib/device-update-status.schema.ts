// Update-Status einer Kasse, wie sie ihn ihrem Edge meldet (panary/panary-core#1612).
//
// Der POS meldet seinen Zustand der Update-Prüfung (#1611) an den Edge, der Edge reicht ihn im Heartbeat an die
// Cloud weiter (`deviceUpdateStatus`, Vertrag wortgleich mit panary/panary-cloud#2517). Grenzen und Wertelisten
// sind deshalb Vertrag und keine Geschmacksfrage: Die Cloud verwirft einen Eintrag, der eine Grenze verletzt, und
// kürzt nichts.
//
// Reine Selbstauskunft des Geräts: nur Anzeige, nie Gate, nie Grundlage einer Autorisierung.
import type { Static } from '@feathersjs/typebox'
import { StringEnum, Type } from '@feathersjs/typebox'

/** Höchstzahl Einträge je Heartbeat und je Tenant im Speicher des Edge. */
export const DEVICE_UPDATE_STATUS_MAX_ENTRIES = 100

export const DEVICE_UPDATE_STATUS_RESULTS = ['up-to-date', 'update-available', 'error', 'unsupported'] as const
export const DEVICE_UPDATE_STATUS_ERROR_KINDS = [
  'network',
  'release-not-found',
  'platform',
  'signature',
  'install',
  'unknown',
] as const
export const DEVICE_UPDATE_STATUS_ERROR_PHASES = ['check', 'install'] as const

/** Grenzen des Vertrags (Zeichenzahl). `errorMessage` und `deviceName` kürzt der Edge, alles andere verwirft die Cloud. */
export const DEVICE_UPDATE_STATUS_LIMITS = {
  deviceId: { min: 1, max: 64 },
  deviceName: { min: 0, max: 100 },
  version: { min: 1, max: 32 },
  lastCheckAt: { max: 32 },
  errorMessage: { max: 300 },
} as const

/** Felder, die der POS selbst meldet. Die Geräte-ID kommt am Edge aus der Anmeldung, nie aus dem Body. */
const reportProperties = {
  installedVersion: Type.String({
    minLength: DEVICE_UPDATE_STATUS_LIMITS.version.min,
    maxLength: DEVICE_UPDATE_STATUS_LIMITS.version.max,
  }),
  lastCheckAt: Type.String({ format: 'date-time', maxLength: DEVICE_UPDATE_STATUS_LIMITS.lastCheckAt.max }),
  result: StringEnum([...DEVICE_UPDATE_STATUS_RESULTS]),
  availableVersion: Type.Optional(
    Type.String({
      minLength: DEVICE_UPDATE_STATUS_LIMITS.version.min,
      maxLength: DEVICE_UPDATE_STATUS_LIMITS.version.max,
    }),
  ),
  errorKind: Type.Optional(StringEnum([...DEVICE_UPDATE_STATUS_ERROR_KINDS])),
  errorPhase: Type.Optional(StringEnum([...DEVICE_UPDATE_STATUS_ERROR_PHASES])),
  errorMessage: Type.Optional(Type.String({ maxLength: DEVICE_UPDATE_STATUS_LIMITS.errorMessage.max })),
}

/** Meldung des POS an den Edge: ohne `deviceId`, `deviceName` und `tenantId`. */
export const deviceUpdateStatusReportSchema = Type.Object(reportProperties, {
  $id: 'DeviceUpdateStatusReport',
  additionalProperties: false,
})

export type DeviceUpdateStatusReport = Static<typeof deviceUpdateStatusReportSchema>

/**
 * Eintrag im Heartbeat: die Meldung plus Gerät. Der Edge kennt `deviceName` aus seiner Tabelle `devices`, die Cloud
 * sähe sonst nur UUIDs (Edge-Kassen werden nicht zur Cloud synchronisiert).
 */
export interface DeviceUpdateStatusHeartbeatEntry extends DeviceUpdateStatusReport {
  deviceId: string
  deviceName: string
}
