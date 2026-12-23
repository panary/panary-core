// Anleitung zu einem fehlgeschlagenen Bootstrap (core#1687): aus dem Code der Cloud und seinen Werten wird ein Text,
// der sagt, was zu tun ist. Rein und ohne Angular, damit jede Ursache ohne Browser prüfbar ist.
import { BootstrapFailureKind, type BootstrapFailure, type BootstrapReject } from '@panary/cloud-connection/domain'

export type BootstrapGuidanceAction =
  /** Der Edge versucht es selbst noch einmal; der Anwender muss nichts tun. */
  | 'wait'
  /** Ursache beheben, danach „Erneut versuchen“. */
  | 'retry'
  /** Nur Verbindung zurücksetzen und neu koppeln hilft. */
  | 'repair'

export interface BootstrapGuidanceItem {
  /** Was die Cloud beanstandet hat. */
  title: string
  /** Was der Anwender tun kann. */
  steps: string
  /** Code der Cloud, für den Support; fehlt bei Clouds ohne maschinenlesbare Gründe. */
  code?: string
}

export interface BootstrapGuidance {
  headline: string
  items: BootstrapGuidanceItem[]
  action: BootstrapGuidanceAction
  /** Rohtext der Meldung, wenn die Ursache keine eigene Anleitung hat. */
  rawText?: string
  attempt?: number
  nextRetryAt?: string
  /** Wie viele Ablehnungen es insgesamt gab, wenn mehr gespeichert sind als gezeigt werden. */
  hiddenCount: number
}

const SUPPORT_HINT = 'Exportieren Sie die Support-Logs und melden Sie sich beim Support.'

const SERVICE_LABELS: Readonly<Record<string, string>> = {
  locations: 'Standorte',
  'opening-hour-exceptions': 'Öffnungszeiten-Ausnahmen',
  'product-groups': 'Artikelgruppen',
  products: 'Artikel',
  users: 'Benutzer',
  'corporate-customers': 'Firmenkunden',
  customers: 'Kunden',
  businessdays: 'Geschäftstage',
  orders: 'Bestellungen',
}

export const serviceLabel = (service: string | undefined): string =>
  service ? (SERVICE_LABELS[service] ?? service) : 'Stammdaten'

