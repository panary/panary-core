// Fehlerklassifikation des Bootstraps (core#1687): Was ist gescheitert, ist es vorlaeufig, und wann der naechste
// Versuch? Rein und ohne I/O, damit die Entscheidung ohne Cloud und ohne Datenbank pruefbar ist.
import {
  BOOTSTRAP_FAILURE_MAX_REJECTS,
  BootstrapFailureKind,
  type BootstrapFailure,
  type BootstrapReject,
  type CloudConnection,
} from '@panary/cloud-connection/domain'
import type { SyncRejection } from '@panary/sync/domain'
import { CloudHttpError, CloudRateLimitedError } from './sync-apply'

/** Die Cloud hat Datensaetze eines Services abgelehnt. Gesammelt ueber alle Chunks, geworfen nach dem letzten. */
export class BootstrapRejectedError extends Error {
  override readonly name = 'BootstrapRejectedError'
  constructor(
    public readonly service: string,
    public readonly rejectedTotal: number,
    public readonly rejects: BootstrapReject[],
  ) {
    super(
      `Bootstrap-Push fuer ${service} hat ${rejectedTotal} abgelehnte Records: ${rejects[0]?.reason ?? 'unbekannt'}`,
    )
  }
}

/** Haengt den Service an einen Fehler, ohne dessen Typ zu verlieren (die Klassifikation liest `cause`). */
export class BootstrapStepError extends Error {
  override readonly name = 'BootstrapStepError'
  constructor(
    message: string,
    public readonly service: string,
    cause: unknown,
  ) {
    super(message, { cause })
  }
}

/**
 * Wartezeiten zwischen automatischen Versuchen. Der letzte Wert gilt fuer jeden weiteren: eine Cloud, die eine
 * Stunde nicht antwortet, soll nicht im Sekundentakt angeklopft werden, aber auch nicht Stunden ungeprueft bleiben.
 */
export const BOOTSTRAP_RETRY_DELAYS_MS: ReadonlyArray<number> = [30_000, 60_000, 120_000, 300_000, 600_000, 900_000]

/**
 * Nach so vielen Versuchen gibt der Edge auf und meldet `failed` mit Grund `transient`. Bei dem Zeitplan oben sind
 * das knapp zwei Stunden (30 s bis 15 min Abstand, zusammen gut 1 h 48 min): lang genug fuer einen Cloud-Deploy oder eine kurze Stoerung, kurz genug, dass eine
 * dauerhaft tote Cloud nicht ewig als „laeuft" erscheint. „Erneut versuchen" beginnt von vorn.
 */
export const BOOTSTRAP_MAX_AUTO_ATTEMPTS = 12

const MAX_PARAMS_JSON_LENGTH = 4000
const MAX_REASON_LENGTH = 1000

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
])

const truncate = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Den eigentlichen Fehler unter den `BootstrapStepError`-Huellen finden, samt Service der aeussersten Huelle. */
export const unwrapBootstrapError = (err: unknown): { cause: unknown; service?: string } => {
  let current = err
  let service: string | undefined
  while (current instanceof BootstrapStepError) {
    service ??= current.service
    current = current.cause
  }
  return { cause: current, service }
}

/** Transportfehler ohne Antwort der Cloud: Verbindung verweigert/abgebrochen, DNS, Timeout. */
export const isNetworkError = (err: unknown): boolean => {
  if (!(err instanceof Error)) return false
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true
  const code = (err as { code?: unknown }).code
  if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) return true
  // Node-fetch (undici) meldet jeden Transportfehler als `TypeError: fetch failed` mit dem Grund in `cause`.
  if (err instanceof TypeError && err.message === 'fetch failed') return true
  return err.cause !== undefined && err.cause !== err ? isNetworkError(err.cause) : false
}

/**
 * Baut aus den Ablehnungen eines Chunks die gespeicherten Eintraege. Die `_id` der Ablehnung ist die ID der
 * gesendeten Op, nicht die des Datensatzes: ohne `entityIdByOpId` liesse sich der Datensatz nicht nennen.
 * `params` ist ein Cloud-Vertrag (cloud#2679) und enthaelt nie die `tenantId`; sie wird hier trotzdem
 * entfernt, denn der Wert landet in der Edge-Datenbank und im Admin-Client.
 */
export const toBootstrapRejects = (
  rejected: ReadonlyArray<SyncRejection>,
  entityIdByOpId: ReadonlyMap<string, string>,
): BootstrapReject[] =>
  rejected.map(r => {
    const params = r.params ? scrubParams(r.params) : undefined
    const paramEntityId = typeof r.params?.['entityId'] === 'string' ? (r.params['entityId'] as string) : undefined
    return {
      ...(r.code ? { code: r.code } : {}),
      reason: truncate(r.reason, MAX_REASON_LENGTH),
      ...(r.classification ? { classification: r.classification } : {}),
      ...((entityIdByOpId.get(r._id) ?? paramEntityId) ? { entityId: entityIdByOpId.get(r._id) ?? paramEntityId } : {}),
      ...(params ? { params } : {}),
    }
  })

