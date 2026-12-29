// JIT-Compiler zuerst laden: @angular/common (über den ConnectionService) ist partial-compiled.
import '@angular/compiler'
import { Injector, runInInjectionContext } from '@angular/core'
import { AppConfigService, DeviceConfigService } from '@panary/shared/data-access-config'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { ConnectionService } from './connection.service'
import { TenantSuspensionService } from './tenant-suspension.service'

// core#1721: Der Beleg „Bestand vollständig“ kommt aus einem eigenen `/health`-Abruf. Nur Netz und Socket sind ersetzt.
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

const complete = { systemMode: 'connected', masterData: { complete: true, bootstrapStartedAt: 'b1' } }
const answer = (body: unknown, ok = true) => Promise.resolve({ ok, json: async () => body })

const connectionWith = (fetchMock: ReturnType<typeof vi.fn>) => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fetchMock)
  onTestFinished(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const injector = Injector.create({
    providers: [
      { provide: AppConfigService, useValue: { apiUrl: 'http://edge.test:3030/api', appVersion: '26.12.16' } },
      { provide: DeviceConfigService, useValue: { getConfig: () => null } },
      {
        provide: TenantSuspensionService,
        useValue: { applyHealthSuspension: () => undefined, suspended: () => false, tenantStatus: () => null },
      },
      { provide: ConnectionService, useFactory: () => new ConnectionService(), deps: [] },
    ],
  })
  return runInInjectionContext(injector, () => injector.get(ConnectionService))
}

describe('ConnectionService.fetchMasterDataState', () => {
  it('fragt `/health` neu ab, statt den letzten Stand zu melden', async () => {
    const fetchMock = vi.fn(() => answer(complete))
    const connection = connectionWith(fetchMock)
    handlers['connect']()

    expect(await connection.fetchMasterDataState()).toEqual({ stamp: 'b1' })

    fetchMock.mockImplementation(() => answer({ systemMode: 'connected', masterData: { complete: false } }))
    expect(await connection.fetchMasterDataState()).toBeNull()
    expect(fetchMock).toHaveBeenLastCalledWith('http://edge.test:3030/health', expect.anything())
  })

  it.each([
    ['die Abfrage scheitert', () => Promise.reject(new Error('Network request failed'))],
    ['der Server mit einem Fehler antwortet', () => answer(complete, false)],
  ])('meldet nichts, wenn %s', async (_fall, response) => {
    const connection = connectionWith(vi.fn(response))
    handlers['connect']()

    expect(await connection.fetchMasterDataState()).toBeNull()
  })

  it('gibt nach zehn Sekunden auf, statt den Abgleich festzuhalten', async () => {
    const connection = connectionWith(
      vi.fn(
        (_url: string, init?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('abort')))),
      ),
    )
    handlers['connect']()
    let settled: unknown = 'offen'
    void connection.fetchMasterDataState().then(state => (settled = state))

    await vi.advanceTimersByTimeAsync(10_000)

    expect(settled).toBeNull()
  })
})
