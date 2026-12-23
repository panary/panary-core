import type { Static } from '@feathersjs/typebox'
import { querySyntax, StringEnum, Type } from '@feathersjs/typebox'
import { baseSchema } from '@panary/shared-common'

//#region Enums & Konstanten
export const PairingStatus = {
  DISCONNECTED: 'disconnected',
  PAIRING: 'pairing',
  CONNECTED: 'connected',
  ERROR: 'error',
} as const

export type PairingStatus = (typeof PairingStatus)[keyof typeof PairingStatus]

export const InitialSyncDirection = {
  BOOTSTRAP_EDGE_TO_CLOUD: 'bootstrap-edge-to-cloud',
  PULL_CLOUD_TO_EDGE: 'pull-cloud-to-edge',
  MERGE_BY_EXTERNAL_ID: 'merge-by-external-id',
} as const

export type InitialSyncDirection = (typeof InitialSyncDirection)[keyof typeof InitialSyncDirection]

export const BootstrapStatus = {
  IDLE: 'idle',
  IN_PROGRESS: 'in-progress',
  DONE: 'done',
  FAILED: 'failed',
} as const

export type BootstrapStatus = (typeof BootstrapStatus)[keyof typeof BootstrapStatus]

export const SyncMode = {
  AUTO: 'auto',
  SCHEDULED: 'scheduled',
  MANUAL: 'manual',
  DISABLED: 'disabled',
} as const

export type SyncMode = (typeof SyncMode)[keyof typeof SyncMode]

export const SYNC_INTERVAL_MIN_SEC = 60
export const SYNC_INTERVAL_MAX_SEC = 3600
export const SYNC_INTERVAL_DEFAULT_SEC = 300

// Kanonischer Prod-API-Host seit der Domain-Migration 2026-07; der frühere
// cloud.-Alias wurde ersatzlos eingestellt.
export const DEFAULT_CLOUD_URL = 'https://api.panary.cloud'
//#endregion

//#region Sub-Schemas
// Inventarvergleich beim Pairing — pricelists ist Cloud-only und wird nicht
// synchronisiert, daher hier nicht aufgenommen.
const masterDataInventorySchema = Type.Object(
  {
    products: Type.Number(),
    productGroups: Type.Number(),
    users: Type.Number(),
    corporateCustomers: Type.Number(),
    customers: Type.Number(),
  },
  { additionalProperties: false },
)

const preflightSnapshotSchema = Type.Object(
  {
    cloudTenantId: Type.String(),
    cloudTenantName: Type.String(),
    cloudLocationId: Type.Optional(Type.String()),
    cloudLocationName: Type.Optional(Type.String()),
    cloudInventory: masterDataInventorySchema,
    edgeInventory: masterDataInventorySchema,
    suggestedDirection: StringEnum(Object.values(InitialSyncDirection)),
    requiresTenantIdRestamp: Type.Boolean(),
    // True wenn der Edge seine lokale `locationId` auf die Cloud-locationId
    // umstempel muss (entweder weil eine neue Cloud-Location angelegt wurde
    // oder weil der Cloud-Admin eine bestehende Cloud-Location zugewiesen hat,
    // die nicht mit der lokalen Edge-Location-ID identisch ist).
    requiresLocationIdRestamp: Type.Boolean(),
    // Edge-IDs zum Zeitpunkt des Pairings — Quelle der Wahrheit fuer den
    // Restamp im Bootstrap-Worker. `connection.tenantId`/`connection.locationId`
    // duerfen NICHT genutzt werden, weil sie a) im upsertData nicht initial
    // gesetzt werden (locationId leer) und b) nach dem Restamp auf den Cloud-
    // Wert gepatcht werden — also kein verlaesslicher "alter" Zustand.
    edgeTenantId: Type.Union([Type.String(), Type.Null()]),
    edgeLocationId: Type.Union([Type.String(), Type.Null()]),
    capturedAt: Type.String({ format: 'date-time' }),
  },
  { additionalProperties: false },
)

