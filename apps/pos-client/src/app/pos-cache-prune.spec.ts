// core#1721: Eine Löschung während eines Verbindungsabbruchs kommt nicht als `removed`-Ereignis an. Laden und
// Delta-Abgleich schreiben nur per Upsert, der Datensatz blieb im Offline-Cache und tauchte nach dem nächsten
// Offline-Start wieder auf. Geprüft wird mit echtem `OfflineCacheStore` (fake-indexeddb) und echten
// Domain-Services, nur der Server ist nachgebaut.

import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { TranslateService } from '@ngx-translate/core'
import { AuthService } from '@panary/auth/data-access'
import { DiscountService } from '@panary/discounts/data-access'
import { LocationService } from '@panary/locations/data-access'
import { OrderService } from '@panary/orders/data-access'
import { ProductGroupService } from '@panary/product-groups/data-access'
import { ProductService } from '@panary/products/data-access'
import {
  ConnectionService,
  DATA_ACCESS_AUTO_LOAD,
  type MasterDataState,
  OFFLINE_CACHE,
  ServiceHelper,
} from '@panary/shared/data-access'
import { CacheStorageSchema, IdbStorageAdapter, OfflineCacheStore } from '@panary/shared/offline-cache'
import { NotificationService } from '@panary/shared/ui-notifications'
import { PosCacheSyncService } from './pos-cache-sync.service'

const STORES = ['products', 'product-groups', 'discounts', 'locations', 'orders'] as const
const SCHEMA: CacheStorageSchema = { version: 1, stores: STORES.map(name => ({ name, indexes: [] })) }

interface Row {
  _id: string
  name: string
  status: string
  method?: string
  channels?: string[]
  updatedAt: string
}

const row = (id: string, extra: Partial<Row> = {}): Row => ({
  _id: id,
  name: id,
  status: 'ACTIVE',
  method: 'manual',
  channels: ['pos'],
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...extra,
})

const rows = (count: number): Row[] => Array.from({ length: count }, (_, i) => row(`p${String(i).padStart(3, '0')}`))

interface FindParams {
  query?: Record<string, unknown>
}

/** Server-Sammlung mit dem Teil der Feathers-Query, den Kasse und Abgleich benutzen. */
class FakeCollection {
  rows: Row[]
  /** Obergrenze je Seite, wie `paginate.max` am Edge. */
  pageCap = 250
  /** Läuft vor jeder Seite mit Inhalt — für Fehler und Änderungen während eines Abrufs. */
  beforePage: (page: number) => Promise<void> | void = () => undefined
  #pages = 0

  constructor(initial: Row[]) {
    this.rows = initial
  }

