import { uuidv7 } from 'uuidv7'

import {
  BootstrapFailureKind,
  BootstrapStatus,
  type BootstrapFailure,
  type BootstrapReject,
  type CloudConnection,
  InitialSyncDirection,
  PairingStatus,
} from '@panary/cloud-connection/domain'
import { SyncableMasterDataService, SyncableTransactionService } from '@panary/edge-pairing/domain'
import { SyncOp, SyncSource, type SyncBootstrapResponse, type SyncOpEntry } from '@panary/sync/domain'
import { isSyncPushBlockedRole, stripUserEdgeLocalFields } from '@panary/users/domain'

import type { Application } from '../declarations'
import { logger } from '@panary/shared-backend'
import { applyCloudTenantId, createPrePairingBackup } from '../utils/apply-cloud-tenant-id'
import { decryptCloudToken } from '../utils/cloud-token-cipher'
import { recordSyncRun } from '../services/sync-runs/record-sync-run.helper'
import {
  captureState,
  collectSyncRunIds,
  createReport,
  dumpToFile,
  finalizeReport,
  runConsistencyCheck,
  updateReport,
} from '../services/bootstrap-reports/bootstrap-report.helper'
import { type BootstrapReportDirection, BootstrapReportStatus } from '@panary/cloud-connection/domain'
import {
  applyPulledRecords,
  CloudHttpError,
  cloudFetch,
  pullMasterDataPage,
  throwIfRateLimited,
  type ApplyPulledRecordsOptions,
} from './sync-apply'
import { MERGE_BY_EXTERNAL_ID_SERVICES } from './merge-services'
import { truncateMasterTables } from './truncate-master-tables'
import { assertOwnLocationPulled } from './assert-own-location-pulled'
import { stripNonNullableNulls } from './strip-non-nullable-nulls'
import { SyncRunDirection, SyncRunOutcome, SyncRunPhase, SyncRunTrigger } from '@panary/sync/domain'
import {
  appendRejects,
  BOOTSTRAP_MAX_AUTO_ATTEMPTS,
  BootstrapRejectedError,
  BootstrapStepError,
  classifyBootstrapError,
  isRestampAlreadyDone,
  nextRetryDelayMs,
  toBootstrapRejects,
} from './bootstrap-failure'

const requireDecryptedToken = (connection: CloudConnection): string => {
  const token = decryptCloudToken(connection.cloudToken)
  if (!token) throw new Error('cloudToken fehlt in der Cloud-Connection.')
  return token
}

const BOOTSTRAP_CHUNK_SIZE = 1000
// Bootstrap-Calls bewegen grosse Chunks (bis 1000 Records) — laengerer Timeout
// als der 10s-Default des geteilten cloudFetch (sync-apply.ts). An jeder
// Call-Site explizit mitgeben.
const BOOTSTRAP_TIMEOUT_MS = 60_000

const cloudConnectionPath = 'cloud-connection'

// Reihenfolge ist relevant beim Initial-Bootstrap:
//  - LOCATIONS zuerst, weil andere Stammdaten (z.B. users mit allowedLocationIds,
//    products mit locationId) den Foreign-Key auf locations referenzieren.
//  - PRODUCT_GROUPS vor PRODUCTS, weil Products auf Product-Groups verweisen.
//  - BUSINESS_DAYS vor den TRANSACTION_SERVICES (insbesondere `orders`), weil
//    `order.businessDayId` darauf verweist. Cloud ist Master fuer BusinessDays
//    im Hybrid-Modell — Edge zieht read-only.
const MASTER_DATA_SERVICES: ReadonlyArray<string> = [
  SyncableMasterDataService.LOCATIONS,
  SyncableMasterDataService.OPENING_HOUR_EXCEPTIONS,
  SyncableMasterDataService.PRODUCT_GROUPS,
  SyncableMasterDataService.PRODUCTS,
  SyncableMasterDataService.USERS,
  SyncableMasterDataService.CORPORATE_CUSTOMERS,
  SyncableMasterDataService.CUSTOMERS,
  SyncableMasterDataService.BUSINESS_DAYS,
]

// Cloud-Master-only-Services: werden beim Bootstrap AUSSCHLIESSLICH Cloud→Edge
// gepullt (runPullCloudToEdge) — niemals Edge→Cloud gepusht oder gemerged.
// Die tenants-Replica traegt keine tenantId-Spalte (ihr `_id` IST der Tenant)
// und keinen externalId-Mechanismus; collectAllRecords/truncateMasterTables
// mit `query: { tenantId }` liefe direkt in `no such column: tenantId`.
// Pull immer im upsert-Modus (kein Truncate; genau 1 Row, idempotent).
const PULL_ONLY_MASTER_SERVICES: ReadonlyArray<string> = [SyncableMasterDataService.TENANTS]

const TRANSACTION_SERVICES: ReadonlyArray<string> = [
  SyncableTransactionService.ORDERS,
  SyncableTransactionService.ORDER_INTERACTIONS,
  SyncableTransactionService.WORKING_TIMES,
]

const BACKFILL_RECENT_DAYS = 90
// Seitengroesse fuer den gechunkten Backfill-Read (Keyset ueber _id) — haelt
// pro Iteration nur eine Seite statt aller 90-Tage-Records im RAM.
const BACKFILL_PAGE_SIZE = 500
// Cap fuer parallel laufende sync-outbox.creates pro Batch. sync-outbox
// erlaubt kein Multi-Create (`multi: ['patch']`), daher gebatchte
// Einzel-Creates statt Array-Create.
const BACKFILL_CREATE_CONCURRENCY = 25

const persistStatus = async (app: Application, id: string, patch: Partial<CloudConnection>): Promise<void> => {
  await (app.service(cloudConnectionPath) as any)._patch(id, patch)
}

/**
 * `bootstrapFailure` ist eine JSON-Spalte. `_patch` umgeht die Stringify-Hooks des Services (siehe `persistStatus`),
 * deshalb serialisiert der Aufrufer selbst — ein Objekt schriebe better-sqlite3 als '[object Object]'.
 */
const failureColumn = (failure: BootstrapFailure | null): BootstrapFailure | null =>
  (failure === null ? null : JSON.stringify(failure)) as unknown as BootstrapFailure | null

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** `bootstrapError` ist auf 2000 Zeichen begrenzt; die Ursache steht ausfuehrlicher in `bootstrapFailure`. */
const BOOTSTRAP_ERROR_MAX_LENGTH = 2000
const errorColumn = (err: unknown): string => errorText(err).slice(0, BOOTSTRAP_ERROR_MAX_LENGTH)

const collectAllRecords = async (app: Application, service: string, tenantId: string): Promise<unknown[]> => {
  const result = await app.service(service as any).find({
    provider: undefined,
    paginate: false,
    // `paginate: false` reicht aus — `$limit: -1` waere redundant und wuerde vom
    // AJV-Query-Validator (querySyntax setzt `$limit: Type.Number({ minimum: 0 })`)
    // mit "validation failed" abgelehnt.
    query: { tenantId },
  } as any)
  return Array.isArray(result) ? result : []
}

