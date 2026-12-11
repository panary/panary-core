import { describe, expect, it } from 'vitest'
import { deriveNetworkCause, parseEndpointDiagnosis, type UpdateNetworkCause } from './update-diagnosis'

const chain = (...steps: string[]) => ({ ok: false, status: null, chain: steps })
const SENDING =
  'error sending request for url (https://github.com/panary/panary-core/releases/latest/download/latest.json)'

// Die ersten vier Ketten sind echte Ausgaben des Rust-Befehls (reqwest 0.13.4, rustls, macOS).
const CASES: Array<[UpdateNetworkCause, string[]]> = [
  [
    'dns',
    [
      SENDING,
      'client error (Connect)',
      'dns error',
      'failed to lookup address information: nodename nor servname provided, or not known',
    ],
  ],
  ['connect-refused', [SENDING, 'client error (Connect)', 'tcp connect error', 'Connection refused (os error 61)']],
  [
    'tls',
    [
      SENDING,
      'client error (Connect)',
      'invalid peer certificate: Other(OtherError("“*.badssl.com” certificate is not trusted: -67843"))',
    ],
  ],
  ['timeout', [SENDING, 'operation timed out']],
  // Windows-Meldungen, nicht hier gemessen:
  [
    'connect-refused',
    [
      SENDING,
      'client error (Connect)',
      'tcp connect error',
      'Es konnte keine Verbindung hergestellt werden, da der Zielcomputer die Verbindung verweigerte. (os error 10061)',
    ],
  ],
  [
    'timeout',
    [
      SENDING,
      'client error (Connect)',
      'tcp connect error',
      'Ein Verbindungsversuch ist fehlgeschlagen (os error 10060)',
    ],
  ],
  ['dns', [SENDING, 'client error (Connect)', 'dns error', 'No such host is known. (os error 11001)']],
  ['proxy', [SENDING, 'client error (Connect)', 'proxy connect error: unsuccessful tunnel']],
  ['unknown', [SENDING, 'client error (Connect)', 'tcp connect error', 'Network is unreachable (os error 101)']],
]

describe('deriveNetworkCause', () => {
  for (const [cause, steps] of CASES) {
    it(`erkennt ${cause} in "${steps[steps.length - 1].slice(0, 50)}"`, () => {
      expect(deriveNetworkCause(chain(...steps))).toBe(cause)
    })
  }

  it('wertet eine Antwort mit Fehlerstatus als http-status, auch ohne Kette', () => {
    expect(deriveNetworkCause({ ok: false, status: 503, chain: [] })).toBe('http-status')
  })

  it('wertet die URL in der ersten Stufe nicht aus', () => {
    const url = 'error sending request for url (https://proxy.tls-timeout.example/latest.json)'
    expect(deriveNetworkCause(chain(url, 'client error (Connect)', 'dns error'))).toBe('dns')
    expect(deriveNetworkCause(chain(url))).toBe('unknown')
  })

  it('kann ohne Kette und bei erreichbarem Endpoint nichts ableiten', () => {
    expect(deriveNetworkCause({ ok: false, status: null, chain: [] })).toBe('unknown')
    expect(deriveNetworkCause({ ok: true, status: 200, chain: [] })).toBe('unknown')
  })
})

describe('parseEndpointDiagnosis', () => {
  it('nimmt die Antwort des Befehls an', () => {
    expect(parseEndpointDiagnosis({ ok: false, status: null, chain: ['a'] })).toEqual({
      ok: false,
      status: null,
      chain: ['a'],
    })
    expect(parseEndpointDiagnosis({ ok: true, status: 200, chain: [] })?.status).toBe(200)
  })

  it.each([null, 'text', 7, { ok: 'ja', chain: [] }, { ok: true, chain: 'x' }, { ok: true, chain: [1] }])(
    'lehnt %j ab',
    value => {
      expect(parseEndpointDiagnosis(value)).toBeNull()
    },
  )
})
