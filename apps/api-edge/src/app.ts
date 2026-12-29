// For more information about this file see https://dove.feathersjs.com/guides/cli/application.html
import swagger from 'feathers-swagger'
import { feathers } from '@feathersjs/feathers'
import configuration from '@feathersjs/configuration'
import { bodyParser, cors, errorHandler, koa, parseAuthentication, rest } from '@feathersjs/koa'
import socketio from '@feathersjs/socketio'

import path from 'path'
import fs from 'fs'
import { configurationValidator } from './configuration'
import type { Application, HookContext, NextFunction } from './declarations'
import { canonicalLog } from '@panary/shared-backend'
import { logError } from '@panary/shared-backend'
import { sqlite } from './sqlite'
import { services } from './services/index'
import { assertStampFields } from './services/assert-stamp-fields'
import { readAdminAccessState } from './utils/admin-access-health'
import { channels } from './channels'
import { configureLoggerLevel } from '@panary/shared-backend'
import { ensureTenantIsolation } from '@panary/shared-backend'
import { requireDeviceReverification } from './hooks/require-device-reverification.hook'
import { resolvePosOperator } from './hooks/resolve-pos-operator.hook'
import { recordSyncOutbox } from './hooks/sync-outbox-recorder.hook'
import { rejectArrayBody } from './hooks/reject-array-body.hook'
import { captureAuditBefore } from './hooks/capture-audit-before.hook'
import { recordAuditEvent } from './hooks/record-audit-event.hook'
import { allowApiKey } from '@panary/shared-backend'
import { secureByDefault } from '@panary/shared-backend'
import { authentication } from './authentication'
import os from 'os'
import { getLocalIpAddress, renderStatusPage } from './status-page'
import { findReportableCloudConnection, readMasterDataState } from './utils/cloud-connection-lookup'
import { tenantSuspensionForHealth } from './utils/cloud-tenant-suspension'
import { PairingStatus } from '@panary/cloud-connection/domain'
import { systemModeFromPairing } from './utils/system-mode'
import { computeSyncExpectation } from './utils/sync-expectation'
import { APP_VERSION } from './version'
import { registerDevicePairingRoutes } from './device-pairing'
import { configurePrintServer } from './print-server/index'
import { createTsePort } from './services/tse/tse-port.factory'

const app: Application = koa(feathers())

app.configure(configuration(configurationValidator))
configureLoggerLevel(app)

app.configure(
  swagger({
    specs: {
      info: {
        title: 'Panary Edge API',
        description:
          'Panary API is a backend service built with FeathersJS, designed to streamline and manage food ordering processes. It provides RESTful and real-time endpoints for handling orders, managing menus, tracking deliveries, and processing payments, aimed at enhancing the efficiency and user experience of food service applications.',
        version: APP_VERSION,
      },
      schemes: ['http', 'https'],
      components: {
        securitySchemes: {
          BearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
        },
      },
      security: [{ BearerAuth: [] }],
    },
    ui: swagger.swaggerUI({ docsPath: '/docs' }),
    idType: 'string',
  }),
)

// Koa middleware
app.use(cors())

// Status page
app.use(async (ctx, next) => {
  if (ctx.path === '/' && ctx.method === 'GET') {
    const host = app.get('host') || 'localhost'
    const port = app.get('port') || 3030
    ctx.type = 'html'
    ctx.body = renderStatusPage({ host, port })
    return
  }
  await next()
})

// Admin SPA — statische Dateien unter /admin ausliefern
const adminDistPath = path.resolve(process.cwd(), 'dist/apps/admin-client/browser')

// Favicon & Root-Assets: Browser fragt immer /favicon.svg vom Root an, unabhängig vom SPA-Pfad
app.use(async (ctx, next) => {
  if (ctx.method === 'GET' && (ctx.path === '/favicon.svg' || ctx.path === '/favicon.ico')) {
    const filePath = path.join(adminDistPath, ctx.path.slice(1))
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      ctx.type = path.extname(filePath)
      ctx.body = fs.createReadStream(filePath)
      return
    }
  }
  await next()
})

app.use(async (ctx, next) => {
  if (ctx.method === 'GET' && ctx.path.startsWith('/admin')) {
    const subPath = ctx.path.replace(/^\/admin\/?/, '') || 'index.html'
    const filePath = path.join(adminDistPath, subPath)

    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      ctx.type = path.extname(filePath)
      ctx.body = fs.createReadStream(filePath)
      return
    }

    // SPA Fallback — alle nicht-gefundenen Routen auf index.html
    const indexPath = path.join(adminDistPath, 'index.html')
    if (fs.existsSync(indexPath)) {
      ctx.type = 'html'
      ctx.body = fs.createReadStream(indexPath)
      return
    }
  }
  await next()
})

