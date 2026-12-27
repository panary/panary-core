import { AppAction, AppResource } from './permissions'
import { RolePermissions, type PermissionRule } from './roles.matrix'
import { UserSystemRole } from './user.schema'

/**
 * Helfer: Prüft, ob für eine Rolle/Resource eine bestimmte Aktion erlaubt ist.
 * Akzeptiert sowohl MANAGE (deckt alles ab) als auch einzelne Aktionen.
 */
function roleCan(role: UserSystemRole, resource: AppResource, action: AppAction): boolean {
  const rules = RolePermissions[role]
  for (const rule of rules) {
    if (typeof rule === 'string') continue
    if (rule.resource !== resource) continue
    const actions = Array.isArray(rule.action) ? rule.action : [rule.action]
    if (actions.includes(AppAction.MANAGE)) return true
    if (actions.includes(action)) return true
  }
  return false
}

/**
 * Helfer: Liefert die Liste aller erlaubten Aktionen einer Rolle auf einer Resource
 * (MANAGE wird zu allen 4 CRUD-Aktionen expandiert).
 */
function roleActions(role: UserSystemRole, resource: AppResource): AppAction[] {
  const result = new Set<AppAction>()
  for (const rule of RolePermissions[role]) {
    if (typeof rule === 'string') continue
    if (rule.resource !== resource) continue
    const actions = Array.isArray(rule.action) ? rule.action : [rule.action]
    for (const a of actions) {
      if (a === AppAction.MANAGE) {
        result.add(AppAction.CREATE)
        result.add(AppAction.READ)
        result.add(AppAction.UPDATE)
        result.add(AppAction.DELETE)
      } else {
        result.add(a)
      }
    }
  }
  return [...result]
}