/**
 * Warum ein Bootstrap nicht durchlief (core#1687). Strukturiert, damit der Admin-Client je Code eine Anleitung mit
 * den konkreten Werten zeigen kann, statt den Rohtext aus `bootstrapError`.
 *
 * - `rejected`: die Cloud hat Datensaetze abgelehnt (`rejects`, mit `code`/`params` aus cloud#2679 sofern vorhanden)
 * - `transient`: Transportfehler (429, 5xx, Netz, Timeout) — der Edge wiederholt selbst, `nextRetryAt` nennt den Zeitpunkt
 * - `auth`: Token ungueltig oder widerrufen — nur dann hilft ein neues Pairing
 * - `cloud-error`: die Cloud antwortete mit einem anderen Fehlerstatus (`httpStatus`, `reason`)
 * - `preflight-missing`: Preflight-Snapshot oder Richtung fehlen, der Bootstrap kann nicht fortgesetzt werden — neu pairen
 * - `internal`: Fehler am Edge selbst (lokaler Fehler)
 */
export const BootstrapFailureKind = {
  REJECTED: 'rejected',
  TRANSIENT: 'transient',
  AUTH: 'auth',
  CLOUD_ERROR: 'cloud-error',
  PREFLIGHT_MISSING: 'preflight-missing',
  INTERNAL: 'internal',
} as const

export type BootstrapFailureKind = (typeof BootstrapFailureKind)[keyof typeof BootstrapFailureKind]

/** Hoechstens so viele abgelehnte Datensaetze werden gespeichert — der Rest steht in `rejectedTotal`. */
export const BOOTSTRAP_FAILURE_MAX_REJECTS = 10

