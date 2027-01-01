import { logger } from '@panary/shared-backend'
import { ClockSkewStatus } from '@panary/cloud-edges/domain'
import {
  type CloudConnection,
  PairingStatus,
  SyncMode,
  SYNC_INTERVAL_DEFAULT_SEC,
} from '@panary/cloud-connection/domain'
import { SyncableMasterDataService } from '@panary/edge-pairing/domain'
import {
  backoffMs,
  CLOCK_SKEW_ERROR_MS,
  shouldEscalateAfterRetry,
  SyncConflictReason,
  type SyncCursor,
  type SyncHeartbeatResponse,
  type SyncOpEntry,
  type SyncOutboxEntry,
  SyncOutboxStatus,
  type SyncPullResponse,
  type SyncRejection,
  SyncRejectionClassification,
} from '@panary/sync/domain'
import { uuidv7 } from 'uuidv7'
import { APP_VERSION } from '../version'

import type { Application } from '../declarations'
import { decryptCloudToken, encryptCloudToken } from '../utils/cloud-token-cipher'
import {
  clearCloudTenantSuspension,
  markCloudTenantSuspended,
  readCloudTenantSuspension,
} from '../utils/cloud-tenant-suspension'
import { shouldActivateEmergencyOverride, shouldAutoDeactivateEmergencyOverride } from '../utils/emergency-override'
import {
  deleteOverridesByIds,
  findPendingOverrides,
  markOverridesConflicted,
} from '../utils/pending-local-overrides.repository'
import { recordSyncRun, type RecordSyncRunInput } from '../services/sync-runs/record-sync-run.helper'
import { printServerManager } from '../print-server'
import {
  applyPulledRecords,
  cloudFetch,
  CloudRateLimitedError,
  extractAjvValidationErrors,
  PULL_PAGE_SIZE,
  throwIfRateLimited,
} from './sync-apply'
import { collectDeviceCountsForHeartbeat } from './heartbeat-device-counts'
import { collectDeviceUpdateStatusForHeartbeat } from './heartbeat-device-update-status'
import { persistMinVersions } from './heartbeat-min-versions'
import { buildTokenKeyHeartbeatBlock } from './heartbeat-token-key'
import { computeScheduledSlot } from './scheduled-slot'
import { selectStaleUsersToArchive } from './stale-user-reconciliation'
import {
  SyncRunDirection,
  SyncRunOutcome,
  SyncRunPhase,
  type SyncRunRecordDetail,
  SyncRunRecordStatus,
  SyncRunTrigger,
} from '@panary/sync/domain'

const cloudConnectionPath = 'cloud-connection'
const syncOutboxPath = 'sync-outbox'
const syncCursorPath = 'sync-cursor'

const HEARTBEAT_TIMEOUT_MS = 10_000
const PUSH_TIMEOUT_MS = 30_000
const PULL_TIMEOUT_MS = 30_000
const PUSH_BATCH_SIZE = 100
// Obergrenze der Drain-Batches pro Push-Phase (analog zur 200-Seiten-Grenze
// des Pull-Loops): Endlosschleifen-Schutz, falls die Outbox schneller waechst
// als gepusht wird. 50 x PUSH_BATCH_SIZE = 5000 Eintraege pro Cycle.
const MAX_PUSH_BATCHES_PER_CYCLE = 50
const MANUAL_HEARTBEAT_INTERVAL_SEC = 30 * 60

/**
 * Spaetestens nach dieser Zeit ohne erfolgreichen Heartbeat wird einer
 * erzwungen — in JEDEM Sync-Modus, auch `disabled`.
 *
 * Der Heartbeat traegt die Cloud-Token-Rotation: die Cloud liefert einen
 * Nachfolge-Token nur in der Heartbeat-Antwort, und zwar erst, wenn die
 * Restlaufzeit unter den Rotationsvorlauf faellt (Default 12 h bei 24 h
 * Token-Lebensdauer). Ein Edge, der nicht heartbeatet, rotiert also nie und
 * wird nach Ablauf der Lebensdauer bei jedem Handshake abgelehnt — Re-Pairing
 * von Hand waere die Folge.
 *
 * Genau das ist frueher passiert: `disabled` machte gar keinen Cloud-Call, und
 * `scheduled` heartbeatete hoechstens im Moment eines Slots. Ein Heartbeat darf
 * deshalb niemals an einer UI-Einstellung haengen. Vier Stunden liegen
 * komfortabel unter dem 12-h-Vorlauf (zwei Fehlschlaege in Folge sind
 * verkraftbar) und kollidieren nicht mit AUTO (max. 1 h) oder MANUAL (30 min),
 * wo ohnehin haeufiger gefunkt wird.
 */
const KEEPALIVE_HEARTBEAT_INTERVAL_SEC = 4 * 60 * 60

/**
 * Obergrenze fuer die Wartezeit im Modus `scheduled` — und nur dort.
 *
 * Ohne Deckel schlief der Scheduler bis zu 24 h am Stueck bis zum naechsten
 * Slot. Es gibt keinen Re-Arm-Pfad: ein Moduswechsel im Admin wird erst beim
 * naechsten Tick gelesen, war also bis zu einen Tag lang wirkungslos. Der
 * Deckel begrenzt das auf 30 Minuten und sichert zugleich, dass der Keepalive
 * ueberhaupt zur Auswertung kommt.
 *
 * Bewusst NICHT global auf jeden Tick angewandt: AUTO waehlt seine Wartezeit
 * aus `syncIntervalSec` (60..3600 s). Ein globaler 30-Minuten-Deckel wuerde
 * einen bewusst gesetzten Stundentakt auf 30 Minuten verkuerzen und die
 * Sync-Last dieser Installationen verdoppeln. MANUAL (30 min) und DISABLED
 * (5 min) liegen ohnehin darunter.
 */
const SCHEDULER_MAX_TICK_SEC = 30 * 60

// Obergrenze fuer in einem sync-run gespeicherte Per-Record-Details. Der Push
// kappt das Aggregat ueber alle Drain-Batches eines Cycles; bei grossen Pulls
// (Bootstrap) wird ebenfalls gekappt — die UI signalisiert das ueber
// recordCount > details.length.
const MAX_SYNC_RUN_DETAILS = 500

const syncConflictsPath = 'sync-conflicts'

const MASTER_DATA_SERVICES = Object.values(SyncableMasterDataService) as ReadonlyArray<string>

interface SyncRunStats {
  pushed: number
  pulled: number
  durationMs: number
  lastError?: string
  /**
   * Gesetzt, wenn eine Phase des Cycles ein Cloud-429 gesehen hat: fruehester
   * Zeitpunkt (ms seit Epoch) fuer den naechsten Cloud-Kontakt. Der Scheduler
   * dehnt seine Wartezeit bis dorthin — nur so wirkt ein `Retry-After`, das
   * ueber der Tick-Untergrenze von 60 s liegt.
   */
  rateLimitedUntilMs?: number
}

interface SchedulerHandle {
  stop: () => void
}

/**
 * Liest das `exp`-Feld eines JWTs ohne Signatur-Verifikation.
 *
 * Wir vertrauen dem Token-Inhalt nicht fuer Authentifizierung — die Cloud
 * verifiziert bei jedem Call. Hier brauchen wir nur das Ablaufdatum, um es
 * lokal in `cloud-connection.edgeTokenExpiresAt` zu spiegeln und damit den
 * Token-Countdown im POS/Admin-UI zu speisen.
 *
 * Gibt `undefined` zurueck, wenn das Token kein gueltiges JWT ist oder kein
 * `exp`-Claim hat — Fallback ist dann das `nextTokenExpiresAt`-Feld der
 * Heartbeat-Response.
 */
const extractJwtExpiry = (token: string | undefined): string | undefined => {
  if (!token) return undefined
  const parts = token.split('.')
  if (parts.length !== 3) return undefined
  try {
    // JWTs nutzen base64url; node's Buffer.from(_, 'base64') akzeptiert
    // beide Varianten (URL-safe und Standard) seit Node 16.
    const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8')) as { exp?: number }
    if (typeof payload.exp !== 'number') return undefined
    return new Date(payload.exp * 1000).toISOString()
  } catch {
    return undefined
  }
}

/**
 * Erzeugt eine kompakte Error-Message fuer einen fehlgeschlagenen Cloud-Call.
 *
 * Cloud antwortet bei Validation-Fehlern als JSON mit AJV-Array unter `data`
 * (`{name:'BadRequest', message:'validation failed', code:400, data:[{instancePath,message,...}]}`).
 * Wir parsen das und loggen die einzelnen Validation-Errors strukturiert ins
 * Wide Event — damit der Operator im Terminal SOFORT sieht, welches Feld an
 * welchem Service abgelehnt wurde, statt nur "validation failed".
 *
 * Die zurueckgegebene Message ist kompakt fuer den `sync-runs`-Eintrag
 * (errorMessage-Spalte ist begrenzt).
 */
/**
 * Erkennt Cloud-Connectivity-Fehler (Network/DNS/Refused/Timeout/TLS).
 *
 * Wenn der Cloud-Server gerade neu startet oder netzwerk-bedingt nicht
 * erreichbar ist, produziert `fetch()` (undici) eine Wand uniformer Fehler —
 * pro Sync-Phase einmal. Stack-Traces helfen hier nicht, weil der Application-
 * Code nie ausgefuehrt wurde; der wahre Grund (Connect-Timeout, DNS, …) steht
 * im `cause`-Feld. Wir nutzen diesen Helper, um solche Fehler kompakt zu
 * loggen und nachfolgende Phasen im selben Tick zu ueberspringen.
 *
 * Erkennt:
 *  - `TypeError: fetch failed` (undici-Default fuer Connect-/DNS-Fehler)
 *  - `AbortError` / `TimeoutError` (von `AbortSignal.timeout()`)
 *  - undici-`cause.code`: `UND_ERR_*`, `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`,
 *    `ETIMEDOUT`
 */
const isCloudUnreachableError = (err: unknown): boolean => {
  if (!(err instanceof Error)) return false
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true
  if (err.name === 'TypeError' && err.message === 'fetch failed') return true
  const cause = (err as { cause?: { code?: string; name?: string } }).cause
  if (cause?.code && /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|UND_ERR_)/.test(cause.code)) {
    return true
  }
  if (cause?.name === 'AbortError' || cause?.name === 'TimeoutError') return true
  return false
}

const buildCloudErrorMessage = (
  pathLabel: string,
  status: number,
  rawBody: string,
  context: Record<string, unknown>,
): string => {
  let parsed: { name?: string; message?: string; data?: unknown; errors?: unknown } | null = null
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    parsed = null
  }
  const ajvErrors = (() => {
    const data = parsed?.data
    const errors = parsed?.errors
    if (Array.isArray(data)) return data as Array<Record<string, unknown>>
    if (Array.isArray(errors)) return errors as Array<Record<string, unknown>>
    return undefined
  })()

  if (ajvErrors && ajvErrors.length > 0) {
    const validationErrors = ajvErrors.map(e => ({
      path: (e['instancePath'] as string) || (e['path'] as string) || '<root>',
      message: (e['message'] as string) ?? '?',
      keyword: e['keyword'] as string | undefined,
      params: e['params'],
    }))
    logger.warn({
      message: `${pathLabel}: Cloud-Validation abgelehnt`,
      event: 'sync.cloud.validation_failed',
      ...context,
      status,
      cloudErrorName: parsed?.name,
      cloudErrorMessage: parsed?.message,
      validationErrors,
    })
    const compact = validationErrors
      .slice(0, 3)
      .map(v => `${v.path}: ${v.message}`)
      .join('; ')
    return `${pathLabel} fehlgeschlagen: ${status} ${parsed?.message ?? 'validation failed'} — ${compact}`
  }

  // Kein strukturierter Body — Rohtext kuerzen, damit errorMessage handhabbar bleibt.
  const truncated = rawBody.length > 240 ? rawBody.slice(0, 240) + '…' : rawBody
  logger.warn({
    message: `${pathLabel}: Cloud-Call fehlgeschlagen`,
    event: 'sync.cloud.error',
    ...context,
    status,
    rawBody: truncated,
  })
  return `${pathLabel} fehlgeschlagen: ${status} ${truncated}`
}

/**
 * Marker-Error, der signalisiert: Cloud hat 401 zurueckgegeben, der Edge-Token
 * ist abgelaufen oder der CloudEdge wurde widerrufen. Der Sync-Scheduler
 * erkennt das und pausiert weitere Sync-Phasen, statt in eine Retry-Schleife
 * mit ungueltigem Token zu laufen.
 */
class EdgePairingRequiredError extends Error {
  override readonly name = 'EdgePairingRequiredError'
  constructor(
    public readonly reason: string,
    public readonly phase: string,
  ) {
    super(`Edge-Token nicht mehr gueltig (${reason}) in Phase ${phase}`)
  }
}

/**
 * Wird von runHeartbeat/runPush/runPullForService aufgerufen, sobald die Cloud
 * eine 401-Response zurueckgibt. Setzt den lokalen `cloud-connection`-Datensatz
 * auf DISCONNECTED, hinterlegt Zeit und Grund — und wirft danach
 * EdgePairingRequiredError, damit der Aufrufer Sync-Phase abbricht.
 *
 * Der Helper ist idempotent: mehrfaches Aufrufen mit demselben 401 ueberschreibt
 * lediglich `lastTokenErrorAt`, was unschaedlich ist.
 */