describe('RolePermissions — Phase 6 (BRAND + RESERVATION)', () => {
  const newResources: AppResource[] = [
    AppResource.BRANDS,
    AppResource.RESERVATIONS,
    AppResource.RESERVATION_TABLES,
    AppResource.RESERVABLE_SLOTS,
  ]

  describe('TENANT_OWNER — voller CRUD auf allen 4 neuen Resources', () => {
    for (const resource of newResources) {
      it(`hat CREATE+READ+UPDATE+DELETE auf ${resource}`, () => {
        const actions = roleActions(UserSystemRole.TENANT_OWNER, resource)
        expect(actions).toEqual(
          expect.arrayContaining([AppAction.CREATE, AppAction.READ, AppAction.UPDATE, AppAction.DELETE]),
        )
      })
    }
  })

  describe('TENANT_MANAGER — voller CRUD auf allen 4 neuen Resources', () => {
    for (const resource of newResources) {
      it(`hat CREATE+READ+UPDATE+DELETE auf ${resource}`, () => {
        const actions = roleActions(UserSystemRole.TENANT_MANAGER, resource)
        expect(actions).toEqual(
          expect.arrayContaining([AppAction.CREATE, AppAction.READ, AppAction.UPDATE, AppAction.DELETE]),
        )
      })
    }
  })

  describe('TENANT_STAFF — reduzierter Scope (Reservation operativ, Brand/Tables/Slots nur READ)', () => {
    it('hat NUR READ auf BRANDS', () => {
      const actions = roleActions(UserSystemRole.TENANT_STAFF, AppResource.BRANDS)
      expect(actions).toEqual([AppAction.READ])
    })

    it('hat READ + UPDATE auf RESERVATIONS (Status-Setzen)', () => {
      const actions = roleActions(UserSystemRole.TENANT_STAFF, AppResource.RESERVATIONS)
      expect(actions).toEqual(expect.arrayContaining([AppAction.READ, AppAction.UPDATE]))
    })

    it('hat KEIN CREATE auf RESERVATIONS', () => {
      expect(roleCan(UserSystemRole.TENANT_STAFF, AppResource.RESERVATIONS, AppAction.CREATE)).toBe(false)
    })

    it('hat KEIN DELETE auf RESERVATIONS', () => {
      expect(roleCan(UserSystemRole.TENANT_STAFF, AppResource.RESERVATIONS, AppAction.DELETE)).toBe(false)
    })

    it('hat NUR READ auf RESERVATION_TABLES', () => {
      const actions = roleActions(UserSystemRole.TENANT_STAFF, AppResource.RESERVATION_TABLES)
      expect(actions).toEqual([AppAction.READ])
    })

    it('hat NUR READ auf RESERVABLE_SLOTS', () => {
      const actions = roleActions(UserSystemRole.TENANT_STAFF, AppResource.RESERVABLE_SLOTS)
      expect(actions).toEqual([AppAction.READ])
    })
  })

  describe('PLATFORM_ADMIN — voller CRUD auf allen 4 neuen Resources', () => {
    for (const resource of newResources) {
      it(`hat CREATE+READ+UPDATE+DELETE auf ${resource}`, () => {
        const actions = roleActions(UserSystemRole.PLATFORM_ADMIN, resource)
        expect(actions).toEqual(
          expect.arrayContaining([AppAction.CREATE, AppAction.READ, AppAction.UPDATE, AppAction.DELETE]),
        )
      })
    }
  })

  describe('PLATFORM_SUPPORT — READ auf BRANDS für Diagnose-Sicht', () => {
    it('hat READ auf BRANDS', () => {
      expect(roleCan(UserSystemRole.PLATFORM_SUPPORT, AppResource.BRANDS, AppAction.READ)).toBe(true)
    })

    it('hat KEIN CREATE auf BRANDS', () => {
      expect(roleCan(UserSystemRole.PLATFORM_SUPPORT, AppResource.BRANDS, AppAction.CREATE)).toBe(false)
    })
  })

  describe('Regression: bestehende Matrix-Einträge unverändert', () => {
    it('TENANT_OWNER hat MANAGE auf USERS', () => {
      const rules = RolePermissions[UserSystemRole.TENANT_OWNER] as PermissionRule[]
      expect(rules).toEqual(
        expect.arrayContaining([expect.objectContaining({ resource: AppResource.USERS, action: AppAction.MANAGE })]),
      )
    })

    it('TENANT_STAFF hat READ + CREATE auf ORDERS', () => {
      expect(roleCan(UserSystemRole.TENANT_STAFF, AppResource.ORDERS, AppAction.READ)).toBe(true)
      expect(roleCan(UserSystemRole.TENANT_STAFF, AppResource.ORDERS, AppAction.CREATE)).toBe(true)
    })

    it('TENANT_OWNER hat CREATE + READ auf STOREFRONT_PUBLISH', () => {
      expect(roleCan(UserSystemRole.TENANT_OWNER, AppResource.STOREFRONT_PUBLISH, AppAction.CREATE)).toBe(true)
      expect(roleCan(UserSystemRole.TENANT_OWNER, AppResource.STOREFRONT_PUBLISH, AppAction.READ)).toBe(true)
    })

    it('TENANT_OWNER + TENANT_MANAGER haben CREATE auf STOREFRONT_PUBLISH_BRAND + ROLLBACK, STAFF nicht', () => {
      for (const role of [UserSystemRole.TENANT_OWNER, UserSystemRole.TENANT_MANAGER]) {
        expect(roleCan(role, AppResource.STOREFRONT_PUBLISH_BRAND, AppAction.CREATE)).toBe(true)
        expect(roleCan(role, AppResource.STOREFRONT_PUBLISH_ROLLBACK, AppAction.CREATE)).toBe(true)
      }
      expect(roleCan(UserSystemRole.TENANT_STAFF, AppResource.STOREFRONT_PUBLISH_BRAND, AppAction.CREATE)).toBe(false)
      expect(roleCan(UserSystemRole.TENANT_STAFF, AppResource.STOREFRONT_PUBLISH_ROLLBACK, AppAction.CREATE)).toBe(
        false,
      )
    })

    // panary/panary-core#437: ohne Eintrag lieferte authorize() jeder Tenant-Rolle 403,
    // der Versionsverlauf im Storefront-Editor blieb still leer.
    it('STOREFRONT_PUBLISH_META: READ fuer OWNER/MANAGER/ADMIN/SUPPORT, sonst niemand', () => {
      for (const role of [
        UserSystemRole.PLATFORM_ADMIN,
        UserSystemRole.PLATFORM_SUPPORT,
        UserSystemRole.TENANT_OWNER,
        UserSystemRole.TENANT_MANAGER,
      ]) {
        expect(roleCan(role, AppResource.STOREFRONT_PUBLISH_META, AppAction.READ)).toBe(true)
      }
      for (const role of [
        UserSystemRole.TENANT_STAFF,
        UserSystemRole.TENANT_TECHNICIAN,
        UserSystemRole.DEVICE_POS,
        UserSystemRole.DEVICE_KDS,
        UserSystemRole.DEVICE_TABLET,
        UserSystemRole.DEVICE_KIOSK,
      ]) {
        expect(roleCan(role, AppResource.STOREFRONT_PUBLISH_META, AppAction.READ)).toBe(false)
      }
    })

    it('STOREFRONT_PUBLISH_META: kein Schreibrecht fuer Tenant- und Plattform-Rollen (ausser OWNER-Bypass)', () => {
      const writers = Object.values(UserSystemRole).filter(role => role !== UserSystemRole.PLATFORM_OWNER)
      for (const role of writers) {
        for (const action of [AppAction.CREATE, AppAction.UPDATE, AppAction.DELETE]) {
          expect(roleCan(role, AppResource.STOREFRONT_PUBLISH_META, action)).toBe(false)
        }
      }
    })
  })

  // panary/panary-core#1511: mit Flag storefrontDraftSeparation liest die Vorschau den Entwurf nur mit Token.
  // Support darf es erzeugen (Entscheidung 2026-11-20), Mitarbeiter und Geraete bewusst nicht.
  describe('STOREFRONT_PREVIEW_TOKEN — Vorschau mit Entwurf', () => {
    it('CREATE fuer ADMIN/SUPPORT/OWNER/MANAGER', () => {
      for (const role of [
        UserSystemRole.PLATFORM_ADMIN,
        UserSystemRole.PLATFORM_SUPPORT,
        UserSystemRole.TENANT_OWNER,
        UserSystemRole.TENANT_MANAGER,
      ]) {
        expect(roleActions(role, AppResource.STOREFRONT_PREVIEW_TOKEN)).toEqual([AppAction.CREATE])
      }
    })

    it('TENANT_STAFF, Techniker und Geraete haben keinen Zugriff', () => {
      for (const role of [
        UserSystemRole.TENANT_STAFF,
        UserSystemRole.TENANT_TECHNICIAN,
        UserSystemRole.DEVICE_POS,
        UserSystemRole.DEVICE_KDS,
        UserSystemRole.DEVICE_TABLET,
        UserSystemRole.DEVICE_KIOSK,
      ]) {
        expect(roleCan(role, AppResource.STOREFRONT_PREVIEW_TOKEN, AppAction.CREATE)).toBe(false)
      }
    })
  })

  // panary/panary-core#1514 (panary/panary-cloud#2244): Die Cloud-Route /storefront verlangt STOREFRONT_PAGES, und die
  // Übersicht lädt STOREFRONT_CONFIG (ohne sie bleibt die Vorschau-Karte leer). Support liest beides, schreibt nichts.
  describe('PLATFORM_SUPPORT — Storefront-Bereich lesen', () => {
    for (const resource of [AppResource.STOREFRONT_PAGES, AppResource.STOREFRONT_CONFIG]) {
      it(`nur READ auf ${resource}`, () => {
        expect(roleActions(UserSystemRole.PLATFORM_SUPPORT, resource)).toEqual([AppAction.READ])
      })
    }

    it('kein Schreibrecht auf Seiten und Config', () => {
      for (const resource of [AppResource.STOREFRONT_PAGES, AppResource.STOREFRONT_CONFIG]) {
        for (const action of [AppAction.CREATE, AppAction.UPDATE, AppAction.DELETE]) {
          expect(roleCan(UserSystemRole.PLATFORM_SUPPORT, resource, action)).toBe(false)
        }
      }
    })
  })

  // panary/panary-core#1516 (panary/panary-cloud#2253): Ohne LOCATIONS READ lädt die Admin-Oberfläche unter Fernzugriff
  // keine Filialen — der Kopf bietet keine an, und /storefront zeigt „keine Filiale freigegeben“.
  describe('PLATFORM_SUPPORT — Filialen lesen', () => {
    it('nur READ auf locations', () => {
      expect(roleActions(UserSystemRole.PLATFORM_SUPPORT, AppResource.LOCATIONS)).toEqual([AppAction.READ])
    })

    it('kein Schreibrecht auf locations', () => {
      for (const action of [AppAction.CREATE, AppAction.UPDATE, AppAction.DELETE]) {
        expect(roleCan(UserSystemRole.PLATFORM_SUPPORT, AppResource.LOCATIONS, action)).toBe(false)
      }
    })
  })

  describe('TENANT_GRANTS — Fernzugriff freigeben nur der Inhaber (core#1500)', () => {
    const platformRoles = [
      UserSystemRole.PLATFORM_OWNER,
      UserSystemRole.PLATFORM_ADMIN,
      UserSystemRole.PLATFORM_SUPPORT,
    ]

    for (const role of platformRoles) {
      it(`${role} hat nur READ auf tenant-grants`, () => {
        expect(roleActions(role, AppResource.TENANT_GRANTS)).toEqual([AppAction.READ])
      })
    }

    it('TENANT_OWNER behält MANAGE auf tenant-grants', () => {
      expect(
        RolePermissions[UserSystemRole.TENANT_OWNER].some(
          rule =>
            typeof rule !== 'string' && rule.resource === AppResource.TENANT_GRANTS && rule.action === AppAction.MANAGE,
        ),
      ).toBe(true)
    })
  })

  describe('PLATFORM_USERS — Plattform-Personal-Anlage', () => {
    it('PLATFORM_OWNER hat MANAGE', () => {
      expect(roleCan(UserSystemRole.PLATFORM_OWNER, AppResource.PLATFORM_USERS, AppAction.CREATE)).toBe(true)
      expect(roleCan(UserSystemRole.PLATFORM_OWNER, AppResource.PLATFORM_USERS, AppAction.DELETE)).toBe(true)
    })

    it('PLATFORM_ADMIN hat genau CREATE (Runtime-Gate via platform-config), kein UPDATE/DELETE', () => {
      expect(roleActions(UserSystemRole.PLATFORM_ADMIN, AppResource.PLATFORM_USERS)).toEqual([AppAction.CREATE])
    })

    it('PLATFORM_SUPPORT und Tenant-Rollen haben keinerlei Zugriff', () => {
      const blockedRoles = [
        UserSystemRole.PLATFORM_SUPPORT,
        UserSystemRole.TENANT_OWNER,
        UserSystemRole.TENANT_MANAGER,
        UserSystemRole.TENANT_STAFF,
      ]
      for (const role of blockedRoles) {
        expect(roleActions(role, AppResource.PLATFORM_USERS)).toEqual([])
      }
    })
  })
})

