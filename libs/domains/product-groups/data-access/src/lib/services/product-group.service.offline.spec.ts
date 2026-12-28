// JIT-Compiler zuerst laden: @angular/material/@angular/common sind partial-compiled;
// ohne Linker (kein analogjs-Plugin in dieser node-Vitest-Config) faellt Angular auf JIT zurueck.
import '@angular/compiler'
import { describe, expect, it, vi } from 'vitest'
import {
  computed,
  Injector,
  NgZone,
  runInInjectionContext,
  signal,
  ɵChangeDetectionScheduler,
  ɵEffectScheduler,
} from '@angular/core'
import { NotificationService } from '@panary/shared/ui-notifications'
import { TranslateService } from '@ngx-translate/core'
import { ConnectionService, DATA_ACCESS_AUTO_LOAD, OFFLINE_CACHE, ServiceHelper } from '@panary/shared/data-access'
import { ProductGroupService } from './product-group.service'

// core#649: Nach einem Offline-Start zeigte der Bestelldialog keine Kategorien — der Auto-Load
// hing allein an `isAuthenticated()`, und `count()` hing am gepufferten Socket-Emit. Geprueft
// wird die Verdrahtung im Service: Offline laedt er aus dem Cache, nach dem Reconnect neu.
//
// Ohne TestBed fehlt der Root-Scheduler fuer effect(); `createEffectScheduler()` ersetzt ihn,
// `flush()` laesst die Effects laufen wie ein Change-Detection-Tick.

interface EffectHandle {
  dirty: boolean
  run(): void
}