const bootstrapRejectSchema = Type.Object(
  {
    // Maschinenlesbarer Grund der Cloud (cloud#2679). Fehlt bei Clouds ohne diesen Stand.
    code: Type.Optional(Type.String({ maxLength: 120 })),
    reason: Type.String({ maxLength: 1000 }),
    classification: Type.Optional(Type.String({ maxLength: 40 })),
    // Datensatz-ID am Edge (aus der gesendeten Op aufgeloest, die Reject-`_id` der Cloud ist die Op-ID).
    entityId: Type.Optional(Type.String({ maxLength: 80 })),
    params: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  { additionalProperties: false },
)

export const bootstrapFailureSchema = Type.Object(
  {
    kind: StringEnum(Object.values(BootstrapFailureKind)),
    service: Type.Optional(Type.String({ maxLength: 80 })),
    httpStatus: Type.Optional(Type.Integer()),
    reason: Type.Optional(Type.String({ maxLength: 1000 })),
    rejects: Type.Optional(Type.Array(bootstrapRejectSchema, { maxItems: BOOTSTRAP_FAILURE_MAX_REJECTS })),
    rejectedTotal: Type.Optional(Type.Integer({ minimum: 0 })),
    attempt: Type.Optional(Type.Integer({ minimum: 1 })),
    nextRetryAt: Type.Optional(Type.String({ format: 'date-time' })),
    at: Type.String({ format: 'date-time' }),
  },
  { additionalProperties: false },
)

export type BootstrapFailure = Static<typeof bootstrapFailureSchema>
export type BootstrapReject = Static<typeof bootstrapRejectSchema>

const syncScheduleSchema = Type.Object(
  {
    times: Type.Array(Type.String({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }), { minItems: 1 }),
    timezone: Type.String({ minLength: 1, maxLength: 64 }),
  },
  { additionalProperties: false },
)
//#endregion

//#region Das Haupt-Datenmodell (Schema)
export const cloudConnectionSchema = Type.Object(
  {
    ...baseSchema,

    cloudUrl: Type.String({ format: 'uri', maxLength: 2048 }),
    cloudToken: Type.Optional(Type.String({ maxLength: 4096 })),
    cloudEdgeId: Type.Optional(Type.String({ format: 'uuid' })),
    pairingStatus: StringEnum(Object.values(PairingStatus)),
    connectedAt: Type.Optional(Type.String({ format: 'date-time' })),
    lastSyncAt: Type.Optional(Type.String({ format: 'date-time' })),
    syncEnabled: Type.Boolean({ default: false }),
    errorMessage: Type.Optional(Type.String({ maxLength: 2000 })),
    // Auto-Recovery: Vom Sync-Scheduler gesetzt, wenn die Cloud einen 401
    // ('Edge-Token abgelaufen' / 'Cloud-Edge widerrufen') zurueckgibt — der
    // pairingStatus wird gleichzeitig auf DISCONNECTED gesetzt, damit Setup-
    // und POS-Client den Re-Pairing-Bedarf sichtbar machen koennen.
    // Nullable, damit der (Re-)Pairing-Flow den alten Token-Fehler aktiv leeren
    // kann (null = etabliertes Clear-Pattern, vgl. offlineOverrideActiveUntil).
    lastTokenErrorAt: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
    tokenErrorReason: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
    // Spiegelt das Token-Ablaufdatum aus `cloud-edges.tokenExpiresAt` (Cloud-Seite).
    // Wird vom Sync-Scheduler nach jedem erfolgreichen Sync aktualisiert, damit
    // POS- und Admin-Client den Token-Countdown anzeigen koennen, ohne dass
    // jeder Render einen Cloud-Roundtrip erzeugt.
    edgeTokenExpiresAt: Type.Optional(Type.String({ format: 'date-time' })),
    edgeName: Type.Optional(Type.String({ maxLength: 100 })),

    // M7.2 Felder
    initialDirection: Type.Optional(StringEnum(Object.values(InitialSyncDirection))),
    bootstrapStatus: Type.Optional(StringEnum(Object.values(BootstrapStatus))),
    bootstrapStartedAt: Type.Optional(Type.String({ format: 'date-time' })),
    bootstrapCompletedAt: Type.Optional(Type.String({ format: 'date-time' })),
    bootstrapResumeToken: Type.Optional(Type.String({ maxLength: 4096 })),
    bootstrapError: Type.Optional(Type.String({ maxLength: 2000 })),
    // Strukturierte Ursache (core#1687); `bootstrapError` bleibt der Rohtext als Rueckfall. null = leeren.
    bootstrapFailure: Type.Optional(Type.Union([bootstrapFailureSchema, Type.Null()])),
    preflightSnapshot: Type.Optional(preflightSnapshotSchema),
    tenantIdRestampedAt: Type.Optional(Type.String({ format: 'date-time' })),
    preTenantIdRestampBackupPath: Type.Optional(Type.String({ maxLength: 500 })),

    // ADR §7 Sync-Konfiguration
    syncMode: Type.Optional(StringEnum(Object.values(SyncMode))),
    syncIntervalSec: Type.Optional(Type.Integer({ minimum: SYNC_INTERVAL_MIN_SEC, maximum: SYNC_INTERVAL_MAX_SEC })),
    syncSchedule: Type.Optional(syncScheduleSchema),
    lastManualSyncAt: Type.Optional(Type.String({ format: 'date-time' })),
    lastScheduledSyncAt: Type.Optional(Type.String({ format: 'date-time' })),
    lastClockSkewMs: Type.Optional(Type.Number()),
    outboxBacklog: Type.Optional(Type.Integer({ minimum: 0 })),

    // Optionale User-ID-Allowlist fuer den `bootstrap-edge-to-cloud`-Push.
    // Wenn gesetzt: nur Users mit diesen IDs werden aus dem Edge-Snapshot in
    // die Cloud gepusht. Wenn `undefined`/leer: kein Allowlist-Filter (Default
    // — alle nicht von der Cloud serverseitig blockierten Users werden gepusht).
    // Server-seitiger Filter (Cloud-side `SYNC_PUSH_BLOCKED_USER_ROLES`) bleibt
    // unabhaengig aktiv (Defense in Depth).
    bootstrapUserAllowlist: Type.Optional(Type.Array(Type.String({ format: 'uuid' }), { maxItems: 1000 })),

    // Emergency-Override (Edge-only, nicht zur Cloud syncen):
    // Bei Cloud-Ausfall (>5 min ohne Heartbeat ODER 3 konsekutive Heartbeat-
    // Fehler) öffnet der `cloudManaged`-Hook eine Whitelist für reine
    // `printSettings`-Patches. Lokale Änderungen landen in der Tabelle
    // `pending-local-overrides` (nicht in der Sync-Outbox) und werden beim
    // nächsten erfolgreichen Heartbeat per Reconciliation-Flow mit dem
    // Cloud-Stand abgeglichen. Siehe ADR `docs/adr/0001-emergency-override.md`.
    emergencyOverride: Type.Optional(Type.Boolean({ default: false })),
    // Nullable, weil das Deaktivieren das Feld leert. Ohne Null-Union scheitert
    // jeder Patch, der nicht am Validator vorbeigeht (der Worker nutzt `_patch`
    // auf Adapter-Ebene, die Custom-Method laeuft durch die Hook-Pipeline).
    emergencyOverrideSince: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
    // AUTO = vom Heartbeat-Watchdog gesetzt, MANUAL = vom Operator.
    // Schuetzt eine manuelle Aktivierung davor, vom Reconcile-Fast-Path
    // weggeraeumt zu werden (siehe utils/emergency-override.ts).
    emergencyOverrideSource: Type.Optional(Type.Union([StringEnum(['AUTO', 'MANUAL']), Type.Null()])),
    // Legt die Auto-Aktivierung nach einer manuellen Deaktivierung kurz stumm.
    // Ohne das wuerde der naechste fehlgeschlagene Heartbeat sofort
    // re-aktivieren, weil `consecutiveHeartbeatFailures` nur bei ERFOLG
    // zurueckgesetzt wird.
    emergencyOverrideSuppressedUntil: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
    lastHeartbeatOk: Type.Optional(Type.String({ format: 'date-time' })),
    consecutiveHeartbeatFailures: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),

    // Business-Days-Pull-Worker: `since`-Cursor fuer incremental Pulls.
    // Wird vom Worker nach jedem erfolgreichen Pull auf `now` gesetzt.
    // `null` (oder fehlend) = erster Pull, ohne `since`-Filter (Cloud
    // antwortet mit allen tenant-Records bis zum `$limit`).
    lastBusinessDaysPullAt: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),

    // Offline-Override (Operator-Action bei Cloud-Outage):
    // Wenn gesetzt und in der Zukunft liegend, darf der Edge im
    // Connected-Modus voruebergehend `rotateBusinessDay()` ausfuehren —
    // sonst blockiert er neue Bestellungen mit `BUSINESS_DAY_NOT_SET`.
    // Wird vom Operator manuell via Admin-Banner gesetzt (Default 2h
    // ab now), beim naechsten erfolgreichen Pull-Tick auf `null`
    // zurueckgesetzt (Auto-Reset).
    offlineOverrideActiveUntil: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),

    // „Cloud erreichbar"-Heartbeat — ENTKOPPELT vom Pull-Cursor
    // `lastBusinessDaysPullAt`. Wird gesetzt, sobald Cloud-Kontakt bestaetigt
    // ist: vom Realtime-Worker waehrend aktiver Socket-Verbindung (lokaler
    // Touch, kein HTTP) UND vom BusinessDays-Pull bei Erfolg. Der Offline-
    // Banner nutzt dieses Feld (statt des Pull-Cursors), weil der Pull im
    // Push-Modus nur noch als langsamer Safety-Net laeuft — der Cursor wuerde
    // sonst faelschlich „stale" wirken, obwohl die Cloud via Socket erreichbar
    // ist. NICHT als Cursor verwenden (kein incremental-since).
    lastCloudContactAt: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),

    // Fremd-Mandanten-Sichtung beim Pull-Apply (#337) — eine RASTE, kein Zaehlerstand
    // des letzten Ticks.
    //
    // Der Pull-Apply schreibt einen Record mit fremder `tenantId` bewusst trotzdem
    // (siehe `applyPulledRecords`): der Cursor rueckt unabhaengig vom Ergebnis vor, ein
    // abgelehnter Record kaeme NIE wieder. Die Sichtung darf deshalb nicht am Record
    // haengen, sondern muss hier ueberdauern — auch ueber Prozess-Neustarts hinweg.
    // Ein reines In-Memory-Flag waere genau der Fehler, der die AlertEngine der Cloud
    // schon einmal blind gemacht hat (Breach-State nur im RAM, ADR 0057).
    //
    // Gelesen vom Heartbeat (`runHeartbeat`), der die Werte an die Cloud meldet — das
    // ist der einzige Weg, auf dem dieser Befund je einen Menschen erreicht: der Edge
    // hat kein externes Fehler-Reporting, `sync-runs` und `bootstrap-reports` bleiben
    // lokal.
    //
    // Beim Re-Pairing auf einen anderen Mandanten wird die Raste geleert (Restamp im
    // Bootstrap-Runner) — sonst meldete ein Edge nach einem voellig legitimen
    // Mandantenwechsel dauerhaft einen Fehlalarm.
    foreignTenantRecordsAt: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
    // Kumulativ seit der letzten Leerung, nicht pro Pull-Seite.
    foreignTenantRecordsCount: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
    // Zuletzt gesehener fremder Mandant — die eine Angabe, die der Support braucht, um
    // von „irgendwas stimmt nicht" zur Ursache zu kommen (Cloud-Filterung oder
    // Edge-Token). Nullable, weil die Leerung sie mitnimmt.
    foreignTenantRecordsLastTenantId: Type.Optional(Type.Union([Type.String({ maxLength: 80 }), Type.Null()])),
    // Mindestversionen aus der letzten erfolgreichen Heartbeat-Antwort (core#1440, ADR 0070). Von Hand in der
    // Cloud gesetzt, nie abgeleitet. `null` = die Cloud nennt keine (oder ist älter und kennt das Feld nicht).
    // Bei Funkstille bleibt der letzte Wert stehen, damit der Hinweis offline gilt. Reine Auskunft: gesperrt
    // und gestoppt wird auf dieser Grundlage nie etwas.
    requiredEdgeMinVersion: Type.Optional(Type.Union([Type.String({ maxLength: 50 }), Type.Null()])),
    requiredPosMinVersion: Type.Optional(Type.Union([Type.String({ maxLength: 50 }), Type.Null()])),
  },
  { $id: 'CloudConnection', additionalProperties: false },
)