const text = (params: Record<string, unknown> | undefined, key: string): string | undefined => {
  const value = params?.[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** `2026-12-22` → `22.12.2026`; alles andere bleibt unverändert. */
const germanDate = (value: string | undefined): string | undefined => {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value) : null
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value
}

/**
 * Bezeichnung eines abgelehnten Datensatzes. `name` kommt nur aus `name` oder `title` des Payloads (cloud#2679):
 * Personen-Datensaetze tragen keinen. Dann bleibt die ID, die jede Ablehnung hat, gekuerzt auf das lesbare Ende.
 */
const subject = (name: string | undefined, entityId: string | undefined): string => {
  if (name) return `„${name}“`
  return entityId ? `Datensatz …${entityId.slice(-8)}` : 'dieser Datensatz'
}

const fieldList = (params: Record<string, unknown> | undefined): string => {
  const fields = params?.['fields']
  if (!Array.isArray(fields)) return ''
  return fields
    .map(f => (typeof f === 'string' ? f : (f as { path?: unknown })?.path))
    .filter((f): f is string => typeof f === 'string' && f.length > 0)
    .join(', ')
}

const validationLines = (params: Record<string, unknown> | undefined): string => {
  const fields = params?.['fields']
  if (!Array.isArray(fields)) return ''
  return fields
    .map(f => {
      const entry = f as { path?: unknown; message?: unknown; field?: unknown }
      const name = typeof entry.field === 'string' ? entry.field : typeof entry.path === 'string' ? entry.path : ''
      const message = typeof entry.message === 'string' ? entry.message : ''
      return [name, message].filter(Boolean).join(': ')
    })
    .filter(Boolean)
    .join('; ')
}

/** Eine einzelne Ablehnung der Cloud als Anleitung. Unbekannte oder fehlende Codes zeigen den Rohtext. */
export const explainReject = (reject: BootstrapReject, service?: string): BootstrapGuidanceItem => {
  const p = reject.params
  const name = text(p, 'name')
  const entityId = reject.entityId ?? text(p, 'entityId')
  const what = serviceLabel(text(p, 'service') ?? service)
  const code = reject.code

  switch (code) {
    case 'BUSINESSDAY_OPEN_CONFLICT': {
      const cloudDay = germanDate(text(p, 'cloudDayDate'))
      const edgeDay = germanDate(text(p, 'edgeDayDate'))
      const location = text(p, 'locationName')
      return {
        code,
        title:
          `In der Cloud ist der Geschäftstag${cloudDay ? ` vom ${cloudDay}` : ''} noch offen` +
          `${location ? ` (Filiale ${location})` : ''}, am Edge läuft der Geschäftstag${edgeDay ? ` vom ${edgeDay}` : ''}. ` +
          'Zwei offene Tage derselben Filiale kann die Cloud nicht zusammenführen.',
        steps:
          `Schließen Sie den Geschäftstag${cloudDay ? ` vom ${cloudDay}` : ''} in der Cloud` +
          `${location ? ` (Filiale ${location})` : ''}, danach „Erneut versuchen“. ` +
          'Am Edge lässt er sich nicht schließen, solange die Verbindung zur Cloud besteht.',
      }
    }
    case 'TENANT_SUSPENDED':
      return {
        code,
        title: 'Das Konto ist in der Cloud gesperrt.',
        steps: 'Klären Sie die Sperre mit dem Panary-Support oder der Kontoverwaltung. Danach „Erneut versuchen“.',
      }
    case 'TENANT_ARCHIVED':
      return {
        code,
        title: 'Das Konto ist in der Cloud archiviert.',
        steps: 'Ein archiviertes Konto nimmt keine Daten mehr an. Wenden Sie sich an den Panary-Support.',
      }
    case 'DUPLICATE_EXTERNAL_ID': {
      const externalId = text(p, 'externalId')
      return {
        code,
        title: `${what}: Die externe ID${externalId ? ` „${externalId}“` : ''} von ${subject(name, entityId)} gibt es in der Cloud schon.`,
        steps:
          'Auch ein gelöschter Datensatz in der Cloud belegt die ID. Vergeben Sie am Edge eine andere externe ID ' +
          'oder lassen Sie den Datensatz in der Cloud entfernen bzw. zusammenführen. Danach „Erneut versuchen“.',
      }
    }
    case 'DUPLICATE_KEY': {
      const fields = fieldList(p)
      return {
        code,
        title: `${what}: ${subject(name, entityId)} kollidiert in der Cloud${fields ? ` im Feld ${fields}` : ''} mit einem vorhandenen Datensatz.`,
        steps:
          'Ändern Sie den Wert am Edge, damit er eindeutig ist, oder entfernen Sie den Datensatz in der Cloud. Danach „Erneut versuchen“.',
      }
    }
    case 'LOCATION_HANDLE_TAKEN': {
      const handle = text(p, 'handle')
      return {
        code,
        title: `Die Adresskennung${handle ? ` „${handle}“` : ''} der Filiale${name ? ` ${subject(name, entityId)}` : ''} ist in der Cloud schon vergeben.`,
        steps: 'Ändern Sie die Kennung der Filiale am Edge auf einen freien Wert. Danach „Erneut versuchen“.',
      }
    }
    case 'LOCATION_HANDLE_INVALID': {
      const handle = text(p, 'handle')
      const violation = text(p, 'violation')
      return {
        code,
        title: `Die Adresskennung${handle ? ` „${handle}“` : ''} der Filiale${name ? ` ${subject(name, entityId)}` : ''} ist ungültig${violation ? ` (${violation})` : ''}.`,
        steps: 'Ändern Sie die Kennung der Filiale am Edge auf einen gültigen Wert. Danach „Erneut versuchen“.',
      }
    }
    case 'VALIDATION_FAILED': {
      const lines = validationLines(p)
      return {
        code,
        title: `${what}: Die Cloud akzeptiert ${subject(name, entityId)} nicht${lines ? `. Beanstandet: ${lines}` : ''}.`,
        steps: 'Korrigieren Sie die genannten Felder am Edge. Danach „Erneut versuchen“.',
      }
    }
    case 'CROSS_TENANT_ENTITY':
      return {
        code,
        title: `${what}: Ein Datensatz gehört in der Cloud zu einem anderen Konto.`,
        steps: `Ändern Sie nichts an dem Datensatz. ${SUPPORT_HINT}`,
      }
    case 'SERVICE_NOT_ALLOWED':
      return {
        code,
        title: `Die Cloud nimmt ${serviceLabel(text(p, 'service') ?? service)} beim Bootstrap nicht vom Edge an.`,
        steps: SUPPORT_HINT,
      }
    case 'USER_ROLE_BLOCKED': {
      const role = text(p, 'role')
      return {
        code,
        title: `Ein Benutzer mit der Rolle${role ? ` „${role}“` : ''} darf nicht vom Edge in die Cloud übernommen werden.`,
        steps: `Dieser Benutzer wird nur in der Cloud geführt. ${SUPPORT_HINT}`,
      }
    }
    case 'ACCOUNT_ID_FORBIDDEN':
      return {
        code,
        title: 'Die Cloud lehnt eine Konto-ID in den Daten ab.',
        steps: SUPPORT_HINT,
      }
    case 'REMOVE_NOT_ALLOWED':
    case 'ORDER_REMOVAL_BLOCKED':
      return {
        code,
        title: `${what}: Die Cloud erlaubt das Löschen dieses Datensatzes nicht.`,
        steps: SUPPORT_HINT,
      }
    default:
      return {
        ...(code ? { code } : {}),
        title: reject.reason || 'Die Cloud hat einen Datensatz abgelehnt.',
        steps: `Für diese Ursache gibt es noch keine Anleitung. ${SUPPORT_HINT}`,
      }
  }
}

/**
 * Anleitung zu einer Verbindung im Zustand `failed` oder `in-progress` mit Fehler. `failure` ist leer bei
 * Verbindungen, die vor core#1687 gescheitert sind: dann bleibt der Rohtext aus `bootstrapError`, und „Erneut
 * versuchen“ ist trotzdem möglich.
 */
export const explainBootstrapFailure = (
  failure: BootstrapFailure | null | undefined,
  rawError?: string | null,
): BootstrapGuidance => {
  if (!failure) {
    return {
      headline: 'Der Bootstrap ist fehlgeschlagen.',
      items: [],
      action: 'retry',
      ...(rawError ? { rawText: rawError } : {}),
      hiddenCount: 0,
    }
  }
  const base = { attempt: failure.attempt, nextRetryAt: failure.nextRetryAt, hiddenCount: 0 }

  switch (failure.kind) {
    case BootstrapFailureKind.REJECTED: {
      const rejects = failure.rejects ?? []
      const total = failure.rejectedTotal ?? rejects.length
      return {
        ...base,
        headline:
          total === 1
            ? `Die Cloud hat einen Datensatz abgelehnt (${serviceLabel(failure.service)}).`
            : `Die Cloud hat ${total} Datensätze abgelehnt (${serviceLabel(failure.service)}).`,
        items: rejects.map(r => explainReject(r, failure.service)),
        action: 'retry',
        hiddenCount: Math.max(0, total - rejects.length),
        ...(rejects.length === 0 && (failure.reason ?? rawError) ? { rawText: failure.reason ?? rawError ?? '' } : {}),
      }
    }
    case BootstrapFailureKind.TRANSIENT: {
      const throttled = failure.httpStatus === 429
      const cause = throttled ? 'Die Cloud hat die Anfragen gerade gebremst.' : 'Die Cloud ist gerade nicht erreichbar.'
      return {
        ...base,
        headline: cause,
        items: [],
        action: failure.nextRetryAt ? 'wait' : 'retry',
        rawText: failure.reason ?? rawError ?? undefined,
      }
    }
    case BootstrapFailureKind.AUTH:
      return {
        ...base,
        headline: 'Die Cloud erkennt diese Verbindung nicht mehr.',
        items: [
          {
            title: 'Der Zugangsschlüssel dieses Edge ist ungültig, abgelaufen oder wurde widerrufen.',
            steps:
              'Setzen Sie die Verbindung zurück, erzeugen Sie in der Cloud einen neuen Pairing-Code und koppeln Sie den Edge neu.',
          },
        ],
        action: 'repair',
      }
    case BootstrapFailureKind.PREFLIGHT_MISSING:
      return {
        ...base,
        headline: 'Der Pairing-Stand ist unvollständig.',
        items: [
          {
            title: failure.reason ?? 'Angaben aus dem Pairing fehlen.',
            steps: 'Setzen Sie die Verbindung zurück und koppeln Sie den Edge mit einem neuen Pairing-Code neu.',
          },
        ],
        action: 'repair',
      }
    case BootstrapFailureKind.CLOUD_ERROR:
      return {
        ...base,
        headline: `Die Cloud hat die Anfrage abgelehnt${failure.httpStatus ? ` (HTTP ${failure.httpStatus})` : ''}.`,
        items: [],
        action: 'retry',
        rawText: failure.reason ?? rawError ?? undefined,
      }
    default:
      return {
        ...base,
        headline: 'Der Bootstrap ist am Edge fehlgeschlagen.',
        items: [],
        action: 'retry',
        rawText: failure.reason ?? rawError ?? undefined,
      }
  }
}
