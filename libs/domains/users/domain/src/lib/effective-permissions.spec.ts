import { describe, expect, it } from 'vitest'

import { AppAbility, AppAction, AppResource } from './permissions'
import { UserSystemRole } from './user.schema'
import {
  GRANT_PREFIX,
  hasEffectiveAbility,
  hasEffectivePermission,
  isValidGrant,
  makeGrant,
  parseGrant,
} from './effective-permissions'
import { CapabilityBundles, expandBundles } from './capability-bundles'

const IG = AppResource.INCOMING_GOODS

describe('parseGrant / isValidGrant / makeGrant', () => {
  it('makeGrant baut das prefixed Format', () => {
    expect(makeGrant(IG, AppAction.MANAGE)).toBe(`${GRANT_PREFIX}incoming-goods:manage`)
  })

  it('parst eine gültige Grant-Zeichenkette', () => {
    expect(parseGrant('grant:incoming-goods:manage')).toEqual({ resource: 'incoming-goods', action: 'manage' })
  })

  it('parst Ressourcen mit Slash (Split am letzten Doppelpunkt)', () => {
    expect(parseGrant('grant:external/off-lookup:read')).toEqual({
      resource: 'external/off-lookup',
      action: 'read',
    })
  })

  it('lehnt unbekannte Ressource / Aktion / Format ab', () => {
    expect(parseGrant('grant:bogus-resource:read')).toBeNull()
    expect(parseGrant('grant:incoming-goods:fly')).toBeNull()
    expect(parseGrant('grant:incoming-goods')).toBeNull()
    expect(parseGrant('can_discount')).toBeNull()
    expect(parseGrant('')).toBeNull()
  })

  it('isValidGrant spiegelt parseGrant', () => {
    expect(isValidGrant('grant:incoming-goods:manage')).toBe(true)
    expect(isValidGrant('grant:incoming-goods:fly')).toBe(false)
    expect(isValidGrant('can_discount')).toBe(false)
  })
})

describe('hasEffectivePermission', () => {
  it('Rolle allein: STAFF hat KEIN incoming-goods (Ursprung des 403)', () => {
    expect(hasEffectivePermission(UserSystemRole.TENANT_STAFF, [], IG, AppAction.READ)).toBe(false)
  })

  it('Rolle allein: MANAGER hat incoming-goods (MANAGE)', () => {
    expect(hasEffectivePermission(UserSystemRole.TENANT_MANAGER, [], IG, AppAction.READ)).toBe(true)
    expect(hasEffectivePermission(UserSystemRole.TENANT_MANAGER, [], IG, AppAction.UPDATE)).toBe(true)
  })

  it('additiver Grant entsperrt: STAFF + grant:incoming-goods:manage', () => {
    const perms = ['grant:incoming-goods:manage']
    expect(hasEffectivePermission(UserSystemRole.TENANT_STAFF, perms, IG, AppAction.READ)).toBe(true)
    expect(hasEffectivePermission(UserSystemRole.TENANT_STAFF, perms, IG, AppAction.UPDATE)).toBe(true)
  })

  it('grant:read deckt nicht update ab', () => {
    const perms = ['grant:incoming-goods:read']
    expect(hasEffectivePermission(UserSystemRole.TENANT_STAFF, perms, IG, AppAction.READ)).toBe(true)
    expect(hasEffectivePermission(UserSystemRole.TENANT_STAFF, perms, IG, AppAction.UPDATE)).toBe(false)
  })

  it('Grant gilt nur für die genannte Ressource', () => {
    const perms = ['grant:incoming-goods:manage']
    expect(hasEffectivePermission(UserSystemRole.TENANT_STAFF, perms, AppResource.INVENTORIES, AppAction.READ)).toBe(
      false,
    )
  })

  it('Grant ohne Rolle wirkt eigenständig', () => {
    expect(hasEffectivePermission(undefined, ['grant:incoming-goods:manage'], IG, AppAction.READ)).toBe(true)
  })

  it('unbekannte/abilities-Tokens gewähren nichts', () => {
    const perms = ['can_discount', 'grant:bogus:read', 'grant:incoming-goods:fly']
    expect(hasEffectivePermission(UserSystemRole.TENANT_STAFF, perms, IG, AppAction.READ)).toBe(false)
  })
})

