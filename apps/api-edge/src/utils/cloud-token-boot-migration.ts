// Boot-Lauf fuer den `cloudToken` at-rest (panary/panary-core#1498, ADR 0109 in panary/panary-cloud).
//
// Was der Lauf tut, je Zeile der Tabelle `cloud-connection`:
//
//   - Klartext-Token                 → verschluesseln und zurueckschreiben.
//   - Verschluesselter Token         → Probe-Entschluesselung. Scheitert sie, ist der Schluessel falsch (oder
//     der Token beschaedigt): laute Meldung, KEIN Klartext-Fallback, nichts wird veraendert.
//
// Den Schluessel selbst erzwingt `assertTokenEncryptionKey` (boot-guards.ts, panary/panary-core#1499) vorab in
// main.ts: Ein Edge ohne Schluessel kommt gar nicht bis hierher. Dieser Lauf bleibt eine MELDUNG und bricht den
// Boot nie ab; der `missing`-Zweig ist nur ein Netz fuer den Fall, dass er ohne den Guard aufgerufen wird.
//
// Laeuft VOR dem Sync-Scheduler (main.ts): Sonst koennte die Token-Rotation des Heartbeats zwischen Lesen und
// Zurueckschreiben einen frischen Token mit dem alten ueberschreiben.
//
// Schluessel und Token werden nie geloggt.
import { logger } from '@panary/shared-backend'

import {
  TOKEN_KEY_MIN_LENGTH,
  TOKEN_KEY_RECOMMENDED_LENGTH,
  decryptCloudToken,
  encryptCloudToken,
  getTokenKeyStatus,
  isEncryptedToken,
} from './cloud-token-cipher'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Feathers Application hat generischen Typ Application<any, any>
type FeathersApp = any

export interface CloudTokenBootMigrationResult {
  keyStatus: 'missing' | 'weak' | 'ok'
  /** Zeilen mit Token (leere Tokens zaehlen nicht). */
  rows: number
  /** Klartext-Token, die in diesem Lauf verschluesselt wurden. */
  encrypted: number
  /** Verschluesselte Token, die sich mit dem vorhandenen Schluessel nicht lesen lassen. */
  unreadable: number
  /** Verschluesselte Token, die sich lesen lassen — ohne Aenderung. */
  verified: number
  /** Zeilen, bei denen das Zurueckschreiben scheiterte. */
  failed: number
}

/**
 * Wirft nie. Ein Fehler beim Lesen der Tabelle (z. B. beim allerersten Boot) wird gemeldet und beendet den
 * Lauf; der Boot geht weiter.
 */
export const runCloudTokenBootMigration = async (app: FeathersApp): Promise<CloudTokenBootMigrationResult | null> => {
  const { status: keyStatus, length } = getTokenKeyStatus()
  const result: CloudTokenBootMigrationResult = {
    keyStatus,
    rows: 0,
    encrypted: 0,
    unreadable: 0,
    verified: 0,
    failed: 0,
  }

  if (keyStatus === 'missing') {
    // Unerreichbar im Betrieb (assertTokenEncryptionKey bricht den Boot vorher ab). Nichts anfassen: Ohne
    // Schluessel liesse sich weder verschluesseln noch pruefen.
    logger.error({
      message:
        'EDGE_TOKEN_ENCRYPTION_KEY fehlt — cloudToken-Boot-Lauf uebersprungen. Der Boot-Guard haette den Start ' +
        'verhindern muessen.',
      event: 'bootstrap.token_key_missing',
    })
    return null
  }

  if (keyStatus === 'weak') {
    logger.warn({
      message:
        `EDGE_TOKEN_ENCRYPTION_KEY ist kurz (${length} Zeichen, empfohlen ab ${TOKEN_KEY_RECOMMENDED_LENGTH}). ` +
        'Er wird weiter benutzt und nicht ersetzt — ein neuer Schluessel machte den verschluesselten ' +
        'Cloud-Token unlesbar (Re-Pairing noetig).',
      event: 'bootstrap.token_key_weak',
      keyLength: length,
      minLength: TOKEN_KEY_MIN_LENGTH,
    })
  }

  let rows: Array<{ _id: string; cloudToken?: string | null }>
  try {
    const found = await app.service('cloud-connection').find({ provider: undefined, paginate: false })
    rows = (Array.isArray(found) ? found : (found?.data ?? [])) as typeof rows
  } catch (err) {
    logger.warn({
      message: 'cloudToken-Boot-Lauf uebersprungen — cloud-connection nicht lesbar',
      event: 'bootstrap.token_migration_skipped',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    return null
  }

  for (const row of rows) {
    const token = row.cloudToken
    if (typeof token !== 'string' || token.length === 0) continue
    result.rows++

    if (isEncryptedToken(token)) {
      try {
        decryptCloudToken(token)
        result.verified++
      } catch (err) {
        result.unreadable++
        logger.error({
          message:
            'cloudToken ist verschluesselt gespeichert, laesst sich mit EDGE_TOKEN_ENCRYPTION_KEY aber nicht ' +
            'entschluesseln — falscher Schluessel oder beschaedigter Token. Kein Klartext-Fallback; ' +
            'den urspruenglichen Schluessel wieder eintragen, sonst ist ein Re-Pairing noetig.',
          event: 'bootstrap.token_key_mismatch',
          connectionId: row._id,
          keyStatus,
          errorMessage: err instanceof Error ? err.message : String(err),
        })
      }
      continue
    }

    // Klartext
    try {
      await app.service('cloud-connection')._patch(row._id, { cloudToken: encryptCloudToken(token) })
      result.encrypted++
    } catch (err) {
      result.failed++
      logger.error({
        message:
          'cloudToken konnte nicht nachverschluesselt werden — er bleibt im Klartext, naechster Boot versucht es erneut',
        event: 'bootstrap.token_encrypt_failed',
        connectionId: row._id,
        errorMessage: err instanceof Error ? err.message : String(err),
      })
    }
  }

  if (result.encrypted > 0) {
    logger.info({
      message: `cloudToken beim Boot nachverschluesselt (${result.encrypted})`,
      event: 'bootstrap.token_encrypted',
      encrypted: result.encrypted,
    })
  }

  return result
}