describe('RolePermissions — MEAL_SETTLEMENTS (Sammelabrechnung offener Personalessen)', () => {
  const allowedRoles = [UserSystemRole.TENANT_OWNER, UserSystemRole.TENANT_MANAGER, UserSystemRole.TENANT_TECHNICIAN]

  for (const role of allowedRoles) {
    it(`${role} hat genau READ + CREATE`, () => {
      expect(roleActions(role, AppResource.MEAL_SETTLEMENTS).sort()).toEqual([AppAction.CREATE, AppAction.READ].sort())
    })

    // Append-only: der Beleg wird nie geaendert oder geloescht, Korrektur laeuft
    // ueber eine Gegenbuchung. MANAGE waere hier still eine Zusagen-Aufweichung.
    it(`${role} hat KEIN UPDATE und KEIN DELETE`, () => {
      expect(roleCan(role, AppResource.MEAL_SETTLEMENTS, AppAction.UPDATE)).toBe(false)
      expect(roleCan(role, AppResource.MEAL_SETTLEMENTS, AppAction.DELETE)).toBe(false)
    })
  }

  // Die Offen-Sicht zeigt die Verzehrhistorie aller Kollegen mit Namen und
  // Betraegen — Mitbestimmung/Datenschutz, siehe panary-cloud
  // docs/domains/personalessen-abrechnung-plan.md §4.7.
  it('TENANT_STAFF hat keinerlei Zugriff', () => {
    expect(roleActions(UserSystemRole.TENANT_STAFF, AppResource.MEAL_SETTLEMENTS)).toEqual([])
  })

  // Z1-Prüfer (§ 147 Abs. 6 AO, panary/panary-core#1658): genau READ, alles Buchende bleibt 403.
  it('TENANT_AUDITOR hat an MEAL_SETTLEMENTS genau READ', () => {
    expect(roleActions(UserSystemRole.TENANT_AUDITOR, AppResource.MEAL_SETTLEMENTS)).toEqual([AppAction.READ])
    for (const action of [AppAction.CREATE, AppAction.UPDATE, AppAction.DELETE, AppAction.MANAGE]) {
      expect(roleCan(UserSystemRole.TENANT_AUDITOR, AppResource.MEAL_SETTLEMENTS, action), action).toBe(false)
    }
  })

  it('TENANT_AUDITOR hat nirgends ein Schreibrecht und kein USERS-Recht', () => {
    for (const resource of Object.values(AppResource)) {
      const actions = roleActions(UserSystemRole.TENANT_AUDITOR, resource)
      // Selbstverwaltung (Passkeys, Benachrichtigungen) ist gewollt, alles andere nur lesend.
      const selfService: AppResource[] = [
        AppResource.WEBAUTHN_CREDENTIALS,
        AppResource.WEBAUTHN_REGISTRATION,
        AppResource.NOTIFICATIONS,
        AppResource.NOTIFICATION_PREFERENCES,
        AppResource.USER_PREFERENCES,
      ]
      if (selfService.includes(resource)) continue
      expect(
        actions.filter(a => a !== AppAction.READ),
        resource,
      ).toEqual([])
    }
    expect(roleActions(UserSystemRole.TENANT_AUDITOR, AppResource.USERS)).toEqual([])
    expect(roleCan(UserSystemRole.TENANT_AUDITOR, AppResource.TENANT_SETTINGS, AppAction.UPDATE)).toBe(false)
    expect(roleCan(UserSystemRole.TENANT_AUDITOR, AppResource.ORDERS, AppAction.READ)).toBe(false)
  })

  // panary/panary-core#1660: Startseite und eigene Einstellungen nach der Anmeldung, nichts Buchendes dazu.
  it('TENANT_AUDITOR liest Ankuendigungen und verwaltet die eigenen Einstellungen', () => {
    expect(roleActions(UserSystemRole.TENANT_AUDITOR, AppResource.ANNOUNCEMENTS)).toEqual([AppAction.READ])
    expect(roleCan(UserSystemRole.TENANT_AUDITOR, AppResource.USER_PREFERENCES, AppAction.READ)).toBe(true)
    expect(roleCan(UserSystemRole.TENANT_AUDITOR, AppResource.USER_PREFERENCES, AppAction.UPDATE)).toBe(true)
    // Pflege der Ankuendigungen bleibt bei Owner/Admin, die Plattform-Variante der Einstellungen ist Plattform-Sache.
    for (const action of [AppAction.CREATE, AppAction.UPDATE, AppAction.DELETE, AppAction.MANAGE]) {
      expect(roleCan(UserSystemRole.TENANT_AUDITOR, AppResource.ANNOUNCEMENTS, action), action).toBe(false)
    }
    expect(roleActions(UserSystemRole.TENANT_AUDITOR, AppResource.PLATFORM_USER_PREFERENCES)).toEqual([])
  })

  it('Platform- und Geraete-Rollen haben keinerlei Zugriff', () => {
    const blockedRoles = [
      UserSystemRole.PLATFORM_ADMIN,
      UserSystemRole.PLATFORM_SUPPORT,
      UserSystemRole.DEVICE_POS,
      UserSystemRole.DEVICE_TABLET,
    ]
    for (const role of blockedRoles) {
      expect(roleActions(role, AppResource.MEAL_SETTLEMENTS)).toEqual([])
    }
  })
})