describe('hasEffectiveAbility', () => {
  it('Ability aus der Rollen-Matrix: DEVICE_POS/DEVICE_TABLET tragen CAN_CLOCK_IN', () => {
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_POS, undefined, AppAbility.CAN_CLOCK_IN)).toBe(true)
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_TABLET, undefined, AppAbility.CAN_CLOCK_IN)).toBe(true)
  })

  it('Rolle ohne Ability: DEVICE_KDS hat kein CAN_CLOCK_IN', () => {
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_KDS, undefined, AppAbility.CAN_CLOCK_IN)).toBe(false)
  })

  it('Ability additiv über user.permissions (unabhängig von der Rolle)', () => {
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_KDS, ['can_clock_in'], AppAbility.CAN_CLOCK_IN)).toBe(true)
    expect(hasEffectiveAbility(undefined, ['can_clock_in'], AppAbility.CAN_CLOCK_IN)).toBe(true)
  })

  it('leer/undefined gewährt nichts', () => {
    expect(hasEffectiveAbility(undefined, undefined, AppAbility.CAN_CLOCK_IN)).toBe(false)
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_KDS, [], AppAbility.CAN_CLOCK_IN)).toBe(false)
  })

  // CAN_CHANGE_POS_PIN autorisiert `users.changePin` fuer Geraete-Rollen, die
  // bewusst kein `users:UPDATE` haben. Nur Terminals mit Mitarbeiter-Login
  // duerfen das — KDS und Kiosk haben keinen PIN-Flow.
  it('CAN_CHANGE_POS_PIN: DEVICE_POS/DEVICE_TABLET ja, DEVICE_KDS/DEVICE_KIOSK nein', () => {
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_POS, undefined, AppAbility.CAN_CHANGE_POS_PIN)).toBe(true)
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_TABLET, undefined, AppAbility.CAN_CHANGE_POS_PIN)).toBe(true)
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_KDS, undefined, AppAbility.CAN_CHANGE_POS_PIN)).toBe(false)
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_KIOSK, undefined, AppAbility.CAN_CHANGE_POS_PIN)).toBe(false)
  })

  it('CAN_CHANGE_POS_PIN additiv über user.permissions', () => {
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_KDS, ['can_change_pos_pin'], AppAbility.CAN_CHANGE_POS_PIN)).toBe(
      true,
    )
  })
})

// CAN_SET_POS_HANDEDNESS (#833): dieselben Geraete wie der PIN-Selbstwechsel —
// nur Terminals mit Mitarbeiter-Login.
describe('CAN_SET_POS_HANDEDNESS', () => {
  it('DEVICE_POS/DEVICE_TABLET ja, DEVICE_KDS/DEVICE_KIOSK nein', () => {
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_POS, undefined, AppAbility.CAN_SET_POS_HANDEDNESS)).toBe(true)
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_TABLET, undefined, AppAbility.CAN_SET_POS_HANDEDNESS)).toBe(true)
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_KDS, undefined, AppAbility.CAN_SET_POS_HANDEDNESS)).toBe(false)
    expect(hasEffectiveAbility(UserSystemRole.DEVICE_KIOSK, undefined, AppAbility.CAN_SET_POS_HANDEDNESS)).toBe(false)
  })
})

describe('CapabilityBundles / expandBundles', () => {
  it('jeder Bundle-Grant ist ein gültiger Grant', () => {
    for (const bundle of CapabilityBundles) {
      for (const grant of bundle.grants) {
        expect(isValidGrant(grant), `${bundle.id}: ${grant}`).toBe(true)
      }
    }
  })

  it('Wareneingang-Bundle entsperrt incoming-goods', () => {
    const grants = expandBundles(['wareneingang'])
    expect(grants).toContain('grant:incoming-goods:manage')
    expect(hasEffectivePermission(UserSystemRole.TENANT_STAFF, grants, IG, AppAction.READ)).toBe(true)
  })

  // core#516: Der Dialog bietet nur Pakete an, deren Grants der Admin selbst besitzt, und der
  // Escalation-Guard prüft dasselbe. Ein Grant, den nicht einmal der Owner hat, macht das ganze
  // Paket für jeden unvergebbar — so lag `zeit-auswertung` monatelang unbemerkt brach.
  it('ein Owner besitzt jeden Grant jedes Bundles selbst', () => {
    for (const bundle of CapabilityBundles) {
      for (const grant of bundle.grants) {
        const parsed = parseGrant(grant)
        expect(parsed, `${bundle.id}: ${grant}`).not.toBeNull()
        if (!parsed) continue
        expect(
          hasEffectivePermission(UserSystemRole.TENANT_OWNER, [], parsed.resource, parsed.action),
          `${bundle.id}: ${grant}`,
        ).toBe(true)
      }
    }
  })

  it('tagesabschluss-kennzahlen gibt STAFF die Berichte zurück, die Ereignisse nicht', () => {
    const grants = expandBundles(['tagesabschluss-kennzahlen'])
    expect(grants).toEqual(['grant:business-day-reports:read'])
    const can = (resource: AppResource) =>
      hasEffectivePermission(UserSystemRole.TENANT_STAFF, grants, resource, AppAction.READ)
    expect(can(AppResource.BUSINESS_DAY_REPORTS)).toBe(true)
    expect(can(AppResource.BUSINESS_DAY_REPORT_EVENTS)).toBe(false)
  })

  it('zeiterfassung vergibt nur die Korrektur der Arbeitszeiten, keine Kennzahlen', () => {
    expect(expandBundles(['zeiterfassung'])).toEqual(['grant:working-times:update'])
  })

  it('expandBundles dedupliziert über Bundles hinweg + ignoriert Unbekanntes', () => {
    const grants = expandBundles(['wareneingang', 'inventur-bestand', 'gibt-es-nicht'])
    const stock = grants.filter(x => x === 'grant:stock-levels:read')
    expect(stock).toHaveLength(1)
  })
})

