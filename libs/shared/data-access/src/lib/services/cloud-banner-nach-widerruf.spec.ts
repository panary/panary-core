// JIT-Compiler zuerst laden: @angular/common (über den ConnectionService) ist partial-compiled.
import '@angular/compiler'
import { Injector, runInInjectionContext } from '@angular/core'
import { AppConfigService, DeviceConfigService } from '@panary/shared/data-access-config'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CloudStatusBannerService } from './cloud-status-banner.service'
import { ConnectionService } from './connection.service'
import { TenantSuspensionService } from './tenant-suspension.service'

// core#1701: Die Kette `/health`-Antwort → ConnectionService → Banner-Auswahl, mit echtem ConnectionService und
// echtem CloudStatusBannerService. Nur Netz und Socket sind ersetzt. Die `/health`-Antworten sind die, die der Edge
// in den jeweiligen Zuständen liefert: `systemModeFromPairing` (apps/api-edge/src/utils/system-mode.ts) meldet
// `connected` nur bei `pairingStatus: connected`, und `findReportableCloudConnection` fällt sonst auf die
// vorhandene Zeile zurück (Specs dort). Nach einem 401 steht die Zeile auf `disconnected` mit gespeichertem Grund.
const { handlers } = vi.hoisted(() => ({ handlers: {} as Record<string, () => void> }))
vi.mock('socket.io-client', () => {
  const socket: Record<string, unknown> = { connected: false, connect: () => undefined, disconnect: () => undefined }
  socket['on'] = (event: string, cb: () => void) => {
    handlers[event] = cb
    return socket
  }
  return { default: () => socket }
})
vi.mock('@feathersjs/socketio-client', () => ({
  default: () => Object.assign(() => undefined, { service: () => ({}) }),
}))
vi.mock('@feathersjs/feathers', () => ({
  feathers: () => ({ configure: () => undefined, use: () => undefined, mixins: [], service: () => ({}) }),
}))

const HEALTH = {
  nieGekoppelt: { systemMode: 'standalone' },
  verbunden: { systemMode: 'connected', cloudPairingStatus: 'connected' },
  widerrufen: { systemMode: 'standalone', cloudPairingStatus: 'disconnected', cloudTokenErrorReason: 'edge-revoked' },
  abgelaufen: { systemMode: 'standalone', cloudPairingStatus: 'disconnected', cloudTokenErrorReason: 'token-expired' },
  altlastOhneGrund: { systemMode: 'standalone', cloudPairingStatus: 'disconnected' },
  abgelehnt: { systemMode: 'standalone', cloudPairingStatus: 'disconnected', cloudTokenErrorReason: 'unauthorized' },
}

const setup = async (health: Record<string, unknown>) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => health }))
  const injector = Injector.create({
    providers: [
      { provide: AppConfigService, useValue: { apiUrl: 'http://edge.test:3030/api', appVersion: '26.12.16' } },
      { provide: DeviceConfigService, useValue: { getConfig: () => null } },
      {
        provide: TenantSuspensionService,
        useValue: { applyHealthSuspension: () => undefined, suspended: () => false, tenantStatus: () => null },
      },
      { provide: ConnectionService, useFactory: () => new ConnectionService(), deps: [] },
      { provide: CloudStatusBannerService, useFactory: () => new CloudStatusBannerService(), deps: [] },
    ],
  })
  const conn = runInInjectionContext(injector, () => injector.get(ConnectionService))
  const banner = runInInjectionContext(injector, () => injector.get(CloudStatusBannerService))
  // Der Edge-Admin sieht den Socket als verbunden; der `connect`-Handler holt `/health` selbst (fetchSystemMode).
  handlers['connect']()
  await conn.refreshHealth()
  return { conn, banner }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Banner nach einem 401 der Cloud (core#1701)', () => {
  it.each([
    ['widerrufen', 'edge-revoked'],
    ['abgelaufen', 'token-expired'],
    ['abgelehnt', 'unauthorized'],
  ] as const)('%s: Banner „neu pairen“ mit dem Grund %s', async (zustand, reason) => {
    const { conn, banner } = await setup(HEALTH[zustand])

    expect(conn.cloudNeedsRePairing()).toBe(true)
    expect(banner.activeBanner()?.id).toBe('re-pairing-required')
    expect(conn.cloudTokenErrorReason()).toBe(reason)
  })

  it('nie gekoppelt oder vom Anwender getrennt (keine Zeile): kein Banner', async () => {
    const { conn, banner } = await setup(HEALTH.nieGekoppelt)

    expect(conn.cloudNeedsRePairing()).toBe(false)
    expect(banner.activeBanner()).toBeNull()
  })

  it('Altlast-Zeile aus einem abgebrochenen Pairing (disconnected ohne Grund): kein Banner', async () => {
    const { conn, banner } = await setup(HEALTH.altlastOhneGrund)

    expect(conn.cloudNeedsRePairing()).toBe(false)
    expect(banner.activeBanner()).toBeNull()
  })

  it('nach der Neukopplung (connected, Grund geleert): kein Banner „neu pairen“', async () => {
    const { conn, banner } = await setup(HEALTH.verbunden)

    expect(conn.cloudNeedsRePairing()).toBe(false)
    expect(banner.activeBanner()?.id).not.toBe('re-pairing-required')
  })

  it('Cloud-direkt (kein Edge dazwischen): nie „neu pairen“, auch bei einem Pairing-Rest', async () => {
    const { conn } = await setup({
      systemMode: 'cloud',
      cloudPairingStatus: 'disconnected',
      cloudTokenErrorReason: 'edge-revoked',
    })

    expect(conn.cloudNeedsRePairing()).toBe(false)
  })
})