/**
 * Melderegister fuer die Kassenmeldung nach § 146a Abs. 4 AO.
 *
 * Das Register fuehrt die MELDESICHT — inklusive Kassen anderer Hersteller,
 * die Panary nie sieht (Bruttomethode). Es traegt Steuer- und
 * Geraetestammdaten, deshalb ist der Zugriff enger als bei `DEVICES`.
 */
describe('RolePermissions — FISCAL_DEVICES (§ 146a Abs. 4 AO)', () => {
  it('TENANT_OWNER darf voll verwalten — er verantwortet die Meldung', () => {
    expect(roleActions(UserSystemRole.TENANT_OWNER, AppResource.FISCAL_DEVICES).sort()).toEqual(
      [AppAction.CREATE, AppAction.DELETE, AppAction.READ, AppAction.UPDATE].sort(),
    )
  })

  it('TENANT_TECHNICIAN darf voll verwalten — er kennt Serien- und TSE-Nummern', () => {
    expect(roleCan(UserSystemRole.TENANT_TECHNICIAN, AppResource.FISCAL_DEVICES, AppAction.UPDATE)).toBe(true)
    expect(roleCan(UserSystemRole.TENANT_TECHNICIAN, AppResource.FISCAL_DEVICES, AppAction.DELETE)).toBe(true)
  })

  it('TENANT_MANAGER darf pflegen, aber NICHT loeschen', () => {
    // Ein ausser Betrieb genommenes Geraet wird abgemeldet, nicht entfernt —
    // die Meldehistorie muss nachvollziehbar bleiben.
    expect(roleActions(UserSystemRole.TENANT_MANAGER, AppResource.FISCAL_DEVICES).sort()).toEqual(
      [AppAction.CREATE, AppAction.READ, AppAction.UPDATE].sort(),
    )
    expect(roleCan(UserSystemRole.TENANT_MANAGER, AppResource.FISCAL_DEVICES, AppAction.DELETE)).toBe(false)
  })

  it('TENANT_STAFF hat keinerlei Zugriff', () => {
    // Kein betrieblicher Anlass, und der Datensatz traegt die Steuernummer.
    expect(roleActions(UserSystemRole.TENANT_STAFF, AppResource.FISCAL_DEVICES)).toEqual([])
  })

  it('Geraete-Rollen haben keinerlei Zugriff', () => {
    for (const role of [UserSystemRole.DEVICE_POS, UserSystemRole.DEVICE_KDS, UserSystemRole.DEVICE_TABLET]) {
      expect(roleActions(role, AppResource.FISCAL_DEVICES)).toEqual([])
    }
  })
})

