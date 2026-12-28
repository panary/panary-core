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
import { AuthService } from '@panary/auth/data-access'
import { ProductService } from './product.service'

// core#649: Nach einem Offline-Start blieb die Produktliste leer — der Auto-Load hing allein
// an `isAuthenticated()`, und `count()` hing am gepufferten Socket-Emit. Geprueft wird die
// Verdrahtung im Service: Offline laedt er aus dem Cache, nach dem Reconnect neu vom Server.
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

const cachedProducts = () => [
  { _id: 'p1', name: 'Cola', status: 'ACTIVE' },
  { _id: 'p2', name: 'Alt', status: 'ARCHIVED' },
  { _id: 'p3', name: 'Apfel', status: 'ACTIVE' },
]

function setup(cached: () => unknown[] = cachedProducts) {
  const authenticated = signal(false)
  const connectionLosses = signal(0)
  const effects = createEffectScheduler()
  const serverProducts = [{ _id: 'p9', name: 'Server-Stand', status: 'ACTIVE' }]
  const serverFind = vi.fn((params: { query: { $limit?: number } }) =>
    Promise.resolve(
      params.query.$limit === 0
        ? { total: serverProducts.length, limit: 0, skip: 0, data: [] }
        : { total: serverProducts.length, limit: 250, skip: 0, data: serverProducts },
    ),
  )

  const injector = Injector.create({
    providers: [
      {
        provide: ConnectionService,
        // Kein `on` am Feathers-Mock → BaseService ueberspringt die Socket-Listener.
        useValue: {
          productService: { find: serverFind },
          isAuthenticated: authenticated,
          connectionLosses,
          connectionState: computed(() => ({ status: authenticated() ? 'authenticated' : 'disconnected' })),
        },
      },
      { provide: AuthService, useValue: { fullName: () => 'Testi Tester' } },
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

  const service = runInInjectionContext(injector, () => new ProductService())
  /** Was der Socket beim Abbruch tut: zählen und die Anmeldung zurücksetzen. */
  const dropConnection = () => {
    connectionLosses.update(losses => losses + 1)
    authenticated.set(false)
  }
  return { service, effects, authenticated, dropConnection, serverFind, serverProducts }
}

/** Kasse, die online gestartet ist und den Server-Stand geladen hat. */
async function setupLoaded() {
  const context = setup()
  context.authenticated.set(true)
  await tick(context.effects)
  return context
}

/** Effects laufen lassen und die angestossenen Loads abwarten (mehrere Mikrotask-Runden). */
async function tick(effects: ReturnType<typeof createEffectScheduler>) {
  for (let i = 0; i < 3; i++) {
    effects.flush()
    await settle()
  }
}

describe('ProductService — Auto-Load offline und nach dem Reconnect (core#649)', () => {
  it('laedt nach einem Offline-Start die aktiven Produkte aus dem Cache, sortiert', async () => {
    const { service, effects, serverFind } = setup()

    await tick(effects)

    expect(serverFind).not.toHaveBeenCalled()
    expect(service.products().map(product => product._id)).toEqual(['p3', 'p1'])
  })

  it('ersetzt den Cache-Stand nach dem Reconnect durch den Server-Stand', async () => {
    const { service, effects, authenticated, serverFind } = setup()
    await tick(effects)

    authenticated.set(true)
    await tick(effects)

    expect(serverFind).toHaveBeenCalled()
    expect(service.products().map(product => product._id)).toEqual(['p9'])
  })
})

// core#1718: Ereignisse, die während eines Abbruchs anfallen, sind verloren — auch Löschungen, die kein
// Delta-Abgleich über `updatedAt` sieht. Die Liste im Speicher muss deshalb neu vom Server kommen.
describe('ProductService — nach einem Verbindungsabbruch (core#1718)', () => {
  it('laedt nach dem Wiederverbinden neu: geloeschtes Produkt weg, umbenanntes neu benannt', async () => {
    const { service, effects, authenticated, dropConnection, serverProducts } = await setupLoaded()
    serverProducts.push({ _id: 'p10', name: 'Wird geloescht', status: 'ACTIVE' })
    await service.loadDocuments()

    dropConnection()
    await tick(effects)
    serverProducts.splice(0, serverProducts.length, { _id: 'p9', name: 'Umbenannt', status: 'ACTIVE' })
    authenticated.set(true)
    await tick(effects)

    expect(service.products().map(product => [product._id, product.name])).toEqual([['p9', 'Umbenannt']])
  })

  it('laedt ohne Abbruch nicht erneut, auch wenn sich die Anmeldung erneuert', async () => {
    const { effects, authenticated, serverFind } = await setupLoaded()
    const calls = serverFind.mock.calls.length

    authenticated.set(false)
    await tick(effects)
    authenticated.set(true)
    await tick(effects)

    expect(serverFind.mock.calls.length).toBe(calls)
  })

  it('behaelt die alte Liste, solange die Verbindung fehlt, und fragt nicht an', async () => {
    const { service, effects, dropConnection, serverFind } = await setupLoaded()
    const calls = serverFind.mock.calls.length

    dropConnection()
    await tick(effects)

    expect(serverFind.mock.calls.length).toBe(calls)
    expect(service.products().map(product => product._id)).toEqual(['p9'])
  })

  it('ein haengender Load sperrt das Neuladen nach dem naechsten Abbruch nicht und ueberschreibt es nicht', async () => {
    const { service, effects, authenticated, dropConnection, serverFind, serverProducts } = await setupLoaded()
    // Der Abbruch trifft den Load mitten im Flug: Die Anzahl ist da, die Seite kommt erst viel später (oder nie).
    let release: (value: unknown) => void = () => undefined
    serverFind
      .mockImplementationOnce(() => Promise.resolve({ total: 1, limit: 0, skip: 0, data: [] }))
      .mockImplementationOnce(() => new Promise(resolve => (release = resolve as (value: unknown) => void)))
    void service.loadDocuments()
    await settle()

    dropConnection()
    await tick(effects)
    serverProducts.splice(0, serverProducts.length, { _id: 'p11', name: 'Neu', status: 'ACTIVE' })
    authenticated.set(true)
    await tick(effects)
    expect(service.products().map(product => product._id)).toEqual(['p11'])

    release({ total: 1, limit: 250, skip: 0, data: [{ _id: 'p9', name: 'Veraltet', status: 'ACTIVE' }] })
    await tick(effects)

    expect(service.products().map(product => product._id)).toEqual(['p11'])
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

    release({ total: 1, limit: 250, skip: 0, data: [{ _id: 'p11', name: 'Neu', status: 'ACTIVE' }] })
    await tick(effects)

    expect(service.isLoaded()).toBe(true)
    expect(service.products().map(product => product._id)).toEqual(['p11'])
  })

  it('behaelt die alte Liste, wenn das Neuladen scheitert, und versucht es nicht in einer Schleife', async () => {
    const { service, effects, authenticated, dropConnection, serverFind } = await setupLoaded()
    serverFind.mockImplementation(() => Promise.reject(new Error('Server weg')))

    dropConnection()
    await tick(effects)
    const calls = serverFind.mock.calls.length
    authenticated.set(true)
    await tick(effects)
    await tick(effects)

    expect(serverFind.mock.calls.length).toBe(calls + 1)
    expect(service.products().map(product => product._id)).toEqual(['p9'])
  })
})
