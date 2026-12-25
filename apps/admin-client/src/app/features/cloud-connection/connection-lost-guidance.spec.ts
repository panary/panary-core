import { explainConnectionLost, formatDetectedAt } from './connection-lost-guidance'

const AT = '2026-12-25T12:00:00.000Z'

describe('explainConnectionLost', () => {
  it('Widerruf: sagt, dass die Cloud die Verbindung widerrufen hat, und nennt die Neukopplung', () => {
    const guidance = explainConnectionLost('edge-revoked', AT)
    expect(guidance?.headline).toBe('Die Cloud hat diese Verbindung widerrufen.')
    expect(guidance?.steps).toContain('Pairing-Code')
    expect(guidance?.steps).toContain('neu')
    expect(guidance?.code).toBe('edge-revoked')
    expect(guidance?.detectedAtLabel).toMatch(/^\d{2}\.\d{2}\.2026, \d{2}:\d{2} Uhr$/)
  })

  it('Abgelaufen: nennt den Ablauf des Zugangsschlüssels und die Neukopplung', () => {
    const guidance = explainConnectionLost('token-expired', AT)
    expect(guidance?.headline).toBe('Der Zugangsschlüssel dieses Edge ist abgelaufen.')
    expect(guidance?.steps).toContain('Pairing-Code')
    expect(guidance?.code).toBe('token-expired')
  })

  it('Allgemein abgelehnt: eigener Text für `unauthorized`', () => {
    const guidance = explainConnectionLost('unauthorized', AT)
    expect(guidance?.headline).toBe('Die Cloud hat den Zugangsschlüssel dieses Edge abgelehnt.')
    expect(guidance?.steps).toContain('Pairing-Code')
  })

  it('Unbekannter Grund: wird wie `unauthorized` erklärt, der Code bleibt für den Support', () => {
    const guidance = explainConnectionLost('etwas-neues', AT)
    expect(guidance?.headline).toBe('Die Cloud hat den Zugangsschlüssel dieses Edge abgelehnt.')
    expect(guidance?.code).toBe('etwas-neues')
  })

  it.each([null, undefined, ''])('nie gekoppelt oder Grund geleert (%j): kein Hinweis', reason => {
    expect(explainConnectionLost(reason, AT)).toBeNull()
  })

  it('ohne oder mit unlesbarem Zeitpunkt: Hinweis ohne Zeitangabe', () => {
    expect(explainConnectionLost('edge-revoked')?.detectedAtLabel).toBeUndefined()
    expect(explainConnectionLost('edge-revoked', null)?.detectedAtLabel).toBeUndefined()
    expect(explainConnectionLost('edge-revoked', 'kein-datum')?.detectedAtLabel).toBeUndefined()
  })
})

describe('formatDetectedAt', () => {
  it('formatiert deutsch mit Datum und Uhrzeit', () => {
    expect(formatDetectedAt(AT)).toMatch(/^\d{2}\.\d{2}\.2026, \d{2}:\d{2} Uhr$/)
  })

  it('leer oder unlesbar: undefined', () => {
    expect(formatDetectedAt(null)).toBeUndefined()
    expect(formatDetectedAt('')).toBeUndefined()
    expect(formatDetectedAt('x')).toBeUndefined()
  })
})