const handleCloudAuthError = async (
  app: Application,
  connection: CloudConnection,
  response: Response,
  phase: string,
): Promise<void> => {
  const text = await response
    .clone()
    .text()
    .catch(() => '')
  const reason = text.includes('abgelaufen')
    ? 'token-expired'
    : text.includes('widerrufen')
      ? 'edge-revoked'
      : 'unauthorized'
  await (app.service(cloudConnectionPath) as any)
    ._patch(connection._id, {
      pairingStatus: PairingStatus.DISCONNECTED,
      errorMessage: text || 'Edge-Token nicht mehr gueltig',
      tokenErrorReason: reason,
      lastTokenErrorAt: new Date().toISOString(),
    })
    .catch((err: unknown) => {
      logger.warn({
        message: 'cloud-connection.pairingStatus konnte nicht auf DISCONNECTED gesetzt werden',
        event: 'sync.token.invalid_patch_failed',
        errorMessage: err instanceof Error ? err.message : String(err),
      })
    })
  logger.warn({
    message: 'Cloud-Token ungueltig — Re-Pairing erforderlich',
    event: 'sync.token.invalid',
    reason,
    phase,
    status: 401,
  })
  throw new EdgePairingRequiredError(reason, phase)
}

export const getActiveConnection = async (app: Application): Promise<CloudConnection | null> => {
  const result = await (app.service(cloudConnectionPath) as any).find({
    provider: undefined,
    paginate: false,
    query: { pairingStatus: PairingStatus.CONNECTED, $limit: 1 },
  })
  return Array.isArray(result) ? (result[0] ?? null) : null
}

const upsertCursor = async (app: Application, service: string, patch: Partial<SyncCursor>): Promise<void> => {
  const id = `cloud:${service}`
  const existing = await (app.service(syncCursorPath) as any).get(id, { provider: undefined } as any).catch(() => null)
  if (existing) {
    await (app.service(syncCursorPath) as any).patch(id, patch, { provider: undefined } as any)
  } else {
    // createdAt/updatedAt NICHT mitgeben: das strikte syncCursorDataSchema
    // (additionalProperties:false) lehnt sie ab — der Data-Resolver stempelt
    // sie serverseitig.
    await (app.service(syncCursorPath) as any).create(
      {
        _id: id,
        service,
        ...patch,
      },
      { provider: undefined } as any,
    )
  }
}

interface PendingOutboxBatch {
  /** Push-Kandidaten nach Coalescing — pro (service, entityId) nur der juengste. */
  entries: SyncOutboxEntry[]
  /**
   * Roh-Anzahl der aus der DB gezogenen faelligen Eintraege (inkl. der als
   * superseded markierten) — steuert den Drain-Loop: nur ein voller Roh-Batch
   * laesst weitere faellige Eintraege vermuten.
   */
  fetched: number
}

const fetchPendingOutbox = async (app: Application): Promise<PendingOutboxBatch> => {
  // Sort ueber `_id` (uuidv7 enthaelt einen Millisekunden-Zeitstempel als
  // Praefix — sortiert chronologisch wie `createdAt`). `createdAt` ist nicht
  // in `syncOutboxEntryQueryProperties` enthalten und wuerde von validateQuery
  // mit `additionalProperty: createdAt` abgelehnt.
  //
  // `nextAttemptAt <= now` filtert Backoff-Eintraege: nur faellige werden
  // gezogen. Neue Eintraege bekommen `nextAttemptAt = occurredAt` (= sofort
  // faellig) im DataResolver gesetzt — kein NULL-Sonderfall noetig. Backfill-
  // Migration `20260519100000_sync_outbox_next_attempt_backfill.ts` setzt
  // historische NULL-Werte auf `occurredAt` zurueck.
  const now = new Date().toISOString()
  const result = await (app.service(syncOutboxPath) as any).find({
    provider: undefined,
    paginate: false,
    query: {
      status: SyncOutboxStatus.PENDING,
      nextAttemptAt: { $lte: now },
      $limit: PUSH_BATCH_SIZE,
      $sort: { _id: 1 },
    },
  })
  const raw = (Array.isArray(result) ? result : []) as SyncOutboxEntry[]
  if (raw.length === 0) return { entries: raw, fetched: 0 }
  return { entries: await coalescePendingEntries(app, raw), fetched: raw.length }
}

/**
 * Coalescing pro (service, entityId): nur der JUENGSTE Outbox-Eintrag einer
 * Entity darf gepusht werden.
 *
 * Warum: Der Recorder schreibt pro Mutation einen VOLL-Payload-Eintrag ohne
 * Deduplizierung. Liegen mehrere Eintraege derselben Entity vor (Mehrfach-
 * Patch zwischen zwei Ticks; oder ein Backoff-Eintrag wird erst faellig,
 * nachdem ein juengerer laengst geackt ist), wuerde die aeltere Payload die
 * juengere in der Cloud ueberschreiben — der Cloud-Receiver wendet create und
 * patch als bedingungslosen Upsert an und parallelisiert die Ops eines Batches
 * (Fenster-Reihenfolge nicht garantiert; die Cloud setzt Edge-seitige
 * Deduplizierung explizit voraus, siehe acceptOps in api-cloud sync.ts).
 *
 * Regel: Ein Kandidat ist superseded, sobald IRGENDEIN Eintrag derselben
 * (service, entityId) mit groesserer `_id` existiert (uuidv7 = chronologisch),
 * unabhaengig von dessen Status:
 *  - pending/in-flight → der juengere Voll-Payload subsumiert den aelteren
 *    Stand und wird (ggf. nach eigenem Backoff) gepusht.
 *  - acked            → der juengere Stand ist bereits in der Cloud; den
 *    aelteren jetzt zu pushen waere exakt der Stale-Overwrite.
 *  - rejected         → der juengere Stand wartet auf Operator-Aufloesung
 *    (sync-conflicts / reEnqueue); ein aelterer Stand darf ihn nicht
 *    unterlaufen.
 * Der juengste Eintrag einer Entity wird nie superseded und behaelt seine
 * Retry-/Backoff-Semantik (attempts/nextAttemptAt) unveraendert — Coalescing
 * verwirft also nie Zustand, nur veraltete Zwischenstaende.
 */
