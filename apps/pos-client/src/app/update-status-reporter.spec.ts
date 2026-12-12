import { afterEach, describe, expect, it, vi } from 'vitest'
import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { ConnectionService } from '@panary/shared/data-access'
import { AppConfigService } from '@panary/shared/data-access-config'
import { UpdateService } from '@panary/shared/data-access-updater'
import { UpdateStatusReporter } from './update-status-reporter'

function setup(options: { tier?: string; authenticated?: boolean; create?: ReturnType<typeof vi.fn> } = {}) {
  const isAuthenticated = signal(options.authenticated ?? false)
  const create = options.create ?? vi.fn(() => Promise.resolve({ received: true }))
  const update = {
    installedVersion: signal<string | null>('26.12.9'),
    lastCheckAt: signal<string | null>('2026-12-12T09:30:00.000Z'),
    lastResult: signal<'up-to-date' | 'error' | null>('up-to-date'),
    lastError: signal(null),
    updateAvailable: signal(null),
  }
  TestBed.configureTestingModule({
    providers: [
      {
        provide: ConnectionService,
        useValue: {
          isAuthenticated,
          tier: () => options.tier ?? 'edge-with-cloud',
          deviceUpdateStatusService: { create },
        },
      },
      { provide: UpdateService, useValue: update },
      { provide: AppConfigService, useValue: { appVersion: '0.0.0' } },
    ],
  })
  TestBed.inject(UpdateStatusReporter)
  return { isAuthenticated, create, update }
}

afterEach(() => TestBed.resetTestingModule())

describe('UpdateStatusReporter', () => {
  it('sendet nichts, solange das Gerät nicht angemeldet ist', async () => {
    const { create } = setup()
    TestBed.tick()
    expect(create).not.toHaveBeenCalled()
  })

  it('sendet bei der Anmeldung den aktuellen Stand', async () => {
    const { create, isAuthenticated } = setup()
    isAuthenticated.set(true)
    TestBed.tick()
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith({
      installedVersion: '26.12.9',
      lastCheckAt: '2026-12-12T09:30:00.000Z',
      result: 'up-to-date',
    })
  })

  it('sendet nach jeder abgeschlossenen Prüfung erneut', async () => {
    const { create, isAuthenticated, update } = setup({ authenticated: true })
    TestBed.tick()
    expect(create).toHaveBeenCalledTimes(1)
    update.lastResult.set('error')
    update.lastCheckAt.set('2026-12-12T10:00:00.000Z')
    TestBed.tick()
    expect(create).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ lastCheckAt: '2026-12-12T10:00:00.000Z' }))
    // Abmelden und neu Anmelden (Socket-Wiederverbindung) meldet ebenfalls
    isAuthenticated.set(false)
    TestBed.tick()
    isAuthenticated.set(true)
    TestBed.tick()
    expect(create).toHaveBeenCalledTimes(3)
  })

  it('sendet vor der ersten Prüfung nichts und danach den Stand', async () => {
    const { create, update } = setup({ authenticated: true })
    update.lastResult.set(null)
    update.lastCheckAt.set(null)
    TestBed.tick()
    expect(create).not.toHaveBeenCalled()
    update.lastResult.set('up-to-date')
    update.lastCheckAt.set('2026-12-12T10:00:00.000Z')
    TestBed.tick()
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('sendet in der Stufe cloud-direct nichts, dort gibt es keinen Edge', async () => {
    const { create } = setup({ tier: 'cloud-direct', authenticated: true })
    TestBed.tick()
    expect(create).not.toHaveBeenCalled()
  })

  it('übergeht einen Fehlschlag und protokolliert ihn ohne Body', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const create = vi.fn(() => Promise.reject(Object.assign(new Error('Forbidden'), { data: { secret: 'x' } })))
      setup({ authenticated: true, create })
      TestBed.tick()
      await Promise.resolve()
      await Promise.resolve()
      expect(create).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(warn.mock.calls[0])).not.toContain('secret')
    } finally {
      warn.mockRestore()
    }
  })
})