app.use(errorHandler())
app.use(parseAuthentication())
app.use(bodyParser())

// Health check (public) — liefert Systeminfos für Dashboard, Monitoring und Servicetechniker
app.use(async (ctx, next) => {
  if (ctx.path === '/health' && (ctx.method === 'GET' || ctx.method === 'HEAD')) {
    const mem = process.memoryUsage()
    // Cloud-Pairing-Status: damit Clients (POS, Setup) ohne RBAC-Recht auf
    // `cloud-connection` einen Re-Pairing-Bedarf erkennen und sichtbar machen
    // koennen. Findet kein cloud-connection-Eintrag oder schlaegt der Lookup
    // fehl, fallen wir still zurueck (Health soll nie 500en).
    let cloudPairingStatus: string | undefined
    let cloudTokenErrorReason: string | undefined
    // Zusaetzlich fuer das Cloud-Status-Badge im POS/Admin: Sync-Alter
    // und Token-Ablauf — RBAC-frei lesbar, damit jede Render-Pfad-Komponente
    // den Status kennt, ohne `cloud-connection.get()` aufrufen zu muessen.
    let lastSyncAt: string | undefined
    let edgeTokenExpiresAt: string | undefined
    // Sync-Erwartung: eingestellter Modus + Zeitpunkt des naechsten geplanten
    // Abgleichs. Ohne die beiden muesste der Client `lastSyncAt` gegen feste
    // Schwellen pruefen — und meldete dann in `scheduled` (Slot 22:00) oder in
    // `auto` mit langem Intervall dauerhaft „Sync veraltet", obwohl der Edge
    // genau nach Vorgabe laeuft. Siehe utils/sync-expectation.ts.
    let syncMode: string | undefined
    let nextExpectedSyncAt: string | undefined
    // Cloud-Erreichbarkeit + Offline-Override — RBAC-frei, damit der priorisierte
    // Cloud-Status-Banner in POS UND Admin diese Zustaende kennt, ohne RBAC-Recht
    // auf den `cloud-connection`-Service.
    let lastCloudContactAt: string | undefined
    let offlineOverrideActiveUntil: string | undefined
    // Notfall-Modus (ADR 0001) — RBAC-frei, damit Admin-UI und Banner erklaeren
    // koennen, warum die Drucker-Seite gerade schreibbar ist, waehrend alle
    // anderen Standort-Einstellungen gesperrt bleiben.
    let emergencyOverride = false
    let emergencyOverrideSince: string | undefined
    // Mindestversionen aus der letzten Heartbeat-Antwort (core#1440, ADR 0070): nur Versionstexte, ohne
    // Gerätedaten, deshalb wie `version` öffentlich. Der POS liest die POS-Mindestversion hier (offline am Edge),
    // der Admin-Client beide für den Hinweis. `undefined` = keine bekannt.
    let requiredEdgeMinVersion: string | undefined
    let requiredPosMinVersion: string | undefined
    try {
      // Bevorzugt die CONNECTED-Zeile. Ein blindes `$limit: 1` konnte bei
      // Altlasten aus abgebrochenen Pairings eine beliebige liefern — und da
      // `systemMode` und der Notfall-Modus hieraus abgeleitet werden, haette
      // der Admin-Client dann alle Standort-Seiten entsperrt gezeigt, waehrend
      // das Backend jeden Save mit 403 ablehnt.
      const conn = await findReportableCloudConnection(app)
      if (conn) {
        cloudPairingStatus = conn.pairingStatus
        cloudTokenErrorReason = conn.tokenErrorReason ?? undefined
        lastSyncAt = conn.lastSyncAt ?? undefined
        edgeTokenExpiresAt = conn.edgeTokenExpiresAt ?? undefined
        lastCloudContactAt = conn.lastCloudContactAt ?? undefined
        offlineOverrideActiveUntil = conn.offlineOverrideActiveUntil ?? undefined
        emergencyOverride = !!conn.emergencyOverride
        emergencyOverrideSince = conn.emergencyOverrideSince ?? undefined
        requiredEdgeMinVersion = conn.requiredEdgeMinVersion ?? undefined
        requiredPosMinVersion = conn.requiredPosMinVersion ?? undefined
        const expectation = computeSyncExpectation(conn)
        syncMode = expectation.mode
        nextExpectedSyncAt = expectation.nextExpectedSyncAt ?? undefined
      }
    } catch {
      // ignore — health darf nicht failen
    }
    // Setup-Status + Betriebsname fuer den POS-Pairing-Wizard: RBAC-frei lesbar,
    // damit der Setup-Client einen via mDNS gefundenen oder manuell eingegebenen
    // Hub als "bereit" vs. "noch einzurichten" einordnen und mit dem Betriebsnamen
    // beschriften kann. Ein konfigurierter Edge hat nach dem Bootstrap immer
    // mindestens eine Location; fehlt sie (z. B. nach Recovery), gilt der Hub als
    // noch nicht eingerichtet.
    let organizationName: string | undefined
    let setupComplete = false
    // #275: Existiert noch ein anmeldefaehiges Konto mit Nutzer-Verwaltungsrecht?
    // RBAC-frei, weil genau der Fall gemeldet werden muss, in dem sich niemand
    // mehr anmelden kann — ein Flag hinter Login waere unerreichbar. Bewusst
    // nur Zahlen, keine Loginnamen: /health ist oeffentlich.
    //
    // Live statt beim Boot gemerkt: Nach dem Reaktivieren eines Kontos soll das
    // Flag ohne Neustart wieder gruen sein. Kosten sind ein SELECT auf `users`
    // pro Aufruf — dieselbe Groessenordnung wie der `locations`-Read unten.
    //
    // `undefined` heisst „nicht ermittelbar" (Lesefehler), NICHT „in Ordnung" —
    // Konsumenten muessen die drei Zustaende unterscheiden.
    let adminAccessHealthy: boolean | undefined
    let blockedAdminCount: number | undefined
    try {
      const locResult = await (app.service('locations') as any).find({
        provider: undefined,
        paginate: false,
        query: { $limit: 1 },
      })
      const loc = Array.isArray(locResult) ? locResult[0] : undefined
      if (loc) {
        organizationName = loc.organizationName || loc.name
        setupComplete = true
      }
    } catch {
      // ignore — health darf nicht failen
    }
    try {
      const adminAccess = await readAdminAccessState(app)
      if (adminAccess) {
        adminAccessHealthy = adminAccess.healthy
        blockedAdminCount = adminAccess.blocked.length
      }
    } catch {
      // ignore — health darf nicht failen
    }
    ctx.body = {
      status: 'ok',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      version: APP_VERSION,
      // Aus dem Pairing abgeleitet, nicht aus der statischen Config — sonst
      // meldet auch ein gepairter Edge dauerhaft 'standalone' und die gesamte
      // Tier-3-UI bleibt unerreichbar (siehe utils/system-mode.ts).
      systemMode: systemModeFromPairing(app.get('system')?.mode, cloudPairingStatus),
      nodeVersion: process.version,
      platform: `${os.platform()} ${os.arch()}`,
      hostname: os.hostname(),
      memory: {
        rss: mem.rss,
        heapUsed: mem.heapUsed,
        heapTotal: mem.heapTotal,
      },
      localIp: getLocalIpAddress(),
      port: app.get('port'),
      database: {
        type: app.get('system')?.dbType || 'sqlite',
      },
      organizationName,
      setupComplete,
      adminAccessHealthy,
      blockedAdminCount,
      cloudPairingStatus,
      cloudTokenErrorReason,
      lastSyncAt,
      syncMode,
      nextExpectedSyncAt,
      edgeTokenExpiresAt,
      lastCloudContactAt,
      offlineOverrideActiveUntil,
      emergencyOverride,
      emergencyOverrideSince,
      requiredEdgeMinVersion,
      requiredPosMinVersion,
      // Ist der Stammdatenbestand vollständig (kein laufender oder abgebrochener Bootstrap)? Fehlt = unbekannt.
      masterData: await readMasterDataState(app),
      // Mandantensperre aus dem letzten Pull (#1401): fehlt = unbekannt, `null` = nicht gesperrt.
      // Verraet nur den Status, keine Mandanten-Daten.
      cloudTenantSuspension: tenantSuspensionForHealth(app, cloudPairingStatus === PairingStatus.CONNECTED),
    }
    ctx.status = 200
    return
  }
  await next()
})