export type CloudConnection = Static<typeof cloudConnectionSchema>
//#endregion

//#region Schema für CRUD-Create der cloud-connection-Entity
// Wizard-Inputs (pairingCode, initialDirection) sind KEINE DB-Felder und gehoeren
// in die Custom-Method-Schemas (cloudConnectionStartBootstrapDataSchema). Hier nur
// echte persistente Felder. Der Edge-Service nutzt diesen Schema-Validator beim
// internen create()-Aufruf aus startBootstrap (via Hook-Pipeline).
export const cloudConnectionDataSchema = Type.Object(
  {
    // tenantId/locationId werden vom multiTenancy-Hook serverseitig gestempelt
    // (überschreiben Client-Werte). Im Schema als Optional erlaubt, damit der
    // Validator die gestempelten Felder nicht als "additional properties"
    // ablehnt.
    tenantId: Type.Optional(Type.String()),
    locationId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    cloudUrl: Type.String({ format: 'uri' }),
    edgeName: Type.Optional(Type.String({ maxLength: 100 })),
    // Pairing-Result-Felder (vom Bootstrap geschrieben, nicht vom User)
    cloudToken: Type.Optional(Type.String()),
    cloudEdgeId: Type.Optional(Type.String()),
    pairingStatus: Type.Optional(StringEnum(Object.values(PairingStatus))),
    connectedAt: Type.Optional(Type.String({ format: 'date-time' })),
    // Token-Fehlerzustand: startBootstrap leert ihn beim (Re-)Pairing aktiv mit
    // `null`. Die Felder MUESSEN deshalb auch hier stehen — bei einer
    // Erstinstallation existiert noch kein cloud-connection-Datensatz, der
    // Upsert nimmt den create-Pfad und dieses Schema ist additionalProperties:false.
    // Fehlten sie, scheiterte jede Neuinstallation mit
    // "must NOT have additional properties: tokenErrorReason" (Re-Pairing lief
    // ueber den patch-Pfad und war deshalb nie betroffen).
    lastTokenErrorAt: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
    tokenErrorReason: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
    // Token-Ablauf des frisch gepairten Cloud-Tokens — direkt beim Pairing aus
    // der Pairing-Antwort uebernommen, damit der Token-Countdown sofort frisch
    // ist (sonst bleibt ein abgelaufenes edgeTokenExpiresAt stehen).
    edgeTokenExpiresAt: Type.Optional(Type.String({ format: 'date-time' })),
    syncEnabled: Type.Optional(Type.Boolean()),
    initialDirection: Type.Optional(StringEnum(Object.values(InitialSyncDirection))),
    bootstrapStatus: Type.Optional(StringEnum(Object.values(BootstrapStatus))),
    bootstrapStartedAt: Type.Optional(Type.String({ format: 'date-time' })),
    preflightSnapshot: Type.Optional(preflightSnapshotSchema),
    syncMode: Type.Optional(StringEnum(Object.values(SyncMode))),
    syncIntervalSec: Type.Optional(Type.Integer({ minimum: SYNC_INTERVAL_MIN_SEC, maximum: SYNC_INTERVAL_MAX_SEC })),
    bootstrapUserAllowlist: Type.Optional(Type.Array(Type.String())),
  },
  { $id: 'CloudConnectionData', additionalProperties: false },
)

