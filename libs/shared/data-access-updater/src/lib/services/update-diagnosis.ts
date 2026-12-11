/**
 * Ursache eines Netzwerkfehlers der Update-Prüfung (panary/panary-core#1611, Teil 2).
 *
 * `tauri-plugin-updater` meldet nur „error sending request for url (…)“. Der Rust-Befehl
 * `diagnose_update_endpoint` (apps/pos-client/src-tauri/src/update_diagnose.rs) schickt denselben GET noch einmal und
 * liefert die Fehlerkette. Diese reine Funktion leitet daraus die Ursache ab. Die Texte stammen aus gemessenen Ketten
 * (reqwest 0.13.4 mit rustls, macOS) und den bekannten Windows-Meldungen (`os error 10061`, `10060`, `11001`).
 */

export type UpdateNetworkCause = 'dns' | 'tls' | 'connect-refused' | 'timeout' | 'proxy' | 'http-status' | 'unknown'

/** Antwort des Rust-Befehls `diagnose_update_endpoint`. */
export interface UpdateEndpointDiagnosis {
  ok: boolean
  status: number | null
  chain: string[]
}

export const NETWORK_CAUSES: readonly UpdateNetworkCause[] = [
  'dns',
  'tls',
  'connect-refused',
  'timeout',
  'proxy',
  'http-status',
  'unknown',
]

const TIMEOUT = [/timed out/i, /timeout/i, /os error 10060/i]
const DNS = [
  /dns error/i,
  /failed to lookup address/i,
  /nodename nor servname/i,
  /name or service not known/i,
  /temporary failure in name resolution/i,
  /no such host/i,
  /os error 11001/i,
]
const PROXY = [/proxy/i, /tunnel/i, /socks/i]
const TLS = [
  /certificate/i,
  /\btls\b/i,
  /handshake/i,
  /received fatal alert/i,
  /peer is incompatible/i,
  /invalid peer/i,
]
const CONNECT_REFUSED = [/connection refused/i, /actively refused/i, /os error (61|111|10061)\b/i]

const matches = (patterns: readonly RegExp[], text: string): boolean => patterns.some(pattern => pattern.test(text))

/**
 * Reihenfolge nach Eindeutigkeit: Ein Proxy-Fehler nennt oft auch „connection refused“, ein Zertifikatsfehler
 * steht erst in der letzten Stufe. Eine Antwort mit Fehlerstatus ist kein Transportfehler (`http-status`).
 */
export function deriveNetworkCause(diagnosis: UpdateEndpointDiagnosis): UpdateNetworkCause {
  if (diagnosis.status !== null && !diagnosis.ok) return 'http-status'
  const text = diagnosis.chain.join(' | ')
  if (!text) return 'unknown'
  if (matches(PROXY, text)) return 'proxy'
  if (matches(TLS, text)) return 'tls'
  if (matches(TIMEOUT, text)) return 'timeout'
  if (matches(DNS, text)) return 'dns'
  if (matches(CONNECT_REFUSED, text)) return 'connect-refused'
  return 'unknown'
}

/** Nimmt nur ein Objekt der erwarteten Form an: Der Befehl kommt über die Tauri-Brücke, nicht aus einem Typ. */
export function parseEndpointDiagnosis(value: unknown): UpdateEndpointDiagnosis | null {
  if (typeof value !== 'object' || value === null) return null
  const { ok, status, chain } = value as Record<string, unknown>
  if (typeof ok !== 'boolean') return null
  if (status !== null && status !== undefined && typeof status !== 'number') return null
  if (!Array.isArray(chain) || !chain.every(step => typeof step === 'string')) return null
  return { ok, status: status ?? null, chain }
}