export const buildSyncOp = (record: any, service: string, source: SyncSource): SyncOpEntry => ({
  _id: uuidv7(),
  service,
  op: SyncOp.CREATE,
  entityId: record._id,
  // Geraetelokale Time-Clock-Felder (stampingId/startBreakAt) nie pushen —
  // sie sind reiner Edge-Runtime-Zustand. Siehe USER_EDGE_LOCAL_FIELDS.
  // SQLite-`null` an nicht nullbaren Feldern faellt weg (#748).
  payload: stripNonNullableNulls(
    service,
    service === 'users' ? stripUserEdgeLocalFields(record as Record<string, unknown>) : record,
  ),
  occurredAt: record.updatedAt ?? new Date().toISOString(),
  syncSource: source,
})

const pushBootstrapChunks = async (
  cloudUrl: string,
  cloudToken: string,
  service: string,
  ops: SyncOpEntry[],
): Promise<void> => {
  // Die `_id` einer Ablehnung ist die ID der gesendeten Op, nicht die des Datensatzes.
  const entityIdByOpId = new Map(ops.map(op => [op._id, op.entityId]))
  const rejects: BootstrapReject[] = []
  let rejectedTotal = 0
  for (let offset = 0; offset < ops.length; offset += BOOTSTRAP_CHUNK_SIZE) {
    const chunk = ops.slice(offset, offset + BOOTSTRAP_CHUNK_SIZE)
    const finalChunk = offset + chunk.length >= ops.length
    const response = await cloudFetch(cloudUrl, cloudToken, '/sync-bootstrap', {
      method: 'POST',
      body: JSON.stringify({ service, ops: chunk, finalChunk } satisfies {
        service: string
        ops: SyncOpEntry[]
        finalChunk: boolean
      }),
      timeoutMs: BOOTSTRAP_TIMEOUT_MS,
    })
    // Kein Retry pro Chunk: Die Wiederholung gehoert um die ganze Richtung (`runBootstrap`), dort mit Wartezeit,
    // sichtbarem Zustand und Abbruch bei getrennter Verbindung. Ein 429 wirft hier als `CloudRateLimitedError`
    // (`sync.rate_limited` im Log), 5xx und Netzfehler als `CloudHttpError`/Transportfehler; `runBootstrap`
    // unterscheidet daran vorlaeufig von dauerhaft (core#1687).
    throwIfRateLimited(response, 'bootstrap-push')
    if (!response.ok) {
      const text = await response.text().catch(() => 'Unbekannter Fehler')
      throw new CloudHttpError(
        `Bootstrap-Push fuer ${service} fehlgeschlagen: ${response.status} ${text}`,
        response.status,
        text,
      )
    }
    const body = (await response.json()) as SyncBootstrapResponse
    // Alle Chunks senden und die Ablehnungen sammeln: Der Anwender soll jede Ursache auf einmal sehen, nicht eine
    // je Versuch. Die uebrigen Datensaetze sind angenommen, ein erneuter Push ist ein Upsert (cloud `upsertRecord`).
    if (body.rejected.length > 0) {
      rejectedTotal += body.rejected.length
      appendRejects(rejects, toBootstrapRejects(body.rejected, entityIdByOpId))
    }
  }
  if (rejectedTotal > 0) throw new BootstrapRejectedError(service, rejectedTotal, rejects)
}

/**
 * Reiht die Transaction-Records der letzten BACKFILL_RECENT_DAYS Tage als
 * BACKFILL-Eintraege in die Sync-Outbox ein — gechunkt statt Vollscan.
 *
 * Read-Pfad: Keyset-Pagination (`_id > cursor` + `$sort: { _id: 1 }` +
 * `$limit`) statt `paginate: false`-Komplettload. uuidv7-_ids sind eindeutig
 * und zeitlich geordnet — die Seiten sind deterministisch und
 * ueberschneidungsfrei, ohne die Offset-Kosten von `$skip`.
 *
 * `createdAt <= windowEnd` fixiert das Fenster auf den Lauf-Start: Records,
 * die WAEHREND des Backfills entstehen, erfasst bereits der Live-Outbox-
 * Recorder — ohne die Obergrenze wuerde das Keyset sie zusaetzlich als
 * BACKFILL einreihen (Doppel-Push derselben Entity).
 *
 * Write-Pfad: gebatchte Einzel-Creates via Promise.all mit Concurrency-Cap
 * (siehe BACKFILL_CREATE_CONCURRENCY). Fehler pro Record werden geloggt —
 * ein kaputter Record blockiert nie den Rest. Rueckgabe = erfolgreich
 * eingereihte Eintraege.
 *
 * Exportiert fuer den fokussierten Worker-Test — `pageSize` ist dort
 * injizierbar, um Mehrseiten-Pagination mit kleinen Fixtures zu erzwingen.
 */
