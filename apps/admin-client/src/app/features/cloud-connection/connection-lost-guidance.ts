// Anleitung zu einer getrennten Cloud-Verbindung (core#1699): Beantwortet die Cloud eine Anfrage des Edge mit 401, setzt
// der Sync-Scheduler die Verbindung auf `disconnected` und merkt sich den Grund in `tokenErrorReason`. Die Kopplungsseite
// zeigt danach nur das Formular; dieser Text sagt, warum die Verbindung weg ist und was jetzt zu tun ist. Rein und ohne
// Angular, wie `bootstrap-failure-guidance.ts`, damit jeder Grund ohne Browser prüfbar ist.

export interface ConnectionLostGuidance {
  /** Was passiert ist. */
  headline: string
  /** Was das für den Betrieb heißt. */
  detail: string
  /** Was der Anwender tun kann. */
  steps: string
  /** „25.12.2026, 14:23 Uhr“; fehlt, wenn der Zeitpunkt unbekannt oder unlesbar ist. */
  detectedAtLabel?: string
  /** Grund-Code des Edge, für den Support. */
  code: string
}

const REPAIR_STEPS =
  'Erzeugen Sie in der Cloud einen neuen Pairing-Code und koppeln Sie den Edge unten mit diesem Code neu.'

/** `2026-12-25T14:23:45.000Z` → `25.12.2026, 14:23 Uhr` in der Ortszeit des Browsers; Unlesbares bleibt `undefined`. */
export const formatDetectedAt = (value: string | null | undefined): string | undefined => {
  if (!value) return undefined
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return undefined
  const day = date.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })
  const time = date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
  return `${day}, ${time} Uhr`
}

/**
 * Anleitung zu `tokenErrorReason`. `null`, wenn kein Grund gespeichert ist: Ein Edge, der nie gekoppelt war, oder
 * eine Verbindung, die der Anwender selbst getrennt hat, trägt keinen, und dann bleibt nur das Formular.
 * Der Edge schreibt `token-expired`, `edge-revoked` oder `unauthorized`; jeder andere Wert wird wie
 * `unauthorized` erklärt, der Code bleibt für den Support sichtbar.
 */
export const explainConnectionLost = (
  reason: string | null | undefined,
  lastTokenErrorAt?: string | null,
): ConnectionLostGuidance | null => {
  if (!reason) return null
  const detectedAtLabel = formatDetectedAt(lastTokenErrorAt)
  const base = { code: reason, ...(detectedAtLabel ? { detectedAtLabel } : {}) }

  switch (reason) {
    case 'edge-revoked':
      return {
        ...base,
        headline: 'Die Cloud hat diese Verbindung widerrufen.',
        detail:
          'Die Cloud nimmt den Zugangsschlüssel dieses Edge nicht mehr an. Der Edge tauscht seitdem keine Daten mehr mit der Cloud aus.',
        steps: REPAIR_STEPS,
      }
    case 'token-expired':
      return {
        ...base,
        headline: 'Der Zugangsschlüssel dieses Edge ist abgelaufen.',
        detail: 'Die Cloud nimmt ihn nicht mehr an. Der Edge tauscht seitdem keine Daten mehr mit der Cloud aus.',
        steps: REPAIR_STEPS,
      }
    default:
      return {
        ...base,
        headline: 'Die Cloud hat den Zugangsschlüssel dieses Edge abgelehnt.',
        detail: 'Der Schlüssel ist ungültig. Der Edge tauscht seitdem keine Daten mehr mit der Cloud aus.',
        steps: REPAIR_STEPS,
      }
  }
}