// panary/panary-core#329: Der Print-Server-HTTP-Pfad behandelt ein Geraet ab jetzt nach der
// Rolle, die sein Schluessel wirklich traegt. Damit dabei kein heute druckendes Geraet den
// Bondruck verliert, brauchen ALLE vier DEVICE_*-Rollen das Recht — TABLET und KIOSK hatten
// es bis dahin nicht, sie druckten nur ueber den Fallback-Bug.
describe('PRINT_SERVER — Druckrecht der Geraeterollen', () => {
  const canPrint = (role: UserSystemRole | undefined): boolean =>
    hasEffectivePermission(role, undefined, AppResource.PRINT_SERVER, AppAction.CREATE)

  it.each([
    UserSystemRole.DEVICE_POS,
    UserSystemRole.DEVICE_KDS,
    UserSystemRole.DEVICE_TABLET,
    UserSystemRole.DEVICE_KIOSK,
  ])('%s darf drucken', role => {
    expect(canPrint(role)).toBe(true)
  })

  it('TENANT_STAFF darf NICHT drucken — der Negativfall, an dem der Sichttest die echte Rolle nachweist', () => {
    expect(canPrint(UserSystemRole.TENANT_STAFF)).toBe(false)
  })

  it('ohne Rolle kein Druckrecht (Schluessel ohne role erbt nichts)', () => {
    expect(canPrint(undefined)).toBe(false)
  })

  it('das Druckrecht bleibt CREATE — Start/Stop (MANAGE) gehoert keiner Geraeterolle', () => {
    // `roleRuleMatches` akzeptiert nur die exakte Aktion oder MANAGE. Ein versehentliches
    // MANAGE in der Matrix gaebe jedem Geraet auch /start, /stop und /restart.
    for (const role of [
      UserSystemRole.DEVICE_POS,
      UserSystemRole.DEVICE_KDS,
      UserSystemRole.DEVICE_TABLET,
      UserSystemRole.DEVICE_KIOSK,
    ]) {
      expect(hasEffectivePermission(role, undefined, AppResource.PRINT_SERVER, AppAction.MANAGE)).toBe(false)
      expect(hasEffectivePermission(role, undefined, AppResource.PRINT_SERVER, AppAction.UPDATE)).toBe(false)
    }
  })
})

// panary/panary-core#1612: Nur die Geräterollen, die einen Update-fähigen POS-Client fahren, melden ihren Update-Status.
// KDS (eigene App, bisher ohne Updater) und KIOSK (kein Gerätetyp ergibt die Rolle) bekommen das Recht nicht.
describe('DEVICE_UPDATE_STATUS — Meldung des Update-Status an den Edge', () => {
  const canReport = (role: UserSystemRole | undefined, action: AppAction = AppAction.CREATE): boolean =>
    hasEffectivePermission(role, undefined, AppResource.DEVICE_UPDATE_STATUS, action)

  it.each([UserSystemRole.DEVICE_POS, UserSystemRole.DEVICE_TABLET])('%s darf melden', role => {
    expect(canReport(role)).toBe(true)
  })

  it.each([
    UserSystemRole.DEVICE_KDS,
    UserSystemRole.DEVICE_KIOSK,
    UserSystemRole.TENANT_STAFF,
    UserSystemRole.TENANT_TECHNICIAN,
    undefined,
  ])('%s darf NICHT melden', role => {
    expect(canReport(role)).toBe(false)
  })

  it('das Recht bleibt CREATE — lesen, ändern oder löschen darf keine Geräterolle', () => {
    for (const role of [UserSystemRole.DEVICE_POS, UserSystemRole.DEVICE_TABLET]) {
      for (const action of [AppAction.READ, AppAction.UPDATE, AppAction.DELETE, AppAction.MANAGE]) {
        expect(canReport(role, action)).toBe(false)
      }
    }
  })
})