  readonly find = vi.fn(async (params: FindParams = {}) => {
    const {
      $limit = 50,
      $skip = 0,
      updatedAt,
      _id,
      ...filters
    } = (params.query ?? {}) as Record<string, unknown> & { $limit?: number; $skip?: number }
    if ($limit !== 0) await this.beforePage(++this.#pages)

    delete filters['$sort']
    const after = (_id as { $gt?: string } | undefined)?.$gt
    const newer = (updatedAt as { $gt?: string } | undefined)?.$gt
    const matches = this.rows
      .filter(item => Object.entries(filters).every(([key, value]) => item[key as keyof Row] === value))
      .filter(item => (!after || item._id > after) && (!newer || item.updatedAt > newer))
      .sort((a, b) => a._id.localeCompare(b._id))

    const limit = Math.min($limit, this.pageCap)
    return { total: matches.length, limit, skip: $skip, data: matches.slice($skip, $skip + limit) }
  })
}

interface Server {
  products: FakeCollection
  groups: FakeCollection
  discounts: FakeCollection
  /** Beleg aus `/health`, dass der Bestand vollständig ist. */
  masterData: () => Promise<MasterDataState | null> | MasterDataState | null
}

const server = (initial: { products?: Row[]; groups?: Row[]; discounts?: Row[] } = {}): Server => ({
  products: new FakeCollection(initial.products ?? []),
  groups: new FakeCollection(initial.groups ?? []),
  discounts: new FakeCollection(initial.discounts ?? []),
  masterData: () => ({ stamp: 'bootstrap-1' }),
})

let dbSeq = 0
// Standorte und Bestellungen: eine vollständige, nicht leere Antwort, die die gecachten Datensätze nicht enthält.
const otherRecordPage = () => Promise.resolve({ total: 1, limit: 200, skip: 0, data: [{ _id: 'anderer' }] })

/** Eine laufende Kasse: Store aus `dbName` (fehlt er, ein frischer), echte Services, nachgebauter Server. */
async function startPos(backend: Server, options: { dbName?: string; offline?: boolean } = {}) {
  TestBed.resetTestingModule()
  const dbName = options.dbName ?? `pos-cache-prune-${++dbSeq}`
  const port = new IdbStorageAdapter()
  const store = new OfflineCacheStore()
  await store.init(port, dbName, SCHEMA, 'build-1')
  onTestFinished(() => port.close())
  // Der Write-through von `find()` wartet nicht auf IndexedDB. Ohne Sammeln läse der Test vor dem Schreiben.
  const writes: Promise<void>[] = []
  const upsertMany = store.upsertMany.bind(store)
  store.upsertMany = (name, records) => {
    const write = upsertMany(name, records)
    writes.push(write)
    return write
  }

  // `connected` statt `authenticated`: online für die Reads, der Connect-`effect()` des Abgleichs bleibt still.
  const status = signal(options.offline ? 'disconnected' : 'connected')
  // Offline puffert der Socket den Emit, das Promise löst nie auf.
  const hang = () => new Promise<never>(() => undefined)
  const feathers = (collection: FakeCollection) => ({ find: options.offline ? hang : collection.find })

  TestBed.configureTestingModule({
    providers: [
      PosCacheSyncService,
      { provide: OfflineCacheStore, useValue: store },
      { provide: OFFLINE_CACHE, useValue: store },
      {
        provide: ConnectionService,
        useValue: {
          connectionState: () => ({ status: status() }),
          isAuthenticated: () => false,
          connectionLosses: () => 0,
          fetchMasterDataState: async () => (options.offline ? null : backend.masterData()),
          productService: feathers(backend.products),
          productGroupService: feathers(backend.groups),
          discountsService: feathers(backend.discounts),
        },
      },
      { provide: AuthService, useValue: { fullName: () => 'Testi Tester' } },
      { provide: ServiceHelper, useValue: { handleError: vi.fn() } },
      { provide: NotificationService, useValue: new NotificationService() },
      { provide: TranslateService, useValue: { instant: (key: string) => key } },
      { provide: DATA_ACCESS_AUTO_LOAD, useValue: false },
      { provide: LocationService, useValue: { find: otherRecordPage } },
      { provide: OrderService, useValue: { find: otherRecordPage } },
    ],
  })

  const service = TestBed.inject(PosCacheSyncService)
  const sync = async () => {
    await service.syncAll()
    await Promise.all(writes)
  }
  return { store, dbName, status, service, sync }
}

const ids = async (store: OfflineCacheStore, name: string) =>
  (await store.readAll(name)).map(record => record._id).sort()

/** Stand nach einem Neuladen der Kasse: nur, was in IndexedDB liegt. */
const persistedIds = async (backend: Server, dbName: string, name: string) =>
  ids((await startPos(backend, { dbName, offline: true })).store, name)

describe('POS-Offline-Cache — verpasste Löschungen (core#1721)', () => {
  afterEach(() => {
    TestBed.resetTestingModule()
    vi.restoreAllMocks()
  })

  it('zeigt nach dem Offline-Start nichts, was beim letzten Verbinden schon gelöscht war', async () => {
    const backend = server({
      products: [row('p1'), row('p2')],
      groups: [row('g1'), row('g2')],
      discounts: [row('d1'), row('d2')],
    })
    const first = await startPos(backend)
    await first.sync()

    // Löschung in der Cloud, während die Kasse getrennt ist: kein `removed`-Ereignis.
    backend.products.rows = [row('p1')]
    backend.groups.rows = [row('g1')]
    backend.discounts.rows = [row('d1')]
    const reconnected = await startPos(backend, { dbName: first.dbName })
    await TestBed.inject(ProductService).loadDocuments()
    await TestBed.inject(ProductGroupService).loadDocuments()
    await TestBed.inject(DiscountService).loadActivePosDiscounts()
    await reconnected.sync()

    await startPos(backend, { dbName: first.dbName, offline: true })
    const products = TestBed.inject(ProductService)
    const groups = TestBed.inject(ProductGroupService)
    await products.loadDocuments()
    await groups.loadDocuments()
    const discounts = await TestBed.inject(DiscountService).loadActivePosDiscounts()

    expect(products.products().map(p => p._id)).toEqual(['p1'])
    expect(groups.productGroups().map(g => g._id)).toEqual(['g1'])
    expect(discounts.map(d => d._id)).toEqual(['d1'])
  })

  it('behält archivierte Datensätze, die der Server noch führt', async () => {
    const backend = server({ products: [row('p1'), row('p2', { status: 'ARCHIVED' })] })
    const pos = await startPos(backend)
    await pos.sync()
    await pos.sync()

    expect(await persistedIds(backend, pos.dbName, 'products')).toEqual(['p1', 'p2'])
  })

  it('behält einen Datensatz, der während des Abgleichs per Ereignis dazukam', async () => {
    const backend = server({ products: [row('p1')] })
    const pos = await startPos(backend)
    await pos.sync()
    backend.products.beforePage = () => pos.store.upsertMany('products', [row('p9')])

    await pos.sync()

    expect(await ids(pos.store, 'products')).toEqual(['p1', 'p9'])
  })

  it('lässt den Cache unberührt, wenn eine spätere Seite scheitert', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const backend = server({ products: rows(250) })
    const pos = await startPos(backend)
    await pos.sync()
    backend.products.rows = rows(250).slice(1)
    let failing = false
    backend.products.beforePage = () => {
      // Erste Seite des zweiten Abgleichs gelingt, ab der zweiten ist die Leitung weg.
      if (failing) throw new Error('Network request failed')
      failing = true
    }

    await pos.sync()

    expect(await ids(pos.store, 'products')).toHaveLength(250)
  })

  it('entfernt nichts, wenn eine spätere Seite wirft, weil der Cache dafür nichts hat', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const backend = server({ products: rows(250) })
    const pos = await startPos(backend)
    // Im Cache liegt nur ein Datensatz vor der Seitengrenze: Der Rückfall für Seite 2 ist leer, `find` wirft.
    await pos.store.upsertMany('products', [row('p000a')])
    let page = 0
    backend.products.beforePage = () => {
      if (++page === 2) throw new Error('Network request failed')
    }

    await pos.sync()

    expect(await ids(pos.store, 'products')).toContain('p000a')
  })