function createEffectScheduler() {
  const handles = new Set<EffectHandle>()
  return {
    add: (handle: EffectHandle) => handles.add(handle),
    schedule: () => undefined,
    remove: (handle: EffectHandle) => handles.delete(handle),
    flush: () => {
      for (const handle of handles) if (handle.dirty) handle.run()
    },
  }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

const cachedGroups = () => [
  { _id: 'g1', name: 'Getränke', status: 'ACTIVE', index: 2 },
  { _id: 'g2', name: 'Alt', status: 'ARCHIVED', index: 0 },
  { _id: 'g3', name: 'Pizza', status: 'ACTIVE', index: 1 },
]

function setup(cached: () => unknown[] = cachedGroups) {
  const authenticated = signal(false)
  const connectionLosses = signal(0)
  const effects = createEffectScheduler()
  const serverGroups = [{ _id: 'g9', name: 'Server-Stand', status: 'ACTIVE', index: 0 }]
  const serverFind = vi.fn((params: { query: { $limit?: number } }) =>
    Promise.resolve(
      params.query.$limit === 0
        ? { total: serverGroups.length, limit: 0, skip: 0, data: [] }
        : { total: serverGroups.length, limit: 250, skip: 0, data: serverGroups },
    ),
  )

  const injector = Injector.create({
    providers: [
      {
        provide: ConnectionService,
        // Kein `on` am Feathers-Mock → BaseService ueberspringt die Socket-Listener.
        useValue: {
          productGroupService: { find: serverFind },
          isAuthenticated: authenticated,
          connectionLosses,
          connectionState: computed(() => ({ status: authenticated() ? 'authenticated' : 'disconnected' })),
        },
      },
      { provide: ServiceHelper, useValue: { handleError: vi.fn() } },
      { provide: NotificationService, useValue: new NotificationService() },
      { provide: TranslateService, useValue: { instant: (key: string) => key } },
      { provide: NgZone, useValue: { run: (fn: () => unknown) => fn() } },
      { provide: DATA_ACCESS_AUTO_LOAD, useValue: true },
      { provide: ɵChangeDetectionScheduler, useValue: { notify: () => undefined, runningTick: false } },
      { provide: ɵEffectScheduler, useValue: effects },
      {
        provide: OFFLINE_CACHE,
        useValue: {
          isReady: () => true,
          readAll: () => Promise.resolve(cached()),
          upsertMany: () => Promise.resolve(),
        },
      },
    ],
  })

  const service = runInInjectionContext(injector, () => new ProductGroupService())
  /** Was der Socket beim Abbruch tut: zählen und die Anmeldung zurücksetzen. */
  const dropConnection = () => {
    connectionLosses.update(losses => losses + 1)
    authenticated.set(false)
  }
  return { service, effects, authenticated, dropConnection, serverFind, serverGroups }
}

/** Effects laufen lassen und die angestossenen Loads abwarten (mehrere Mikrotask-Runden). */
async function tick(effects: ReturnType<typeof createEffectScheduler>) {
  for (let i = 0; i < 3; i++) {
    effects.flush()
    await settle()
  }
}

describe('ProductGroupService — Auto-Load offline und nach dem Reconnect (core#649)', () => {
  it('laedt nach einem Offline-Start die aktiven Gruppen aus dem Cache, nach index sortiert', async () => {
    const { service, effects, serverFind } = setup()

    await tick(effects)

    expect(serverFind).not.toHaveBeenCalled()
    expect(service.productGroups().map(group => group._id)).toEqual(['g3', 'g1'])
  })

  it('ersetzt den Cache-Stand nach dem Reconnect durch den Server-Stand', async () => {
    const { service, effects, authenticated, serverFind } = setup()
    await tick(effects)

    authenticated.set(true)
    await tick(effects)

    expect(serverFind).toHaveBeenCalled()
    expect(service.productGroups().map(group => group._id)).toEqual(['g9'])
  })
})

describe('ProductGroupService — nach einem Verbindungsabbruch (core#1718)', () => {
  /** Kasse, die online gestartet ist und den Server-Stand geladen hat. */
  async function setupLoaded() {
    const context = setup()
    context.authenticated.set(true)
    await tick(context.effects)
    return context
  }

  it('laedt nach dem Wiederverbinden neu: geloeschte Gruppe weg, umbenannte neu benannt', async () => {
    const { service, effects, authenticated, dropConnection, serverGroups } = await setupLoaded()
    serverGroups.push({ _id: 'g10', name: 'Wird geloescht', status: 'ACTIVE', index: 1 })
    await service.loadDocuments()

    dropConnection()
    await tick(effects)
    serverGroups.splice(0, serverGroups.length, { _id: 'g9', name: 'Umbenannt', status: 'ACTIVE', index: 0 })
    authenticated.set(true)
    await tick(effects)

    expect(service.productGroups().map(group => [group._id, group.name])).toEqual([['g9', 'Umbenannt']])
  })

  it('ein haengender Load sperrt das Neuladen nicht und ueberschreibt es spaeter nicht', async () => {
    const { service, effects, authenticated, dropConnection, serverFind, serverGroups } = await setupLoaded()
    let release: (value: unknown) => void = () => undefined
    serverFind
      .mockImplementationOnce(() => Promise.resolve({ total: 1, limit: 0, skip: 0, data: [] }))
      .mockImplementationOnce(() => new Promise(resolve => (release = resolve as (value: unknown) => void)))
    void service.loadDocuments()
    await settle()

    dropConnection()
    await tick(effects)
    serverGroups.splice(0, serverGroups.length, { _id: 'g11', name: 'Neu', status: 'ACTIVE', index: 0 })
    authenticated.set(true)
    await tick(effects)
    expect(service.productGroups().map(group => group._id)).toEqual(['g11'])

    release({ total: 1, limit: 250, skip: 0, data: [{ _id: 'g9', name: 'Veraltet', status: 'ACTIVE', index: 0 }] })
    await tick(effects)

    expect(service.productGroups().map(group => group._id)).toEqual(['g11'])
    expect(service.isLoading()).toBe(false)
  })
  it('gilt nicht als geladen, wenn ein ueberholter Erst-Load scheitert, waehrend der neue laeuft', async () => {
    const { service, effects, authenticated, dropConnection, serverFind } = setup(() => [])
    let fail: (reason: Error) => void = () => undefined
    let release: (value: unknown) => void = () => undefined
    const count = () => Promise.resolve({ total: 1, limit: 0, skip: 0, data: [] })
    serverFind
      .mockImplementationOnce(count)
      .mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
      .mockImplementationOnce(count)
      .mockImplementationOnce(() => new Promise(resolve => (release = resolve as (value: unknown) => void)))
    authenticated.set(true)
    await tick(effects)
    dropConnection()
    authenticated.set(true)
    await tick(effects)

    fail(new Error('Verbindung weg'))
    await tick(effects)

    expect(service.isLoaded()).toBe(false)
    expect(service.isLoading()).toBe(true)

    release({ total: 1, limit: 250, skip: 0, data: [{ _id: 'g11', name: 'Neu', status: 'ACTIVE', index: 0 }] })
    await tick(effects)

    expect(service.isLoaded()).toBe(true)
    expect(service.productGroups().map(group => group._id)).toEqual(['g11'])
  })
})
