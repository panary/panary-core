import { describe, expect, it, vi } from 'vitest'

import { UserSystemRole } from '@panary/users/domain'

import type { Application } from './declarations'

// core#1658: Der Prüfer (tenant:auditor) bekommt am Edge keine Live-Events. Der Edge-Publisher filtert nicht nach
// Matrix-READ, also würde er sonst orders- und users-Events (mit Personalnummer) seines Mandanten mithören.
vi.mock('./utils/device-apikey-auth', () => ({ authenticateDeviceApiKey: vi.fn() }))
vi.mock('./utils/device-reverification', () => ({
  evaluateDeviceReverification: vi.fn(),
  recordReverificationRequired: vi.fn(),
}))
vi.mock('./utils/apikey-last-used', () => ({ stampApiKeyLastUsed: vi.fn() }))

import { channels } from './channels'

type LoginHandler = (authResult: unknown, params: { connection?: Record<string, unknown> }) => void

/** Baut die App je Test neu, damit kein Aufruf in den nächsten Test hineinschreibt (testing.md §10). */
function login(role: UserSystemRole) {
  const joined: unknown[] = []
  const handlers: Record<string, LoginHandler> = {}
  const app = {
    on: (event: string, handler: LoginHandler) => {
      handlers[event] = handler
    },
    channel: () => ({ join: (c: unknown) => joined.push(c), leave: vi.fn() }),
    publish: vi.fn(),
    service: () => ({}),
  } as unknown as Application
  channels(app)

  const connection: Record<string, unknown> = {}
  handlers['login']({ user: { role, tenantId: 'tenant-a', locationId: 'loc-1' } }, { connection })
  return { joined, connection }
}

describe('channels: Login und Live-Channel', () => {
  it('Prüfer (tenant:auditor) tritt dem authenticated-Channel nicht bei', () => {
    const { joined } = login(UserSystemRole.TENANT_AUDITOR)
    expect(joined).toEqual([])
  })

  it('Mitarbeiter (tenant:staff) tritt dem authenticated-Channel weiterhin bei', () => {
    const { joined, connection } = login(UserSystemRole.TENANT_STAFF)
    expect(joined).toEqual([connection])
  })
})
