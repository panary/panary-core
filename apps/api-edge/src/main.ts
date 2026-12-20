import './bootstrap'
import { logger } from '@panary/shared-backend'
import fs from 'fs/promises'
import path from 'path'
import { startSetupApp } from './setup-app'
import { resolveSystemMode } from './utils/system-mode'
import { APP_VERSION } from './version'
import { constants } from 'fs'
import { UserSystemRole } from '@panary/users/domain'
import { uuidv7 } from 'uuidv7'
import { assertFeathersSecret, assertTokenEncryptionKey, filterConfigEnv } from './utils/boot-guards'
import { decideLocalLocationBootstrap } from './utils/local-location-bootstrap'

const CONFIG_PATH = process.env['PANARY_CONFIG_PATH'] || path.join(process.cwd(), 'data', 'panary.config.json')

// Sentinel-Datei: existiert → Recovery wurde bereits einmal durchgeführt → kein weiterer Versuch
const RECOVERY_FLAG_PATH = path.join(path.dirname(CONFIG_PATH), '.recovery-attempted')

/**
 * Löscht Konfiguration + SQLite-Datenbanken und beendet den Prozess (exit 0).
 * Docker-Restart-Policy startet den Container neu → Setup-Modus.
 *
 * Schutz vor Endlos-Loop: Die Sentinel-Datei .recovery-attempted wird VOR dem Löschen
 * angelegt. Existiert sie beim nächsten Start, wird kein weiterer Auto-Recovery versucht.
 */
async function attemptRecovery(reason: string): Promise<void> {
  try {
    await fs.access(RECOVERY_FLAG_PATH)
    // Sentinel existiert → bereits versucht, kein zweiter Versuch
    logger.error({
      message: 'Bootstrap fehlgeschlagen — Recovery bereits versucht. Manueller Eingriff erforderlich.',
      event: 'bootstrap.recovery_skipped',
      reason,
    })
    return
  } catch {
    // Sentinel existiert nicht → erster Fehler, Recovery durchführen
  }

  logger.warn({
    message: 'Bootstrap fehlgeschlagen. Starte Auto-Recovery: Konfiguration + Datenbank werden gelöscht.',
    event: 'bootstrap.recovery_start',
    reason,
  })

  // Sentinel ZUERST setzen, damit ein Fehler beim Löschen keinen zweiten Versuch auslöst
  await fs.writeFile(RECOVERY_FLAG_PATH, new Date().toISOString(), 'utf-8')

  // Konfigurationsdatei löschen
  await fs.rm(CONFIG_PATH, { force: true })

  // Alle SQLite-Datenbanken im data/-Verzeichnis löschen
  const dataDir = path.dirname(CONFIG_PATH)
  try {
    const files = await fs.readdir(dataDir)
    for (const file of files) {
      if (file.endsWith('.sqlite')) {
        await fs.rm(path.join(dataDir, file), { force: true })
        logger.warn({ message: `Recovery: ${file} gelöscht.`, event: 'bootstrap.recovery_delete_db' })
      }
    }
  } catch {
    // Verzeichnis nicht lesbar — ignorieren, Config wurde bereits gelöscht
  }

  logger.warn({
    message: 'Auto-Recovery abgeschlossen. Server wird neu gestartet...',
    event: 'bootstrap.recovery_complete',
  })
  // Docker-Restart-Policy übernimmt den Neustart; exit(0) gilt als "sauberer Stop"
  process.exit(0)
}

