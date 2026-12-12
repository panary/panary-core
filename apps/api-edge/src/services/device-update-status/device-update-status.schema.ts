import { getValidator, Type } from '@feathersjs/typebox'

import { deviceUpdateStatusReportSchema } from '@panary/devices/domain'
import { dataValidator } from '@panary/shared-backend'

/**
 * Schema für `create`: die Meldung des POS plus ein optionales `tenantId`.
 *
 * `multiTenancy()` stempelt `data.tenantId` in `around.all`, BEVOR `validateData` läuft. Das Report-Schema ist
 * geschlossen (`additionalProperties: false`), ein gestempelter Wert würde sonst als „must NOT have additional
 * properties" mit 400 abgewiesen (Boot-Check `assert-stamp-fields.ts`). `deviceId` bleibt draußen: Die Geräte-ID
 * kommt nie aus dem Body, sondern aus der Anmeldung des Geräts, ein Body mit `deviceId` ist ein 400.
 */
export const deviceUpdateStatusDataSchema = Type.Object(
  {
    ...deviceUpdateStatusReportSchema.properties,
    tenantId: Type.Optional(Type.String()),
  },
  { $id: 'DeviceUpdateStatusData', additionalProperties: false },
)

export const deviceUpdateStatusDataValidator = getValidator(deviceUpdateStatusDataSchema, dataValidator)