export const queueBackfillOutbox = async (
  app: Application,
  service: string,
  tenantId: string,
  pageSize: number = BACKFILL_PAGE_SIZE,
): Promise<number> => {
  const startMs = Date.now()
  const since = new Date(startMs - BACKFILL_RECENT_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const windowEnd = new Date(startMs).toISOString()
  let queued = 0
  let cursor: string | undefined
  for (;;) {
    const page = await app.service(service as any).find({
      provider: undefined,
      paginate: false,
      query: {
        tenantId,
        createdAt: { $gte: since, $lte: windowEnd },
        ...(cursor ? { _id: { $gt: cursor } } : {}),
        $sort: { _id: 1 },
        $limit: pageSize,
      },
    } as any)
    const list = (Array.isArray(page) ? page : []) as Array<Record<string, unknown>>
    if (list.length === 0) break
    for (let offset = 0; offset < list.length; offset += BACKFILL_CREATE_CONCURRENCY) {
      const batch = list.slice(offset, offset + BACKFILL_CREATE_CONCURRENCY)
      await Promise.all(
        batch.map(async record => {
          try {
            await app.service('sync-outbox' as any).create(
              {
                _id: uuidv7(),
                service,
                op: SyncOp.CREATE,
                entityId: record._id as string,
                payload: record,
                occurredAt: (record.updatedAt as string | undefined) ?? new Date().toISOString(),
                syncSource: SyncSource.BACKFILL,
              },
              { provider: undefined } as any,
            )
            queued++
          } catch (err) {
            logger.warn({
              message: 'Backfill-Outbox-Eintrag fehlgeschlagen',
              event: 'sync.backfill.failed',
              service,
              entityId: record._id as string,
              errorMessage: err instanceof Error ? err.message : String(err),
            })
          }
        }),
      )
    }
    cursor = list[list.length - 1]._id as string
    if (list.length < pageSize) break
  }
  return queued
}

const pullAllPagesForService = async (
  cloudUrl: string,
  cloudToken: string,
  app: Application,
  service: string,
  mode: 'insert' | 'upsert',
  /**
   * Fremd-Mandanten-Guard (#337) — als Buendel, weil im Scope dieser Funktion keine
   * Connection liegt und beide Angaben von derselben Quelle stammen.
   *
   * ⚠️ `expectedTenantId` ist die **neue** `cloudTenantId`: Der Restamp
   * (`applyCloudTenantId`, Zeile ~744, gefolgt vom Connection-`_patch` ~756) laeuft VOR
   * diesem Pull — der Aufrufer arbeitet ab Zeile ~807 mit der frisch nachgeladenen
   * `refreshed`-Connection, die den Cloud-Mandanten bereits traegt. Wuerde hier der alte
   * Edge-Mandant stehen, meldete ein voellig regulaerer Bootstrap jeden Record als fremd.
   */
  guard: Pick<ApplyPulledRecordsOptions, 'expectedTenantId' | 'connectionId'>,
): Promise<number> => {
  let cursor: string | undefined
  let total = 0
  let rejectedTotal = 0
  for (let page = 0; page < 1000; page++) {
    const response = await pullMasterDataPage(cloudUrl, cloudToken, service, undefined, cursor, BOOTSTRAP_TIMEOUT_MS)
    // `mode: 'insert'`: truncateMasterTables hat die Tabellen unmittelbar vor
    // diesem Loop geleert UND das verifiziert — jede _id ist garantiert neu, der
    // gebatchte Existenz-Check des Upsert-Modus waere pro Seite ein
    // Leer-Roundtrip. Wird eine Tabelle nicht leer, kommt der Loop gar nicht
    // erst zustande (truncateMasterTables wirft, siehe dort).
    const result = await applyPulledRecords(app, service, response.records, { mode, ...guard })
    rejectedTotal += result.rejected
    total += response.records.length
    if (!response.hasMore || !response.nextCursor) break
    cursor = response.nextCursor
  }
  if (rejectedTotal > 0) {
    // Nicht still lassen: recordSyncRun am Aufrufer zaehlt nur die gepullten
    // Records — rejected Rows waeren sonst unsichtbar verloren.
    logger.warn({
      message: `Bootstrap-Pull: ${rejectedTotal} von ${total} Records wurden beim Apply verworfen`,
      event: 'sync.bootstrap.pull_records_rejected',
      service,
      rejectedTotal,
      total,
    })
  }
  return total
}

const runBootstrapEdgeToCloud = async (
  app: Application,
  connection: CloudConnection,
  bootstrapReportId: string | null,
): Promise<void> => {
  const cloudToken = requireDecryptedToken(connection)
  // Optional vom Wizard befuellt: nur diese User-IDs werden gepusht. Wenn nicht
  // gesetzt, gilt der Default (alle Users — Cloud-Server filtert blockierte
  // Rollen via PUSH_BLOCKED_USER_ROLES als zweite Verteidigungslinie).
  const userAllowlist =
    Array.isArray(connection.bootstrapUserAllowlist) && connection.bootstrapUserAllowlist.length > 0
      ? new Set(connection.bootstrapUserAllowlist)
      : null
  for (const service of MASTER_DATA_SERVICES) {
    const startedAt = new Date().toISOString()
    const startMs = performance.now()
    try {
      const allRecords = await collectAllRecords(app, service, connection.tenantId!)
      // Bei users IMMER cloud-managed Rollen (tenant:owner, platform:*) am Edge
      // ausfiltern. Cloud-Server lehnt sie ohnehin als zweite Verteidigungslinie
      // ab, der Edge-Bootstrap-Runner wuerde diese erwarteten Rejects sonst als
      // Failure interpretieren (Bootstrap geht in failed-State).
      const recordsAfterRoleFilter =
        service === SyncableMasterDataService.USERS
          ? allRecords.filter(r => !isSyncPushBlockedRole((r as { role?: string }).role))
          : allRecords
      const records =
        service === SyncableMasterDataService.USERS && userAllowlist
          ? recordsAfterRoleFilter.filter(r => userAllowlist.has((r as { _id?: string })._id ?? ''))
          : recordsAfterRoleFilter
      const ops = records.map(record => buildSyncOp(record, service, SyncSource.LIVE))
      if (ops.length === 0) {
        logger.info({
          message: `Bootstrap-Push uebersprungen (keine Records)`,
          event: 'sync.bootstrap.service_skipped',
          service,
          recordCount: 0,
          ...(service === SyncableMasterDataService.USERS && userAllowlist
            ? { userAllowlistSize: userAllowlist.size, totalUserRecords: allRecords.length }
            : {}),
        })
        // Bootstrap mit 0 Records trotzdem als sync-run protokollieren —
        // initialer Sync ist immer relevant fuer die History (zeigt, dass das
        // Service ueberprueft wurde).
        await recordSyncRun(app, {
          tenantId: connection.tenantId!,
          phase: SyncRunPhase.BOOTSTRAP,
          direction: SyncRunDirection.EDGE_TO_CLOUD,
          service,
          recordCount: 0,
          durationMs: Math.round(performance.now() - startMs),
          outcome: SyncRunOutcome.SUCCESS,
          triggeredBy: SyncRunTrigger.BOOTSTRAP,
          startedAt,
          ...(bootstrapReportId ? { bootstrapReportId } : {}),
        })
        continue
      }
      logger.info({
        message: `Bootstrap-Push gestartet`,
        event: 'sync.bootstrap.service_push_started',
        service,
        recordCount: ops.length,
        ...(service === SyncableMasterDataService.USERS && userAllowlist
          ? { userAllowlistSize: userAllowlist.size, totalUserRecords: allRecords.length }
          : {}),
      })
      await pushBootstrapChunks(connection.cloudUrl, cloudToken, service, ops)
      logger.info({
        message: `Bootstrap-Push abgeschlossen`,
        event: 'sync.bootstrap.service_push_done',
        service,
        recordCount: ops.length,
      })
      await recordSyncRun(app, {
        tenantId: connection.tenantId!,
        phase: SyncRunPhase.BOOTSTRAP,
        direction: SyncRunDirection.EDGE_TO_CLOUD,
        service,
        recordCount: ops.length,
        accepted: ops.length,
        durationMs: Math.round(performance.now() - startMs),
        outcome: SyncRunOutcome.SUCCESS,
        triggeredBy: SyncRunTrigger.BOOTSTRAP,
        startedAt,
        ...(bootstrapReportId ? { bootstrapReportId } : {}),
      })
    } catch (err) {
      const baseMessage = err instanceof Error ? err.message : String(err)
      // Fehler ALS sync-run protokollieren — bevor wir den Throw nach oben weitergeben.
      await recordSyncRun(app, {
        tenantId: connection.tenantId!,
        phase: SyncRunPhase.BOOTSTRAP,
        direction: SyncRunDirection.EDGE_TO_CLOUD,
        service,
        recordCount: 0,
        durationMs: Math.round(performance.now() - startMs),
        outcome: SyncRunOutcome.FAILURE,
        errorMessage: baseMessage,
        triggeredBy: SyncRunTrigger.BOOTSTRAP,
        startedAt,
        ...(bootstrapReportId ? { bootstrapReportId } : {}),
      })
      // Service-Info in den Error packen, damit der aussere Catch im
      // runBootstrap-Wrapper sie im sync.bootstrap.failed-Event sieht. Die Huelle behaelt den Fehler als `cause`,
      // sonst ginge die Unterscheidung vorlaeufig/dauerhaft verloren (core#1687).
      throw new BootstrapStepError(`[service=${service}] ${baseMessage}`, service, err)
    }
  }
  for (const service of TRANSACTION_SERVICES) {
    try {
      logger.info({
        message: `Backfill-Outbox-Queue gestartet`,
        event: 'sync.bootstrap.backfill_started',
        service,
      })
      const queued = await queueBackfillOutbox(app, service, connection.tenantId!)
      logger.info({
        message: `Backfill-Outbox-Queue abgeschlossen`,
        event: 'sync.bootstrap.backfill_done',
        service,
        recordCount: queued,
      })
    } catch (err) {
      const baseMessage = err instanceof Error ? err.message : String(err)
      throw new BootstrapStepError(`[backfill service=${service}] ${baseMessage}`, service, err)
    }
  }
}

/**
 * Schreibt `location.currentBusinessDay` lokal nach, nachdem die BusinessDays
 * via Master-Pull in SQLite gelandet sind.
 *
 * Hintergrund Cloud-First-Hybrid: Cloud ist Master fuer BusinessDays. Beim
 * Pairing zieht der Edge alle BusinessDays als Master-Data (read-only Replica).
 * Der lokale `location.currentBusinessDay`-Pointer ist aber Edge-managed (POS
 * + Edge-Order-Hook lesen ihn) und muss nach dem Pull aktualisiert werden,
 * sonst sieht der POS-Order-Hook keinen offenen Tag und blockt jede Order
 * mit BUSINESS_DAY_NOT_SET — obwohl die Cloud-Replica einen offenen Tag hat.
 *
 * `isEmergencyOverride: true` umgeht den `cloudManaged()`-Hook auf der Edge
 * (apps/api-edge/src/services/locations/locations.ts:107-109), der externe
 * Schreibzugriffe auf `locations` nach Pairing blockiert.
 */
export const reconcileLocationBusinessDay = async (app: Application, tenantId: string): Promise<void> => {
  try {
    const openDays = await (app.service('businessdays' as any) as any).find({
      provider: undefined,
      paginate: false,
      query: { tenantId, status: 'open' },
    })
    const items = Array.isArray(openDays) ? openDays : ((openDays as { data?: unknown[] })?.data ?? [])

    // Pro Location nur den juengsten offenen Tag als Zeiger setzen. Frueher lief
    // die Schleife ueber ALLE offenen Tage und patchte den Zeiger je Durchlauf —
    // bei mehreren offenen Tagen derselben Location gewann eine beliebige Zeile
    // ("last row wins", Reihenfolge undefiniert). Genau dieser Zeiger-Drift liess
    // aeltere Tage dauerhaft offen zurueck, weil rotateBusinessDay nur das
    // Zeiger-Ziel schliesst.
    const newestPerLocation = new Map<string, { _id: string; locationId: string; date: string }>()
    const openCountPerLocation = new Map<string, number>()
    for (const day of items as Array<{ _id: string; locationId: string | null; date: string }>) {
      if (!day.locationId) continue
      openCountPerLocation.set(day.locationId, (openCountPerLocation.get(day.locationId) ?? 0) + 1)
      const current = newestPerLocation.get(day.locationId)
      // `date` ist YYYY-MM-DD → lexikografischer Vergleich == chronologisch.
      if (!current || day.date > current.date) {
        newestPerLocation.set(day.locationId, { _id: day._id, locationId: day.locationId, date: day.date })
      }
    }

    for (const [locationId, count] of openCountPerLocation) {
      if (count > 1) {
        logger.warn({
          message: `Location hat ${count} gleichzeitig offene Geschaeftstage`,
          event: 'business_day.multiple_open_days',
          tenantId,
          locationId,
          openDayCount: count,
        })
      }
    }

    for (const day of newestPerLocation.values()) {
      try {
        await (app.service('locations' as any) as any).patch(
          day.locationId,
          { currentBusinessDay: { businessDayId: day._id, date: day.date } },
          { provider: undefined, isEmergencyOverride: true },
        )
      } catch (err) {
        logger.warn({
          message: 'reconcileLocationBusinessDay: location.patch fehlgeschlagen',
          event: 'sync.bootstrap.business_day_reconcile_failed',
          tenantId,
          locationId: day.locationId,
          businessDayId: day._id,
          errorMessage: err instanceof Error ? err.message : String(err),
        })
      }
    }
    logger.info({
      message: 'BusinessDay-Reconcile abgeschlossen',
      event: 'sync.bootstrap.business_day_reconcile_done',
      tenantId,
      reconciledCount: newestPerLocation.size,
      openDayCount: items.length,
    })
  } catch (err) {
    // Fail-open — Reconcile-Fehler darf den Bootstrap nicht knallen lassen.
    logger.warn({
      message: 'reconcileLocationBusinessDay fehlgeschlagen',
      event: 'sync.bootstrap.business_day_reconcile_error',
      tenantId,
      errorMessage: err instanceof Error ? err.message : String(err),
    })
  }
}

const runPullCloudToEdge = async (
  app: Application,
  connection: CloudConnection,
  bootstrapReportId: string | null,
): Promise<void> => {
  const cloudToken = requireDecryptedToken(connection)
  // Erreichbarkeit und Token VOR dem Leeren pruefen: Ein Wiederholungsversuch (core#1687) darf die lokalen
  // Stammdaten nicht loeschen, wenn die Cloud gerade gar nicht antwortet — sonst steht der Edge leer da.
  await pullMasterDataPage(
    connection.cloudUrl,
    cloudToken,
    SyncableMasterDataService.TENANTS,
    undefined,
    undefined,
    BOOTSTRAP_TIMEOUT_MS,
  )
  // Wirft, wenn eine Tabelle nicht leer wird — dann bricht der Bootstrap ab und
  // landet in `failed`, statt einen gemischten Bestand als Erfolg zu melden.
  await truncateMasterTables(app, connection.tenantId!, MASTER_DATA_SERVICES)
  // PULL_ONLY_MASTER_SERVICES zuerst: tenants ist die Wurzel-Entitaet (kein
  // FK auf andere Tabellen, aber semantisch vor allem anderen).
  for (const service of [...PULL_ONLY_MASTER_SERVICES, ...MASTER_DATA_SERVICES]) {
    const startedAt = new Date().toISOString()
    const startMs = performance.now()
    try {
      const total = await pullAllPagesForService(
        connection.cloudUrl,
        cloudToken,
        app,
        service,
        PULL_ONLY_MASTER_SERVICES.includes(service) ? 'upsert' : 'insert',
        // Nach dem Restamp — `connection` ist hier die `refreshed`-Instanz des
        // Aufrufers und traegt bereits die Cloud-tenantId (#337).
        { expectedTenantId: connection.tenantId, connectionId: connection._id },
      )
      await recordSyncRun(app, {
        tenantId: connection.tenantId!,
        phase: SyncRunPhase.BOOTSTRAP,
        direction: SyncRunDirection.CLOUD_TO_EDGE,
        service,
        recordCount: total,
        durationMs: Math.round(performance.now() - startMs),
        outcome: SyncRunOutcome.SUCCESS,
        triggeredBy: SyncRunTrigger.BOOTSTRAP,
        startedAt,
        ...(bootstrapReportId ? { bootstrapReportId } : {}),
      })
    } catch (err) {
      await recordSyncRun(app, {
        tenantId: connection.tenantId!,
        phase: SyncRunPhase.BOOTSTRAP,
        direction: SyncRunDirection.CLOUD_TO_EDGE,
        service,
        recordCount: 0,
        durationMs: Math.round(performance.now() - startMs),
        outcome: SyncRunOutcome.FAILURE,
        errorMessage: err instanceof Error ? err.message : String(err),
        triggeredBy: SyncRunTrigger.BOOTSTRAP,
        startedAt,
        ...(bootstrapReportId ? { bootstrapReportId } : {}),
      })
      throw new BootstrapStepError(`[service=${service}] ${errorText(err)}`, service, err)
    }
  }
  await assertOwnLocationPulled(app, connection)
  // Nach Master-Pull-Loop: BusinessDay-Replica ist in SQLite, aber der
  // POS-Order-Hook liest `location.currentBusinessDay`. Reconcile setzt den
  // Pointer auf den offenen Tag — sonst blockt der naechste Order-Versuch.
  await reconcileLocationBusinessDay(app, connection.tenantId!)
}

const runMergeByExternalId = async (
  app: Application,
  connection: CloudConnection,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _bootstrapReportId: string | null,
): Promise<void> => {
  const cloudToken = requireDecryptedToken(connection)
  for (const service of MERGE_BY_EXTERNAL_ID_SERVICES) {
    const cloudPage = await pullMasterDataPage(
      connection.cloudUrl,
      cloudToken,
      service,
      undefined,
      undefined,
      BOOTSTRAP_TIMEOUT_MS,
    )
    const cloudRecords = cloudPage.records
    const edgeRecords = await collectAllRecords(app, service, connection.tenantId!)

    const cloudByExternal = new Map<string, any>()
    for (const cloud of cloudRecords) {
      const ext = (cloud.record as any)?.externalId
      if (typeof ext === 'string') cloudByExternal.set(ext, cloud)
    }

    const conflicts: any[] = []
    for (const edge of edgeRecords as any[]) {
      const ext = edge.externalId
      if (typeof ext !== 'string') {
        // cloudRecordId/createdAt/updatedAt bewusst weggelassen: das strikte
        // syncConflictDataSchema erlaubt fuer cloudRecordId nur String (kein
        // null — Feld fehlt = „kein Cloud-Pendant"), die Timestamps stempelt
        // der Data-Resolver serverseitig.
        conflicts.push({
          _id: uuidv7(),
          tenantId: connection.tenantId!,
          locationId: connection.locationId ?? null,
          service,
          edgeRecordId: edge._id,
          reason: 'external-id-missing',
          edgePayload: edge,
          cloudPayload: null,
          status: 'open',
        })
        continue
      }
      const match = cloudByExternal.get(ext)
      if (!match) {
        // Edge-Record landet im Bootstrap-Push (separater Lauf nach Merge)
        continue
      }
      const cloudRecord = match.record as any
      if (cloudRecord._id !== edge._id) {
        // ID-Restamping: Edge-Record-ID auf Cloud-ID umstellen. Ohne
        // `skipSyncOutbox` wuerde ein Transaktions-Pfad hier REMOVE (alte
        // Edge-ID) + CREATE (Echo des Cloud-Records) in die Outbox schreiben
        // (#660); die heutige Allowlist enthaelt keinen, der Marker haelt das
        // auch fuer kuenftige Eintraege fest.
        try {
          await app.service(service as any).remove(edge._id, { provider: undefined, skipSyncOutbox: true } as any)
          await app.service(service as any).create({ ...cloudRecord, tenantId: connection.tenantId! }, {
            provider: undefined,
            skipSyncOutbox: true,
          } as any)
        } catch (err) {
          logger.warn({
            message: 'Merge-Restamping fehlgeschlagen',
            event: 'sync.merge.restamp_failed',
            service,
            entityId: edge._id,
            errorMessage: err instanceof Error ? err.message : String(err),
          })
        }
      }
    }

    // Jeder Wiederholungsversuch (core#1687) lief sonst erneut ueber dieselben Datensaetze und legte denselben
    // Konflikt noch einmal an. Ein offener Konflikt je Datensatz genuegt.
    const openConflicts = await app.service('sync-conflicts' as any).find({
      provider: undefined,
      paginate: false,
      query: { tenantId: connection.tenantId!, service, reason: 'external-id-missing', status: 'open' },
    } as any)
    const alreadyOpen = new Set(
      (Array.isArray(openConflicts) ? openConflicts : []).map((c: { edgeRecordId?: string }) => c.edgeRecordId),
    )
    for (const conflict of conflicts) {
      if (alreadyOpen.has(conflict.edgeRecordId)) continue
      await app.service('sync-conflicts' as any).create(conflict, { provider: undefined } as any)
    }
  }
}

/**
 * Beim Edge-Boot aufrufen: findet alle Cloud-Connections mit
 * `bootstrapStatus = in-progress` und resumed sie. Wird vom main.ts beim
 * Service-Setup eingehaengt, damit ein abgebrochener Bootstrap nach
 * Container-Restart automatisch fortgesetzt wird.
 *
 * Idempotent: Wenn der Bootstrap bereits abgeschlossen war, findet die Loop
 * keine Datensaetze und tut nichts.
 */
export const resumePendingBootstraps = async (app: Application): Promise<void> => {
  try {
    const result = await (app.service(cloudConnectionPath) as any).find({
      provider: undefined,
      paginate: false,
      // `paginate: false` schaltet die Pagination ab — kein `$limit: -1` nötig
      // (das wuerde sonst vom AJV-Query-Validator als negative Integer abgelehnt).
      query: { bootstrapStatus: 'in-progress', pairingStatus: 'connected' },
    })
    const list = Array.isArray(result) ? result : []
    if (list.length === 0) return
    logger.info({
      message: `Bootstrap-Resume: ${list.length} Datensatz(e) werden fortgesetzt`,
      event: 'sync.bootstrap.resume',
    })
    for (const conn of list) {
      void runBootstrap(app, conn._id).catch(err => {
        logger.error({
          message: 'Bootstrap-Resume fehlgeschlagen',
          event: 'sync.bootstrap.resume_failed',
          cloudConnectionId: conn._id,
          errorMessage: err instanceof Error ? err.message : String(err),
        })
      })
    }
  } catch (err) {
    logger.warn({
      message: 'Bootstrap-Resume-Lookup fehlgeschlagen',
      event: 'sync.bootstrap.resume_lookup_failed',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
  }
}

/**
 * Zustand eines laufenden `runBootstrap` im Prozess. Button „Erneut versuchen", Boot-Resume und der Wiederholungs-
 * Timer duerfen nicht zwei Laeufe fuer dieselbe Verbindung gleichzeitig fahren: Beide pushen zwar idempotent,
 * aber der Pull-Modus leert dabei die Tabellen unter dem anderen weg.
 */
interface ActiveBootstrapRun {
  /** true, solange der Lauf auf den naechsten Versuch wartet — nur dann darf ihn ein neuer Aufruf verdraengen. */
  waiting: boolean
  wake: (() => void) | null
  superseded: boolean
}

const activeRuns = new Map<string, ActiveBootstrapRun>()

/** Laeuft fuer diese Verbindung gerade ein Bootstrap in diesem Prozess (auch einer, der auf einen Versuch wartet)? */
export const isBootstrapRunning = (cloudConnectionId: string): boolean => activeRuns.has(cloudConnectionId)

export interface RunBootstrapOptions {
  /** Wartezeit bis zum naechsten automatischen Versuch; nur fuer Tests (Standard: `nextRetryDelayMs`). */
  retryDelayMs?: (attempt: number, err: unknown) => number
  /** Obergrenze automatischer Versuche; nur fuer Tests (Standard: `BOOTSTRAP_MAX_AUTO_ATTEMPTS`). */
  maxAutoAttempts?: number
}

export const runBootstrap = async (
  app: Application,
  cloudConnectionId: string,
  options: RunBootstrapOptions = {},
): Promise<void> => {
  const existing = activeRuns.get(cloudConnectionId)
  if (existing) {
    if (!existing.waiting) {
      logger.warn({
        message: 'Bootstrap laeuft bereits — zweiter Start uebersprungen',
        event: 'sync.bootstrap.already_running',
        cloudConnectionId,
      })
      return
    }
    // Der wartende Lauf gibt seinen Platz ab: Der neue Aufruf (Button, Neustart nach Pairing) hat frische Daten.
    existing.superseded = true
    existing.wake?.()
  }
  const run: ActiveBootstrapRun = { waiting: false, wake: null, superseded: false }
  activeRuns.set(cloudConnectionId, run)
  try {
    await runBootstrapAttempt(app, cloudConnectionId, run, options)
  } finally {
    if (activeRuns.get(cloudConnectionId) === run) activeRuns.delete(cloudConnectionId)
  }
}

/**
 * Wartet bis zum naechsten Versuch. Gibt false zurueck, wenn der Lauf nicht weitermachen soll: verdraengt, Verbindung
 * entfernt oder getrennt, neu gepairt (andere Cloud-Edge-ID) oder der Bootstrap nicht mehr `in-progress`.
 */
const waitForNextAttempt = async (
  app: Application,
  cloudConnectionId: string,
  run: ActiveBootstrapRun,
  delayMs: number,
  startEdgeId: string | undefined,
): Promise<boolean> => {
  run.waiting = true
  await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, delayMs)
    timer.unref?.()
    run.wake = () => {
      clearTimeout(timer)
      resolve()
    }
  })
  run.waiting = false
  run.wake = null
  if (run.superseded) return false
  const current = (await (app.service(cloudConnectionPath) as any)
    .get(cloudConnectionId, { provider: undefined })
    .catch(() => null)) as CloudConnection | null
  return Boolean(
    current &&
    current.pairingStatus === PairingStatus.CONNECTED &&
    current.bootstrapStatus === BootstrapStatus.IN_PROGRESS &&
    current.cloudEdgeId === startEdgeId,
  )
}