/**
 * Entprellungs-Marker der Ueberlaengen-Eskalation (panary-cloud ADR 0046).
 *
 * Geschrieben wird ausschliesslich intern vom Sweep. Extern ist der Marker
 * READ-only — ein zuruecksetzbarer Marker waere eine stumme Abschaltung der
 * Eskalation, und zwar durch genau die Rolle, die eskaliert werden soll.
 */
describe('RolePermissions — BUSINESS_DAY_OVERDUE_NOTICES', () => {
  it('gibt Owner, Manager und Techniker READ — sie sind die Eskalations-Empfaenger', () => {
    for (const role of [UserSystemRole.TENANT_OWNER, UserSystemRole.TENANT_MANAGER, UserSystemRole.TENANT_TECHNICIAN]) {
      expect(roleCan(role, AppResource.BUSINESS_DAY_OVERDUE_NOTICES, AppAction.READ), role).toBe(true)
    }
  })

  it('gibt niemandem einen Schreibzugriff — auch nicht dem Owner', () => {
    for (const role of Object.values(UserSystemRole)) {
      for (const action of [AppAction.CREATE, AppAction.UPDATE, AppAction.DELETE]) {
        expect(roleCan(role, AppResource.BUSINESS_DAY_OVERDUE_NOTICES, action), `${role}/${action}`).toBe(false)
      }
    }
  })

  it('TENANT_STAFF hat keinerlei Zugriff', () => {
    // Der Marker sagt aus, ob und wann die LEITUNG eskaliert wurde.
    expect(roleActions(UserSystemRole.TENANT_STAFF, AppResource.BUSINESS_DAY_OVERDUE_NOTICES)).toEqual([])
  })
})

