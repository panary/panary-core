import { resolve } from '@feathersjs/schema'
import { getValidator } from '@feathersjs/typebox'
import type { HookContext } from '../../declarations'
import { dataValidator, queryValidator } from '@panary/shared-backend'
import { uuidv7 } from 'uuidv7'

// Import domain schema
import {
  UserPreference,
  userPreferenceDataSchema,
  userPreferencePatchSchema,
  UserPreferenceQuery,
  userPreferenceQuerySchema,
} from '@panary/user-preferences/domain'
import { UserPreferenceService } from './user-preferences.class'

//#region 1. Main Resolver (Output)
export const userPreferenceResolver = resolve<UserPreference, HookContext<UserPreferenceService>>({})
export const userPreferenceExternalResolver = resolve<UserPreference, HookContext<UserPreferenceService>>({})
//#endregion

//#region 2. Create Resolver (POST)
export const userPreferenceDataValidator = getValidator(userPreferenceDataSchema, dataValidator)
export const userPreferenceDataResolver = resolve<UserPreference, HookContext<UserPreferenceService>>({
  _id: async value => {
    // IMPORTANT FOR OFFLINE-FIRST:
    // If the tablet/cash register was offline, it has already generated the ID (UUIDv7) locally and sends it in the body.
    // In this case, we accept the value ('value'), otherwise we generate a new ID.
    return value || uuidv7()
  },

  // Der Aufrufer legt Einstellungen nur für sich selbst an (panary/panary-core#1662): `userId` kommt aus der
  // Anmeldung, nie aus dem Body — wie `userScoping` in der Cloud. Interne Aufrufe ohne Benutzer (Sync-Apply,
  // Skripte) behalten den mitgelieferten Wert.
  userId: async (value, _data, context) => (context.params as { user?: { _id?: string } })?.user?._id ?? value,

  // Set timestamp
  createdAt: async () => new Date().toISOString(),
  updatedAt: async () => new Date().toISOString(),
})
//#endregion

//#region 3. Patch User Resolver (Update / PATCH)
export const userPreferencePatchValidator = getValidator(userPreferencePatchSchema, dataValidator)
export const userPreferencePatchResolver = resolve<UserPreference, HookContext<UserPreferenceService>>({
  _id: async () => undefined,
  tenantId: async () => undefined,
  locationId: async () => undefined,
  // Eine Einstellung wechselt nie den Besitzer: sonst ließe sich die eigene Zeile auf einen anderen Benutzer umhängen.
  userId: async () => undefined,
  createdAt: async () => undefined,
  updatedAt: async () => new Date().toISOString(),
})
//#endregion

// --- 4. Query Resolver (GET) ---
export const userPreferenceQueryValidator = getValidator(userPreferenceQuerySchema, queryValidator)
export const userPreferenceQueryResolver = resolve<UserPreferenceQuery, HookContext<UserPreferenceService>>({
  userId: async (value, user, context) => {
    const params = context.params as any
    const role = params?.user?.role

    if (params?.user && !['platform:admin', 'platform:owner', 'admin', 'superadmin'].includes(role)) {
      return params.user._id
    }
    return value
  },
})
//#endregion