async function main() {
  // Vor jeder Modus-Entscheidung (#323): Ohne gueltigen JWT-Signaturschluessel
  // startet der Edge gar nicht — auch nicht in den Setup-Modus. Sonst liefe der
  // Betreiber durch die komplette Einrichtung und der Edge staerbe erst beim
  // Neustart danach. Geprueft wird ausschliesslich die Umgebungsvariable: Das
  // Secret hat genau eine Quelle (.env des Containers), damit nicht eine
  // Config-Datei still eine zweite aufmacht.
  assertFeathersSecret(process.env['FEATHERS_SECRET'])

  // Gleiches fuer den Schluessel des cloudToken (#1499): Ohne ihn lage der Cloud-Token im Klartext in
  // SQLite. Bewusst hier und nicht im Boot-Lauf weiter unten — der steht in einem try/catch, der nur
  // loggt und weiterbootet; ein Wurf dort hielte den Edge nicht an.
  assertTokenEncryptionKey(process.env['EDGE_TOKEN_ENCRYPTION_KEY'])

  // Nur eine FEHLENDE Konfiguration fuehrt in den Setup-Modus (#323). Frueher
  // war der Setup-Modus der catch-Zweig des gesamten Boots: Jeder Fehler bei
  // Migration, DB oder Service-Start oeffnete einen unauthentifizierten
  // Setup-Endpunkt im LAN. Ein kaputter Edge soll stehenbleiben, nicht sich
  // anbieten.
  let configExists = true
  try {
    await fs.access(CONFIG_PATH, constants.F_OK)
  } catch {
    configExists = false
  }

  if (!configExists) {
    logger.info(`No configuration at ${CONFIG_PATH}. Starting in SETUP MODE.`)
    await startSetupApp(3030)
    return
  }

  try {
    logger.info(`Configuration found at ${CONFIG_PATH}. Starting in PRODUCTION MODE.`)

    // Load configuration
    let config: any = {}
    try {
      const configRaw = await fs.readFile(CONFIG_PATH, 'utf-8')
      config = JSON.parse(configRaw)

      // Allowlist statt Blanko-Uebertragung (#323): Die Datei wird vom
      // Setup-Endpunkt geschrieben — ohne Filter waere jede Umgebungsvariable
      // des Prozesses durch dessen Aufrufer bestimmbar.
      const envFilter = filterConfigEnv(config)
      for (const [key, value] of Object.entries(envFilter.applied)) {
        process.env[key] = value
      }
      // Werte nie mitloggen — ein verworfener Schluessel kann ein Secret tragen.
      if (envFilter.denied.length > 0) {
        logger.warn({
          message: `Konfiguration: ${envFilter.denied.length} gesperrte Schluessel verworfen.`,
          event: 'bootstrap.config_env_denied',
          keys: envFilter.denied,
        })
      }
      if (envFilter.rejected.length > 0) {
        logger.warn({
          message: `Konfiguration: ${envFilter.rejected.length} unbekannte Schluessel verworfen.`,
          event: 'bootstrap.config_env_rejected',
          keys: envFilter.rejected,
        })
      }
    } catch (e) {
      logger.error('Error reading configuration file', e)
      throw e
    }

    const { app } = await import('./app.js')

    const port = app.get('port') || 3030
    const host = app.get('host') || 'localhost'

    process.on('unhandledRejection', (reason, p) => logger.error('Unhandled Rejection at: Promise ', p, reason))

    // app.listen() ruft intern app.setup() auf → Migrationen laufen hier
    await app.listen(port)
    logger.info(`Feathers app listening on http://${host}:${port}`)

    // --- DB-Integritätscheck: users-Tabelle muss nach Migration existieren ---
    const knex = app.get('sqliteClient')
    let dbHealthy = false
    try {
      dbHealthy = await knex.schema.hasTable('users')
    } catch {
      dbHealthy = false
    }

    if (!dbHealthy) {
      await attemptRecovery('users-Tabelle fehlt nach Migration — Datenbank nicht initialisiert')
      // Falls Recovery bereits versucht wurde (Sentinel gesetzt), weiter mit Bootstrap (wird scheitern,
      // aber der Server läuft zumindest hoch für manuelle Inspektion)
    }
    // -----------------------------------------------------------------------

    // --- Bootstrapping: Create Admin User if credentials exist in config ---
    const adminEmail = process.env['ADMIN_EMAIL'] || config.adminEmail
    const adminPassword = process.env['ADMIN_PASSWORD'] || config.adminPassword

    if (adminEmail && adminPassword) {
      logger.info('Bootstrapping: Found admin credentials in config. Verifying admin user...')
      try {
        const adminLogin = process.env['ADMIN_LOGIN'] || config.adminLogin || 'admin'

        // E-Mail ist der Login-Identifier — Existenz-Check entsprechend per email
        // (nicht mehr loginname, das nur noch Anzeige-Handle ist).
        const existingUser = await knex('users').where({ email: adminEmail }).first()

        if (!existingUser) {
          logger.info(`Bootstrapping: Creating admin user ${adminLogin}...`)

          const usersService = app.service('users')
          // SICHERHEIT: PLATFORM_OWNER ist eine Cloud-Identity (Panary-intern,
          // Bypass aller Tenant-Filter). Der erste Edge-Admin ist fachlich der
          // Tenant-Inhaber — TENANT_OWNER reicht fuer alle lokalen Edge-Aktionen
          // und bekommt beim Sync nicht versehentlich Cross-Tenant-Zugriff in
          // der Cloud. Cloud-Sync blockt zusaetzlich `platform:*`-Rollen.
          const createdUser = await usersService.create(
            {
              email: adminEmail,
              password: adminPassword,
              role: UserSystemRole.TENANT_OWNER,
              loginname: adminLogin,
              firstName: 'Admin',
              lastName: 'User',
              tenantId: null,
              activeLocationId: null,
              allowedLocationIds: [],
              permissions: [],
            },
            { provider: undefined },
          )

          if (createdUser && createdUser._id) {
            logger.info(`Bootstrapping: Admin user created successfully (ID: ${createdUser._id}).`)
          } else {
            logger.error('Bootstrapping: Admin user create call returned no result — check service hooks!')
          }
        } else {
          logger.info('Bootstrapping: Admin user already exists.')
        }

        // --- Security: Remove password from config file ---
        if (config.adminPassword) {
          logger.info('Security: Removing plain-text password from configuration file...')
          delete config.adminPassword
          await fs.writeFile(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8')
          logger.info('Security: Configuration file sanitized.')
        }
      } catch (err: any) {
        logger.error('Bootstrapping: Failed to create admin user.', err)
        // Bei SQLITE_ERROR (Tabelle fehlt trotz Integritätscheck) Recovery auslösen
        if (err?.code === 'SQLITE_ERROR') {
          await attemptRecovery(`Admin-Bootstrap SQLITE_ERROR: ${err.message}`)
        }
      }
    }
    // -----------------------------------------------------------------------

    // --- Bootstrapping: Location + Tenant erstellen (falls noch keine existiert) ---
    try {
      const locationCount = await knex('locations').count('* as cnt').first()
      // Ein Lesefehler zaehlt als „nicht gepairt" — sonst fiele der Bootstrap einer
      // Ersteinrichtung komplett aus.
      const cloudConnection = (await knex('cloud-connection')
        .select('pairingStatus')
        .first()
        .catch(() => undefined)) as { pairingStatus?: string | null } | undefined
      const decision = decideLocalLocationBootstrap(Number(locationCount?.cnt ?? 0), cloudConnection)
      if (decision === 'skip-paired') {
        // Gepairt: Der Standort kommt per Sync aus der Cloud (#677). Eine lokal erfundene
        // tenantId machte ihn fuer Admin und Kasse unsichtbar.
        logger.warn({
          message:
            'Bootstrapping: keine Location vorhanden, Edge ist gepairt — warte auf den Cloud-Pull statt lokal anzulegen',
          event: 'bootstrap.location_create_skipped_paired',
          pairingStatus: cloudConnection?.pairingStatus,
        })
      } else if (decision === 'create') {
        const tenantId = uuidv7()
        const locationId = uuidv7()
        const locationName = config.locationName || config.shopName || 'Hauptstandort'
        const organizationName = config.shopName || locationName
        const now = new Date().toISOString()

        logger.info({
          message: `Bootstrapping: Erstelle Location "${locationName}" (Org: "${organizationName}") mit tenantId ${tenantId}`,
          event: 'bootstrap.location_create',
          tenantId,
          locationId,
          locationName,
          organizationName,
        })

        // Direkt via Knex einfuegen — umgeht Schema-Validierung (address ist beim
        // Bootstrap noch nicht vorhanden, kann spaeter im Admin-Panel ergaenzt werden)
        await knex('locations').insert({
          _id: locationId,
          tenantId,
          name: locationName,
          organizationName,
          // Betriebstyp aus dem Setup-Wizard (PNRY-FEAT-THEME-002); null bei
          // Alt-Configs ohne das Feld — der Storefront-Wizard erfasst ihn nach.
          businessType: config.businessType || null,
          status: 'ACTIVE',
          settings: JSON.stringify({}),
          createdAt: now,
          updatedAt: now,
        })

        // Admin-User dem Tenant zuordnen.
        // Auch alte PLATFORM_OWNER-User (vor dem Security-Downgrade) werden
        // erkannt — sie bekommen den Tenant zugewiesen und beim naechsten
        // Edge-Boot per Migration auf TENANT_OWNER umgestellt.
        const adminUser = await knex('users')
          .whereIn('role', [UserSystemRole.TENANT_OWNER, UserSystemRole.PLATFORM_OWNER])
          .whereNull('tenantId')
          .first()

        if (adminUser) {
          await knex('users')
            .where({ _id: adminUser._id })
            .update({
              tenantId,
              activeLocationId: locationId,
              allowedLocationIds: JSON.stringify([locationId]),
            })

          logger.info({
            message: `Bootstrapping: Admin-User ${adminUser.loginname} dem Tenant zugeordnet`,
            event: 'bootstrap.admin_tenant_assigned',
            userId: adminUser._id,
            tenantId,
            locationId,
          })
        }
      }
    } catch (err: any) {
      logger.error('Bootstrapping: Location-Erstellung fehlgeschlagen.', err)
    }
    // -----------------------------------------------------------------------

    // --- Boot-Check: existiert noch ein administrationsfaehiger Zugang? ---
    // Meldet den Fall aus #275 (einziges Owner-Konto archiviert → Edge ohne
    // Zugang). Nach dem Admin-/Location-Bootstrap, damit ein frisch
    // eingerichteter Edge nicht seinen eigenen, gerade angelegten Admin
    // vermisst. Meldet nur — die Heilung von Bestandsdaten laeuft als Migration.
    try {
      const { assertAdminAccessAvailable } = await import('./utils/admin-access-health.js')
      await assertAdminAccessAvailable(app)
    } catch (err) {
      logger.error('Admin-Zugang-Boot-Check fehlgeschlagen.', err)
    }
    // -----------------------------------------------------------------------

    // --- Bootstrapping: Auto-Geschäftstag für Edge-Server ---
    try {
      const { autoEnsureBusinessDay } = await import('./bootstrap-business-day.js')
      await autoEnsureBusinessDay(app)
    } catch (err) {
      logger.error('AutoBusinessDay: Geschäftstag konnte nicht erstellt werden.', err)
    }
    // -----------------------------------------------------------------------

    // --- Auto-Start Print-Server ---
    try {
      const { autoStartPrintServer } = await import('./print-server/index.js')
      await autoStartPrintServer(app)
    } catch (err) {
      logger.error('Print-Server: Auto-Start fehlgeschlagen.', err)
    }
    // -----------------------------------------------------------------------

    // --- cloudToken at-rest: Klartext nachverschluesseln, Schluessel pruefen (#1498) ---
    // Muss VOR Bootstrap-Resume und Sync-Scheduler laufen: Beide lesen den Token, und die
    // Heartbeat-Rotation darf keinen frischen Token mit dem hier gelesenen alten ueberschreiben.
    // Meldet nur, bricht nie ab — erzwungen wird der Schluessel vorab von assertTokenEncryptionKey (#1499).
    try {
      const { runCloudTokenBootMigration } = await import('./utils/cloud-token-boot-migration.js')
      await runCloudTokenBootMigration(app)
    } catch (err) {
      logger.error('cloudToken-Boot-Lauf fehlgeschlagen.', err)
    }
    // -----------------------------------------------------------------------

    // --- Bootstrap-Resume: nach Edge-Restart abgebrochene Bootstraps fortsetzen (M7.8) ---
    try {
      const { resumePendingBootstraps } = await import('./workers/cloud-bootstrap-runner.worker.js')
      await resumePendingBootstraps(app)
    } catch (err) {
      logger.error('Bootstrap-Resume: Wiederaufnahme fehlgeschlagen.', err)
    }
    // -----------------------------------------------------------------------

    // --- Auto-Repair-Hook fuer historisch inkonsistente Edge-DBs ---
    // Heilt einmalig: locations._id weicht von der Cloud-LocationId ab
    // (Geist-Location aus altem Pairing-Bug). Muss VOR dem Sync-Scheduler
    // laufen, damit der erste Pull-Zyklus bereits gegen die restampede
    // Location patcht (sonst legt der Apply eine zweite Row per create an).
    // Idempotent — bei konsistenter DB tut der Hook nichts.
    try {
      const { runLocationRestampRepair } = await import('./workers/repair-location-restamp.worker.js')
      await runLocationRestampRepair(app)
    } catch (err) {
      logger.error('Auto-Repair-Hook fehlgeschlagen.', err)
    }
    // -----------------------------------------------------------------------

    // --- Cloud-Sync-Scheduler: Push/Pull/Heartbeat in 4 Modi (M7.4) ---
    try {
      const { startCloudSyncSchedulerWorker } = await import('./workers/cloud-sync-scheduler.worker.js')
      await startCloudSyncSchedulerWorker(app)
    } catch (err) {
      logger.error('Cloud-Sync-Scheduler: Worker konnte nicht gestartet werden.', err)
    }
    // -----------------------------------------------------------------------

    // --- Business-Days-Pull-Worker (Cloud-Managed Hybrid, siehe ADR) ---
    // Pollt alle 5s im CONNECTED-Modus die Cloud-business-days +
    // location.currentBusinessDay. Im DISCONNECTED-Modus pausiert er
    // (rotateBusinessDay() laeuft dann im Standalone-Pfad).
    try {
      const { startBusinessDaysPullWorker } = await import('./workers/cloud-pull-business-days.worker.js')
      await startBusinessDaysPullWorker(app)
    } catch (err) {
      logger.error('BusinessDays-Pull-Worker konnte nicht gestartet werden.', err)
    }
    // -----------------------------------------------------------------------

    // --- Cloud-Realtime-Worker (Socket.IO-Push, Trigger-Hybrid) ---
    // Baut OUTBOUND eine Socket.IO-Verbindung zur Cloud auf und empfängt
    // Push-Trigger (changed/force-sync/revoked). Auf `changed` läuft derselbe
    // Pull-Pfad wie der 5s-Poll, nur ~instant. Der Pull-Worker bleibt als
    // Fallback aktiv (adaptive Kadenz via cloud-realtime-state).
    try {
      const { startCloudRealtimeWorker } = await import('./workers/cloud-realtime.worker.js')
      await startCloudRealtimeWorker(app)
    } catch (err) {
      logger.error('Cloud-Realtime-Worker konnte nicht gestartet werden.', err)
    }
    // -----------------------------------------------------------------------

    // --- Audit-Cleanup-Worker: nightly 90d-Retention (Phase 2) ---
    try {
      const { startAuditCleanupWorker } = await import('./workers/audit-cleanup.worker.js')
      startAuditCleanupWorker(app)
    } catch (err) {
      logger.error('Audit-Cleanup-Worker: Start fehlgeschlagen.', err)
    }
    // -----------------------------------------------------------------------

    // --- Sync-Runs-Cleanup-Worker: nightly 30d-Retention der Telemetrie ---
    try {
      const { startSyncRunsCleanupWorker } = await import('./workers/sync-runs-cleanup.worker.js')
      startSyncRunsCleanupWorker(app)
    } catch (err) {
      logger.error('Sync-Runs-Cleanup-Worker: Start fehlgeschlagen.', err)
    }
    // -----------------------------------------------------------------------

    // --- Closing-Status-Refresh-Worker: alle 30s offene Closings refreshen ---
    try {
      const { startClosingStatusRefreshWorker } = await import('./workers/closing-status-refresh.worker.js')
      startClosingStatusRefreshWorker(app)
    } catch (err) {
      logger.error('Closing-Status-Refresh-Worker: Start fehlgeschlagen.', err)
    }
    // -----------------------------------------------------------------------

    // --- Business-Day-Rotation-Worker: nightly Auto-Rotation im Standalone-Modus ---
    // Rotiert den Geschaeftstag zur konfigurierten lokalen Stunde, ohne auf
    // Server-Neustart oder den ersten Order des neuen Tages zu warten.
    try {
      const { startBusinessDayRotationWorker } = await import('./workers/business-day-rotation.worker.js')
      startBusinessDayRotationWorker(app)
    } catch (err) {
      logger.error('Business-Day-Rotation-Worker: Start fehlgeschlagen.', err)
    }
    // -----------------------------------------------------------------------

    // --- mDNS-Advertising: Edge im LAN als _panary._tcp auffindbar machen ---
    // Ermoeglicht dem POS-Setup-Wizard, den Hub ohne manuelle IP-Eingabe zu
    // entdecken. Best-effort — ein Fehlschlag blockiert den Edge nicht.
    try {
      const { startMdnsAdvertising } = await import('./mdns-advertiser.js')
      const firstLocation = await knex('locations').select('_id', 'organizationName', 'name').first()
      startMdnsAdvertising({
        port,
        version: APP_VERSION,
        organizationName: firstLocation?.organizationName || firstLocation?.name,
        setupComplete: !!firstLocation,
        // Einschraenkung: mDNS-TXT wird nur beim Boot publiziert. Ein frisch
        // gepairter Edge annonciert bis zum naechsten Neustart weiterhin
        // 'standalone'. Bewusst nicht repariert — der Setup-Wizard prueft
        // ohnehin /health, das die maessgebliche Quelle ist.
        systemMode: await resolveSystemMode(app),
        locationId: firstLocation?._id,
      })
    } catch (err) {
      logger.error('mDNS-Advertising: Start fehlgeschlagen.', err)
    }
    // -----------------------------------------------------------------------
  } catch (error) {
    // Kein Setup-Modus als Auffangnetz mehr (#323): laut scheitern, damit der
    // Fehler im Container-Log auffaellt, statt hinter einem offenen
    // Setup-Endpunkt zu verschwinden.
    logger.error({
      message:
        `Boot fehlgeschlagen bei vorhandener Konfiguration (${CONFIG_PATH}). Der Edge startet NICHT. ` +
        `Ursache im Stacktrace; Konfiguration pruefen oder Container-Log an den Support geben.`,
      event: 'bootstrap.failed',
      error,
    })
    process.exit(1)
  }
}

main().catch(err => {
  // Meldung ausdruecklich in `message`, nicht nur als Zweitargument: Der
  // Secret-Guard (#323) begruendet den Abbruch dort, und genau diese Zeile
  // muss im Container-Log stehen — davor sitzt niemand mit einem Debugger.
  logger.error({
    message: `Fatal error during startup: ${err instanceof Error ? err.message : String(err)}`,
    event: 'bootstrap.fatal',
    error: err,
  })
  process.exit(1)
})