// Geraete-Pairing per Kurz-Code (POST /device-pairing/request-code | /redeem).
// Plain-Koa-Routen vor den Feathers-Transports — redeem ist bewusst oeffentlich,
// request-code authentifiziert sich manuell (siehe device-pairing.ts).
registerDevicePairingRoutes(app)

/**
 * CORS-Regel fuer den Socket-Transport: statische Allowlist aus der Config
 * (`origins`) PLUS Same-Origin.
 *
 * Das Admin-Panel wird vom Edge selbst unter `/admin` ausgeliefert und laeuft
 * damit zwangslaeufig unter dem Host, ueber den der Server gerade angesprochen
 * wird — `localhost`, LAN-IP oder Hostname im Kundennetz. Eine statische Liste
 * kann diese Hosts nicht kennen. Sicherheitsneutral: Same-Origin ist genau der
 * Fall, den die Same-Origin-Policy ohnehin erlaubt; CORS schuetzt gegen
 * *cross*-origin-Zugriffe, und die bleiben auf die Allowlist beschraenkt.
 *
 * Ohne diese Ausnahme liefert der Polling-Handshake ueber die LAN-IP kein
 * `Access-Control-Allow-Origin` → der Browser verwirft die Antwort. Der
 * WebSocket-Transport kommt durch (fuer WS erzwingen Browser keine
 * CORS-Header), der Polling-Rueckfallweg im Client waere aber wirkungslos.
 *
 * Das `cors`-Paket (via engine.io) akzeptiert an dieser Stelle einen Delegate
 * `(req, cb)` — nur so kommt man an den `Host`-Header und damit an die
 * Same-Origin-Entscheidung; `cors.origin(origin, cb)` bekommt den Request nicht.
 */