export type CloudConnectionData = Static<typeof cloudConnectionDataSchema>
//#endregion

//#region Schema für Updates (PATCH)
// Erlaubt alle nicht-Identitaets-Felder. Externe Clients (mit provider:rest/socketio)
// duerfen nur die User-controllable Felder setzen — der cloudConnectionPatchResolver
// im Edge-Service filtert Server-managed Felder fuer externe Aufrufe heraus.
// Interne Aufrufe (provider:undefined) — z.B. der Bootstrap-Worker — duerfen
// alle Felder schreiben.
export const cloudConnectionPatchSchema = Type.Partial(
  Type.Pick(cloudConnectionSchema, [
    // User-controllable
    'cloudUrl',
    'syncEnabled',
    'edgeName',
    'syncMode',
    'syncIntervalSec',
    'syncSchedule',
    // Server-managed (Bootstrap-Worker + Pairing-Flow + Sync-Scheduler)
    'cloudToken',
    'cloudEdgeId',
    'pairingStatus',
    'connectedAt',
    'lastSyncAt',
    'errorMessage',
    'lastTokenErrorAt',
    'tokenErrorReason',
    'edgeTokenExpiresAt',
    'initialDirection',
    'bootstrapStatus',
    'bootstrapStartedAt',
    'bootstrapCompletedAt',
    'bootstrapResumeToken',
    'bootstrapError',
    'bootstrapFailure',
    'preflightSnapshot',
    'tenantIdRestampedAt',
    'preTenantIdRestampBackupPath',
    'lastManualSyncAt',
    'lastScheduledSyncAt',
    'lastClockSkewMs',
    'outboxBacklog',
    'bootstrapUserAllowlist',
    // Emergency-Override-Felder (vom Sync-Scheduler bzw. der Custom-Method
    // `setEmergencyOverride` gesetzt — extern per PATCH gefiltert, siehe
    // `cloudConnectionPatchResolver` in apps/api-edge)
    'emergencyOverride',
    'emergencyOverrideSince',
    'emergencyOverrideSource',
    'emergencyOverrideSuppressedUntil',
    'lastHeartbeatOk',
    'consecutiveHeartbeatFailures',
    // Business-Days-Pull-Cursor + Offline-Override (siehe Hauptschema oben)
    'lastBusinessDaysPullAt',
    'offlineOverrideActiveUntil',
    'lastCloudContactAt',
    // Fremd-Mandanten-Raste (#337) — nur vom Pull-Apply und vom Restamp gesetzt
    'foreignTenantRecordsAt',
    'foreignTenantRecordsCount',
    'foreignTenantRecordsLastTenantId',
    // Mindestversionen aus der Heartbeat-Antwort (core#1440) — nur vom Sync-Scheduler gesetzt
    'requiredEdgeMinVersion',
    'requiredPosMinVersion',
    // tenantId/locationId fuer den Re-Stamp-Flow im Bootstrap-Worker
    'tenantId',
    'locationId',
  ]),
  { $id: 'CloudConnectionPatch' },
)

