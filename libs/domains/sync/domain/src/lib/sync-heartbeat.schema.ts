import type { Static } from '@feathersjs/typebox'
import { StringEnum, Type } from '@feathersjs/typebox'

import { ClockSkewStatus } from '@panary/cloud-edges/domain'

export const CLOCK_SKEW_WARN_MS = 30_000
export const CLOCK_SKEW_ERROR_MS = 5 * 60_000

export const syncHeartbeatRequestSchema = Type.Object(
  {
    edgeTimestamp: Type.String({ format: 'date-time' }),
    edgeClockMonotonicMs: Type.Number({ minimum: 0 }),
    edgeVersion: Type.Optional(Type.String({ maxLength: 50 })),
    // TOTES FELD — wird nirgends gesendet und nirgends gelesen.
    //
    // Der Edge befuellt es nicht (`runHeartbeat` in
    // `cloud-sync-scheduler.worker.ts` baut den Body ohne es), die Cloud
    // verwirft es (`buildHeartbeatService` liest es nicht), und im
    // cloud-seitigen `cloudEdgeSchema` existiert es ueberhaupt nicht.
    //
    // **Als Gate gesperrt.** Es war einmal als Datenquelle vorgesehen, um den
    // Tagesabschluss zu blockieren, solange die Outbox nicht leer ist. Das ist
    // verworfen: der Wert waere eine Selbstauskunft von Kundenhardware
    // (`trustTier: unverified`) — ein Edge, der 0 meldet, gaebe den Abschluss
    // trotz fehlender Daten frei; einer, der eine grosse Zahl meldet,
    // blockierte den Ladenschluss dauerhaft. Siehe
    // `panary-cloud/docs/adr/0030-edge-geraetezaehlung-ueber-heartbeat.md` und
    // `panary-cloud/docs/adr/0032-tagesabschluss-vollstaendigkeit-ohne-selbstauskunft.md`.
    //
    // Nicht entfernt, weil das einen Core-Release samt Pin-Bump in der Cloud
    // kostete — an einer Datei, deren Nachbarschaft die ganze Edge-Flotte in
    // den Notfall-Modus kippen kann. Streichung beim naechsten ohnehin
    // faelligen Release.
    outboxBacklog: Type.Optional(Type.Integer({ minimum: 0 })),
    // Geraetezaehlung des Edge-LAN (POS/KDS am Edge). Die Cloud kennt diese
    // Clients nicht — sie halten ihren Socket zum Edge, nie zur Cloud — und
    // kann sie ohne diese Meldung nicht anzeigen.
    //
    // Verschachtelt statt flach (anders als `outboxBacklog`), weil die zwei
    // Zahlen nur GEMEINSAM interpretierbar sind: kaeme nur `online` durch,
    // muesste die Cloud einen halben Report verarbeiten. Das Type.Object macht
    // die Praesenz atomar.
    //
    // ⚠️ Dieses Schema ist auf dem Heartbeat-Pfad KEIN Laufzeit-Gate, sondern
    // Typ- und Dokumentationswert: api-cloud registriert `sync-heartbeat`
    // bewusst ohne `validateData`. Das ist kein Versehen — ein 400 im Heartbeat
    // zaehlt am Edge `consecutiveHeartbeatFailures` hoch und aktiviert nach drei
    // Fehlversuchen bzw. fuenf Minuten den Notfall-Modus. Eine
    // Schema-Verschaerfung wuerde die Kundenflotte umlegen statt einen Wert
    // abzulehnen. Die verbindliche Pruefung sitzt in der Cloud
    // (services/sync/edge-device-counts.ts).
    deviceConnections: Type.Optional(
      Type.Object(
        {
          online: Type.Integer({ minimum: 0, maximum: 1000 }),
          total: Type.Integer({ minimum: 0, maximum: 1000 }),
        },
        { additionalProperties: false },
      ),
    ),
    // Fremd-Mandanten-Raste des Pull-Apply (#337). Der Edge meldet hier, dass er
    // mindestens einmal einen gepullten Record mit fremder `tenantId` gesehen hat.
    //
    // Der Heartbeat ist fuer diesen Befund der einzige verfuegbare Traeger: Der
    // `api-edge` hat kein externes Fehler-Reporting (reines Winston mit lokaler
    // Rotationsdatei), `sync-runs` und `bootstrap-reports` werden nie zur Cloud
    // gepusht, und `platform-alerts` kann ein Edge nicht beschreiben
    // (`platformOnlyHook`). Ein `logger.warn` allein waere ein Alarm in einer Datei,
    // die niemand oeffnet — der Mandant hat keine technischen Kenntnisse.
    //
    // Verschachtelt wie `deviceConnections` und aus demselben Grund: Die drei Angaben
    // sind nur GEMEINSAM interpretierbar. Ein Zeitpunkt ohne Zahl oder eine Zahl ohne
    // Mandanten waere ein halber Report.
    //
    // ⚠️ Auch hier gilt: KEIN Laufzeit-Gate. Die Cloud liest den Wert per Coercion aus
    // dem rohen Body (Muster: `services/sync/edge-device-counts.ts`) und NICHT ueber
    // einen `validateData`-Hook — ein 400 auf diesem Pfad kippt die Kundenflotte binnen
    // fuenf Minuten in den Notfall-Modus. Genau deshalb braucht dieses Feld auch keinen
    // Cloud-Release vorweg: eine Cloud, die es noch nicht kennt, ignoriert es.
    foreignTenantRecords: Type.Optional(
      Type.Object(
        {
          /** Zeitpunkt der juengsten Sichtung. */
          at: Type.String({ format: 'date-time' }),
          /** Kumulativ seit der letzten Leerung (Re-Pairing), nicht pro Pull-Seite. */
          count: Type.Integer({ minimum: 0 }),
          /** Zuletzt gesehener fremder Mandant — der Einstieg in die Ursachensuche. */
          tenantId: Type.Optional(Type.String({ maxLength: 80 })),
        },
        { additionalProperties: false },
      ),
    ),
    // Zustand des EDGE_TOKEN_ENCRYPTION_KEY (core#1508): nur der Zustand, nie der Wert, nie seine Laenge
    // und kein Hash. `missing` unter 8 Zeichen, `weak` unter 32, sonst `ok`.
    //
    // Ungepruefte Selbstauskunft der Edge (`trustTier: unverified`): Eine Edge kann auch `ok` behaupten.
    // Der Wert ist ein Messwert fuer core#1499 (wie viele Edges laufen noch ohne Schluessel) und KEIN
    // Gate — er sperrt und gibt nichts frei (wie `outboxBacklog` und `foreignTenantRecords`).
    //
    // ⚠️ Auch hier KEIN Laufzeit-Gate: Die Cloud liest den Wert aus dem rohen Body, ein 400 auf diesem
    // Pfad kippt die Flotte in den Notfall-Modus. Alt-Edges senden das Feld nie, eine Cloud ohne diesen
    // Stand verwirft es still.
    tokenKey: Type.Optional(StringEnum(['missing', 'weak', 'ok'])),
    // Update-Status der Kassen am Edge (core#1612, Vertrag wortgleich mit panary-cloud#2517). Ein Array mit hoechstens
    // 100 Eintraegen; der Edge sendet IMMER eines, auch ein leeres („keine Kasse gemeldet"). Nur wenn der Sammler
    // scheitert, fehlt das Feld, und die Cloud laesst den letzten Stand stehen.
    //
    // Die Grenzen stehen bewusst als Zahlen hier und nicht als Import aus `@panary/devices/domain`: Die sync-Domain
    // haengt sonst im Publish-Build an einer zweiten Lib. Die Gleichheit mit `deviceUpdateStatusReportSchema` sichert
    // `heartbeat-device-update-status.spec.ts` im api-edge.
    //
    // ⚠️ Auch hier KEIN Laufzeit-Gate (siehe `deviceConnections`): Die Cloud prueft den rohen Body selbst und laesst
    // Eintraege einzeln fallen. Ungepruefte Selbstauskunft von Kundenhardware, nur Anzeige.
    deviceUpdateStatus: Type.Optional(
      Type.Array(
        Type.Object(
          {
            deviceId: Type.String({ minLength: 1, maxLength: 64 }),
            deviceName: Type.String({ maxLength: 100 }),
            installedVersion: Type.String({ minLength: 1, maxLength: 32 }),
            lastCheckAt: Type.String({ format: 'date-time', maxLength: 32 }),
            result: StringEnum(['up-to-date', 'update-available', 'error', 'unsupported']),
            availableVersion: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
            errorKind: Type.Optional(
              StringEnum(['network', 'release-not-found', 'platform', 'signature', 'install', 'unknown']),
            ),
            errorPhase: Type.Optional(StringEnum(['check', 'install'])),
            errorMessage: Type.Optional(Type.String({ maxLength: 300 })),
          },
          { additionalProperties: false },
        ),
        { maxItems: 100 },
      ),
    ),
  },
  { $id: 'SyncHeartbeatRequest', additionalProperties: false },
)

export type SyncHeartbeatRequest = Static<typeof syncHeartbeatRequestSchema>

export const syncHeartbeatResponseSchema = Type.Object(
  {
    serverTimestamp: Type.String({ format: 'date-time' }),
    clockSkewStatus: StringEnum(Object.values(ClockSkewStatus)),
    clockSkewMs: Type.Number(),
    nextToken: Type.Optional(Type.String({ maxLength: 512 })),
    nextTokenExpiresAt: Type.Optional(Type.String({ format: 'date-time' })),
    pullSince: Type.Optional(Type.String({ format: 'date-time' })),
    // Mindestversionen von Hand (ADR 0070, core#1437). Der Edge liest die Antwort ohne Schemaprüfung (Cast), ältere
    // Edges ignorieren die Felder. Eine Mindestversion sperrt nie den Sync.
    requiredEdgeMinVersion: Type.Optional(Type.String({ maxLength: 50 })),
    requiredPosMinVersion: Type.Optional(Type.String({ maxLength: 50 })),
  },
  { $id: 'SyncHeartbeatResponse', additionalProperties: false },
)

export type SyncHeartbeatResponse = Static<typeof syncHeartbeatResponseSchema>