/** Entfernt `tenantId` auf jeder Ebene: `params.fields[]` o. Ae. koennten sie tragen, auch wenn der Vertrag es verbietet. */
const withoutTenantId = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutTenantId)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        // `cloudPayload` ist der Cloud-Stand des Datensatzes: fuer die Anleitung unnoetig, und nicht in der Edge-DB zu halten.
        .filter(([key]) => key !== 'tenantId' && key !== 'cloudPayload')
        .map(([key, inner]) => [key, withoutTenantId(inner)]),
    )
  }
  return value
}

const scrubParams = (params: Record<string, unknown>): Record<string, unknown> | undefined => {
  const rest = withoutTenantId(params) as Record<string, unknown>
  if (Object.keys(rest).length === 0) return undefined
  // Ein ueberlanger Wert (z.B. ein ganzer Datensatz) sprengt den Datensatz in der Datenbank und bringt dem
  // Anwender nichts: Er braucht Namen und IDs, keine Payloads.
  return JSON.stringify(rest).length > MAX_PARAMS_JSON_LENGTH ? undefined : rest
}

/** Fuegt Ablehnungen an, bis `BOOTSTRAP_FAILURE_MAX_REJECTS` erreicht sind. */
export const appendRejects = (into: BootstrapReject[], more: ReadonlyArray<BootstrapReject>): void => {
  for (const reject of more) {
    if (into.length >= BOOTSTRAP_FAILURE_MAX_REJECTS) return
    into.push(reject)
  }
}

/** Ordnet einen Fehler des Bootstraps der gespeicherten, strukturierten Ursache zu. */
export const classifyBootstrapError = (err: unknown, now: Date = new Date()): BootstrapFailure => {
  const { cause, service } = unwrapBootstrapError(err)
  const at = now.toISOString()
  const base = { ...(service ? { service } : {}), at }

  if (cause instanceof BootstrapRejectedError) {
    return {
      kind: BootstrapFailureKind.REJECTED,
      service: cause.service,
      rejects: cause.rejects,
      rejectedTotal: cause.rejectedTotal,
      reason: truncate(cause.message, MAX_REASON_LENGTH),
      at,
    }
  }
  if (cause instanceof CloudRateLimitedError) {
    return {
      kind: BootstrapFailureKind.TRANSIENT,
      httpStatus: 429,
      reason: truncate(cause.message, MAX_REASON_LENGTH),
      ...base,
    }
  }
  if (cause instanceof CloudHttpError) {
    const reason = truncate(cause.message, MAX_REASON_LENGTH)
    if (cause.status === 401) return { kind: BootstrapFailureKind.AUTH, httpStatus: 401, reason, ...base }
    if (cause.status === 408 || cause.status >= 500) {
      return { kind: BootstrapFailureKind.TRANSIENT, httpStatus: cause.status, reason, ...base }
    }
    return { kind: BootstrapFailureKind.CLOUD_ERROR, httpStatus: cause.status, reason, ...base }
  }
  if (isNetworkError(cause)) {
    return { kind: BootstrapFailureKind.TRANSIENT, reason: truncate(errorMessage(cause), MAX_REASON_LENGTH), ...base }
  }
  return { kind: BootstrapFailureKind.INTERNAL, reason: truncate(errorMessage(cause), MAX_REASON_LENGTH), ...base }
}

/**
 * Wartezeit vor dem naechsten automatischen Versuch. `attempt` zaehlt den gerade gescheiterten Versuch ab 1.
 * Ein 429 mit laengerem `Retry-After` gewinnt gegen den Zeitplan: Die Cloud hat die Pause verlangt.
 */
export const nextRetryDelayMs = (attempt: number, err: unknown): number => {
  const scheduled = BOOTSTRAP_RETRY_DELAYS_MS[Math.min(attempt - 1, BOOTSTRAP_RETRY_DELAYS_MS.length - 1)]
  const { cause } = unwrapBootstrapError(err)
  return cause instanceof CloudRateLimitedError ? Math.max(scheduled, cause.retryAfterMs) : scheduled
}

/**
 * Hat der Restamp dieser Verbindung schon stattgefunden? Dann traegt sie die Cloud-IDs und der Wiederholungsversuch
 * (core#1687) ueberspringt ihn: Ein zweiter Lauf aendert keine Zeile, legte aber ein weiteres DB-Backup an und
 * ueberschriebe den Pfad des Vor-Restamp-Backups. Beide IDs muessen stimmen — ein Absturz zwischen Restamp und
 * Verbindungs-Patch laesst `tenantIdRestampedAt` gesetzt und die ID alt, dann laeuft der (idempotente) Restamp erneut.
 */
export const isRestampAlreadyDone = (
  connection: Pick<CloudConnection, 'tenantIdRestampedAt' | 'tenantId' | 'locationId' | 'preflightSnapshot'>,
): boolean =>
  Boolean(connection.tenantIdRestampedAt) &&
  Boolean(connection.preflightSnapshot) &&
  connection.tenantId === connection.preflightSnapshot?.cloudTenantId &&
  (connection.locationId ?? null) === (connection.preflightSnapshot?.cloudLocationId ?? null)