export type CloudConnectionPatch = Static<typeof cloudConnectionPatchSchema>
//#endregion

//#region Schema für Suchanfragen (Query)
export const cloudConnectionQueryProperties = Type.Pick(cloudConnectionSchema, [
  '_id',
  'tenantId',
  'pairingStatus',
  'bootstrapStatus',
  'syncEnabled',
])
export const cloudConnectionQuerySchema = Type.Intersect(
  [querySyntax(cloudConnectionQueryProperties), Type.Object({}, { additionalProperties: false })],
  { additionalProperties: false },
)

export type CloudConnectionQuery = Static<typeof cloudConnectionQuerySchema>
//#endregion

//#region Wizard / Custom-Method Schemas
export const cloudConnectionPreflightDataSchema = Type.Object(
  {
    cloudUrl: Type.String({ format: 'uri' }),
    pairingCode: Type.String({ minLength: 6, maxLength: 6 }),
    edgeName: Type.String({ minLength: 1, maxLength: 100 }),
  },
  { $id: 'CloudConnectionPreflightData', additionalProperties: false },
)
export type CloudConnectionPreflightData = Static<typeof cloudConnectionPreflightDataSchema>

// Preflight ist read-only: kein DB-Eintrag, daher keine cloudConnectionId.
// Der Bootstrap-Schritt erzeugt den Eintrag erst.
export const cloudConnectionPreflightResultSchema = Type.Object(
  {
    cloudTenantId: Type.String({ format: 'uuid' }),
    cloudTenantName: Type.String(),
    cloudLocationId: Type.Optional(Type.String({ format: 'uuid' })),
    cloudInventory: masterDataInventorySchema,
    edgeInventory: masterDataInventorySchema,
    suggestedDirection: StringEnum(Object.values(InitialSyncDirection)),
    requiresTenantIdRestamp: Type.Boolean(),
  },
  { $id: 'CloudConnectionPreflightResult', additionalProperties: false },
)
export type CloudConnectionPreflightResult = Static<typeof cloudConnectionPreflightResultSchema>

