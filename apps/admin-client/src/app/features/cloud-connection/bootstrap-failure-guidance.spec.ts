import { BootstrapFailureKind, type BootstrapFailure } from '@panary/cloud-connection/domain'
import { explainBootstrapFailure, explainReject } from './bootstrap-failure-guidance'

const AT = '2026-12-23T16:00:00.000Z'
const rejected = (rejects: BootstrapFailure['rejects'], extra: Partial<BootstrapFailure> = {}): BootstrapFailure => ({
  kind: BootstrapFailureKind.REJECTED,
  service: 'businessdays',
  rejectedTotal: rejects?.length ?? 0,
  rejects,
  at: AT,
  ...extra,
})

describe('explainReject', () => {
  it('Geschaeftstag: nennt beide Daten, die Filiale und die Cloud als Ort des Schliessens', () => {
    const item = explainReject({
      code: 'BUSINESSDAY_OPEN_CONFLICT',
      reason: 'x',
      params: { edgeDayDate: '2026-12-23', cloudDayDate: '2026-12-22', locationName: 'Altstadt' },
    })
    expect(item.title).toContain('22.12.2026')
    expect(item.title).toContain('23.12.2026')
    expect(item.title).toContain('Altstadt')
    expect(item.steps).toContain('Schließen Sie den Geschäftstag vom 22.12.2026 in der Cloud (Filiale Altstadt)')
    expect(item.code).toBe('BUSINESSDAY_OPEN_CONFLICT')
  })

  it('doppelte externe ID: nennt Datensatz und ID, und dass auch Gelöschtes sie belegt', () => {
    const item = explainReject({
      code: 'DUPLICATE_EXTERNAL_ID',
      reason: 'x',
      params: { service: 'products', name: 'Brezel', externalId: 'A-17' },
    })
    expect(item.title).toContain('Artikel')
    expect(item.title).toContain('„Brezel“')
    expect(item.title).toContain('„A-17“')
    expect(item.steps).toContain('gelöschter Datensatz')
  })

  it('Validierung: nennt Datensatz und beanstandete Felder mit Meldung', () => {
    const item = explainReject({
      code: 'VALIDATION_FAILED',
      reason: 'x',
      params: { service: 'products', name: 'Brezel', fields: [{ path: '/price', message: 'muss >= 0 sein' }] },
    })
    expect(item.title).toContain('„Brezel“')
    expect(item.title).toContain('/price: muss >= 0 sein')
  })

  it('Personen-Datensatz ohne name: die Anleitung nennt die ID statt eines Namens', () => {
    const item = explainReject({
      code: 'VALIDATION_FAILED',
      reason: 'x',
      entityId: '0192a3b4-c5d6-7e8f-9a0b-1c2d3e4f5a6b',
      params: { service: 'users', fields: [{ path: '/email', message: 'ungültig' }] },
    })
    expect(item.title).toContain('Datensatz …3e4f5a6b')
    expect(item.title).not.toContain('„')
  })

  it('Konto gesperrt und archiviert haben je eigenen Text', () => {
    expect(explainReject({ code: 'TENANT_SUSPENDED', reason: 'x' }).title).toContain('gesperrt')
    expect(explainReject({ code: 'TENANT_ARCHIVED', reason: 'x' }).title).toContain('archiviert')
  })

  it('Filialkennung: vergeben und ungueltig', () => {
    expect(
      explainReject({ code: 'LOCATION_HANDLE_TAKEN', reason: 'x', params: { handle: 'altstadt' } }).title,
    ).toContain('„altstadt“')
    expect(
      explainReject({
        code: 'LOCATION_HANDLE_INVALID',
        reason: 'x',
        params: { handle: 'A B', violation: 'Leerzeichen' },
      }).title,
    ).toContain('Leerzeichen')
  })

  it('unbekannter oder fehlender Code zeigt den Rohtext und verweist auf die Support-Logs', () => {
    for (const reject of [{ code: 'NEU_VON_MORGEN', reason: 'Rohtext der Cloud' }, { reason: 'Rohtext der Cloud' }]) {
      const item = explainReject(reject)
      expect(item.title).toBe('Rohtext der Cloud')
      expect(item.steps).toContain('Support-Logs')
    }
  })
})

describe('explainBootstrapFailure', () => {
  it('Ablehnung: Kopfzeile mit Anzahl, ein Eintrag je Ablehnung, Hinweis auf nicht gezeigte', () => {
    const guidance = explainBootstrapFailure(
      rejected([{ code: 'TENANT_SUSPENDED', reason: 'x' }], { rejectedTotal: 14 }),
    )
    expect(guidance.headline).toBe('Die Cloud hat 14 Datensätze abgelehnt (Geschäftstage).')
    expect(guidance.items).toHaveLength(1)
    expect(guidance.hiddenCount).toBe(13)
    expect(guidance.action).toBe('retry')
  })

  it('vorlaeufiger Fehler mit naechstem Versuch: warten, nichts zu tun', () => {
    const guidance = explainBootstrapFailure({
      kind: BootstrapFailureKind.TRANSIENT,
      httpStatus: 503,
      attempt: 2,
      nextRetryAt: '2026-12-23T16:05:00.000Z',
      at: AT,
    })
    expect(guidance.action).toBe('wait')
    expect(guidance.attempt).toBe(2)
  })

  it('aufgegebener vorlaeufiger Fehler (ohne naechsten Versuch) bietet Erneut versuchen', () => {
    expect(explainBootstrapFailure({ kind: BootstrapFailureKind.TRANSIENT, at: AT }).action).toBe('retry')
  })

  it('Token ungueltig und fehlender Pairing-Stand: nur Neu-Pairen hilft', () => {
    for (const kind of [BootstrapFailureKind.AUTH, BootstrapFailureKind.PREFLIGHT_MISSING]) {
      const guidance = explainBootstrapFailure({ kind, at: AT })
      expect(guidance.action).toBe('repair')
      expect(guidance.items[0].steps).toMatch(/neu/i)
    }
  })

  it('alte Zeile ohne Struktur: Rohtext und Erneut versuchen', () => {
    expect(explainBootstrapFailure(null, 'Bootstrap-Push fuer products fehlgeschlagen: 500')).toMatchObject({
      action: 'retry',
      rawText: 'Bootstrap-Push fuer products fehlgeschlagen: 500',
      items: [],
    })
  })
})
