import { authenticate } from '@feathersjs/authentication'
import { BadRequest, Forbidden } from '@feathersjs/errors'

import type { DeviceUpdateStatusReport } from '@panary/devices/domain'
import { authorize, multiTenancy } from '@panary/shared-backend'

import type { Application, HookContext } from '../../declarations'
import { validateData } from '../../hooks/validate-data.hook'
import { deviceUpdateStatusDataValidator } from './device-update-status.schema'
import { getDeviceUpdateStatusStore } from './device-update-status.store'

export const deviceUpdateStatusPath = 'device-update-status'

interface ServiceParams {
  provider?: string
  authentication?: { strategy?: string; payload?: { tenantId?: unknown; deviceId?: unknown } }
}

/**
 * Wer meldet? Ausschließlich das Gerät, das sich per API-Key angemeldet hat. `allowApiKey` setzt diese Identität
 * serverseitig aus der Socket-Verbindung; ein Mensch mit JWT (auch mit passender Rolle) oder ein Aufruf ohne
 * Geräte-Anmeldung hat keine, und die Geräte-ID kommt nie aus dem Body.
 */
export const readReportingDevice = (params: ServiceParams): { tenantId: string; deviceId: string } => {
  const auth = params.authentication
  const tenantId = auth?.payload?.tenantId
  const deviceId = auth?.payload?.deviceId
  if (
    auth?.strategy !== 'apiKey' ||
    typeof tenantId !== 'string' ||
    !tenantId ||
    typeof deviceId !== 'string' ||
    !deviceId
  ) {
    throw new Forbidden('Nur ein angemeldetes Gerät darf seinen Update-Status melden.')
  }
  return { tenantId, deviceId }
}

const requireReportingDevice = (context: HookContext) => {
  readReportingDevice(context.params as ServiceParams)
  return context
}

/**
 * Edge-Service `device-update-status`: nimmt den Update-Status einer Kasse entgegen (`create`), hält ihn im Speicher
 * und stellt ihn dem Heartbeat bereit (`workers/heartbeat-device-update-status.ts`). Es gibt keine Leseseite und keine
 * Events: Die Meldung ist Selbstauskunft des Geräts und nur für die Cloud-Anzeige gedacht.
 */
export const deviceUpdateStatusService = (app: Application) => ({
  async create(data: DeviceUpdateStatusReport & { tenantId?: string }, params: ServiceParams = {}) {
    const { tenantId, deviceId } = readReportingDevice(params)
    // Der App-Hook `rejectArrayBody` fängt das schon ab; ein Service, der nur ein Objekt kennt, prüft es trotzdem selbst.
    if (Array.isArray(data)) throw new BadRequest('Erwartet wird ein Objekt, kein Array.')
    // `tenantId` im Body ist der Stempel von `multiTenancy()`, kein Teil der Meldung.
    const { tenantId: _stamp, ...report } = data
    getDeviceUpdateStatusStore(app).record(tenantId, deviceId, report)
    return { received: true as const }
  },
})

export const deviceUpdateStatus = (app: Application) => {
  // Custom-Service ohne Adapter (wie `device-connections`): nicht in den ServiceTypes der Adapter-Services.
  //
  // ⚠️ `serviceEvents: []` ist der Riegel, nicht `events: []`. `events` listet nur eigene Ereignisse; ohne
  // `serviceEvents` emittiert `create` weiter `created`, und `app.publish` (channels.ts) schickt es mit dem
  // gestempelten `tenantId` an ALLE Verbindungen des Mandanten, samt Fehlermeldung der Kasse.
  ;(app as any).use(deviceUpdateStatusPath, deviceUpdateStatusService(app), {
    methods: ['create'],
    events: [],
    serviceEvents: [],
    docs: {
      description: 'Update-Status einer Kasse an ihren Edge melden (nur im Speicher, Anzeige in der Cloud)',
    },
  })

  ;(app as any).service(deviceUpdateStatusPath).hooks({
    around: {
      all: [authenticate('jwt'), authorize(), multiTenancy({ isolateLocation: false, allowGlobalData: true })],
    },
    before: {
      // Erst die Identität (403), dann der Body (400): Ein Mensch bekommt nie eine Aussage über das Schema.
      create: [requireReportingDevice, validateData(deviceUpdateStatusDataValidator)],
    },
  })
}