// Bootstrap fuehrt Cloud-Pair + DB-Upsert atomar aus. Alle Wizard-Inputs werden
// hier mitgegeben — der Edge haelt zwischen Preflight und Bootstrap keinen State.
export const cloudConnectionStartBootstrapDataSchema = Type.Object(
  {
    cloudUrl: Type.String({ format: 'uri' }),
    pairingCode: Type.String({ minLength: 6, maxLength: 6 }),
    edgeName: Type.String({ minLength: 1, maxLength: 100 }),
    initialDirection: StringEnum(Object.values(InitialSyncDirection)),
    confirmDataLoss: Type.Boolean(),
    // Optional — nur fuer `bootstrap-edge-to-cloud` relevant. Wenn gesetzt,
    // pusht der Worker ausschliesslich Users mit diesen IDs. Wenn `undefined`/
    // leer, gilt der Default (alle vom serverseitigen Filter erlaubten Users).
    bootstrapUserAllowlist: Type.Optional(Type.Array(Type.String())),
    // Cloud-Inventar aus dem Preflight, das der Wizard dem User bereits gezeigt
    // hat. Der Edge speichert es 1:1 im preflightSnapshot, damit die Pairing-
    // Historie den echten Cloud-Stand zum Pairing-Zeitpunkt zeigt (statt 0).
    // Optional + Fallback auf Null-Inventar — der Bootstrap-Worker liest es nicht.
    cloudInventory: Type.Optional(masterDataInventorySchema),
  },
  { $id: 'CloudConnectionStartBootstrapData', additionalProperties: false },
)
export type CloudConnectionStartBootstrapData = Static<typeof cloudConnectionStartBootstrapDataSchema>

export const cloudConnectionSyncNowResultSchema = Type.Object(
  {
    pushed: Type.Integer({ minimum: 0 }),
    pulled: Type.Integer({ minimum: 0 }),
    durationMs: Type.Integer({ minimum: 0 }),
    lastError: Type.Optional(Type.String()),
  },
  { $id: 'CloudConnectionSyncNowResult', additionalProperties: false },
)
export type CloudConnectionSyncNowResult = Static<typeof cloudConnectionSyncNowResultSchema>

// Custom-Method `setEmergencyOverride` — Kontroll-Switch fuer den Notfall-Modus
// (ADR 0001). Kein normaler PATCH, weil das Umschalten mehrere Felder plus die
// Policy fuer die gepufferten Overrides umfasst.
export const cloudConnectionSetEmergencyOverrideDataSchema = Type.Object(
  {
    active: Type.Boolean(),
    // Nur beim Deaktivieren wirksam. Default `false`: das Loeschen der
    // Audit-Zeilen rollt `settings.printSettings` NICHT zurueck — der Edge
    // behielte die lokalen Werte, und die Cloud ueberschriebe sie beim naechsten
    // Pull zu einem unvorhersagbaren Zeitpunkt.
    discardPendingOverrides: Type.Optional(Type.Boolean({ default: false })),
  },
  { $id: 'CloudConnectionSetEmergencyOverrideData', additionalProperties: false },
)
export type CloudConnectionSetEmergencyOverrideData = Static<typeof cloudConnectionSetEmergencyOverrideDataSchema>

export const cloudConnectionSetEmergencyOverrideResultSchema = Type.Object(
  {
    emergencyOverride: Type.Boolean(),
    pendingCount: Type.Integer({ minimum: 0 }),
    conflictCount: Type.Integer({ minimum: 0 }),
  },
  { $id: 'CloudConnectionSetEmergencyOverrideResult', additionalProperties: false },
)
export type CloudConnectionSetEmergencyOverrideResult = Static<typeof cloudConnectionSetEmergencyOverrideResultSchema>
//#endregion