  it('räumt auch auf, wenn der Server kleinere Seiten liefert als angefragt', async () => {
    const backend = server({ products: rows(250) })
    backend.products.pageCap = 100
    const pos = await startPos(backend)
    await pos.sync()
    backend.products.rows = rows(250).filter(p => p._id !== 'p180')

    await pos.sync()

    const cached = await ids(pos.store, 'products')
    expect(cached).toHaveLength(249)
    expect(cached).not.toContain('p180')
  })

  it('verliert keinen Datensatz, wenn zwischen zwei Seiten gelöscht und angelegt wird', async () => {
    const backend = server({ products: rows(250) })
    const pos = await startPos(backend)
    await pos.sync()
    let page = 0
    backend.products.beforePage = () => {
      // Vor der zweiten Seite: ein schon gelesener Datensatz verschwindet, ein neuer kommt dazu.
      // Mit `$skip` rückte ein noch ungelesener auf die erste Seite und fiele aus dem Ergebnis.
      if (++page === 2) backend.products.rows = [...backend.products.rows.slice(1), row('p999')]
    }

    await pos.sync()

    expect(await ids(pos.store, 'products')).toEqual([...rows(250).map(p => p._id), 'p999'])
  })

  it('leert den Cache nicht, wenn der Server gar nichts liefert', async () => {
    const backend = server({ products: [row('p1')] })
    const pos = await startPos(backend)
    await pos.sync()
    backend.products.rows = []

    await pos.sync()

    expect(await ids(pos.store, 'products')).toEqual(['p1'])
  })

  it('leert den Cache nicht, wenn die Antwort aus dem Cache-Rückfall kommt', async () => {
    const backend = server({ products: rows(250) })
    const pos = await startPos(backend)
    await pos.sync()
    // Der Rückfall in `find` schneidet auf die angefragten 200 Datensätze zu.
    backend.products.beforePage = () => {
      throw new Error('Network request failed')
    }

    await pos.sync()

    expect(await ids(pos.store, 'products')).toHaveLength(250)
  })

