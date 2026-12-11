import { describe, expect, it } from 'vitest'
import { POS_AUTHORIZING_ROLES, UPDATE_CHECK_ALLOWED_ROLES } from './pos-authorization-roles'
import { UserSystemRole } from './user.schema'

describe('UPDATE_CHECK_ALLOWED_ROLES', () => {
  it('umfasst Owner, Filialleitung und Technik, nicht das Personal', () => {
    expect([...UPDATE_CHECK_ALLOWED_ROLES].sort()).toEqual(
      [UserSystemRole.TENANT_OWNER, UserSystemRole.TENANT_MANAGER, UserSystemRole.TENANT_TECHNICIAN].sort(),
    )
    expect(UPDATE_CHECK_ALLOWED_ROLES.has(UserSystemRole.TENANT_STAFF)).toBe(false)
  })

  it('ist keine PIN-Freigabe und steht deshalb nicht in POS_AUTHORIZING_ROLES', () => {
    // Die Vereinigung speist die Geräte-Ausnahme von `users.find`; ein Update-Recht darf sie nicht erweitern.
    expect(POS_AUTHORIZING_ROLES.has(UserSystemRole.TENANT_STAFF)).toBe(false)
  })
})