const runBootstrapAttempt = async (
  app: Application,
  cloudConnectionId: string,
  run: ActiveBootstrapRun,
  options: RunBootstrapOptions,
): Promise<void> => {
  const service = app.service(cloudConnectionPath) as any
  // WICHTIG: `service.get(...)` statt `_get` — die Adapter-Method `_get` umgeht
  // alle Hooks, inkl. dem JSON-Parse-Hook fuer `preflightSnapshot`. Ohne diesen
  // Parse-Schritt bekommt der Worker das Snapshot-Feld als JSON-String, und
  // `connection.preflightSnapshot.cloudTenantId` ergibt dann `undefined` —
  // der gesamte Restamp-Trigger feuert nicht.
  const connection: CloudConnection = await service.get(cloudConnectionId, { provider: undefined })
  if (!connection.preflightSnapshot) {
    await persistStatus(app, cloudConnectionId, {
      bootstrapStatus: BootstrapStatus.FAILED,
      bootstrapError: 'Preflight-Snapshot fehlt.',
      bootstrapFailure: failureColumn({
        kind: BootstrapFailureKind.PREFLIGHT_MISSING,
        reason: 'Preflight-Snapshot fehlt.',
        at: new Date().toISOString(),
      }),
    })
    return
  }
  if (!connection.initialDirection) {
    await persistStatus(app, cloudConnectionId, {
      bootstrapStatus: BootstrapStatus.FAILED,
      bootstrapError: 'initialDirection fehlt.',
      bootstrapFailure: failureColumn({
        kind: BootstrapFailureKind.PREFLIGHT_MISSING,
        reason: 'initialDirection fehlt.',
        at: new Date().toISOString(),
      }),
    })
    return
  }

  await persistStatus(app, cloudConnectionId, {
    bootstrapStatus: BootstrapStatus.IN_PROGRESS,
    bootstrapStartedAt: connection.bootstrapStartedAt ?? new Date().toISOString(),
    bootstrapError: null as any,
    // Ein neuer Lauf (Neustart des Edge, „Erneut versuchen“) wartet nicht mehr auf den alten Zeitpunkt.
    bootstrapFailure: null,
  })

  // Bootstrap-Report anlegen (Phase 0). Pre-State wird hier erfasst — vor
  // Restamp + Push/Pull. Falls der Helper fehlschlaegt (DB nicht erreichbar
  // etc.), liefert er null zurueck — der Bootstrap laeuft trotzdem weiter,
  // nur ohne Report-Persistenz.
  //
  // WICHTIG: Wir verwenden die `cloudTenantId` (Ziel-Tenant nach Restamp),
  // NICHT die `edgeTenantId` (alte Edge-Tenant vor Restamp). Grund: nach dem
  // Restamp hat der eingeloggte User-JWT die Cloud-tenantId. Der
  // multiTenancy-Hook beim `find('bootstrap-reports')` filtert auf
  // `query.tenantId = user.tenantId`. Mit der alten Edge-tenantId wuerde der
  // Report im UI unsichtbar bleiben. Die historische Edge-tenantId bleibt im
  // `identity.edgeTenantIdBefore`-Feld dokumentiert — kein Informationsverlust.
  // Plus: bootstrap-reports ist in RESTAMP_SKIP_TABLES, der Eintrag wird also
  // nicht nachtraeglich umgestempelt — die initiale Cloud-tenantId bleibt.
  const preState = await captureState(app)
  const reportId = await createReport(app, {
    cloudConnectionId,
    tenantId: connection.preflightSnapshot.cloudTenantId,
    direction: connection.initialDirection as BootstrapReportDirection,
    identity: {
      edgeTenantIdBefore: connection.preflightSnapshot.edgeTenantId ?? null,
      cloudTenantId: connection.preflightSnapshot.cloudTenantId,
      edgeLocationIdBefore: connection.preflightSnapshot.edgeLocationId ?? null,
      cloudLocationId: connection.preflightSnapshot.cloudLocationId ?? null,
    },
    preState,
  })

  try {
    let alreadyBackedUp = false
    // applyCloudTenantId stempelt sowohl tenantId als auch locationId — der
    // Trigger feuert daher bei einem Mismatch in EINEM der beiden Felder. Bei
    // "neuer Standort"-Pairing legt die Cloud eine frische locationId an, die
    // immer von der lokalen Edge-Location abweicht; bei "bestehender Standort"
    // weicht sie ab, sobald Cloud-Admin eine andere als die lokale Edge-Location
    // zugewiesen hat.
    const requiresIdentityRestamp =
      connection.preflightSnapshot.requiresTenantIdRestamp || connection.preflightSnapshot.requiresLocationIdRestamp
    // Wiederholungsversuch (core#1687): Der Restamp lief schon, die Verbindung traegt die Cloud-IDs. Ein zweiter
    // Lauf aendert keine Zeile mehr, legt aber je Aufruf ein weiteres DB-Backup an und ueberschriebe den Pfad des
    // echten Vor-Restamp-Backups in `preTenantIdRestampBackupPath` — die einzige Spur zum Altbestand.
    const alreadyRestamped = isRestampAlreadyDone(connection)
    if (requiresIdentityRestamp && !alreadyRestamped) {
      // WICHTIG: oldTenantId/oldLocationId aus dem preflightSnapshot lesen,
      // NICHT aus `connection.tenantId/locationId`. `connection.locationId`
      // wird im initialen upsertData nicht gesetzt (bleibt leer), und
      // `connection.tenantId` kann durch den multiTenancy-Hook bereits einen
      // anderen Wert haben als die echte alte Edge-tenantId. Der Snapshot ist
      // die einzige verlaessliche Quelle fuer den "vor-Restamp"-Zustand.
      const restampStartMs = performance.now()
      const result = await applyCloudTenantId(app, {
        oldTenantId: connection.preflightSnapshot.edgeTenantId ?? null,
        newTenantId: connection.preflightSnapshot.cloudTenantId,
        oldLocationId: connection.preflightSnapshot.edgeLocationId ?? null,
        newLocationId: connection.preflightSnapshot.cloudLocationId ?? null,
      })
      await persistStatus(app, cloudConnectionId, {
        tenantIdRestampedAt: new Date().toISOString(),
        preTenantIdRestampBackupPath: result.backupPath ?? undefined,
      })
      if (result.backupPath) alreadyBackedUp = true
      // Connection-Datensatz selbst auch umstamping (separat, weil multi-tenant)
      await service._patch(cloudConnectionId, {
        tenantId: connection.preflightSnapshot.cloudTenantId,
        locationId: connection.preflightSnapshot.cloudLocationId ?? null,
        // Fremd-Mandanten-Raste zuruecksetzen (#337): Ab hier ist ein ANDERER Mandant
        // der erwartete. Eine Sichtung, die sich auf den alten bezieht, waere nach
        // einem legitimen Mandantenwechsel ein Dauer-Fehlalarm — der Heartbeat meldet
        // die Raste, bis sie geleert wird. Bewusst hier und nicht im Guard: Der Guard
        // kennt nur den einzelnen Record, nicht den Wechsel.
        foreignTenantRecordsAt: null,
        foreignTenantRecordsCount: 0,
        foreignTenantRecordsLastTenantId: null,
      })
      await updateReport(app, reportId, {
        restamp: {
          skipped: false,
          locationsTableUpdated: result.affectedTables.includes('locations'),
          affectedTables: result.affectedTables,
          updatedRowsTotal: result.updatedRows,
          backupPath: result.backupPath ?? undefined,
          durationMs: Math.round(performance.now() - restampStartMs),
        },
      })
    } else {
      await updateReport(app, reportId, {
        restamp: {
          skipped: true,
          reason: requiresIdentityRestamp
            ? 'already-restamped (Wiederholungsversuch)'
            : 'no-restamp-required (edge IDs == cloud IDs)',
          locationsTableUpdated: false,
          affectedTables: [],
          updatedRowsTotal: 0,
          durationMs: 0,
        },
      })
    }

    // Auto-Backup vor destruktiven Bootstrap-Modi (Pull/Merge), falls
    // applyCloudTenantId nicht bereits ein Backup angelegt hat. Schuetzt vor
    // versehentlichem Datenverlust — User kann via .pre-pairing-<ts>.bak die
    // Edge-Daten wiederherstellen.
    const isDestructive =
      connection.initialDirection === InitialSyncDirection.PULL_CLOUD_TO_EDGE ||
      connection.initialDirection === InitialSyncDirection.MERGE_BY_EXTERNAL_ID
    // Wiederholungsversuch: Der Pfad eines frueheren Backups steht in der Verbindung. Ein zweites vom schon
    // veraenderten Bestand waere kein Schutz vor dem Altbestand mehr, und es ueberschriebe den Pfad.
    if (isDestructive && !alreadyBackedUp && !connection.preTenantIdRestampBackupPath) {
      const backupPath = await createPrePairingBackup(app)
      if (backupPath) {
        await persistStatus(app, cloudConnectionId, {
          preTenantIdRestampBackupPath: backupPath,
        })
        logger.info({
          message: 'DB-Backup vor destruktivem Bootstrap angelegt',
          event: 'sync.bootstrap.backup_created',
          cloudConnectionId,
          direction: connection.initialDirection,
          backupPath,
        })
      }
    }

    // Nur die Richtung wird wiederholt, nicht Restamp, Backup und Report: Die sind einmalig und oben erledigt.
    // Vorlaeufige Fehler (429, 5xx, Netz, Timeout) setzen den Bootstrap nicht auf `failed`, sondern lassen ihn
    // `in-progress` und tragen den naechsten Versuch in `bootstrapFailure.nextRetryAt` ein. Ablehnungen der Cloud
    // (Datensatz-Konflikte, Validierung) wiederholt der Edge NICHT: Eine Cloud ohne cloud#2679 meldet sie teils als
    // `transient`, ein Wiederholen liefe endlos gegen denselben Datensatz.
    let lastFailure: BootstrapFailure | null = null
    for (let attempt = 1; ; attempt++) {
      // Der Versuch laeuft: Die Wartezeit des letzten ist abgelaufen. Ohne diese Zeile zeigte der Admin-Client
      // weiter „naechster Versuch um ...“, obwohl der Edge gerade pusht.
      if (lastFailure) {
        await persistStatus(app, cloudConnectionId, {
          bootstrapFailure: failureColumn({ ...lastFailure, nextRetryAt: undefined }),
        })
      }
      // Auch hier .get() statt ._get() — siehe Hinweis oben (JSON-Hooks). Je Versuch frisch: Der Heartbeat kann
      // den Cloud-Token waehrend der Wartezeit rotiert haben.
      const refreshed: CloudConnection = await service.get(cloudConnectionId, { provider: undefined })
      try {
        switch (connection.initialDirection) {
          case InitialSyncDirection.BOOTSTRAP_EDGE_TO_CLOUD:
            await runBootstrapEdgeToCloud(app, refreshed, reportId)
            break
          case InitialSyncDirection.PULL_CLOUD_TO_EDGE:
            await runPullCloudToEdge(app, refreshed, reportId)
            break
          case InitialSyncDirection.MERGE_BY_EXTERNAL_ID:
            await runMergeByExternalId(app, refreshed, reportId)
            await runBootstrapEdgeToCloud(app, refreshed, reportId)
            break
        }
        break
      } catch (err) {
        const failure = classifyBootstrapError(err)
        if (
          failure.kind !== BootstrapFailureKind.TRANSIENT ||
          attempt >= (options.maxAutoAttempts ?? BOOTSTRAP_MAX_AUTO_ATTEMPTS)
        )
          throw err
        const delayMs = (options.retryDelayMs ?? nextRetryDelayMs)(attempt, err)
        const nextRetryAt = new Date(Date.now() + delayMs).toISOString()
        lastFailure = { ...failure, attempt }
        await persistStatus(app, cloudConnectionId, {
          bootstrapError: errorColumn(err),
          bootstrapFailure: failureColumn({ ...failure, attempt, nextRetryAt }),
        })
        // Nur Art, Service und Zaehler: `params` und Meldungen koennen Kundennamen tragen.
        logger.warn({
          message: `Bootstrap: vorlaeufiger Fehler, naechster Versuch in ${Math.round(delayMs / 1000)}s`,
          event: 'sync.bootstrap.retry_scheduled',
          cloudConnectionId,
          kind: failure.kind,
          service: failure.service,
          httpStatus: failure.httpStatus,
          attempt,
          maxAttempts: BOOTSTRAP_MAX_AUTO_ATTEMPTS,
          delayMs,
        })
        if (!(await waitForNextAttempt(app, cloudConnectionId, run, delayMs, connection.cloudEdgeId))) {
          logger.info({
            message: 'Bootstrap-Wiederholung beendet: Verbindung getrennt, neu gepairt oder neu gestartet',
            event: 'sync.bootstrap.retry_abandoned',
            cloudConnectionId,
          })
          await finalizeReport(app, reportId, {
            status: BootstrapReportStatus.FAILED,
            errorMessage: 'Abgebrochen: Verbindung getrennt, neu gepairt oder neu gestartet.',
            syncRunIds: await collectSyncRunIds(app, reportId),
          }).catch(() => undefined)
          return
        }
      }
    }

    // `lastSyncAt` gehoert hier mit hinein: der Bootstrap IST der erste
    // Datenabgleich und schreibt eigene `sync-runs`-Eintraege. Frueher war das
    // egal, weil der Heartbeat das Feld binnen Sekunden mit-stempelte — seit
    // der Trennung von Abgleich und Erreichbarkeit (ADR 0017) taete das
    // niemand mehr. Ein frisch gepairter Edge im Modus `scheduled` haette sonst
    // bis zum ersten Slot „Noch nicht abgeglichen" angezeigt, obwohl gerade der
    // komplette Datenbestand uebertragen wurde.
    await persistStatus(app, cloudConnectionId, {
      bootstrapStatus: BootstrapStatus.DONE,
      bootstrapError: null as any,
      bootstrapFailure: null,
      bootstrapCompletedAt: new Date().toISOString(),
      lastSyncAt: new Date().toISOString(),
      pairingStatus: PairingStatus.CONNECTED,
    })

    // Phase 3 — Konsistenz-Check, Post-State, Sync-Run-IDs einsammeln, Report
    // finalisieren + JSON-Datei dumpen. Auch bei "alles gut" wichtig: der
    // ConsistencyCheck zeigt beim NAECHSTEN Pairing als Diagnose-Quelle, ob
    // der DB-Zustand am Ende sauber war.
    const postState = await captureState(app)
    const consistencyCheck = await runConsistencyCheck(
      app,
      connection.preflightSnapshot.cloudTenantId,
      connection.preflightSnapshot.cloudLocationId ?? null,
    )
    const syncRunIds = await collectSyncRunIds(app, reportId)
    await finalizeReport(app, reportId, {
      status: BootstrapReportStatus.DONE,
      postState,
      consistencyCheck,
      syncRunIds,
    })
    await dumpToFile(app, reportId)

    logger.info({
      message: 'Bootstrap erfolgreich abgeschlossen',
      event: 'sync.bootstrap.done',
      cloudConnectionId,
      direction: connection.initialDirection,
      reportId,
      isHealthy: consistencyCheck?.isHealthy,
    })
  } catch (err) {
    const failure = classifyBootstrapError(err)
    logger.error({
      message: 'Bootstrap fehlgeschlagen',
      event: 'sync.bootstrap.failed',
      cloudConnectionId,
      errorMessage: err instanceof Error ? err.message : String(err),
      kind: failure.kind,
      service: failure.service,
      httpStatus: failure.httpStatus,
      rejectedTotal: failure.rejectedTotal,
      rejectCodes: failure.rejects?.map(r => r.code ?? null),
    })
    // Report finalisieren und Datei dumpen — auch im Fehlerfall, gerade dann
    // ist die persistente Diagnose wichtig.
    const postState = await captureState(app).catch(() => undefined)
    const consistencyCheck = connection.preflightSnapshot
      ? await runConsistencyCheck(
          app,
          connection.preflightSnapshot.cloudTenantId,
          connection.preflightSnapshot.cloudLocationId ?? null,
        ).catch(() => undefined)
      : undefined
    const syncRunIds = await collectSyncRunIds(app, reportId)
    await finalizeReport(app, reportId, {
      status: BootstrapReportStatus.FAILED,
      errorMessage: err instanceof Error ? err.message : String(err),
      postState,
      consistencyCheck,
      syncRunIds,
    })
    await dumpToFile(app, reportId)
    await persistStatus(app, cloudConnectionId, {
      bootstrapStatus: BootstrapStatus.FAILED,
      bootstrapError: errorColumn(err),
      bootstrapFailure: failureColumn(failure),
    })
  }
}
