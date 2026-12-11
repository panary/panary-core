// Rollen-Kreise, die am POS-Terminal per PIN eine Freigabe erteilen duerfen —
// Single Source of Truth fuer die drei Notfall-/Freigabe-Dialoge, die vorher
// jeweils ihre eigene lokale Kopie hielten (Entkoppeln, Storno,
// Kassen-Eroeffnung).
//
// Warum hier und nicht in der jeweiligen Komponente: Die Geraete-Zuweisung
// (PNRY-FEAT-DEVICE-ASSIGNMENT-001, @panary/devices/domain,
// device-access-mode.ts) schraenkt `users.find` auf einem zugewiesenen Geraet
// ein. Genau diese Rollen muessen davon ausgenommen bleiben, sonst sperrt sich
// ein zugewiesenes Geraet selbst aus — das Entkoppeln waere unwiderruflich
// blockiert. Der Invarianten-Test in
// apps/api-edge/src/hooks/device-access-exempt-roles.spec.ts lockt
// `DEVICE_ACCESS_EXEMPT_ROLES ⊇ POS_AUTHORIZING_ROLES`; das funktioniert nur,
// wenn die Rollenkreise an einer Stelle stehen, die beide Seiten sehen.

import { UserSystemRole } from './user.schema'

/**
 * Rollen, deren PIN das Entkoppeln eines Geraets freigibt.
 * (Spiegel des Backend-Verhaltens; der Dialog prueft die Rueckgabe zusaetzlich.)
 */
export const UNPAIR_ALLOWED_ROLES: ReadonlySet<string> = new Set<string>([
  UserSystemRole.TENANT_OWNER,
  UserSystemRole.TENANT_MANAGER,
  UserSystemRole.TENANT_TECHNICIAN,
])

/** Rollen, deren PIN einen Storno am POS freigibt. */
export const ORDER_CANCEL_AUTHORIZING_ROLES: ReadonlySet<string> = new Set<string>([
  UserSystemRole.TENANT_OWNER,
  UserSystemRole.TENANT_MANAGER,
])

/**
 * Rollen, deren PIN eine Kassenlade fuer einen Mitarbeiter eroeffnet bzw. den
 * Kassenabschluss freigibt. Spiegel von `PRIVILEGED_CASH_SESSION_ROLES`
 * (apps/api-edge/src/hooks/restrict-cash-session-to-owner.hook.ts) — dort liegt
 * die durchsetzende Kopie, hier die fuer den Client sichtbare.
 */
export const CASH_SESSION_AUTHORIZING_ROLES: ReadonlySet<string> = new Set<string>([
  UserSystemRole.PLATFORM_OWNER,
  UserSystemRole.PLATFORM_ADMIN,
  UserSystemRole.PLATFORM_SUPPORT,
  UserSystemRole.TENANT_OWNER,
  UserSystemRole.TENANT_MANAGER,
  UserSystemRole.TENANT_TECHNICIAN,
])

/**
 * Rollen, deren PIN ein lange offline gewesenes Geraet regulaer wieder
 * freigibt (panary/panary-core#325).
 *
 * Deckungsgleich mit `UNPAIR_ALLOWED_ROLES`, aber bewusst ein eigener Name:
 * Die beiden Kreise beantworten verschiedene Fragen und duerfen sich spaeter
 * unabhaengig bewegen. Eine Kopie ist hier billiger als eine Kopplung, die
 * niemand bemerkt, wenn einer der beiden Kreise wandert.
 *
 * 🚨 Der Kreis ist NICHT die einzige Tuer. Faellt die Freigabe auf einen
 * Mitarbeiter ohne Leitungsrolle zurueck, gibt dessen PIN das Geraet trotzdem
 * frei — als Notfreigabe, mit `AuditSeverity.ALERT` im Audit-Trail. Grund:
 * Nach Betriebsferien steht morgens um sechs jemand vor dem Terminal, der
 * keine Leitungs-PIN hat. Ein Terminal, das dann stehen bleibt, kostet einen
 * Betriebstag — und die Abfrage schuetzt ohnehin nicht gegen jemanden, der
 * Geraet UND eine gueltige PIN hat. Dafuer ist `active: false` der Weg.
 */
export const DEVICE_REVERIFY_AUTHORIZING_ROLES: ReadonlySet<string> = new Set<string>([
  UserSystemRole.TENANT_OWNER,
  UserSystemRole.TENANT_MANAGER,
  UserSystemRole.TENANT_TECHNICIAN,
])

/**
 * Rollen, deren PIN am Kiosk-Terminal den Notausgang oeffnet: Terminal beenden,
 * Fenstermodus, Kiosk-Modus des Geraets schalten (panary/panary-core#1188).
 *
 * Bewusst ohne `tenant:manager`, obwohl er entkoppeln darf: Das versehentliche
 * Schliessen im Laden soll gerade nicht von der Schichtleitung aus gehen.
 * Plattform-Rollen fehlen, weil Fernzugriff nicht am Geraet stattfindet.
 */
export const KIOSK_EXIT_ALLOWED_ROLES: ReadonlySet<string> = new Set<string>([
  UserSystemRole.TENANT_OWNER,
  UserSystemRole.TENANT_TECHNICIAN,
])

/**
 * Rollen, die am POS-Terminal manuell nach Updates suchen und ein gefundenes Update aus den Einstellungen
 * installieren dürfen (panary/panary-core#1611).
 *
 * Bewusst **nicht** Teil von `POS_AUTHORIZING_ROLES`: Das ist keine PIN-Freigabe, sondern eine Sichtbarkeitsfrage
 * der Oberfläche. Das Update ist signiert, und auf dem Login-Bildschirm darf ohnehin jeder ein gefundenes Update
 * installieren. Die Sperre schützt vor versehentlichem Bedienen, nicht vor Absicht. Granulare `grant:`-Rechte
 * wertet das POS-Frontend heute nicht aus, daher ein Rollen-Set nach dem Muster von `UNPAIR_ALLOWED_ROLES`.
 */
export const UPDATE_CHECK_ALLOWED_ROLES: ReadonlySet<string> = new Set<string>([
  UserSystemRole.TENANT_OWNER,
  UserSystemRole.TENANT_MANAGER,
  UserSystemRole.TENANT_TECHNICIAN,
])

/**
 * Vereinigung aller Freigabe-Kreise: jeder Personenkreis, der an einem POS
 * per PIN etwas autorisieren koennen muss — unabhaengig davon, ob das Geraet
 * einem Mitarbeiter zugewiesen ist.
 */
export const POS_AUTHORIZING_ROLES: ReadonlySet<string> = new Set<string>([
  ...UNPAIR_ALLOWED_ROLES,
  ...ORDER_CANCEL_AUTHORIZING_ROLES,
  ...CASH_SESSION_AUTHORIZING_ROLES,
  ...DEVICE_REVERIFY_AUTHORIZING_ROLES,
  ...KIOSK_EXIT_ALLOWED_ROLES,
])