const socketCorsDelegate = (
  req: { headers: Record<string, string | string[] | undefined> },
  callback: (err: Error | null, options: { origin: string | false }) => void,
) => {
  const allowlist: string[] = app.get('origins') ?? []
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined
  const host = typeof req.headers.host === 'string' ? req.headers.host : undefined

  let isSameOrigin = false
  if (origin && host) {
    try {
      isSameOrigin = new URL(origin).host === host
    } catch {
      isSameOrigin = false
    }
  }

  const allowed = !!origin && (isSameOrigin || allowlist.includes(origin))
  callback(null, { origin: allowed ? origin : false })
}

// Transports
app.configure(rest())
app.configure(
  socketio(
    {
      cors: socketCorsDelegate as never,
      path: '/ws',
      serveClient: false,
      pingInterval: 10000,
      pingTimeout: 5000,
      cookie: false,
    },
    io => {
      io.use((socket: any, next: any) => {
        ;(socket as any).feathers._socket = socket
        if (socket.handshake) {
          ;(socket as any).feathers.handshake = socket.handshake
        }
        next()
      })
    },
  ),
)

// Services & data
app.configure(authentication)
app.configure(sqlite)
app.configure(services)
app.configure(configurePrintServer)
app.configure(channels)

// TSE-Port (Fiskalisierung) bereitstellen. Fail-closed-Guard wirft beim Bootstrap,
// falls ein Simulator in Produktion erzwungen wird; ohne TSE-Konfiguration in
// Produktion bleibt der Port inaktiv (kein Bruch bestehender Deployments).
const tsePort = createTsePort(app)
if (tsePort) {
  app.set('tsePort', tsePort)
}

// Boot-Check: passen die DATA-Schemas zu dem, was multiTenancy() stempelt?
// Loggt nur (nie werfen) — Details und Begruendung in assert-stamp-fields.ts.
assertStampFields(app)

// App-level hooks (global für alle Services)
// Reihenfolge der around-Hooks (Onion-Modell, äußerster zuerst):
// 1. canonicalLog       — umschließt alles, misst Dauer, loggt Wide Event
// 2. logError           — fängt interne Fehler (kein Provider)
// 3. allowApiKey        — API-Key-Auth → virtueller User (vor Security-Checks)
// 3a. requireDeviceReverification — sperrt Geraete, die nach langer Offline-Phase
//     noch bestaetigt werden muessen (#325). Direkt hinter allowApiKey, damit ein
//     gesperrtes Terminal gar nicht erst in RBAC/Service-Logik laeuft.
// 3b. resolvePosOperator — wertet ein mitgeschicktes Bediener-Token aus (#619,
//     ADR 0053) und entfernt es aus der Query, bevor ein Validator es sieht.
// 4. secureByDefault    — authenticate('jwt') + authorize() (erwartet next)
// 5. captureAuditBefore — vor Service-Exec: Vor-Zustand für Diff laden
// 6. tenantIsolation    — prüft nach Service-Ausführung die Tenant-Zugehörigkeit
// 7. recordSyncOutbox   — Edge→Cloud-Push für orders/order-interactions/working-times/audit-events
// 8. recordAuditEvent   — append-only Tenant-Audit-Trail (Sidecar zu sync-outbox)
app.hooks({
  around: [
    canonicalLog,
    logError,
    allowApiKey(),
    requireDeviceReverification(),
    resolvePosOperator(),
    secureByDefault({ publicServices: ['authentication'] }),
    // Array-Body abweisen (#1256), bevor ein `'feld' in data`-Gate ihn uebersehen kann; nach Auth,
    // vor allen Service-Hooks. Custom Methods laufen daran vorbei.
    async (context: HookContext, next: NextFunction) => {
      rejectArrayBody(context)
      await next()
    },
    async (context: HookContext, next: NextFunction) => {
      await captureAuditBefore(context)
      await next()
      await ensureTenantIsolation()(context)
      await recordSyncOutbox(context, async () => undefined as any)
      await recordAuditEvent(context)
    },
  ],
})

export { app }