  it('leert den Cache nicht, wenn eine angekündigte Folgeseite leer ist', async () => {
    const backend = server()
    backend.products.find
      .mockImplementationOnce(() => Promise.resolve({ total: 2, limit: 1, skip: 0, data: [row('p1')] }))
      .mockImplementationOnce(() => Promise.resolve({ total: 0, limit: 1, skip: 0, data: [] }))
    const pos = await startPos(backend)
    await pos.store.upsertMany('products', [row('p1'), row('p2')])

    await pos.sync()

    expect(await ids(pos.store, 'products')).toEqual(['p1', 'p2'])
  })

  it('lässt den Cache unberührt, wenn die Kasse offline ist', async () => {
    const backend = server({ products: [row('p1'), row('p2')] })
    const pos = await startPos(backend)
    await pos.sync()
    backend.products.rows = [row('p1')]
    pos.status.set('disconnected')

    await pos.sync()

    expect(await ids(pos.store, 'products')).toEqual(['p1', 'p2'])
  })

  it('endet und lässt den Cache unberührt, wenn der Server die Folgeseite nicht weiterzählt', async () => {
    const backend = server()
    backend.products.find.mockImplementation(() => Promise.resolve({ total: 2, limit: 1, skip: 0, data: [row('p1')] }))
    const pos = await startPos(backend)
    await pos.store.upsertMany('products', [row('p1'), row('p2')])

    await pos.sync()

    expect(await ids(pos.store, 'products')).toEqual(['p1', 'p2'])
    expect(backend.products.find).toHaveBeenCalledTimes(2)
  })

  // Während eines Bootstraps sind die Tabellen der Edge erst teilweise gefüllt und antworten in sich stimmig.
  it.each([
    ['schon vor dem Abgleich unvollständig ist', [null, { stamp: 'b1' }]],
    ['während des Abgleichs unvollständig wird', [{ stamp: 'b1' }, null]],
    ['zwischendurch neu aufgebaut wurde', [{ stamp: 'b1' }, { stamp: 'b2' }]],
  ])('entfernt nichts, wenn der Bestand %s', async (_fall, answers) => {
    const backend = server({ products: [row('p1'), row('p2')] })
    const pos = await startPos(backend)
    await pos.sync()
    backend.products.rows = [row('p1'), row('p3')]
    const queue = [...answers]
    backend.masterData = () => queue.shift() ?? null

    await pos.sync()

    // Neues kommt trotzdem an, nur entfernt wird nichts.
    expect(await ids(pos.store, 'products')).toEqual(['p1', 'p2', 'p3'])
  })

  it('behält einen Datensatz, der während des Abgleichs neu angelegt wird', async () => {
    const backend = server({ products: [row('p1'), row('p2')] })
    const pos = await startPos(backend)
    await pos.sync()
    backend.products.rows = [row('p1')]
    let calls = 0
    backend.masterData = async () => {
      // Zweite Abfrage: Die Liste ist gelesen, dann kommt `p2` mit derselben ID per `created` zurück.
      if (++calls === 2) await pos.store.upsertMany('products', [row('p2')])
      return { stamp: 'b1' }
    }

    await pos.sync()

    expect(await ids(pos.store, 'products')).toEqual(['p1', 'p2'])
  })

  it('räumt Standorte und Bestellungen nicht auf', async () => {
    const backend = server({ products: [row('p1')] })
    const pos = await startPos(backend)
    await pos.store.upsertMany('locations', [row('l1')])
    await pos.store.upsertMany('orders', [row('o1')])

    await pos.sync()

    expect(await ids(pos.store, 'locations')).toEqual(['l1'])
    expect(await ids(pos.store, 'orders')).toEqual(['o1'])
  })

  it('holt den Abgleich nach, wenn die Kasse sich während eines laufenden neu verbindet', async () => {
    const backend = server({ products: [row('p1'), row('p2')], groups: [row('g1')] })
    const pos = await startPos(backend)
    await pos.sync()
    // Der laufende Abgleich ist schon bei den Gruppen, dann fällt die Löschung in eine Trennung.
    let second: Promise<void> | undefined
    backend.groups.beforePage = () => {
      if (second) return
      backend.products.rows = [row('p1')]
      second = pos.service.syncAll()
    }

    await pos.sync()
    await second

    expect(await ids(pos.store, 'products')).toEqual(['p1'])
  })
})