/**
 * Tagesabschluss-Kennzahlen (core#501): Tagesumsatz, Netto, Personalquote und
 * Wareneinsatz sind Leitungsinformation. STAFF liest sie nicht mehr ueber die
 * Matrix, nur noch ueber einen ausdruecklichen Grant (Bundle `tagesabschluss-kennzahlen`, core#516).
 * Der Geschaeftstag-Status und die Kassen-Sessions bleiben, der Kassenbetrieb
 * am Edge braucht sie.
 */
describe('RolePermissions — BUSINESS_DAY_REPORTS fuer TENANT_STAFF', () => {
  it('TENANT_STAFF hat keinerlei Zugriff auf Tagesabschluss-Berichte und deren Ereignisse', () => {
    expect(roleActions(UserSystemRole.TENANT_STAFF, AppResource.BUSINESS_DAY_REPORTS)).toEqual([])
    expect(roleActions(UserSystemRole.TENANT_STAFF, AppResource.BUSINESS_DAY_REPORT_EVENTS)).toEqual([])
  })

  it('Owner, Manager und Techniker lesen die Berichte weiterhin', () => {
    for (const role of [UserSystemRole.TENANT_OWNER, UserSystemRole.TENANT_MANAGER, UserSystemRole.TENANT_TECHNICIAN]) {
      expect(roleCan(role, AppResource.BUSINESS_DAY_REPORTS, AppAction.READ), role).toBe(true)
      expect(roleCan(role, AppResource.BUSINESS_DAY_REPORT_EVENTS, AppAction.READ), role).toBe(true)
    }
  })

  it('TENANT_STAFF behaelt Geschaeftstag-Status, Kassen-Sessions und Bestellungen', () => {
    expect(roleActions(UserSystemRole.TENANT_STAFF, AppResource.BUSINESS_DAYS)).toEqual([AppAction.READ])
    expect(roleActions(UserSystemRole.TENANT_STAFF, AppResource.CASH_SESSIONS).sort()).toEqual(
      [AppAction.CREATE, AppAction.READ, AppAction.UPDATE].sort(),
    )
    expect(roleActions(UserSystemRole.TENANT_STAFF, AppResource.ORDERS).sort()).toEqual(
      [AppAction.CREATE, AppAction.READ].sort(),
    )
  })
})

/**
 * Ankuendigungen der Startseite (panary/panary-core#601, panary/panary-cloud#1053).
 *
 * Plattformweiter Cloud-Service ohne tenantId. Ohne Matrix-Eintrag lieferte
 * authorize() jeder Tenant-Rolle 403, und die Startseite bliebe still leer.
 * Die Zielgruppe filtert der Cloud-Service; die Matrix gibt nur das Tor frei.
 */
