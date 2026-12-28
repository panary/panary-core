// JIT-Compiler zuerst laden: @angular/common (über den ConnectionService) ist partial-compiled.
import '@angular/compiler'
import { Injector, runInInjectionContext } from '@angular/core'
import { AppConfigService, DeviceConfigService } from '@panary/shared/data-access-config'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ConnectionService } from './connection.service'
import { TenantSuspensionService } from './tenant-suspension.service'

// core#1718: Daran, dass ein Socket-Abbruch gezählt wird, hängt das Neuladen der Stammdaten an der Kasse. Echter
// ConnectionService, nur der Socket ist ersetzt.
const { handlers } = vi.hoisted(() => ({ handlers: {} as Record<string, (payload?: unknown) => void> }))
vi.mock('socket.io-client', () => {
  const socket: Record<string, unknown> = { connected: false, connect: () => undefined, disconnect: () => undefined }
  socket['on'] = (event: string, cb: (payload?: unknown) => void) => {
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

function setup() {
  for (const event of Object.keys(handlers)) delete handlers[event]
  const injector = Injector.create({
    providers: [
      { provide: AppConfigService, useValue: { apiUrl: 'http://edge.test:3030/api', appVersion: '26.12.18' } },
      { provide: DeviceConfigService, useValue: { getConfig: () => null, updateLastSync: () => undefined } },
      {
        provide: TenantSuspensionService,
        useValue: { applyHealthSuspension: () => undefined, suspended: () => false, tenantStatus: () => null },
      },
      { provide: ConnectionService, useFactory: () => new ConnectionService(), deps: [] },
    ],
  })
  return runInInjectionContext(injector, () => injector.get(ConnectionService))
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  return () => vi.restoreAllMocks()
})

describe('ConnectionService.connectionLosses (core#1718)', () => {
  it('zaehlt jeden Socket-Abbruch, eine Anmeldung allein nicht', () => {
    const connection = setup()
    expect(connection.connectionLosses()).toBe(0)

    handlers['device:authenticated']({ success: true })
    expect(connection.connectionLosses()).toBe(0)

    handlers['disconnect']('transport close')
    handlers['device:authenticated']({ success: true })
    handlers['disconnect']('ping timeout')

    expect(connection.connectionLosses()).toBe(2)
    expect(connection.isAuthenticated()).toBe(false)
  })
})
