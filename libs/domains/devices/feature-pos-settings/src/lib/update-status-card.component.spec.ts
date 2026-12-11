// JIT-Compiler zuerst laden — siehe order-dialog.component.spec.ts (ADR 0011).
import '@angular/compiler'
import { describe, expect, it } from 'vitest'
import { Injector, runInInjectionContext } from '@angular/core'
import { SIGNAL } from '@angular/core/primitives/signals'
import { APP_CONFIG } from '@panary/shared/data-access-config'
import { UpdateService } from '@panary/shared/data-access-updater'
import { UserSystemRole } from '@panary/users/domain'
import { agoOf, UpdateStatusCardComponent } from './update-status-card.component'

/**
 * Specs der Karte „Updates“ (panary/panary-core#1611). Ohne DOM: geprüft wird, was die Vorlage bindet, also die
 * abgeleiteten Signale, und die Vorlage selbst als Text. Aufbau wie `kiosk-pin-dialog.component.spec.ts`.
 */
function setup(role: string | null | undefined) {
  const updates = new UpdateService()
  const injector = Injector.create({
    providers: [
      { provide: UpdateService, useValue: updates },
      { provide: APP_CONFIG, useValue: { appVersion: '26.0.0-build' } },
    ],
  })
  const component = runInInjectionContext(injector, () => new UpdateStatusCardComponent())
  const node = component.role[SIGNAL]
  node.applyValueToInputSignal(node, role)
  return { component, updates }
}

describe('UpdateStatusCardComponent', () => {
  it.each([UserSystemRole.TENANT_OWNER, UserSystemRole.TENANT_MANAGER, UserSystemRole.TENANT_TECHNICIAN])(
    'gibt %s die Knöpfe',
    role => {
      expect(setup(role).component.canManage()).toBe(true)
    },
  )

  it.each([UserSystemRole.TENANT_STAFF, UserSystemRole.DEVICE_POS, 'unbekannt'])('sperrt %s ohne Knöpfe', role => {
    expect(setup(role).component.canManage()).toBe(false)
  })

  it('zeigt ohne geladenes Profil keine Knöpfe', () => {
    expect(setup(null).component.canManage()).toBe(false)
    expect(setup(undefined).component.canManage()).toBe(false)
  })

  it('startet weder Prüfung noch Installation für STAFF', () => {
    const { component, updates } = setup(UserSystemRole.TENANT_STAFF)
    let calls = 0
    updates.checkForUpdate = () => (calls++, Promise.resolve(null))
    updates.downloadAndInstall = () => (calls++, Promise.resolve())

    component.checkNow()
    component.install()

    expect(calls).toBe(0)
  })

  it('startet Prüfung und Installation für die Filialleitung', () => {
    const { component, updates } = setup(UserSystemRole.TENANT_MANAGER)
    const calls: string[] = []
    updates.checkForUpdate = () => (calls.push('check'), Promise.resolve(null))
    updates.downloadAndInstall = () => (calls.push('install'), Promise.resolve())

    component.checkNow()
    component.install()

    expect(calls).toEqual(['check', 'install'])
  })

  it('nimmt die Tauri-Version, sonst die Build-Version', () => {
    const { component, updates } = setup(null)
    expect(component.installedVersion()).toBe('26.0.0-build')
    updates.installedVersion.set('26.12.5')
    expect(component.installedVersion()).toBe('26.12.5')
  })

  it('zeigt die Rohmeldung nur bei einem Fehler', () => {
    const { component, updates } = setup(null)
    expect(component.detail()).toBeNull()

    updates.lastResult.set('error')
    updates.lastError.set({ phase: 'check', kind: 'network', message: 'error sending request' })
    expect(component.detail()).toEqual(['error sending request'])
    expect(component.errorKindKey()).toBe('SETTINGS.UPDATES_ERROR_NETWORK')
    expect(component.causeKey()).toBeNull()

    // Die erste Stufe der Kette ist die Rohmeldung des Plugins, sie steht schon da und wird nicht doppelt gezeigt.
    updates.lastError.set({
      phase: 'check',
      kind: 'network',
      message: 'error sending request',
      cause: 'dns',
      chain: ['error sending request for url (https://github.com/x)', 'client error (Connect)', 'dns error'],
    })
    expect(component.causeKey()).toBe('SETTINGS.UPDATES_CAUSE_DNS')
    expect(component.detail()).toEqual(['error sending request', 'client error (Connect)', 'dns error'])

    updates.lastResult.set('up-to-date')
    expect(component.detail()).toBeNull()
  })

  it('rechnet „vor n Minuten“ ohne negative Werte', () => {
    const now = Date.now()
    expect(agoOf(null).key).toBe('SETTINGS.UPDATES_AGO_NOW')
    expect(agoOf(new Date(now + 5 * 60_000).toISOString()).key).toBe('SETTINGS.UPDATES_AGO_NOW')
    expect(agoOf(new Date(now - 5 * 60_000).toISOString())).toEqual({
      key: 'SETTINGS.UPDATES_AGO_MINUTES',
      params: { count: 5 },
    })
    expect(agoOf(new Date(now - 3 * 3_600_000).toISOString()).key).toBe('SETTINGS.UPDATES_AGO_HOURS')
    expect(agoOf(new Date(now - 49 * 3_600_000).toISOString())).toEqual({
      key: 'SETTINGS.UPDATES_AGO_DAYS',
      params: { count: 2 },
    })
  })
})