describe('RolePermissions — ANNOUNCEMENTS', () => {
  it('alle Tenant-Rollen und PLATFORM_SUPPORT duerfen lesen', () => {
    for (const role of [
      UserSystemRole.TENANT_OWNER,
      UserSystemRole.TENANT_MANAGER,
      UserSystemRole.TENANT_STAFF,
      UserSystemRole.TENANT_TECHNICIAN,
      UserSystemRole.PLATFORM_SUPPORT,
    ]) {
      expect(roleActions(role, AppResource.ANNOUNCEMENTS), role).toEqual([AppAction.READ])
    }
  })

  it('PLATFORM_OWNER und PLATFORM_ADMIN pflegen', () => {
    for (const role of [UserSystemRole.PLATFORM_OWNER, UserSystemRole.PLATFORM_ADMIN]) {
      for (const action of [AppAction.READ, AppAction.CREATE, AppAction.UPDATE, AppAction.DELETE]) {
        expect(roleCan(role, AppResource.ANNOUNCEMENTS, action), `${role} ${action}`).toBe(true)
      }
    }
  })

  it('Geraete-Rollen haben keinerlei Zugriff', () => {
    for (const role of [
      UserSystemRole.DEVICE_POS,
      UserSystemRole.DEVICE_KDS,
      UserSystemRole.DEVICE_TABLET,
      UserSystemRole.DEVICE_KIOSK,
    ]) {
      expect(roleActions(role, AppResource.ANNOUNCEMENTS), role).toEqual([])
    }
  })
})

/**
 * Zutaten-Umrechnungsfaktoren (panary/panary-core#1712, Anker panary/panary-cloud#2722).
 *
 * Plattformweite Liste ohne tenantId. Verwalten nur die Plattform-Spitze, lesen auch der
 * Support und die Tenant-Rollen mit Rezeptur-Bezug. Auditor und Geraete haben kein Recht.
 */
describe('RolePermissions — INGREDIENT_CONVERSION_FACTORS', () => {
  it('PLATFORM_OWNER und PLATFORM_ADMIN verwalten', () => {
    for (const role of [UserSystemRole.PLATFORM_OWNER, UserSystemRole.PLATFORM_ADMIN]) {
      for (const action of [AppAction.READ, AppAction.CREATE, AppAction.UPDATE, AppAction.DELETE]) {
        expect(roleCan(role, AppResource.INGREDIENT_CONVERSION_FACTORS, action), `${role} ${action}`).toBe(true)
      }
    }
  })

  it('PLATFORM_SUPPORT und alle Tenant-Rollen ausser dem Auditor lesen nur', () => {
    for (const role of [
      UserSystemRole.PLATFORM_SUPPORT,
      UserSystemRole.TENANT_OWNER,
      UserSystemRole.TENANT_MANAGER,
      UserSystemRole.TENANT_TECHNICIAN,
      UserSystemRole.TENANT_STAFF,
    ]) {
      expect(roleActions(role, AppResource.INGREDIENT_CONVERSION_FACTORS), role).toEqual([AppAction.READ])
      for (const action of [AppAction.CREATE, AppAction.UPDATE, AppAction.DELETE, AppAction.MANAGE]) {
        expect(roleCan(role, AppResource.INGREDIENT_CONVERSION_FACTORS, action), `${role} ${action}`).toBe(false)
      }
    }
  })

  it('TENANT_AUDITOR und Geraete-Rollen haben keinerlei Zugriff', () => {
    for (const role of [
      UserSystemRole.TENANT_AUDITOR,
      UserSystemRole.DEVICE_POS,
      UserSystemRole.DEVICE_KDS,
      UserSystemRole.DEVICE_TABLET,
      UserSystemRole.DEVICE_KIOSK,
    ]) {
      expect(roleActions(role, AppResource.INGREDIENT_CONVERSION_FACTORS), role).toEqual([])
    }
  })
})

/**
 * Öffnungszeiten-Ausnahmen (panary/panary-core#1151, Bug panary/panary-cloud#1476).
 *
 * Ohne Eintrag lieferte die Cloud dem Manager 403, und der Eröffnungs-Assistent
 * zeigte keinen Ruhetag aus einer Ausnahme. Die Daten werden aus holiday-calendars
 * materialisiert, das beide Rollen schon lesen. Schreiben bleibt bei Owner und Techniker.
 */
describe('RolePermissions — OPENING_HOUR_EXCEPTIONS', () => {
  it('TENANT_MANAGER und TENANT_STAFF lesen nur', () => {
    for (const role of [UserSystemRole.TENANT_MANAGER, UserSystemRole.TENANT_STAFF]) {
      expect(roleActions(role, AppResource.OPENING_HOUR_EXCEPTIONS), role).toEqual([AppAction.READ])
    }
  })

  it('TENANT_MANAGER und TENANT_STAFF dürfen weder anlegen noch ändern noch löschen', () => {
    for (const role of [UserSystemRole.TENANT_MANAGER, UserSystemRole.TENANT_STAFF]) {
      for (const action of [AppAction.CREATE, AppAction.UPDATE, AppAction.DELETE]) {
        expect(roleCan(role, AppResource.OPENING_HOUR_EXCEPTIONS, action), `${role} ${action}`).toBe(false)
      }
    }
  })

  it('Owner und Techniker pflegen weiterhin, das POS liest', () => {
    for (const role of [UserSystemRole.TENANT_OWNER, UserSystemRole.TENANT_TECHNICIAN]) {
      for (const action of [AppAction.READ, AppAction.CREATE, AppAction.UPDATE, AppAction.DELETE]) {
        expect(roleCan(role, AppResource.OPENING_HOUR_EXCEPTIONS, action), `${role} ${action}`).toBe(true)
      }
    }
    expect(roleActions(UserSystemRole.DEVICE_POS, AppResource.OPENING_HOUR_EXCEPTIONS)).toEqual([AppAction.READ])
  })
})