const coalescePendingEntries = async (app: Application, entries: SyncOutboxEntry[]): Promise<SyncOutboxEntry[]> => {
  const entityIds = [...new Set(entries.map(e => e.entityId))]
  let siblings: Array<Pick<SyncOutboxEntry, '_id' | 'service' | 'entityId'>>
  try {
    const found = await (app.service(syncOutboxPath) as any).find({
      provider: undefined,
      paginate: false,
      query: { entityId: { $in: entityIds }, $select: ['_id', 'service', 'entityId'] },
    })
    siblings = Array.isArray(found) ? found : []
  } catch (err) {
    // Konservativ degradieren: ohne Sibling-Wissen kein Supersede — lieber ein
    // redundanter Push (Cloud-Upsert ist idempotent) als ein faelschlich
    // uebersprungener Eintrag.
    logger.warn({
      message: 'Outbox-Coalescing: Sibling-Query fehlgeschlagen — Batch wird ungefiltert gepusht',
      event: 'sync.outbox.coalesce_failed',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    return entries
  }
  const newestPerEntity = new Map<string, string>()
  for (const sibling of siblings) {
    const key = `${sibling.service}\u0000${sibling.entityId}`
    const current = newestPerEntity.get(key)
    if (!current || sibling._id > current) newestPerEntity.set(key, sibling._id)
  }
  const survivors: SyncOutboxEntry[] = []
  const superseded: Array<{ _id: string; newestId: string }> = []
  for (const entry of entries) {
    const newestId = newestPerEntity.get(`${entry.service}\u0000${entry.entityId}`)
    if (newestId && newestId > entry._id) {
      superseded.push({ _id: entry._id, newestId })
    } else {
      survivors.push(entry)
    }
  }
  if (superseded.length > 0) {
    await markOutboxSuperseded(app, superseded)
  }
  return survivors
}

/**
 * Markiert veraltete Outbox-Eintraege als `superseded` (terminal, wird nie
 * gepusht). `terminalAt` ist die Retention-Referenz (runOutboxRetention im
 * Audit-Cleanup-Worker); `lastError` dokumentiert fuer den Operator, welcher
 * juengere Eintrag den Stand subsumiert hat.
 */
const markOutboxSuperseded = async (
  app: Application,
  entries: ReadonlyArray<{ _id: string; newestId: string }>,
): Promise<void> => {
  const now = new Date().toISOString()
  const results = await Promise.all(
    entries.map(entry =>
      (app.service(syncOutboxPath) as any)
        .patch(
          entry._id,
          {
            status: SyncOutboxStatus.SUPERSEDED,
            terminalAt: now,
            lastError: `Superseded durch juengeren Outbox-Eintrag ${entry.newestId} derselben Entity`,
          },
          { provider: undefined } as any,
        )
        .then(() => true)
        .catch(() => false),
    ),
  )
  // Nur tatsaechlich markierte Eintraege loggen — der Kandidaten-Count waere
  // bei fehlgeschlagenen Einzel-Patches zu hoch. Fehlgeschlagene bleiben
  // pending und laufen im naechsten Cycle erneut durchs Coalescing.
  const supersededCount = results.filter(Boolean).length
  const failedCount = entries.length - supersededCount
  if (supersededCount > 0) {
    logger.info({
      message: `Outbox-Coalescing: ${supersededCount} veraltete Eintraege superseded`,
      event: 'sync.outbox.superseded',
      count: supersededCount,
    })
  }
  if (failedCount > 0) {
    logger.warn({
      message: `Outbox-Coalescing: ${failedCount} Supersede-Patches fehlgeschlagen — Eintraege bleiben pending`,
      event: 'sync.outbox.supersede_failed',
      failedCount,
    })
  }
}

/**
 * Markiert Outbox-Eintraege als erfolgreich an die Cloud uebertragen.
 * Setzt `status='acked'` + `syncedAt`. Die Outbox-Retention im nightly
 * Audit-Cleanup-Worker (`runOutboxRetention` in audit-cleanup.worker.ts)
 * loescht acked-Eintraege nach Retention-Ablauf — audit-events-Eintraege
 * erst nach Audit-Retention + Karenz, weil sie der Loeschbarkeits-Beweis
 * fuer den Audit-Cleanup sind.
 */
const markOutboxAcked = async (app: Application, ids: string[]): Promise<void> => {
  const now = new Date().toISOString()
  // Parallel statt sequenziell: pro Push-Batch bis zu 100 Status-Patches. Im
  // WAL-Modus (sqlite.ts) ueberlappen die Writes guenstig — sequenzielles
  // for-await serialisierte sie unnoetig. Bewusst ueber die Feathers-Adapter-
  // API (kein roher Knex-Bulk-Write — Architektur-Regel §6).
  await Promise.all(
    ids.map(id =>
      (app.service(syncOutboxPath) as any)
        .patch(id, { status: SyncOutboxStatus.ACKED, syncedAt: now, lastAttemptAt: now }, {
          provider: undefined,
        } as any)
        .catch(() => undefined),
    ),
  )
}

/**
 * Markiert Outbox-Eintraege fuer einen spaeteren Retry. Inkrementiert
 * `attempts` und setzt `nextAttemptAt = now + backoffMs(newAttempts)`.
 * Wird bei transient errors (Netzwerk, 5xx) aufgerufen.
 *
 * Wichtig: Eingangs-`attempts` ist der bisherige Wert; wir schreiben das
 * inkrementierte Resultat.
 */
const markOutboxRetry = async (
  app: Application,
  entries: ReadonlyArray<{ _id: string; attempts: number }>,
  error: string,
): Promise<void> => {
  const now = new Date().toISOString()
  await Promise.all(
    entries.map(entry => {
      const nextAttempts = (entry.attempts ?? 0) + 1
      const next = new Date(Date.now() + backoffMs(nextAttempts)).toISOString()
      return (app.service(syncOutboxPath) as any)
        .patch(
          entry._id,
          {
            status: SyncOutboxStatus.PENDING,
            attempts: nextAttempts,
            lastAttemptAt: now,
            nextAttemptAt: next,
            lastError: error,
          },
          { provider: undefined } as any,
        )
        .catch(() => undefined)
    }),
  )
}

/**
 * Setzt Outbox-Eintraege nach einem Cloud-Rate-Limit (429) zurueck auf
 * `pending` — mit `nextAttemptAt` aus `Retry-After`, aber **ohne `attempts++`**.
 *
 * Der fehlende Zaehler-Inkrement ist der Kern und keine Nachlaessigkeit: `attempts`
 * zaehlt bewertete Zustellversuche, und ein 429 ist keiner — die Cloud hat den
 * Payload nie angesehen. Wuerde er mitzaehlen, traebe anhaltender Rueckstau die
 * Eintraege ueber `shouldEscalateAfterRetry` in genau die terminale Ablehnung
 * (`rejected` + `sync-conflicts`), gegen die diese Behandlung existiert: der
 * Betreiber saehe Datenkonflikte, wo nur ein volles Kontingent war.
 *
 * Getrennt von `markOutboxRetry` gelassen, statt dort ein Flag einzubauen —
 * die beiden beantworten verschiedene Fragen, und ein `skipAttempts`-Parameter
 * waere genau die Art Schalter, den beim naechsten Umbau jemand falsch setzt.
 */
const markOutboxRateLimited = async (
  app: Application,
  entries: ReadonlyArray<{ _id: string }>,
  retryAfterMs: number,
  error: string,
): Promise<void> => {
  const now = new Date().toISOString()
  const next = new Date(Date.now() + retryAfterMs).toISOString()
  await Promise.all(
    entries.map(entry =>
      (app.service(syncOutboxPath) as any)
        .patch(
          entry._id,
          {
            status: SyncOutboxStatus.PENDING,
            lastAttemptAt: now,
            nextAttemptAt: next,
            lastError: error,
          },
          { provider: undefined } as any,
        )
        .catch(() => undefined),
    ),
  )
}

/**
 * Markiert Outbox-Eintraege als final gescheitert (`rejected`). Setzt
 * `terminalAt`, optional verlinkten Conflict, und stoppt jeglichen
 * weiteren Retry. Operator muss ueber das Sync-Status-UI eingreifen.
 */
const markOutboxTerminal = async (
  app: Application,
  ids: string[],
  error: string,
  linkedConflictId?: string,
): Promise<void> => {
  const now = new Date().toISOString()
  await Promise.all(
    ids.map(id =>
      (app.service(syncOutboxPath) as any)
        .patch(
          id,
          {
            status: SyncOutboxStatus.REJECTED,
            terminalAt: now,
            lastAttemptAt: now,
            lastError: error,
            ...(linkedConflictId ? { linkedConflictId } : {}),
          },
          { provider: undefined } as any,
        )
        .catch(() => undefined),
    ),
  )
}

/** Backwards-Compat-Wrapper fuer den IN_FLIGHT-Uebergang im Push-Loop. */
const markOutboxInFlight = async (app: Application, ids: string[]): Promise<void> => {
  const now = new Date().toISOString()
  await Promise.all(
    ids.map(id =>
      (app.service(syncOutboxPath) as any)
        .patch(id, { status: SyncOutboxStatus.IN_FLIGHT, lastAttemptAt: now }, { provider: undefined } as any)
        .catch(() => undefined),
    ),
  )
}

/**
 * Erzeugt einen `sync-conflicts`-Eintrag fuer einen Cloud-Push-Reject und
 * markiert den Outbox-Eintrag als final terminal mit Conflict-Verknuepfung.
 *
 * Wird in zwei Faellen aufgerufen:
 *  1. Cloud signalisiert `classification='conflict'` (Tenant-Mismatch oder
 *     Concurrent-Write) — `conflictReason` und ggf. `cloudPayload` kommen
 *     dann aus der Cloud-Response.
 *  2. MAX_ATTEMPTS-Eskalation bei wiederholten transient-Errors —
 *     `conflictReason: PUSH_REJECTED`, kein cloudPayload (transient liefert
 *     keinen).
 *
 * Operator-UI listet beide Faelle als „Datenkonflikt" und bietet die
 * Auflosung (USE_EDGE / USE_CLOUD / DISCARD) ueber den existierenden
 * sync-conflicts-After-Patch-Hook.
 */
const escalateToConflict = async (
  app: Application,
  entry: SyncOutboxEntry,
  rejection: SyncRejection,
  reason: SyncConflictReason,
  tenantId: string,
  locationId: string | null,
): Promise<string | undefined> => {
  try {
    // createdAt/updatedAt NICHT mitgeben: das strikte syncConflictDataSchema
    // (additionalProperties:false) lehnt sie ab — der Data-Resolver stempelt
    // sie serverseitig.
    const conflict = await (app.service(syncConflictsPath) as any).create(
      {
        _id: uuidv7(),
        tenantId,
        locationId,
        service: entry.service,
        edgeRecordId: entry.entityId,
        reason,
        edgePayload: typeof entry.payload === 'string' ? JSON.parse(entry.payload) : entry.payload,
        cloudPayload: rejection.cloudPayload,
        status: 'open',
      },
      { provider: undefined } as any,
    )
    return conflict?._id as string | undefined
  } catch (err) {
    logger.warn({
      message: 'Conflict-Eskalation fehlgeschlagen — Outbox bleibt rejected ohne linkedConflictId',
      event: 'sync.outbox.escalate_failed',
      entityId: entry.entityId,
      service: entry.service,
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    return undefined
  }
}

/**
 * Beim Worker-Boot: setzt alle `in-flight`-Eintraege zurueck auf `pending`.
 *
 * Hintergrund: Bei Worker-Crash oder Edge-Restart waehrend einer
 * laufenden Push-Operation bleiben Eintraege im `in-flight`-Status haengen
 * und werden nie wieder vom Worker gezogen (Query filtert auf `pending`).
 * Recovery-Reset garantiert, dass solche Eintraege beim naechsten
 * regulaeren Tick wieder gepusht werden.
 */
const recoverInFlightOutbox = async (app: Application): Promise<void> => {
  try {
    const stuck = await (app.service(syncOutboxPath) as any).find({
      provider: undefined,
      paginate: false,
      query: { status: SyncOutboxStatus.IN_FLIGHT, $limit: 500 },
    })
    const entries = (Array.isArray(stuck) ? stuck : []) as Array<{ _id: string }>
    if (entries.length === 0) return
    const now = new Date().toISOString()
    for (const entry of entries) {
      await (app.service(syncOutboxPath) as any)
        .patch(entry._id, { status: SyncOutboxStatus.PENDING, lastAttemptAt: now }, { provider: undefined } as any)
        .catch(() => undefined)
    }
    logger.info({
      message: `IN_FLIGHT-Recovery: ${entries.length} sync-outbox-Eintraege auf pending zurueckgesetzt`,
      event: 'sync.outbox.recovery',
      count: entries.length,
    })
  } catch (err) {
    logger.warn({
      message: 'IN_FLIGHT-Recovery fehlgeschlagen',
      event: 'sync.outbox.recovery_failed',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
  }
}

interface PushResult {
  accepted: number
  rejected: number
  details: SyncRunRecordDetail[]
}

interface PushBatchResult extends PushResult {
  // Roh-Anzahl der aus der Outbox gezogenen Eintraege (inkl. superseded) —
  // steuert den Drain-Loop: nur ein voller Batch (=== PUSH_BATCH_SIZE) laesst
  // weitere vermuten. Bewusst NICHT die Kandidaten-Anzahl nach Coalescing,
  // sonst wuerde ein Batch voller superseded-Duplikate den Drain abbrechen,
  // obwohl weitere faellige Eintraege warten.
  fetched: number
}

const runPushBatch = async (app: Application, connection: CloudConnection): Promise<PushBatchResult> => {
  const cloudToken = decryptCloudToken(connection.cloudToken)
  if (!cloudToken) return { accepted: 0, rejected: 0, details: [], fetched: 0 }
  const { entries, fetched } = await fetchPendingOutbox(app)
  if (entries.length === 0) return { accepted: 0, rejected: 0, details: [], fetched }
  // Per-Record-Details fuer den sync-run-Eintrag (accepted + rejected/conflict).
  const details: SyncRunRecordDetail[] = []
  // Knex serialisiert Objekte beim Insert in die SQLite-TEXT-Spalte `payload`
  // automatisch als JSON-String, parsed beim Select aber nicht zurueck.
  // Ohne diesen Parse-Schritt schickt der Worker den rohen JSON-String an die
  // Cloud, dort verteilt `{...string}` den String zeichenweise und AJV lehnt
  // alle Ops mit "must have required property '<field>'" ab.
  const ops: SyncOpEntry[] = entries.map(e => ({
    _id: e._id,
    service: e.service,
    op: e.op,
    entityId: e.entityId,
    payload: typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload,
    occurredAt: e.occurredAt,
    syncSource: e.syncSource,
  }))
  await markOutboxInFlight(
    app,
    entries.map(e => e._id),
  )
  try {
    const response = await cloudFetch(connection.cloudUrl, cloudToken, '/sync-push', {
      method: 'POST',
      body: JSON.stringify({ ops }),
      timeoutMs: PUSH_TIMEOUT_MS,
    })
    if (response.status === 401) {
      await handleCloudAuthError(app, connection, response, 'push')
    }
    throwIfRateLimited(response, 'push')
    if (!response.ok) {
      const text = await response.text().catch(() => 'Unbekannter Fehler')
      throw new Error(buildCloudErrorMessage('Push', response.status, text, { phase: 'push' }))
    }
    const body = (await response.json()) as { accepted: string[]; rejected: SyncRejection[] }
    await markOutboxAcked(app, body.accepted)
    for (const id of body.accepted) {
      const entry = entries.find(e => e._id === id)
      if (!entry) continue
      details.push({
        service: entry.service,
        entityId: entry.entityId,
        op: entry.op,
        status: SyncRunRecordStatus.ACCEPTED,
      })
    }
    // Cloud-Rejects nach Klassifikation behandeln:
    //  - 'transient' → markOutboxRetry mit Backoff; bei MAX_ATTEMPTS-Erreichen
    //    Eskalation zu PUSH_REJECTED-Conflict
    //  - 'conflict' → sofort sync-conflicts-Eintrag (User-Resolution noetig)
    //  - 'terminal' (Default) → markOutboxTerminal ohne Conflict
    //
    // Cloud-Versionen ohne `classification`-Feld liefern `undefined` → Fallback
    // 'terminal' (Backwards-Compat mit alter Cloud).
    for (const r of body.rejected ?? []) {
      const entry = entries.find(e => e._id === r._id)
      if (!entry) continue
      const classification = r.classification ?? SyncRejectionClassification.TERMINAL
      let recordStatus: SyncRunRecordStatus = SyncRunRecordStatus.REJECTED
      if (classification === SyncRejectionClassification.TRANSIENT) {
        // Eskalationsgrenze via getestetem Domain-Helper (backoff-schedule.ts) —
        // nicht inline re-implementieren.
        if (shouldEscalateAfterRetry(entry.attempts ?? 0)) {
          const conflictId = await escalateToConflict(
            app,
            entry,
            r,
            SyncConflictReason.PUSH_REJECTED,
            connection.tenantId,
            connection.locationId ?? null,
          )
          await markOutboxTerminal(app, [r._id], r.reason, conflictId)
          recordStatus = SyncRunRecordStatus.CONFLICT
        } else {
          await markOutboxRetry(app, [{ _id: r._id, attempts: entry.attempts ?? 0 }], r.reason)
          recordStatus = SyncRunRecordStatus.RETRY
        }
      } else if (classification === SyncRejectionClassification.CONFLICT) {
        const conflictId = await escalateToConflict(
          app,
          entry,
          r,
          r.conflictReason ?? SyncConflictReason.PUSH_REJECTED,
          connection.tenantId,
          connection.locationId ?? null,
        )
        await markOutboxTerminal(app, [r._id], r.reason, conflictId)
        recordStatus = SyncRunRecordStatus.CONFLICT
      } else {
        await markOutboxTerminal(app, [r._id], r.reason)
        recordStatus = SyncRunRecordStatus.REJECTED
      }
      // Pro abgelehntem Record eine strukturierte Logzeile — sonst ist der Edge
      // beim Debuggen blind (der Push-Aggregat-Run loggt nur Zaehler). Der
      // `reason` stammt von der Cloud (sync-push-Receiver) und ist am Edge die
      // einzige Quelle fuer das WARUM. Retry = info (heilt sich i.d.R. selbst),
      // terminal/conflict = warn (braucht Eingriff).
      const rejectLog = recordStatus === SyncRunRecordStatus.RETRY ? logger.info : logger.warn
      rejectLog.call(logger, {
        message: `Sync-Push abgelehnt: ${entry.service}/${entry.entityId} (${recordStatus})`,
        event: 'sync.push.op_rejected',
        service: entry.service,
        entityId: entry.entityId,
        op: entry.op,
        classification,
        status: recordStatus,
        attempts: (entry.attempts ?? 0) + 1,
        reason: r.reason,
      })
      details.push({
        service: entry.service,
        entityId: entry.entityId,
        op: entry.op,
        status: recordStatus,
        reason: r.reason,
      })
    }
    return {
      accepted: body.accepted.length,
      rejected: (body.rejected ?? []).length,
      details,
      fetched,
    }
  } catch (err) {
    // Rate-Limit (429) VOR dem generischen Retry-Pfad: die Batch war nie in
    // Bewertung, darf also keinen Fehlversuch buchen (siehe
    // markOutboxRateLimited).
    //
    // Die Wartezeit kommt aus `Retry-After`, ersatzweise aus der Fensterlaenge
    // der Cloud (60 s) — bewusst NICHT aus `backoffMs(attempts)`: weil `attempts`
    // hier eingefroren bleibt, waere dessen Wert ueber alle Wiederholungen
    // konstant und obendrein pro Eintrag verschieden (30 s fuer frische, Stunden
    // fuer alte Eintraege derselben Batch). Ein Rueckstau-Signal betrifft die
    // Verbindung, nicht den einzelnen Datensatz.
    if (err instanceof CloudRateLimitedError) {
      await markOutboxRateLimited(app, entries, err.retryAfterMs, err.message)
      throw err
    }
    // Network-Errors / 5xx ohne Response-Body → Backoff-Retry, kein Pile-Up
    // beim Cloud-Restart. Alle Eintraege der Batch bekommen denselben
    // attempts++ und denselben naechsten Slot.
    const errorMessage = err instanceof Error ? err.message : String(err)
    await markOutboxRetry(
      app,
      entries.map(e => ({ _id: e._id, attempts: e.attempts ?? 0 })),
      errorMessage,
    )
    throw err
  }
}

/**
 * Push-Phase eines Sync-Cycles: draint die Outbox batch-weise, statt nur einen
 * einzelnen Batch zu schicken. Solange ein Batch VOLL war (=== PUSH_BATCH_SIZE),
 * liegen sehr wahrscheinlich weitere faellige Eintraege in der Outbox — direkt
 * weiterpushen, statt auf den naechsten Tick zu warten (bei 10k Backlog und
 * 300s-Intervall sonst ~8h Rueckstand). Analog zum Pull, der bis zu 200 Seiten
 * pro Tick zieht; MAX_PUSH_BATCHES_PER_CYCLE deckelt den Cycle.
 *
 * Abbruch bei Teilbatch (Outbox fuer diesen Tick leergezogen) oder Fehler
 * (Netzwerk/HTTP/401 wirft wie bisher — der Aufrufer protokolliert FAILURE;
 * bereits geackte Batches sind in der Outbox persistiert, der fehlgeschlagene
 * Batch ist via markOutboxRetry auf pending+Backoff zurueckgesetzt).
 *
 * Export nur fuer den Fokus-Test (test/workers/cloud-sync-push-drain.test.ts).
 */
export const runPush = async (app: Application, connection: CloudConnection): Promise<PushResult> => {
  let accepted = 0
  let rejected = 0
  const details: SyncRunRecordDetail[] = []
  for (let batch = 0; batch < MAX_PUSH_BATCHES_PER_CYCLE; batch++) {
    const result = await runPushBatch(app, connection)
    accepted += result.accepted
    rejected += result.rejected
    // Aggregat-Kappung ueber alle Batches — die UI erkennt die Kappung ueber
    // recordCount > details.length (siehe MAX_SYNC_RUN_DETAILS).
    for (const detail of result.details) {
      if (details.length >= MAX_SYNC_RUN_DETAILS) break
      details.push(detail)
    }
    if (result.fetched < PUSH_BATCH_SIZE) break
  }
  return { accepted, rejected, details }
}

interface PullResult {
  count: number
  /** Ueber alle Seiten gezaehlt. `details` ist gekappt und taugt dafuer nicht (#1719). */
  rejected: number
  details: SyncRunRecordDetail[]
}

/** Export nur fuer den Fokus-Test (test/workers/cloud-sync-rate-limit.test.ts). */
export const runPullForService = async (
  app: Application,
  connection: CloudConnection,
  service: string,
): Promise<PullResult> => {
  const cloudToken = decryptCloudToken(connection.cloudToken)
  if (!cloudToken) return { count: 0, rejected: 0, details: [] }
  const cursor = await (app.service(syncCursorPath) as any)
    .get(`cloud:${service}`, { provider: undefined } as any)
    .catch(() => null)
  const since = cursor?.lastPullAt as string | undefined

  let total = 0
  let rejected = 0
  // Per-Record-Details (gekappt) fuer den sync-run-Eintrag.
  const details: SyncRunRecordDetail[] = []
  let cursorToken: string | undefined
  // Visibility-Snapshot der Cloud — wird nur beim Initial-Pull (page 0,
  // since=undefined) geliefert. Speichern fuer Reconciliation am Loop-Ende.
  let visibilitySnapshot: string[] | undefined
  // Cursor-Quelle: Cloud-`serverTimestamp` der ERSTEN Seite (High-Watermark).
  // NICHT die Edge-Uhr — der inkrementelle Filter `updatedAt > since` vergleicht
  // gegen Cloud-Zeit; eine vorausgehende Edge-Uhr würde Records dauerhaft überspringen.
  let serverTimestamp: string | undefined
  for (let page = 0; page < 200; page++) {
    const params = new URLSearchParams()
    params.set('service', service)
    params.set('limit', String(PULL_PAGE_SIZE))
    if (since) params.set('since', since)
    if (cursorToken) params.set('cursor', cursorToken)

    const response = await cloudFetch(connection.cloudUrl, cloudToken, `/sync-pull?${params.toString()}`, {
      method: 'GET',
      timeoutMs: PULL_TIMEOUT_MS,
    })
    if (response.status === 401) {
      await handleCloudAuthError(app, connection, response, `pull:${service}`)
    }
    // Wirft vor dem Cursor-Update am Loop-Ende: `lastPullAt` bleibt stehen, die
    // bereits angewandten Seiten sind idempotent (Upsert) — der naechste Tick
    // holt dieselbe Strecke ohne Verlust nach.
    throwIfRateLimited(response, `pull:${service}`)
    if (!response.ok) {
      const text = await response.text().catch(() => 'Unbekannter Fehler')
      // Mandantensperre fuer den POS merken (#1401) — der Fehler laeuft danach unveraendert weiter.
      const suspension = readCloudTenantSuspension(response.status, text)
      if (suspension) markCloudTenantSuspended(app, suspension.tenantStatus)
      throw new Error(
        buildCloudErrorMessage(`Pull (${service})`, response.status, text, {
          phase: 'pull',
          service,
        }),
      )
    }
    const body = (await response.json()) as SyncPullResponse
    if (page === 0) {
      serverTimestamp = body.serverTimestamp
      if (Array.isArray(body.visibilitySnapshot)) {
        visibilitySnapshot = body.visibilitySnapshot
      }
    }
    // Apply via geteiltem Modul (Batch-Existenz-Check, fromSync-Upsert,
    // Per-Record-Fehlerbehandlung) — Details gekappt aggregieren.
    // `expectedTenantId`: der Mandant, auf den dieser Edge gepairt ist (#337). Steht
    // dreizehn Zeilen tiefer schon einmal als `connection.tenantId!` fuer
    // `reconcileStaleUsers`; hier bewusst OHNE `!`, weil der Guard bei fehlendem Wert
    // aus sein soll statt zu raten.
    const pageResult = await applyPulledRecords(app, service, body.records, {
      expectedTenantId: connection.tenantId,
      connectionId: connection._id,
    })
    rejected += pageResult.rejected
    for (const detail of pageResult.details) {
      if (details.length >= MAX_SYNC_RUN_DETAILS) break
      details.push(detail)
    }
    total += body.records.length
    if (!body.hasMore || !body.nextCursor) break
    cursorToken = body.nextCursor
  }
  // Die Cloud hat den Pull angenommen, der Mandant ist also nicht (mehr) gesperrt (#1401).
  clearCloudTenantSuspension(app)
  // `updatedAt` NICHT manuell setzen — `syncCursorPatchSchema` ist ein strikter
  // Pick aus dem Vollschema und enthaelt nur die fachlichen Patch-Felder
  // (lastPullAt etc.). `updatedAt` wird serverseitig vom resolveData-Resolver
  // des sync-cursor-Service gesetzt (siehe sync-cursor.ts).
  await upsertCursor(app, service, {
    lastPullAt: serverTimestamp ?? new Date().toISOString(),
  })

  // Reconciliation: stale-Records, die nicht (mehr) im Visibility-Snapshot
  // der Cloud auftauchen, werden lokal archiviert. Aktuell nur fuer `users`,
  // weil Filial-Membership-Wechsel der konkrete Anwendungsfall ist.
  // Records werden NICHT geloescht — Working-Times, Orders etc. referenzieren
  // weiterhin auf die User-IDs. `status: ARCHIVED` sperrt den Login (Passwort
  // und POS-PIN, sessionwirksam) und blendet den User aus der
  // POS-Personalauswahl aus; in der Admin-User-Liste bleibt er sichtbar, sonst
  // waere er nicht mehr reaktivierbar (#187 — bis dahin war der Status am Edge
  // vollstaendig wirkungslos, obwohl dieser Kommentar das Gegenteil behauptete).
  if (service === 'users' && Array.isArray(visibilitySnapshot)) {
    await reconcileStaleUsers(app, visibilitySnapshot, connection.tenantId!)
  }

  return { count: total, rejected, details }
}

/**
 * Setzt alle lokalen User auf `status: ARCHIVED`, deren `_id` nicht im
 * Visibility-Snapshot der Cloud auftaucht. Geht davon aus, dass der Snapshot
 * vollstaendig ist (alle fuer diese Edge sichtbaren User).
 *
 * Welche User das betrifft, entscheidet `selectStaleUsersToArchive` — dort steht
 * auch, warum Rollen der Push-Blockliste (`tenant:owner`) ausgenommen sind.
 *
 * Idempotent — bereits archivierte User bleiben unangetastet.
 */
const reconcileStaleUsers = async (app: Application, cloudVisibleIds: string[], tenantId: string): Promise<void> => {
  const startedAt = new Date().toISOString()
  const startMs = performance.now()
  try {
    const local = (await app.service('users' as any).find({
      provider: undefined,
      paginate: false,
      // `role` mitlesen: ohne das Feld liefe die Push-Blocklisten-Ausnahme in
      // `selectStaleUsersToArchive` ins Leere (jede Rolle waere `undefined`).
      // `tenantId` explizit — der interne Aufruf traegt keinen User, also
      // stempelt `multiTenancy` hier NICHT.
      query: { tenantId, $select: ['_id', 'status', 'role'] },
    } as any)) as Array<{ _id: string; status?: string; role?: string }>
    const list = Array.isArray(local) ? local : []
    const { toArchive, keptUnpushable } = selectStaleUsersToArchive(list, cloudVisibleIds)
    if (keptUnpushable.length > 0) {
      logger.info({
        message: 'User-Reconciliation: nie gepushte Rollen von der Archivierung ausgenommen',
        event: 'sync.reconcile.users_kept_unpushable',
        kept: keptUnpushable.length,
        totalLocal: list.length,
      })
    }
    let archived = 0
    for (const id of toArchive) {
      try {
        // `fromSync: true`: die Archivierung ist Cloud-getrieben (Visibility-
        // Snapshot = Source of Truth). Ohne das Flag wuerde der Outbox-Recorder
        // den Patch als Edge-Mutation aufnehmen und zur Cloud zurueckpushen
        // (Sync-Echo) — inklusive Risiko, dort juengere Staende zu ueberschreiben.
        await app
          .service('users' as any)
          .patch(id, { status: 'ARCHIVED' } as any, { provider: undefined, fromSync: true } as any)
        archived++
      } catch (err) {
        logger.warn({
          message: 'User-Reconciliation: Archivieren fehlgeschlagen',
          event: 'sync.reconcile.archive_failed',
          entityId: id,
          errorMessage: err instanceof Error ? err.message : String(err),
        })
      }
    }
    if (archived > 0) {
      logger.info({
        message: 'User-Reconciliation: stale User archiviert',
        event: 'sync.reconcile.users_archived',
        archived,
        totalLocal: list.length,
        totalVisible: cloudVisibleIds.length,
      })
      // sync-run-Eintrag nur wenn tatsaechlich archiviert wurde (Filter-Regel).
      await recordSyncRun(app, {
        tenantId,
        phase: SyncRunPhase.RECONCILE,
        direction: SyncRunDirection.CLOUD_TO_EDGE,
        service: 'users',
        recordCount: archived,
        archived,
        durationMs: Math.round(performance.now() - startMs),
        outcome: SyncRunOutcome.SUCCESS,
        triggeredBy: SyncRunTrigger.SCHEDULER,
        startedAt,
      })
    }
  } catch (err) {
    logger.warn({
      message: 'User-Reconciliation fehlgeschlagen',
      event: 'sync.reconcile.failed',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
  }
}

/**
 * Baut den Fremd-Mandanten-Block des Heartbeat-Bodys aus der Raste auf der
 * Connection (#337) — oder `undefined`, wenn nie etwas gesehen wurde (der Normalfall).
 *
 * Bewusst eine REINE Funktion ueber bereits geladene Felder: kein Query, kein await,
 * nichts, was werfen kann. Der Heartbeat darf an einer Telemetrie-Nebensache niemals
 * scheitern — drei Fehlversuche bzw. fuenf Minuten ohne OK aktivieren den
 * Notfall-Modus der Edge. `collectDeviceCountsForHeartbeat` loest dasselbe Problem mit
 * try/catch, weil es abfragen muss; hier ist die schaerfere Loesung gratis zu haben.
 *
 * Die Raste ist absichtlich klebrig: Sie wird nur beim Re-Pairing geleert (Restamp im
 * Bootstrap-Runner). Ein Edge, der die Sichtung nur einmal meldete, koennte sie an
 * einen Tick verlieren, in dem die Cloud gerade nicht erreichbar war — und dann ist der
 * Befund fuer immer weg.
 */
const buildForeignTenantHeartbeatBlock = (
  connection: CloudConnection,
): { at: string; count: number; tenantId?: string } | undefined => {
  const at = connection.foreignTenantRecordsAt
  if (typeof at !== 'string' || at.length === 0) return undefined
  const rawCount = connection.foreignTenantRecordsCount
  const count = typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 1
  const tenantId = connection.foreignTenantRecordsLastTenantId
  return {
    at,
    count,
    ...(typeof tenantId === 'string' && tenantId.length > 0 ? { tenantId } : {}),
  }
}

const runHeartbeat = async (app: Application, connection: CloudConnection): Promise<SyncHeartbeatResponse | null> => {
  const cloudToken = decryptCloudToken(connection.cloudToken)
  if (!cloudToken) return null
  const startMonotonic = performance.now()
  // Vor dem Fetch ermitteln und vollstaendig fehler-isoliert (liefert im
  // Zweifel null): ein Fehler hier duerfte niemals den Heartbeat scheitern
  // lassen — drei Fehlschlaege aktivieren den Notfall-Modus der Edge.
  const deviceConnections = await collectDeviceCountsForHeartbeat(app, connection.tenantId)
  // Update-Status der Kassen (core#1612): gleiche Isolation wie oben, im Zweifel `undefined`. Ohne frische
  // Meldung fehlt das Feld, die Cloud behaelt den letzten Stand (nie eine leere Liste, siehe Sammler).
  const deviceUpdateStatus = await collectDeviceUpdateStatusForHeartbeat(app, connection.tenantId)
  // Fremd-Mandanten-Raste (#337) — rein aus der bereits geladenen Connection, kein
  // Query. Ein Tick Verzug ist belanglos: Die Raste ist klebrig, nicht momentan.
  const foreignTenantRecords = buildForeignTenantHeartbeatBlock(connection)
  const response = await cloudFetch(connection.cloudUrl, cloudToken, '/sync-heartbeat', {
    method: 'POST',
    body: JSON.stringify({
      edgeTimestamp: new Date().toISOString(),
      edgeClockMonotonicMs: Math.round(startMonotonic),
      edgeVersion: APP_VERSION,
      ...(deviceConnections ? { deviceConnections } : {}),
      ...(deviceUpdateStatus !== undefined ? { deviceUpdateStatus } : {}),
      ...(foreignTenantRecords ? { foreignTenantRecords } : {}),
      // Zustand des Token-Schluessels (core#1508), nie der Wert — wirft nie.
      ...buildTokenKeyHeartbeatBlock(),
    }),
    timeoutMs: HEARTBEAT_TIMEOUT_MS,
  })
  if (response.status === 401) {
    await handleCloudAuthError(app, connection, response, 'heartbeat')
  }
  // Der kritischste der fuenf Aufrufe: ohne diese Zeile zaehlt ein 429 in
  // `runHeartbeatPhase` als Fehlversuch und aktiviert nach dreien den
  // Notfall-Modus der gesamten Edge.
  throwIfRateLimited(response, 'heartbeat')
  if (!response.ok) {
    const text = await response.text().catch(() => 'Unbekannter Fehler')
    throw new Error(`Heartbeat fehlgeschlagen: ${response.status} ${text}`)
  }
  const body = (await response.json()) as SyncHeartbeatResponse
  // Erfolgreicher Heartbeat: lastHeartbeatOk markieren, Failure-Counter resetten.
  // Falls Notfall-Modus aktiv war: er wird *nicht* hier automatisch deaktiviert
  // — der Reconciliation-Flow (Phase 5) deaktiviert ihn erst, nachdem die
  // gepufferten lokalen Overrides mit der Cloud abgeglichen wurden.
  // edgeTokenExpiresAt-Update-Strategie:
  // 1. Cloud liefert `nextTokenExpiresAt` (auch ohne Token-Rotation, sobald
  //    Cloud-Side das Feld immer setzt) → bevorzugen
  // 2. Sonst: aktuelles `cloudToken` (JWT) decodieren und `exp` extrahieren,
  //    falls noch nichts in der DB steht (Initial-Bootstrap-Fall)
  let edgeTokenExpiresAt: string | undefined = body.nextTokenExpiresAt
  if (!edgeTokenExpiresAt && !connection.edgeTokenExpiresAt) {
    edgeTokenExpiresAt = extractJwtExpiry(cloudToken)
  }

  // `lastSyncAt` wird hier BEWUSST NICHT gesetzt.
  //
  // Ein Heartbeat traegt keine Geschaeftsdaten — er beweist nur Erreichbarkeit
  // und traegt die Token-Rotation. Frueher stempelte er trotzdem `lastSyncAt`,
  // wodurch der Keepalive (alle 4 h, modusunabhaengig) im UI als „Cloud-Sync"
  // erschien: im Modus `scheduled` behauptete der Edge damit einen Abgleich,
  // den es nie gab, und das Sync-Alter-Banner sprang trotz korrekt
  // eingehaltenem Zeitplan an. Erreichbarkeit lebt in `lastHeartbeatOk`
  // (dieser Patch) und `lastCloudContactAt` (Realtime-Worker);
  // `lastSyncAt` bedeutet ab jetzt ausschliesslich „letzter Datenabgleich"
  // und wird nur von `stampLastSyncAt` gesetzt.
  await (app.service(cloudConnectionPath) as any)._patch(connection._id, {
    lastClockSkewMs: body.clockSkewMs,
    lastHeartbeatOk: new Date().toISOString(),
    consecutiveHeartbeatFailures: 0,
    ...(edgeTokenExpiresAt ? { edgeTokenExpiresAt } : {}),
  })
  if (body.nextToken) {
    const newExpiry = body.nextTokenExpiresAt ?? extractJwtExpiry(body.nextToken)
    await (app.service(cloudConnectionPath) as any)._patch(connection._id, {
      cloudToken: encryptCloudToken(body.nextToken),
      ...(newExpiry ? { edgeTokenExpiresAt: newExpiry } : {}),
    })
  }
  // Mindestversionen (core#1440): reine Auskunft, eigener fehler-isolierter Patch — nie ein Grund, den
  // Heartbeat scheitern zu lassen.
  await persistMinVersions(app, connection, body)
  if (body.clockSkewStatus === ClockSkewStatus.ERROR) {
    logger.warn({
      message: 'Clock-Skew zu hoch — Push pausiert',
      event: 'sync.clock_skew.error',
      skewMs: body.clockSkewMs,
    })
  }
  return body
}

/**
 * Reconciliation der Emergency-Override-Patches nach Cloud-Reconnect.
 *
 * Wird aufgerufen, wenn der Edge im Notfall-Modus lokale Drucker-Änderungen
 * akzeptiert hat (`pending-local-overrides` enthält Einträge) und der Cloud-
 * Heartbeat wieder erfolgreich ist. Schickt die gepufferten Patches an
 * `/sync-reconcile-overrides`, die Cloud entscheidet pro Eintrag per
 * Old-Value-Vergleich.
 *
 * Ergebnis: Akzeptierte Einträge werden lokal gelöscht (Edge gewinnt, Cloud
 * hat den Patch übernommen). Konflikte bleiben als `status='CONFLICT'`
 * stehen — UI-gestützte Auflösung ist Folge-Phase.
 *
 * Wenn keine Konflikte mehr offen sind, wird der `emergencyOverride`-Flag
 * der Cloud-Connection zurückgesetzt.
 */
const runReconcileOverrides = async (app: Application, connection: CloudConnection): Promise<void> => {
  if (!connection.emergencyOverride) return
  const cloudToken = decryptCloudToken(connection.cloudToken)
  if (!cloudToken) return

  // Frischen Stand lesen, BEVOR ueber das Deaktivieren entschieden wird.
  // `connection` stammt vom Anfang des Sync-Zyklus und hat Push- und
  // Pull-Phasen hinter sich; aktiviert der Operator in diesem Fenster manuell,
  // traegt der Snapshot noch `emergencyOverrideSource: 'AUTO'` — der Fast-Path
  // wuerde die frische Entscheidung wegraeumen. Genau die Race, gegen die
  // `emergencyOverrideSource` eingefuehrt wurde.
  const current =
    ((await (app.service(cloudConnectionPath) as any)
      ._get(connection._id)
      .catch(() => null)) as CloudConnection | null) ?? connection
  if (!current.emergencyOverride) return

  const pending = await findPendingOverrides(app, current.tenantId!)
  if (pending.length === 0) {
    // Keine Overrides mehr offen → Notfall-Modus deaktivieren. Eine noch
    // gueltige MANUELLE Aktivierung bleibt bestehen: sonst raeumt dieser
    // Fast-Path (der ohne jeden Cloud-Call laeuft) eine bewusste
    // Operator-Entscheidung binnen eines Ticks wieder weg.
    if (shouldAutoDeactivateEmergencyOverride(current, { pendingCount: 0, conflictCount: 0 }, Date.now())) {
      await (app.service(cloudConnectionPath) as any)
        ._patch(current._id, {
          emergencyOverride: false,
          emergencyOverrideSince: null,
          emergencyOverrideSource: null,
        })
        .catch(() => undefined)
      logger.info({
        message: 'Emergency-Override deaktiviert — keine ausstehenden Overrides',
        event: 'emergency-override.deactivated',
      })
    }
    return
  }

  const overrides = pending.map(row => ({
    overrideId: row['_id'] as string,
    recordId: row['recordId'] as string,
    fieldPath: row['fieldPath'] as string,
    oldValue: JSON.parse((row['oldValueJson'] as string | null) ?? 'null'),
    newValue: JSON.parse((row['newValueJson'] as string | null) ?? 'null'),
  }))

  const response = await cloudFetch(connection.cloudUrl, cloudToken, '/sync-reconcile-overrides', {
    method: 'POST',
    body: JSON.stringify({ overrides }),
    timeoutMs: PUSH_TIMEOUT_MS,
  })
  if (response.status === 401) {
    await handleCloudAuthError(app, connection, response, 'reconcile-overrides')
    return
  }
  // Wirft statt weich auszusteigen — der Phasen-Wrapper laesst den Error still
  // durch. Wichtig ist nur, dass die pending-Overrides unangetastet bleiben:
  // sie werden erst nach der Cloud-Antwort geloescht bzw. als CONFLICT markiert.
  throwIfRateLimited(response, 'reconcile-overrides')
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    logger.warn({
      message: 'Reconcile-Overrides Cloud-Call fehlgeschlagen',
      event: 'reconcile.cloud_error',
      status: response.status,
      body: text.slice(0, 200),
    })
    return
  }
  const body = (await response.json()) as {
    accepted: Array<{ overrideId: string }>
    conflicts: Array<{ overrideId: string; reason: string }>
  }

  await deleteOverridesByIds(
    app,
    body.accepted.map(a => a.overrideId),
  )
  await markOverridesConflicted(
    app,
    body.conflicts.map(c => c.overrideId),
  )

  logger.info({
    message: 'Emergency-Override-Reconcile abgeschlossen',
    event: body.conflicts.length === 0 ? 'reconcile.fast-path' : 'reconcile.with-conflicts',
    acceptedCount: body.accepted.length,
    conflictCount: body.conflicts.length,
  })

  // Override-Flag nur deaktivieren, wenn KEINE Konflikte mehr offen sind.
  // Konflikte sollen sichtbar bleiben, damit der Admin sie manuell auflösen
  // kann (kommt in Folge-Phase); solange bleibt der Notfall-Modus aktiv, sodass
  // der Edge bei Bedarf weiter lokale Patches akzeptiert.
  if (
    shouldAutoDeactivateEmergencyOverride(
      current,
      { pendingCount: 0, conflictCount: body.conflicts.length },
      Date.now(),
    )
  ) {
    await (app.service(cloudConnectionPath) as any)
      ._patch(current._id, {
        emergencyOverride: false,
        emergencyOverrideSince: null,
        emergencyOverrideSource: null,
      })
      .catch(() => undefined)
    logger.info({
      message: 'Emergency-Override deaktiviert — Reconcile sauber',
      event: 'emergency-override.deactivated',
    })
  }
}

/**
 * Polled die Cloud-`printer-commands`-Queue nach PENDING-Jobs für diesen Edge
 * und führt sie lokal aus (aktuell ausschließlich `TEST_PRINT`).
 *
 * Architektur: Edge ist behind NAT — Cloud kann ihn nicht pushen. Polling im
 * selben Worker wie der Heartbeat hält die Anzahl der ausgehenden Verbindungen
 * minimal und nutzt den bereits existierenden cloud-token. Latenz <30 s ist für
 * Test-Drucke akzeptabel.
 *
 * Idempotenz: Wir setzen IN_PROGRESS vor der Ausführung. Doppel-Pulls (z. B.
 * Worker-Restart mit verbliebener PENDING-Row) führen also zu mindestens einer
 * Ausführung — Test-Druck ist idempotent (Bon-Ausdruck), daher OK.
 */
const runPullPrinterCommands = async (app: Application, connection: CloudConnection): Promise<number> => {
  const cloudToken = decryptCloudToken(connection.cloudToken)
  if (!cloudToken) return 0
  const startMs = performance.now()

  const response = await cloudFetch(
    connection.cloudUrl,
    cloudToken,
    '/printer-commands?status=PENDING&%24limit=20&%24sort%5BrequestedAt%5D=1',
    { method: 'GET', timeoutMs: HEARTBEAT_TIMEOUT_MS },
  )
  throwIfRateLimited(response, 'printer-commands')
  if (!response.ok) {
    // printer-commands ist eine OPTIONALE Sync-Phase (Test-Drucke aus der Cloud).
    // Die Cloud hat den Endpoint in EDGE_TOKEN_SCOPED_PATHS (authorize.hook) sowie
    // in `secureByDefault.publicServices` (app.ts) freigeschaltet — Mixed-Auth
    // (JWT fuer Admin-POST + edgeToken fuer Edge-Pull/Patch). Aeltere Cloud-
    // Versionen ohne diese Freischaltung antworten weiterhin mit 401/403; das
    // darf hier NICHT das gesamte Pairing zerstoeren. Sobald heartbeat/push/pull
    // weiterhin OK sind, ist der Token gueltig. Soft-Fail: Log + return 0. Wenn
    // der Token wirklich ungueltig waere, faengt der Heartbeat das im naechsten
    // Tick ab und faehrt den Disconnect-Pfad.
    const text = await response.text().catch(() => '')
    logger.warn({
      message: 'printer-commands Pull fehlgeschlagen',
      event: 'printer-commands.pull.error',
      status: response.status,
      body: text.slice(0, 200),
    })
    return 0
  }
  const body = (await response.json()) as
    | {
        data?: Array<{ _id: string; type: string; printerId: string }>
      }
    | Array<{ _id: string; type: string; printerId: string }>
  const commands = Array.isArray(body) ? body : (body.data ?? [])
  if (commands.length === 0) return 0

  for (const cmd of commands) {
    const claimRes = await cloudFetch(connection.cloudUrl, cloudToken, `/printer-commands/${cmd._id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        status: 'IN_PROGRESS',
        pickedUpAt: new Date().toISOString(),
      }),
      timeoutMs: HEARTBEAT_TIMEOUT_MS,
    })
    if (!claimRes.ok) {
      // Andere Edge-Instanz hat zuerst gepatcht oder Job ist weg — überspringen.
      continue
    }

    let finalPatch: Record<string, unknown>
    try {
      if (cmd.type === 'TEST_PRINT') {
        const r = await printServerManager.testPrint(cmd.printerId)
        const firstError = r.results[0]?.error
        finalPatch = r.success
          ? { status: 'DONE', result: 'Testdruck erfolgreich', completedAt: new Date().toISOString() }
          : {
              status: 'FAILED',
              error: firstError ?? 'Testdruck fehlgeschlagen',
              completedAt: new Date().toISOString(),
            }
      } else {
        finalPatch = {
          status: 'FAILED',
          error: `Unbekannter Befehlstyp: ${cmd.type}`,
          completedAt: new Date().toISOString(),
        }
      }
    } catch (err) {
      finalPatch = {
        status: 'FAILED',
        error: err instanceof Error ? err.message : String(err),
        completedAt: new Date().toISOString(),
      }
    }

    await cloudFetch(connection.cloudUrl, cloudToken, `/printer-commands/${cmd._id}`, {
      method: 'PATCH',
      body: JSON.stringify(finalPatch),
      timeoutMs: HEARTBEAT_TIMEOUT_MS,
    }).catch(err => {
      logger.warn({
        message: 'printer-commands Result-PATCH fehlgeschlagen',
        event: 'printer-commands.result.patch_error',
        commandId: cmd._id,
        errorMessage: err instanceof Error ? err.message : String(err),
      })
    })
  }

  logger.info({
    message: 'printer-commands ausgeführt',
    event: 'printer-commands.completed',
    count: commands.length,
    durationMs: Math.round(performance.now() - startMs),
  })
  return commands.length
}

// ---------------------------------------------------------------------------
// Sync-Phasen: `runSyncOnce` ist reine Ablaufsteuerung — Timing, sync-run-
// Persistenz und die Cloud-Unreachable-Klassifizierung der Fehler-Logs der
// Push-/Pull-Phasen leben EINMALIG im gemeinsamen Runner `runRecordedPhase`.
// ---------------------------------------------------------------------------

interface RecordedPhaseResult<TResult> {
  /** Phasen-Ergebnis — `null`, wenn die Phase mit Exception abgebrochen wurde. */
  result: TResult | null
  errorMessage?: string
  /** true bei Cloud-401 (EdgePairingRequiredError) — Aufrufer bricht Folge-Phasen ab. */
  pairingRequired: boolean
  /** true bei Cloud-429 — Aufrufer bricht Folge-Phasen ab, ohne sie als Fehler zu werten. */
  rateLimited: boolean
  /** Fruehester Zeitpunkt (ms seit Epoch) fuer den naechsten Versuch, nur bei `rateLimited`. */
  rateLimitedUntilMs?: number
}

interface RunRecordedPhaseOptions<TResult> {
  app: Application
  tenantId: string
  phase: RecordSyncRunInput['phase']
  direction: SyncRunDirection
  service: string | null
  triggeredBy: SyncRunTrigger
  /** Wide-Event fuer den Exception-Fall (`sync.push.worker_exception` etc.). */
  failureLog: { message: string; event: string }
  execute: () => Promise<TResult>
  /**
   * Mappt das Phasen-Ergebnis auf die recordSyncRun-Felder des Erfolgsfalls.
   * recordSyncRun filtert selbst (push: accepted+rejected>0, pull:
   * recordCount>0) — der Mapper muss nicht gaten.
   */
  toSuccessRun: (
    result: TResult,
  ) => Pick<RecordSyncRunInput, 'recordCount' | 'accepted' | 'rejected' | 'details' | 'outcome'>
}

const runRecordedPhase = async <TResult>(
  options: RunRecordedPhaseOptions<TResult>,
): Promise<RecordedPhaseResult<TResult>> => {
  const startedAt = new Date().toISOString()
  const startMs = performance.now()
  const runBase = {
    tenantId: options.tenantId,
    phase: options.phase,
    direction: options.direction,
    service: options.service,
    triggeredBy: options.triggeredBy,
    startedAt,
  }
  try {
    const result = await options.execute()
    await recordSyncRun(options.app, {
      ...runBase,
      durationMs: Math.round(performance.now() - startMs),
      ...options.toSuccessRun(result),
    })
    return { result, pairingRequired: false, rateLimited: false }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err)
    // Cloud-Rueckstau (429) ist kein Phasen-Fehler: der Vorgang hat nicht
    // stattgefunden, aber nichts ist verloren und nichts gescheitert. Deshalb
    // `throttled` statt `failure` in der Historie — und kein zweites Log, die
    // Quelle (`throwIfRateLimited`) hat den Fall bereits mit Retry-After
    // protokolliert.
    const rateLimited = err instanceof CloudRateLimitedError
    if (!rateLimited) {
      // Stack + AJV-Details nur bei Application-Errors mit-loggen — sonst sieht
      // der Operator nur, ob der Error aus dem Cloud-Fetch oder einem Edge-
      // internen Service-Aufruf stammt. Bei Cloud-Connect-Fehlern (fetch failed,
      // ECONNREFUSED, …) ist der undici-Stack uninformativ — kompakt ohne Stack.
      const cloudUnreachable = isCloudUnreachableError(err)
      logger.warn({
        message: options.failureLog.message,
        event: options.failureLog.event,
        ...(options.service ? { service: options.service } : {}),
        errorName: err instanceof Error ? err.name : undefined,
        errorMessage,
        errorStack: cloudUnreachable ? undefined : err instanceof Error ? err.stack : undefined,
        validationErrors: cloudUnreachable ? undefined : extractAjvValidationErrors(err),
      })
    }
    await recordSyncRun(options.app, {
      ...runBase,
      durationMs: Math.round(performance.now() - startMs),
      outcome: rateLimited ? SyncRunOutcome.THROTTLED : SyncRunOutcome.FAILURE,
      errorMessage,
    })
    return {
      result: null,
      errorMessage,
      pairingRequired: err instanceof EdgePairingRequiredError,
      rateLimited,
      ...(rateLimited ? { rateLimitedUntilMs: Date.now() + (err as CloudRateLimitedError).retryAfterMs } : {}),
    }
  }
}

interface HeartbeatPhaseResult {
  heartbeat: SyncHeartbeatResponse | null
  lastError?: string
  pairingRequired: boolean
  /** Cloud unreachable (DNS/Refused/Timeout) — Aufrufer setzt die Folge-Phasen aus. */
  cloudUnreachable: boolean
  /** Cloud-429 — Aufrufer setzt die Folge-Phasen aus, ohne Fehlversuch zu buchen. */
  rateLimited: boolean
  /** Fruehester Zeitpunkt (ms seit Epoch) fuer den naechsten Versuch, nur bei `rateLimited`. */
  rateLimitedUntilMs?: number
}

/**
 * Heartbeat-Phase inkl. Emergency-Override-Failure-Tracking und sync-run-
 * Protokollierung. Laeuft NICHT ueber runRecordedPhase: Heartbeats haben
 * eigene Outcome-Regeln (nur Token-Rotation, Skew-Warning oder Fehler werden
 * protokolliert — stille Pings nicht) und kein worker_exception-Log.
 *
 * Export nur fuer den Fokus-Test (test/workers/cloud-sync-rate-limit.test.ts).
 */
export const runHeartbeatPhase = async (
  app: Application,
  connection: CloudConnection,
  triggeredBy: SyncRunTrigger,
): Promise<HeartbeatPhaseResult> => {
  const hbStartedAt = new Date().toISOString()
  const hbStartMs = performance.now()
  let lastError: string | undefined
  let pairingRequired = false
  let rateLimited = false
  let rateLimitedUntilMs: number | undefined
  // heartbeatError aufbewahren, damit wir nach `runHeartbeat()` zwischen
  // Connectivity-Fehlern (Cloud unreachable, kompakt loggen) und echten
  // Application-Fehlern (Stack-Trace + AJV-Details) unterscheiden koennen.
  let heartbeatError: unknown = null
  const heartbeat = await runHeartbeat(app, connection).catch(err => {
    heartbeatError = err
    lastError = err instanceof Error ? err.message : String(err)
    if (err instanceof EdgePairingRequiredError) pairingRequired = true
    if (err instanceof CloudRateLimitedError) {
      rateLimited = true
      rateLimitedUntilMs = Date.now() + err.retryAfterMs
    }
    return null
  })
  // Failure-Tracking für Emergency-Override (ADR `docs/adr/0001-emergency-override.md`).
  // Nur bei "echten" Heartbeat-Fehlern hochzählen — nicht bei Pairing-401
  // (Pairing-Required ist eine andere Failure-Klasse, dafür ist der
  // pairingStatus-DISCONNECTED-Pfad zuständig) und nicht bei Cloud-429.
  //
  // Der 429-Ausschluss ist der Kern dieser Datei-Aenderung: die Cloud sagt
  // „spaeter", nicht „kaputt". Drei gezaehlte 429 in Folge haetten sonst den
  // Notfall-Modus der GESAMTEN Edge aktiviert — ein Rate-Limit der Cloud haette
  // damit den Kunden lahmgelegt, den es schuetzen soll
  // (`docs/adr/0019-edge-429-rueckstau-behandlung.md`).
  if (heartbeat === null && lastError && !pairingRequired && !rateLimited) {
    const nextFailureCount = (connection.consecutiveHeartbeatFailures ?? 0) + 1
    const lastOkMs = connection.lastHeartbeatOk
      ? new Date(connection.lastHeartbeatOk).getTime()
      : connection.connectedAt
        ? new Date(connection.connectedAt).getTime()
        : Date.now()
    const elapsed = Date.now() - lastOkMs
    const shouldActivateOverride = shouldActivateEmergencyOverride(
      connection,
      { failureCount: nextFailureCount, elapsedMsSinceLastOk: elapsed },
      Date.now(),
    )
    const patch: Record<string, unknown> = {
      consecutiveHeartbeatFailures: nextFailureCount,
    }
    if (shouldActivateOverride) {
      patch['emergencyOverride'] = true
      patch['emergencyOverrideSince'] = new Date().toISOString()
      patch['emergencyOverrideSource'] = 'AUTO'
      logger.warn({
        message: 'Emergency-Override aktiviert — Cloud unerreichbar',
        event: 'emergency-override.activated',
        consecutiveFailures: nextFailureCount,
        elapsedMsSinceLastOk: elapsed,
        reason: lastError,
      })
    }
    await (app.service(cloudConnectionPath) as any)._patch(connection._id, patch).catch(() => undefined)
  }
  if (heartbeat === null && lastError) {
    await recordSyncRun(app, {
      tenantId: connection.tenantId!,
      phase: SyncRunPhase.HEARTBEAT,
      direction: SyncRunDirection.EDGE_TO_CLOUD,
      service: null,
      durationMs: Math.round(performance.now() - hbStartMs),
      outcome: rateLimited ? SyncRunOutcome.THROTTLED : SyncRunOutcome.FAILURE,
      errorMessage: lastError,
      triggeredBy,
      startedAt: hbStartedAt,
    })
  } else if (heartbeat) {
    const tokenRotated = !!heartbeat.nextToken
    const skewIssue =
      heartbeat.clockSkewStatus === ClockSkewStatus.WARN || heartbeat.clockSkewStatus === ClockSkewStatus.ERROR
    if (tokenRotated || skewIssue) {
      await recordSyncRun(app, {
        tenantId: connection.tenantId!,
        phase: SyncRunPhase.HEARTBEAT,
        direction: SyncRunDirection.EDGE_TO_CLOUD,
        service: null,
        durationMs: Math.round(performance.now() - hbStartMs),
        outcome: skewIssue ? SyncRunOutcome.PARTIAL : SyncRunOutcome.SUCCESS,
        errorMessage: skewIssue ? `Clock-Skew ${heartbeat.clockSkewStatus} (${heartbeat.clockSkewMs}ms)` : undefined,
        triggeredBy,
        startedAt: hbStartedAt,
      })
    }
  }
  return {
    heartbeat,
    lastError,
    pairingRequired,
    cloudUnreachable: heartbeat === null && isCloudUnreachableError(heartbeatError),
    rateLimited,
    ...(rateLimitedUntilMs !== undefined ? { rateLimitedUntilMs } : {}),
  }
}

/**
 * Reconcile-Phase: Emergency-Override-Patches mit der Cloud abgleichen, falls
 * sie zurueck ist. No-op, wenn kein Override aktiv oder keine
 * pending-local-overrides existieren. Failures duerfen den restlichen Sync
 * nicht blockieren.
 */
const runReconcileOverridesPhase = async (app: Application, connection: CloudConnection): Promise<void> => {
  await runReconcileOverrides(app, connection).catch(err => {
    // 429 hat die Quelle bereits als `sync.rate_limited` protokolliert — kein
    // zweites Log. Die pending-Overrides bleiben unangetastet liegen.
    if (err instanceof CloudRateLimitedError) return
    logger.warn({
      message: 'Reconcile-Overrides mit Exception abgebrochen',
      event: 'reconcile.worker_exception',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
  })
}

/**
 * Printer-Commands-Phase: kurzer Pull direkt nach dem Heartbeat, bevor
 * Push/Pull der Master-Daten laeuft. Failures hier duerfen Push/Pull nicht
 * blockieren — fangen daher den Error ab.
 *
 * Diese Phase ist seit dem Realtime-Trigger nur noch der **Rueckfallweg** fuer
 * den Fall eines getrennten Cloud-Sockets. Den Normalfall bedient
 * `pullPrinterCommandsOnce` (s.u.), angestossen vom `changed`-Event. Der
 * Tick-Takt taugt fuer Test-Drucke naemlich in keinem Modus: die Untergrenze
 * liegt bei 60 s, per `syncIntervalSec` sind bis zu 3600 s erlaubt, und in
 * `scheduled` laeuft ein Cycle ueberhaupt nur im faelligen Slot — waehrend die
 * Cloud-UI nach 60 s aufgibt.
 */
const runPrinterCommandsPhase = async (app: Application, connection: CloudConnection): Promise<void> => {
  await runPullPrinterCommands(app, connection).catch(err => {
    // Cloud-Connect-Fehler haben keinen brauchbaren Stack — nur die
    // Application-Errors loggen wir mit Detail. Symmetrisch zur Behandlung
    // im Phase-Runner der Push-/Pull-Phasen. 429 ist an der Quelle geloggt.
    if (isCloudUnreachableError(err) || err instanceof CloudRateLimitedError) return
    logger.warn({
      message: 'printer-commands Pull-Phase mit Exception abgebrochen',
      event: 'printer-commands.pull.worker_exception',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
  })
}

/**
 * Push-Phase: draint die Outbox und protokolliert das Aggregat als sync-run.
 * Auch reine Reject-Batches werden protokolliert (accepted=0, rejected>0) —
 * der recordSyncRun-Filter laesst accepted+rejected>0 durch und der Operator
 * soll Push-Rejects in der Historie sehen.
 */
const runPushPhase = async (
  app: Application,
  connection: CloudConnection,
  triggeredBy: SyncRunTrigger,
): Promise<RecordedPhaseResult<PushResult>> =>
  runRecordedPhase({
    app,
    tenantId: connection.tenantId!,
    phase: SyncRunPhase.PUSH,
    direction: SyncRunDirection.EDGE_TO_CLOUD,
    service: null,
    triggeredBy,
    failureLog: { message: 'Push-Worker mit Exception abgebrochen', event: 'sync.push.worker_exception' },
    execute: () => runPush(app, connection),
    toSuccessRun: result => ({
      recordCount: result.accepted,
      accepted: result.accepted,
      rejected: result.rejected > 0 ? result.rejected : undefined,
      details: result.details,
      outcome: result.rejected > 0 ? SyncRunOutcome.PARTIAL : SyncRunOutcome.SUCCESS,
    }),
  })

/**
 * Pull-Phase fuer EINEN Master-Data-Service: sync-run nur wenn recordCount>0
 * (recordSyncRun-Filter) ODER Fehler; Teil-Rejects ergeben PARTIAL.
 */
const runPullServicePhase = async (
  app: Application,
  connection: CloudConnection,
  service: string,
  triggeredBy: SyncRunTrigger,
): Promise<RecordedPhaseResult<PullResult>> =>
  runRecordedPhase({
    app,
    tenantId: connection.tenantId!,
    phase: SyncRunPhase.PULL,
    direction: SyncRunDirection.CLOUD_TO_EDGE,
    service,
    triggeredBy,
    failureLog: { message: 'Pull-Worker mit Exception abgebrochen', event: 'sync.pull.worker_exception' },
    execute: () => runPullForService(app, connection, service),
    toSuccessRun: result => ({
      recordCount: result.count,
      rejected: result.rejected > 0 ? result.rejected : undefined,
      details: result.details,
      outcome: result.rejected > 0 ? SyncRunOutcome.PARTIAL : SyncRunOutcome.SUCCESS,
    }),
  })

/**
 * Stempelt `cloud-connection.lastSyncAt` — den letzten erfolgreichen
 * DATENABGLEICH mit der Cloud.
 *
 * Invariante: Das Feld wird genau dann fortgeschrieben, wenn auch ein
 * `sync-runs`-Eintrag entstanden sein kann — also nach einem durchgelaufenen
 * Sync-Cycle (`runSyncOnce`) oder einem getriggerten Stammdaten-Pull
 * (`pullMasterDataServiceOnce`). Damit deckt sich die Kopfzeile „Letzter
 * Datenabgleich" im Admin immer mit dem, was die Sync-Historie zeigt.
 *
 * NICHT gestempelt wird bei: reinem Heartbeat/Keepalive (kein Datentransfer),
 * businessdays-Safety-Poll (eigener Cursor `lastBusinessDaysPullAt`, taucht
 * nicht in der Historie auf) und abgebrochenen Cycles (Cloud unerreichbar,
 * 401, Clock-Skew) — dort bleibt der letzte bekannte Abgleich stehen, was
 * genau die Aussage ist, die der Betreiber braucht.
 *
 * Fehlerisoliert: ein fehlgeschlagener Stempel darf einen erfolgreichen Sync
 * nicht nachtraeglich zum Fehler machen.
 */
const stampLastSyncAt = async (app: Application, connectionId: string): Promise<void> => {
  await (app.service(cloudConnectionPath) as any)
    ._patch(connectionId, { lastSyncAt: new Date().toISOString() })
    .catch((err: unknown) =>
      logger.warn({
        message: 'lastSyncAt konnte nicht gestempelt werden',
        event: 'sync.last_sync_stamp_failed',
        errorMessage: err instanceof Error ? err.message : String(err),
      }),
    )
}

/**
 * Einzelner cursor-basierter Pull eines Master-Data-Service — Einstiegspunkt
 * fuer den Realtime-Worker (Socket-Push-Trigger). Holt die aktive Connection
 * und delegiert an `runPullServicePhase`: identische auditierte Pull-/Apply-/
 * Cursor-Logik wie der periodische Scheduler-Lauf, jetzt inklusive
 * `sync-runs`-Protokollierung.
 *
 * Die Protokollierung ist hier Pflicht, nicht Kosmetik: dieser Pfad laeuft
 * modusunabhaengig (die Cloud pusht `changed` bei jeder Stammdaten-Mutation).
 * Ohne Historien-Eintrag saehe der Betreiber im Modus `scheduled` einen
 * fortgeschriebenen „Letzter Datenabgleich" ohne zugehoerigen Vorgang.
 * `triggeredBy: CLOUD_PUSH` macht die Cloud als Ausloeser sichtbar und
 * unterscheidet den Lauf vom Zeitplan.
 *
 * No-op ohne aktives Pairing; Fehler (inkl. 401→Re-Pairing) landen im
 * sync-run und im Log, werden aber nicht geworfen — der periodische
 * Scheduler-Pull bleibt der Fallback.
 */
export const pullMasterDataServiceOnce = async (app: Application, service: string): Promise<number> => {
  const connection = await getActiveConnection(app).catch(() => null)
  if (!connection) return 0
  const pull = await runPullServicePhase(app, connection, service, SyncRunTrigger.CLOUD_PUSH)
  if (pull.errorMessage) {
    // Zusaetzlich zum generischen Phasen-Log: nur hier steht, dass der Pull
    // realtime-getriggert war — der periodische Lauf hat andere Konsequenzen.
    logger.warn({
      message: 'Realtime-getriggerter Master-Data-Pull fehlgeschlagen',
      event: 'sync.realtime.master_data_pull_failed',
      service,
      errorMessage: pull.errorMessage,
    })
    return 0
  }
  const count = pull.result?.count ?? 0
  if (count > 0) await stampLastSyncAt(app, connection._id)
  return count
}

/**
 * Realtime-getriggerter Abruf der Testdruck-Queue — der Normalweg, seit die
 * Cloud beim Anlegen eines `printer-commands`-Jobs ein `changed`-Event auf den
 * Edge-Kanal schickt (`cloud-realtime.worker.ts`).
 *
 * Bewusst NICHT ueber `pullMasterDataServiceOnce`: `printer-commands` ist kein
 * Stammdaten-Service mit Cursor, sondern eine Kommando-Queue — der Edge claimt
 * per PATCH, fuehrt aus und meldet das Ergebnis zurueck. Er steht deshalb auch
 * nicht in `MASTER_DATA_SERVICES`.
 *
 * Fehler bleiben hier, wie in der Tick-Phase: ein nicht abholbarer Testdruck
 * darf den Realtime-Worker nicht beschaedigen.
 */
export const pullPrinterCommandsOnce = async (app: Application): Promise<void> => {
  const connection = await getActiveConnection(app).catch(() => null)
  if (!connection) return
  await runPrinterCommandsPhase(app, connection)
}

export const runSyncOnce = async (
  app: Application,
  _cloudConnectionId: string,
  triggeredBy: SyncRunTrigger = SyncRunTrigger.SCHEDULER,
): Promise<SyncRunStats> => {
  const start = performance.now()
  const connection = await getActiveConnection(app)
  if (!connection) {
    return { pushed: 0, pulled: 0, durationMs: 0, lastError: 'Keine aktive Cloud-Connection.' }
  }
  const durationMs = () => Math.round(performance.now() - start)

  const hb = await runHeartbeatPhase(app, connection, triggeredBy)
  let lastError = hb.lastError

  if (hb.heartbeat?.clockSkewMs !== undefined && Math.abs(hb.heartbeat.clockSkewMs) > CLOCK_SKEW_ERROR_MS) {
    return { pushed: 0, pulled: 0, durationMs: durationMs(), lastError: 'Clock-Skew zu gross — Push blockiert.' }
  }

  // Wenn der Heartbeat einen 401 gemeldet hat, hat handleCloudAuthError den
  // pairingStatus bereits auf DISCONNECTED gesetzt. Push/Pull-Phasen mit
  // ungueltigem Token zu starten waere nur Larm im Log.
  if (hb.pairingRequired) {
    return { pushed: 0, pulled: 0, durationMs: durationMs(), lastError }
  }

  // Cloud drosselt bereits den Heartbeat — der guenstigste Call des Cycles, mit
  // eigenem Kontingent auf Cloud-Seite. Reconcile/PrinterCommands/Push/Pull
  // jetzt trotzdem zu fahren hiesse, ~9 weitere Requests gegen einen Token zu
  // schicken, dem die Cloud gerade „spaeter" gesagt hat. Wir steigen aus und
  // warten bis `Retry-After` — analog zum cloudUnreachable-Ausstieg unten.
  if (hb.rateLimited) {
    logger.info({
      message: 'Cloud drosselt — Sync-Phasen ausgesetzt bis zum naechsten Versuch',
      event: 'sync.rate_limited.cycle_skipped',
      reason: lastError,
      retryAfterSec: hb.rateLimitedUntilMs ? Math.round((hb.rateLimitedUntilMs - Date.now()) / 1000) : undefined,
    })
    return {
      pushed: 0,
      pulled: 0,
      durationMs: durationMs(),
      lastError,
      ...(hb.rateLimitedUntilMs !== undefined ? { rateLimitedUntilMs: hb.rateLimitedUntilMs } : {}),
    }
  }

  // Cloud unerreichbar (DNS/Refused/Timeout, typisch waehrend Cloud-Restarts):
  // Reconcile/PrinterCommands/Push/Pull haetten ohnehin alle `fetch failed` —
  // jede dieser 9 Phasen wuerde dasselbe undici-Stacktrace-Triplet loggen.
  // Wir steigen kompakt aus und warten auf den naechsten Tick. Das
  // `Sync-Run: heartbeat failure`-Record + Emergency-Override-Tracking sind
  // bereits in der Heartbeat-Phase geschrieben — der Operator sieht die
  // Ursache eindeutig.
  if (hb.cloudUnreachable) {
    logger.info({
      message: 'Cloud unerreichbar — Sync-Phasen ausgesetzt bis zum naechsten Heartbeat',
      event: 'sync.cloud_unreachable',
      reason: lastError,
    })
    return { pushed: 0, pulled: 0, durationMs: durationMs(), lastError }
  }

  const refreshed = (await (app.service(cloudConnectionPath) as any)._get(connection._id)) as CloudConnection

  await runReconcileOverridesPhase(app, refreshed)
  await runPrinterCommandsPhase(app, refreshed)

  const push = await runPushPhase(app, refreshed, triggeredBy)
  const pushed = push.result?.accepted ?? 0
  if (push.errorMessage) lastError = push.errorMessage
  let pairingRequired = push.pairingRequired
  let rateLimitedUntilMs = push.rateLimitedUntilMs
  // Getrennt von `lastError`: der traegt auch einen Heartbeat-Fehler, der den
  // Cycle nicht verhindert hat. Fuer den `lastSyncAt`-Stempel zaehlt nur, ob
  // die datentragenden Phasen sauber durchliefen.
  let phaseError = push.errorMessage

  // Wenn Push 401 sah, ist der Token kaputt — Pull-Schleife waere nur Larm.
  if (pairingRequired) {
    return { pushed, pulled: 0, durationMs: durationMs(), lastError }
  }

  // Dasselbe Argument bei 429: die Datenpfade teilen sich ein Kontingent, ein
  // gedrosselter Push heisst also, dass auch die acht Pulls abgewiesen wuerden.
  if (push.rateLimited) {
    return {
      pushed,
      pulled: 0,
      durationMs: durationMs(),
      lastError,
      ...(rateLimitedUntilMs !== undefined ? { rateLimitedUntilMs } : {}),
    }
  }

  let pulled = 0
  for (const service of MASTER_DATA_SERVICES) {
    if (pairingRequired) break
    const pull = await runPullServicePhase(app, refreshed, service, triggeredBy)
    pulled += pull.result?.count ?? 0
    if (pull.errorMessage) {
      lastError = pull.errorMessage
      phaseError = pull.errorMessage
    }
    if (pull.pairingRequired) pairingRequired = true
    if (pull.rateLimited) {
      rateLimitedUntilMs = pull.rateLimitedUntilMs
      break
    }
  }

  // Der Cycle lief bis zum Ende durch: Push- und Pull-Phasen ohne Fehler, kein
  // 401 unterwegs. Das ist ein Abgleich — auch dann, wenn nichts zu uebertragen
  // war (nichts zu tun ist ein gueltiges Ergebnis, kein ausgefallener Sync).
  if (!pairingRequired && !phaseError) {
    await stampLastSyncAt(app, refreshed._id)
  }

  return {
    pushed,
    pulled,
    durationMs: durationMs(),
    lastError,
    ...(rateLimitedUntilMs !== undefined ? { rateLimitedUntilMs } : {}),
  }
}

// Single-Flight-Mutex fuer den vollen Sync-Cycle. Garantiert:
//   - max. 1 Cycle gleichzeitig (`cycleInFlight`)
//   - max. 1 Catch-up im Queue-Slot (`cycleQueued` — jeder weitere Trigger
//     waehrend ein Cycle laeuft wird zu DIESEM Slot coalesced; die juengste
//     Trigger-Reason/correlationId gewinnt). Begruendung: ein Bulk-„3x Sync
//     klicken" soll genau einen Catch-up nachziehen, nicht 3 hintereinander —
//     die Pull-Cursors holen Aufgelaufenes ohnehin in einem Lauf.
// Beide periodischen tick()s UND Cloud-getriggerte force-sync-Events laufen
// durch denselben Mutex, sonst kann Cloud-Push parallel zum Scheduler-Tick
// ausgefuehrt werden (Outbox-IN_FLIGHT-Race).
let cycleInFlight: Promise<SyncRunStats> | null = null
let cycleQueued: { trigger: SyncRunTrigger } | null = null

/**
 * Fuehrt einen Sync-Cycle durch den Single-Flight-Mutex aus.
 *
 * Rueckgabe sind die Stats des gelaufenen Cycles bzw. `null`, wenn keiner lief
 * (Cycle bereits unterwegs → gequeued; oder kein aktives Pairing). Der
 * Scheduler-Tick liest daraus `rateLimitedUntilMs`, um seine Wartezeit an ein
 * `Retry-After` der Cloud anzupassen; alle uebrigen Aufrufer ignorieren den Wert.
 */
export const triggerImmediateCycle = async (
  app: Application,
  trigger: SyncRunTrigger,
): Promise<SyncRunStats | null> => {
  if (cycleInFlight) {
    cycleQueued = { trigger }
    logger.info({
      message: 'Sync-Cycle laeuft bereits — Trigger gequeued',
      event: 'sync.trigger.queued',
      trigger,
    })
    return null
  }
  const connection = await getActiveConnection(app).catch(() => null)
  if (!connection) return null

  const run = async (): Promise<SyncRunStats> => {
    try {
      return await runSyncOnce(app, connection._id, trigger)
    } finally {
      releaseCycle(app)
    }
  }
  cycleInFlight = run()
  return await cycleInFlight
}

/** Gibt den Mutex frei und zieht einen gequeueten Trigger nach. */
const releaseCycle = (app: Application): void => {
  cycleInFlight = null
  if (cycleQueued) {
    const next = cycleQueued
    cycleQueued = null
    // Drain — keine await-Kette, damit triggerImmediateCycle nicht zu
    // einer Rekursionskette wird (Stack ist begrenzt; setImmediate
    // entkoppelt).
    setImmediate(() => {
      void triggerImmediateCycle(app, next.trigger).catch(err =>
        logger.warn({
          message: 'Sync-Cycle (gequeued) fehlgeschlagen',
          event: 'sync.trigger.cycle.failed',
          trigger: next.trigger,
          errorMessage: err instanceof Error ? err.message : String(err),
        }),
      )
    })
  }
}

/** Schluessel, unter dem `upsertCursor` den Pull-Stand der Benutzer fuehrt. */
export const USERS_PULL_CURSOR_ID = 'cloud:users'

/**
 * Voll-Pull der Benutzer: Cursor loeschen und Zyklus fahren, beides unter dem
 * Single-Flight-Mutex (panary/panary-core#666, `cloud-connection.reloadUsers`).
 *
 * Ausserhalb des Mutex schriebe ein gerade laufender Tick den geloeschten Cursor
 * am Ende von `runPullForService('users')` zurueck — der eigene Lauf pullte dann
 * inkrementell, meldete „0 empfangen" ohne Fehler, und der fehlende Benutzer
 * bliebe fehlend (Review-Befund).
 *
 * Anders als `triggerImmediateCycle` wird hier nicht gequeued, sondern
 * gewartet: Der Aufrufer braucht das Ergebnis genau dieses Laufs. Ticks, die
 * waehrenddessen kommen, landen wie gewohnt im Queue-Slot.
 */
export const runUsersReloadCycle = async (
  app: Application,
  trigger: SyncRunTrigger = SyncRunTrigger.MANUAL,
): Promise<SyncRunStats | null> => {
  const connection = await getActiveConnection(app).catch(() => null)
  if (!connection) return null
  // Pruefung und Belegung im selben synchronen Abschnitt nach dem letzten
  // `await` — sonst koennte sich ein Tick dazwischen schieben.
  while (cycleInFlight) await cycleInFlight.catch(() => undefined)

  const run = async (): Promise<SyncRunStats> => {
    try {
      try {
        await (app.service(syncCursorPath) as any).remove(USERS_PULL_CURSOR_ID, { provider: undefined } as any)
      } catch (err) {
        // Kein Cursor heisst: Der naechste Pull ist ohnehin ein Voll-Pull.
        if ((err as { code?: number } | undefined)?.code !== 404) throw err
      }
      return await runSyncOnce(app, connection._id, trigger)
    } finally {
      releaseCycle(app)
    }
  }
  cycleInFlight = run()
  return await cycleInFlight
}

/**
 * Erzwingt einen Heartbeat, wenn zu lange keiner erfolgreich war — unabhaengig
 * vom Sync-Modus. Begruendung siehe `KEEPALIVE_HEARTBEAT_INTERVAL_SEC`.
 *
 * Fehler werden geschluckt: der Keepalive darf den Tick nicht abbrechen, sonst
 * kaeme der eigentliche Modus-Zweig nicht mehr dran. Ein dauerhaft
 * fehlschlagender Heartbeat wird ohnehin ueber `consecutiveHeartbeatFailures`
 * und den Notfall-Modus behandelt.
 */
const runKeepaliveHeartbeat = async (app: Application, connection: CloudConnection): Promise<void> => {
  const lastOkMs = connection.lastHeartbeatOk ? new Date(connection.lastHeartbeatOk).getTime() : Number.NaN
  const staleFor = Number.isFinite(lastOkMs) ? Date.now() - lastOkMs : Number.POSITIVE_INFINITY
  if (staleFor < KEEPALIVE_HEARTBEAT_INTERVAL_SEC * 1000) return

  logger.info({
    message: 'Keepalive-Heartbeat faellig — Cloud-Token-Rotation absichern',
    event: 'sync.keepalive.due',
    syncMode: connection.syncMode ?? SyncMode.AUTO,
    staleForSec: Number.isFinite(staleFor) ? Math.round(staleFor / 1000) : null,
  })
  await runHeartbeat(app, connection).catch(err => {
    // 429 ist an der Quelle geloggt und kein Keepalive-Fehler: die Kopplung
    // bleibt bestehen, nur dieser eine Versuch wurde gedrosselt.
    if (err instanceof CloudRateLimitedError) return
    logger.warn({
      message: 'Keepalive-Heartbeat fehlgeschlagen',
      event: 'sync.keepalive.failed',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
  })
}

/**
 * Wartezeit in Sekunden, die ein Cloud-Rate-Limit dem naechsten Tick auferlegt.
 *
 * 0, wenn kein 429 im Spiel war — der Aufrufer nimmt dann sein regulaeres
 * Intervall. Ohne diese Dehnung wuerde `Retry-After` jenseits der
 * Tick-Untergrenze (60 s) wirkungslos bleiben: der Scheduler klopfte weiter im
 * eigenen Takt an, obwohl die Cloud eine laengere Pause verlangt hat.
 */
const retryAfterDelaySec = (stats: SyncRunStats | null): number => {
  if (!stats?.rateLimitedUntilMs) return 0
  return Math.max(0, Math.ceil((stats.rateLimitedUntilMs - Date.now()) / 1000))
}

export const startCloudSyncSchedulerWorker = async (app: Application): Promise<SchedulerHandle> => {
  let timer: NodeJS.Timeout | null = null
  let stopped = false

  // Recovery vor dem ersten Tick: bei Worker-Crash oder Edge-Restart waehrend
  // einer laufenden Push-Operation bleiben Eintraege im `in-flight`-Status
  // haengen. Reset auf `pending`, damit sie beim ersten Tick wieder gezogen
  // werden.
  await recoverInFlightOutbox(app)

  const tick = async () => {
    if (stopped) return
    const connection = await getActiveConnection(app).catch(() => null)
    if (!connection) {
      // Kein aktiver CONNECTED-Eintrag: kann a) noch nicht gepairt sein oder
      // b) nach einem 401-Auto-Disconnect auf DISCONNECTED stehen. In beiden
      // Faellen waere ein 60s-Polling unsinnig — der User muss aktiv
      // (re-)pairen, dafuer reicht eine 5-Min-Pause.
      timer = setTimeout(tick, 5 * 60 * 1000)
      return
    }
    const mode = connection.syncMode ?? SyncMode.AUTO
    let delaySec = SYNC_INTERVAL_DEFAULT_SEC

    try {
      // Vor dem Modus-Zweig und bewusst ausserhalb davon: haelt die Kopplung
      // am Leben, egal was der Betreiber eingestellt hat.
      await runKeepaliveHeartbeat(app, connection)

      const autoCycle = async (): Promise<number> => {
        // Ueber triggerImmediateCycle gehen, damit der Mutex Push-Races
        // zwischen periodischem Tick und Cloud-getriggerten force-sync-
        // Events verhindert.
        const stats = await triggerImmediateCycle(app, SyncRunTrigger.SCHEDULER)
        const intervalSec = connection.syncIntervalSec ?? SYNC_INTERVAL_DEFAULT_SEC
        return Math.max(intervalSec, retryAfterDelaySec(stats))
      }

      switch (mode) {
        case SyncMode.AUTO:
          delaySec = await autoCycle()
          break
        case SyncMode.SCHEDULED: {
          const slot = computeScheduledSlot(connection.syncSchedule, new Date(), connection.lastScheduledSyncAt)
          if (!slot) {
            // Kein brauchbarer Zeitplan (bis zur Einfuehrung der Zeitplan-UI der
            // Normalfall fuer jeden Edge, der `scheduled` gewaehlt hat). Frueher
            // fiel der Tick hier stillschweigend durch: kein Sync, kein
            // Heartbeat, nur ein 5-Minuten-Leerlauf. AUTO-Verhalten ist die
            // sichere Auslegung — der gespeicherte Modus bleibt unangetastet,
            // Nutzerkonfiguration wird nicht hinter dem Ruecken umgeschrieben.
            logger.warn({
              message: 'Sync-Modus „scheduled" ohne brauchbaren Zeitplan — faellt auf AUTO-Verhalten zurueck',
              event: 'sync.scheduler.schedule_missing',
            })
            delaySec = await autoCycle()
            break
          }
          let rateLimitSec = 0
          if (slot.due) {
            rateLimitSec = retryAfterDelaySec(await triggerImmediateCycle(app, SyncRunTrigger.SCHEDULER))
            // Der Slot-Zeitpunkt, nicht Date.now(): sonst wandert die
            // Doppelfeuer-Sperre mit jeder Laufzeit-Verzoegerung nach hinten.
            // Fehlerisoliert, damit ein fehlgeschlagener Patch nicht den
            // berechneten Abstand verwirft — sonst liefe der Tick in einen
            // 5-Minuten-Takt und wuerde den Slot dauerhaft wiederholen.
            await (app.service(cloudConnectionPath) as any)
              ._patch(connection._id, { lastScheduledSyncAt: slot.dueSlotAt })
              .catch((err: unknown) =>
                logger.warn({
                  message: 'lastScheduledSyncAt konnte nicht gespeichert werden',
                  event: 'sync.scheduler.slot_stamp_failed',
                  errorMessage: err instanceof Error ? err.message : String(err),
                }),
              )
          }
          // Deckel NUR hier: nur dieser Zweig erzeugt Wartezeiten jenseits
          // einer Stunde (bis zu 24 h bis zum naechsten Slot). AUTO (max. 1 h),
          // MANUAL (30 min) und DISABLED (5 min) sind von sich aus kurz genug
          // — sie zu deckeln wuerde einen bewusst gesetzten AUTO-Intervall von
          // 60 Minuten auf 30 verkuerzen und die Sync-Last verdoppeln.
          // Ein Rate-Limit darf den Deckel ueberstimmen: die Cloud hat eine
          // Pause verlangt, und die naechste Slot-Auswertung waere sonst nur
          // ein weiterer abgewiesener Cloud-Call.
          delaySec = Math.max(rateLimitSec, Math.min(SCHEDULER_MAX_TICK_SEC, Math.round(slot.waitMs / 1000)))
          break
        }
        case SyncMode.MANUAL:
          await runHeartbeat(app, connection).catch(() => undefined)
          delaySec = MANUAL_HEARTBEAT_INTERVAL_SEC
          break
        case SyncMode.DISABLED:
          delaySec = 5 * 60
          break
        default:
          // Unbekannter Wert in der Spalte (Altbestand, manueller Eingriff,
          // kuenftiger Modus nach einem Downgrade). Frueher fiel er durch alle
          // case-Zweige und der Edge stand still — AUTO ist die sichere
          // Auslegung.
          logger.warn({
            message: 'Unbekannter Sync-Modus — faellt auf AUTO-Verhalten zurueck',
            event: 'sync.scheduler.unknown_mode',
            syncMode: mode,
          })
          delaySec = await autoCycle()
          break
      }
    } catch (err) {
      logger.warn({
        message: 'Sync-Scheduler-Tick fehlgeschlagen',
        event: 'sync.scheduler.tick_failed',
        errorMessage: err instanceof Error ? err.message : String(err),
      })
    }
    timer = setTimeout(tick, Math.max(60_000, delaySec * 1000))
  }

  // Erster Tick mit kurzer Verzoegerung, damit alle Services oben sind.
  timer = setTimeout(tick, 5_000)

  logger.info({ message: 'Cloud-Sync-Scheduler gestartet', event: 'sync.scheduler.started' })

  return {
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
    },
  }
}
