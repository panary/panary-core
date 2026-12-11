/**
 * Klassifikation von Updater-Fehlern (panary/panary-core#1611).
 *
 * Im JS kommt von `tauri-plugin-updater` nur `Error::to_string()` an (`serialize_str`). Die Klasse
 * leitet sich deshalb aus dem Wortlaut von 2.14.1 ab (`src/error.rs`, dazu reqwest 0.13.4, minisign-verify 0.3.0,
 * base64 0.22). Ein Plugin-Bump kann die Texte still ändern, dann fallen Fehler in `unknown` bzw. `install`
 * (mit Rohmeldung). Die Fixtures in `update-error.spec.ts` sind die wörtlichen Texte, beim Bump gegen die neue
 * `error.rs` prüfen.
 */

export type UpdatePhase = 'check' | 'install'

export type UpdateErrorKind = 'network' | 'release-not-found' | 'platform' | 'signature' | 'install' | 'unknown'

export interface ClassifiedUpdateError {
  kind: UpdateErrorKind
  /** Rohmeldung des Plugins, nie gekürzt oder übersetzt. */
  message: string
}

// reqwest lässt die Fehlerkette im `Display` weg: DNS, TLS, Proxy und Timeout sehen alle gleich aus.
const NETWORK = [
  /error sending request/i,
  /error decoding response body/i,
  /request or response body error/i,
  /error following redirect/i,
  /HTTP status (client|server) error/i,
  /download request failed with status/i,
]

// Nicht-2xx vom Endpoint, kaputtes `latest.json` (serde_json, semver).
const RELEASE_NOT_FOUND = [
  /could not fetch a valid release json/i,
  /\bat line \d+ column \d+/i,
  /^missing field /i,
  /^invalid (type|value|length): /i,
  /while parsing (major|minor|patch) version number/i,
  /empty string, expected a semver version/i,
  /unexpected end of input while parsing/i,
]

const PLATFORM = [
  /the platform `.*` was not found/i,
  /none of the fallback platforms/i,
  /unsupported application architecture/i,
  /unsupported os, expected/i,
]

const SIGNATURE = [
  /minisign/i,
  /the signature verification failed/i,
  /signature algorithm/i,
  /signature was created with a different key/i,
  /signature .* could not be decoded/i,
  /the update was signed for version/i,
  /update signature does not specify the version/i,
  /^invalid symbol \d+, offset \d+/i,
  /^invalid last symbol \d+, offset \d+/i,
  /^invalid input length: \d+/i,
  /^invalid padding$/i,
]

function rawMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  try {
    return JSON.stringify(error) ?? String(error)
  } catch {
    return String(error)
  }
}

const matches = (patterns: readonly RegExp[], text: string): boolean => patterns.some(pattern => pattern.test(text))

/**
 * `install` wird über die Phase bestimmt, nicht über den Text: `Io` ist `transparent` und unter deutschem
 * Windows lokalisiert, `PackageInstallFailed` gibt es nur unter Linux.
 */
export function classifyUpdaterError(error: unknown, phase: UpdatePhase): ClassifiedUpdateError {
  const message = rawMessage(error)
  if (matches(NETWORK, message)) return { kind: 'network', message }
  if (matches(RELEASE_NOT_FOUND, message)) return { kind: 'release-not-found', message }
  if (matches(PLATFORM, message)) return { kind: 'platform', message }
  if (matches(SIGNATURE, message)) return { kind: 'signature', message }
  return { kind: phase === 'install' ? 'install' : 'unknown', message }
}