/**
 * Perioden-Abschluss des Bestands (panary-cloud ADR 0093): Lesen für die Leitungsrollen, kein Schreiben, kein Staff.
 * Den Abschluss legt der Server an (`provider: undefined`), deshalb hat keine Rolle CREATE/UPDATE/DELETE.
 */
describe('RolePermissions — STOCK_PERIOD_CLOSINGS', () => {
  it('Owner, Techniker und Manager lesen, mehr nicht', () => {
    for (const role of [UserSystemRole.TENANT_OWNER, UserSystemRole.TENANT_TECHNICIAN, UserSystemRole.TENANT_MANAGER]) {
      expect(roleActions(role, AppResource.STOCK_PERIOD_CLOSINGS), role).toEqual([AppAction.READ])
    }
  })

  it('TENANT_STAFF und Geräte haben keinen Zugriff', () => {
    for (const role of [
      UserSystemRole.TENANT_STAFF,
      UserSystemRole.DEVICE_POS,
      UserSystemRole.DEVICE_KDS,
      UserSystemRole.DEVICE_TABLET,
      UserSystemRole.DEVICE_KIOSK,
    ]) {
      expect(roleActions(role, AppResource.STOCK_PERIOD_CLOSINGS), role).toEqual([])
    }
  })
})

// panary/panary-cloud#1859: domain-status und domain-verify mappen intern auf BRANDS, der globale
// secureByDefault prueft aber vorher den rohen Pfad. Ohne eigenen Eintrag bekam der Owner 403.
describe('RolePermissions — DOMAIN_STATUS / DOMAIN_VERIFY folgen BRANDS', () => {
  const roles = Object.values(UserSystemRole)

  it('DOMAIN_STATUS: genau die Rollen mit Leserecht auf BRANDS lesen, und nur lesen', () => {
    for (const role of roles) {
      const expected = roleCan(role, AppResource.BRANDS, AppAction.READ) ? [AppAction.READ] : []
      expect({ role, actions: roleActions(role, AppResource.DOMAIN_STATUS) }).toEqual({ role, actions: expected })
    }
    expect(roleCan(UserSystemRole.TENANT_OWNER, AppResource.DOMAIN_STATUS, AppAction.READ)).toBe(true)
  })

  it('DOMAIN_VERIFY: genau die Rollen, die BRANDS verwalten, legen an, und nur das', () => {
    for (const role of roles) {
      const expected = roleCan(role, AppResource.BRANDS, AppAction.UPDATE) ? [AppAction.CREATE] : []
      expect({ role, actions: roleActions(role, AppResource.DOMAIN_VERIFY) }).toEqual({ role, actions: expected })
    }
    expect(roleCan(UserSystemRole.TENANT_OWNER, AppResource.DOMAIN_VERIFY, AppAction.CREATE)).toBe(true)
    expect(roleCan(UserSystemRole.TENANT_STAFF, AppResource.DOMAIN_VERIFY, AppAction.CREATE)).toBe(false)
  })
})

// panary-cloud#758: Produktbilder. Der Techniker pflegt Produkte und braucht dafuer das Asset-Recht.
describe('RolePermissions — STOREFRONT_ASSET fuer den Techniker', () => {
  it('TENANT_TECHNICIAN darf Assets anlegen, lesen und loeschen, aber nicht aendern', () => {
    expect(roleActions(UserSystemRole.TENANT_TECHNICIAN, AppResource.STOREFRONT_ASSET).sort()).toEqual(
      [AppAction.CREATE, AppAction.DELETE, AppAction.READ].sort(),
    )
    expect(roleCan(UserSystemRole.TENANT_TECHNICIAN, AppResource.STOREFRONT_ASSET, AppAction.UPDATE)).toBe(false)
  })

  it('TENANT_TECHNICIAN hat dasselbe Recht wie TENANT_MANAGER', () => {
    expect(roleActions(UserSystemRole.TENANT_TECHNICIAN, AppResource.STOREFRONT_ASSET).sort()).toEqual(
      roleActions(UserSystemRole.TENANT_MANAGER, AppResource.STOREFRONT_ASSET).sort(),
    )
  })
})
