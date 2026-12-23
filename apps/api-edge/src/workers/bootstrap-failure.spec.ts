import { BootstrapFailureKind } from '@panary/cloud-connection/domain'
import {
  BOOTSTRAP_RETRY_DELAYS_MS,
  BootstrapRejectedError,
  BootstrapStepError,
  appendRejects,
  classifyBootstrapError,
  isNetworkError,
  isRestampAlreadyDone,
  nextRetryDelayMs,
  toBootstrapRejects,
} from './bootstrap-failure'
import { CloudHttpError, CloudRateLimitedError } from './sync-apply'

const NOW = new Date('2026-12-23T16:00:00.000Z')

describe('classifyBootstrapError', () => {
  it('Ablehnung der Cloud: rejected mit Service, Anzahl und gespeicherten Eintraegen', () => {
    const err = new BootstrapRejectedError('locations', 3, [{ code: 'DUPLICATE_KEY', reason: 'doppelt' }])
    expect(classifyBootstrapError(new BootstrapStepError('x', 'locations', err), NOW)).toEqual({
      kind: BootstrapFailureKind.REJECTED,
      service: 'locations',
      rejects: [{ code: 'DUPLICATE_KEY', reason: 'doppelt' }],
      rejectedTotal: 3,
      reason: err.message,
      at: NOW.toISOString(),
    })
  })

  it.each([
    [401, BootstrapFailureKind.AUTH],
    [408, BootstrapFailureKind.TRANSIENT],
    [500, BootstrapFailureKind.TRANSIENT],
    [503, BootstrapFailureKind.TRANSIENT],
    [400, BootstrapFailureKind.CLOUD_ERROR],
    [403, BootstrapFailureKind.CLOUD_ERROR],
    [404, BootstrapFailureKind.CLOUD_ERROR],
  ])('HTTP %i ist %s', (status, kind) => {
    const failure = classifyBootstrapError(
      new BootstrapStepError('x', 'products', new CloudHttpError('m', status, '')),
      NOW,
    )
    expect(failure.kind).toBe(kind)
    expect(failure.httpStatus).toBe(status)
    expect(failure.service).toBe('products')
  })

  it('429 und Netzfehler sind vorlaeufig, ein Programmfehler nicht', () => {
    expect(classifyBootstrapError(new CloudRateLimitedError('drosselung', 5000, null), NOW)).toMatchObject({
      kind: BootstrapFailureKind.TRANSIENT,
      httpStatus: 429,
    })
    const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    expect(classifyBootstrapError(refused, NOW).kind).toBe(BootstrapFailureKind.TRANSIENT)
    expect(classifyBootstrapError(new TypeError('x is not a function'), NOW).kind).toBe(BootstrapFailureKind.INTERNAL)
  })
})

describe('isNetworkError', () => {
  it('erkennt Codes, Timeouts und fetch failed ueber die cause-Kette', () => {
    expect(isNetworkError(Object.assign(new Error('x'), { code: 'ENOTFOUND' }))).toBe(true)
    expect(isNetworkError(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe(true)
    expect(
      isNetworkError(new Error('aussen', { cause: Object.assign(new Error('innen'), { code: 'ETIMEDOUT' }) })),
    ).toBe(true)
    expect(isNetworkError(new Error('anderes'))).toBe(false)
    expect(isNetworkError('text')).toBe(false)
  })
})

describe('nextRetryDelayMs', () => {
  it('folgt dem Zeitplan und bleibt beim letzten Wert', () => {
    expect(nextRetryDelayMs(1, new Error('x'))).toBe(BOOTSTRAP_RETRY_DELAYS_MS[0])
    expect(nextRetryDelayMs(3, new Error('x'))).toBe(BOOTSTRAP_RETRY_DELAYS_MS[2])
    expect(nextRetryDelayMs(99, new Error('x'))).toBe(BOOTSTRAP_RETRY_DELAYS_MS.at(-1))
  })

  it('ein laengeres Retry-After der Cloud gewinnt, ein kuerzeres nicht', () => {
    expect(nextRetryDelayMs(1, new CloudRateLimitedError('x', 120_000, null))).toBe(120_000)
    expect(nextRetryDelayMs(1, new CloudRateLimitedError('x', 1000, null))).toBe(BOOTSTRAP_RETRY_DELAYS_MS[0])
  })
})

describe('toBootstrapRejects', () => {
  it('nennt den Datensatz statt der Op, entfernt tenantId und verwirft ueberlange Werte', () => {
    const rejects = toBootstrapRejects(
      [
        {
          _id: 'op-1',
          reason: 'Geschaeftstag offen',
          code: 'BUSINESSDAY_OPEN_CONFLICT',
          classification: 'terminal',
          params: { cloudDayDate: '2026-12-22', tenantId: 'geheim' },
        },
        { _id: 'op-2', reason: 'zu gross', params: { blob: 'x'.repeat(5000) } },
        { _id: 'op-3', reason: 'ohne Zuordnung', params: { entityId: 'aus-params' } },
      ] as never,
      new Map([['op-1', 'loc-1']]),
    )
    expect(rejects[0]).toEqual({
      code: 'BUSINESSDAY_OPEN_CONFLICT',
      reason: 'Geschaeftstag offen',
      classification: 'terminal',
      entityId: 'loc-1',
      params: { cloudDayDate: '2026-12-22' },
    })
    expect(rejects[1].params).toBeUndefined()
    // auch verschachtelt
    const nested = toBootstrapRejects(
      [
        {
          _id: 'op-4',
          reason: 'x',
          params: { fields: [{ path: '/a', tenantId: 'geheim' }], cloudPayload: { name: 'x' } },
        },
      ] as never,
      new Map(),
    )
    expect(nested[0].params).toEqual({ fields: [{ path: '/a' }] })
    expect(rejects[2].entityId).toBe('aus-params')
  })
})

describe('appendRejects', () => {
  it('haelt den Deckel von zehn Eintraegen', () => {
    const into: { reason: string }[] = []
    appendRejects(
      into,
      Array.from({ length: 7 }, (_, i) => ({ reason: `a${i}` })),
    )
    appendRejects(
      into,
      Array.from({ length: 7 }, (_, i) => ({ reason: `b${i}` })),
    )
    expect(into).toHaveLength(10)
  })
})

describe('isRestampAlreadyDone', () => {
  const snapshot = { cloudTenantId: 'cloud-t', cloudLocationId: 'cloud-l' }
  const base = { tenantIdRestampedAt: '2026-12-23T10:00:00.000Z', tenantId: 'cloud-t', locationId: 'cloud-l' }

  it('ja, wenn gestempelt und beide IDs die der Cloud sind', () => {
    expect(isRestampAlreadyDone({ ...base, preflightSnapshot: snapshot } as never)).toBe(true)
  })

  it('nein ohne Stempel, bei alter Mandanten-ID oder alter Filial-ID (Absturz zwischen Restamp und Patch)', () => {
    expect(isRestampAlreadyDone({ ...base, tenantIdRestampedAt: null, preflightSnapshot: snapshot } as never)).toBe(
      false,
    )
    expect(isRestampAlreadyDone({ ...base, tenantId: 'edge-t', preflightSnapshot: snapshot } as never)).toBe(false)
    expect(isRestampAlreadyDone({ ...base, locationId: 'edge-l', preflightSnapshot: snapshot } as never)).toBe(false)
  })
})
