import { effect, inject, Injectable, untracked } from '@angular/core'
import { normalizeToRecords } from '@panary/shared-common'
import { ConnectionService } from '@panary/shared/data-access'
import { OfflineCacheStore } from '@panary/shared/offline-cache'
import { ProductService } from '@panary/products/data-access'
import { ProductGroupService } from '@panary/product-groups/data-access'
import { DiscountService } from '@panary/discounts/data-access'
import { LocationService } from '@panary/locations/data-access'
import { OrderService } from '@panary/orders/data-access'

/**
 * Die Quellen, die der POS-Cache abgleicht. Exportiert und als Literal-Typ geführt, damit
 * die Liste nicht still auseinanderläuft: `#sources` ist auf `PosCacheSyncStore` typisiert
 * (ein neuer Eintrag kompiliert also nur, wenn er hier steht), und
 * `pos-cache-sync.service.spec.ts` belegt für jeden Namen, dass das zugehörige
 * Query-Schema `updatedAt` fuehrt. Ohne diese Kette fällt eine delta-unfähige Quelle erst
 * zur Laufzeit auf — als 400 des Query-Validators, den `#syncSource()` still abfängt.
 */
export const POS_CACHE_SYNC_STORES = ['products', 'product-groups', 'discounts', 'locations', 'orders'] as const

export type PosCacheSyncStore = (typeof POS_CACHE_SYNC_STORES)[number]

/**
 * Stammdaten, bei denen der Abgleich auch Löschungen nachzieht (core#1721). Nicht dabei: `orders` spiegelt der
 * `OrderService` selbst, und von `locations` liest die Kasse offline nur den eigenen Standort (core#644).
 */
const PRUNED_STORES: ReadonlySet<PosCacheSyncStore> = new Set(['products', 'product-groups', 'discounts'])

/** Eine cachebare Quelle: Store-Name + ein `find()`, das per BaseService write-through cached. */
interface CacheSyncSource {
  readonly store: PosCacheSyncStore
  readonly find: (query: Record<string, unknown>) => Promise<unknown>
}

/** Antwort eines Servers. Der Cache-Rückfall in `BaseService.find` liefert dagegen ein bloßes Array. */
interface ServerPage {
  readonly total: number
  readonly data: readonly { _id: string }[]
}

const SYNC_PAGE_LIMIT = 200

/**
 * Proaktiver Cache-Abgleich beim (Re-)Connect (Phase 3 — Freshness). Die `find()`-Aufrufe cachen über den
 * `BaseService` bereits write-through — dieser Service verwaltet nur Cursor, Pagination, den Connect-Trigger
 * und das Nachziehen von Löschungen.
 *
 * Produkte, Produktgruppen und Rabatte werden voll geladen: Eine Löschung während eines Verbindungsabbruchs
 * kommt nicht als `removed`-Ereignis an, und ein Delta-Pull sieht sie nicht (core#1721, `#pullAndPrune`).
 * Die übrigen Quellen laufen als Delta-Pull (`updatedAt > cursor`) bzw. ohne Cursor voll.
 *
 * Delta setzt voraus, dass der Service `updatedAt` als Query-Property zulässt — das tun
 * **alle** Quellen in `POS_CACHE_SYNC_STORES`, und die Edge-Services hängen genau diese
 * Domain-Schemas in ihren Query-Validator. Festgehalten wird das von
 * `pos-cache-sync.service.spec.ts`; fällt `updatedAt` aus einem Schema, lehnt der
 * Validator die Delta-Query mit 400 „additional property updatedAt" ab.
 */
@Injectable()
export class PosCacheSyncService {
  readonly #store = inject(OfflineCacheStore)
  readonly #connection = inject(ConnectionService)
  #syncing = false
  #rerunRequested = false

  readonly #sources: readonly CacheSyncSource[] = [
    sourceOf('products', inject(ProductService)),
    sourceOf('product-groups', inject(ProductGroupService)),
    sourceOf('discounts', inject(DiscountService)),
    sourceOf('locations', inject(LocationService)),
    sourceOf('orders', inject(OrderService)),
  ]

  constructor() {
    // Reagiert auf Cache-Bereitschaft + Authentifizierung; der eigentliche Sync
    // läuft entkoppelt (untracked), damit interne Signal-Reads keinen Loop bauen.
    effect(() => {
      const ready = this.#store.ready()
      const status = this.#connection.connectionState().status
      if (ready && status === 'authenticated') {
        untracked(() => void this.syncAll())
      }
    })
  }

  async syncAll(): Promise<void> {
    if (!this.#store.isReady()) return
    // Reconnect während eines laufenden Abgleichs: Was schon gelesen ist, kann eine Löschung aus der Trennung
    // noch nicht kennen. Der Connect-`effect()` feuert kein zweites Mal, also nach dem Lauf nachholen.
    if (this.#syncing) {
      this.#rerunRequested = true
      return
    }
    this.#syncing = true
    try {
      do {
        this.#rerunRequested = false
        for (const source of this.#sources) {
          try {
            await this.#syncSource(source)
          } catch (error) {
            console.error(`[offline-cache] Sync fehlgeschlagen für "${source.store}":`, error)
          }
        }
      } while (this.#rerunRequested && this.#store.isReady())
    } finally {
      this.#syncing = false
    }
  }

  async #syncSource(source: CacheSyncSource): Promise<void> {
    if (PRUNED_STORES.has(source.store)) {
      await this.#pullAndPrune(source)
      return
    }
    const cursor = await this.#store.getCursor(source.store)
    if (!cursor) {
      await this.#pull(source, undefined)
      return
    }
    try {
      await this.#pull(source, cursor)
    } catch (error) {
      if (!isRejectedDeltaQuery(error)) throw error
      // Der Server hat die Delta-Query selbst verworfen → einmalig ohne `updatedAt`-Filter
      // nachziehen, damit die Quelle nicht dauerhaft auf einem unbrauchbaren Cursor steht.
      await this.#pull(source, undefined)
    }
  }

  /**
   * Voll-Pull, danach aus dem Cache entfernen, was der Server nicht mehr führt. Entfernt wird nur nach einem
   * nachweislich vollständigen Lauf und nur, was vor dem ersten Abruf schon im Cache lag: Was währenddessen per
   * Ereignis dazukommt, bleibt. Bewusst kein `replaceAll` — das leert den Store vor dem Schreiben.
   *
   * Der Server muss seinen Bestand zudem vor und nach dem Lauf als vollständig melden: Während eines Bootstraps
   * sind die Tabellen der Edge erst teilweise gefüllt und antworten trotzdem in sich stimmig.
   */
  async #pullAndPrune(source: CacheSyncSource): Promise<void> {
    const before = await this.#connection.fetchMasterDataState()
    const cached = await this.#store.readAll(source.store)
    const serverIds = await this.#allServerIds(source)
    if (!before || !serverIds) return
    const stale = cached.filter(record => !serverIds.has(record._id))
    if (stale.length === 0) return

    const after = await this.#connection.fetchMasterDataState()
    if (!after || after.stamp !== before.stamp) return
    for (const record of stale) {
      // Inzwischen neu angelegt (ein Bootstrap vergibt dieselben IDs erneut): Dann hält der Store ein anderes Objekt.
      const current = await this.#store.readAll(source.store)
      if (current.includes(record)) await this.#store.removeOne(source.store, record._id)
    }
  }

  /**
   * Alle IDs des Servers, oder `null`, wenn das nicht sicher ist: Antwort aus dem Cache oder eine Seite ohne
   * Fortschritt. Dazu zählt jede leere Seite, auch die erste und eine angekündigte Folgeseite: Ein leerer Bestand
   * darf der Kasse nicht den Offline-Katalog nehmen.
   *
   * Seitenweise über `_id > letzte` statt `$skip`: Sonst rückt bei einer Löschung zwischen zwei Seiten ein noch
   * ungelesener Datensatz nach vorn, fehlt im Ergebnis und würde entfernt.
   */
  async #allServerIds(source: CacheSyncSource): Promise<Set<string> | null> {
    const ids = new Set<string>()
    let lastId: string | undefined
    for (;;) {
      const query: Record<string, unknown> = { $sort: { _id: 1 }, $limit: SYNC_PAGE_LIMIT }
      if (lastId) query['_id'] = { $gt: lastId }

      const page = await source.find(query)
      if (!isServerPage(page)) return null
      const before = ids.size
      for (const record of page.data) ids.add(record._id)
      if (ids.size === before) return null
      // `total` zählt ab `lastId`: Passt der Rest auf diese Seite, ist alles gelesen.
      if (page.data.length >= page.total) return ids
      lastId = page.data[page.data.length - 1]._id
    }
  }

  async #pull(source: CacheSyncSource, cursor: string | undefined): Promise<void> {
    let skip = 0
    let maxUpdatedAt = cursor ?? ''
    for (;;) {
      const query: Record<string, unknown> = { $sort: { _id: 1 }, $limit: SYNC_PAGE_LIMIT, $skip: skip }
      if (cursor) query['updatedAt'] = { $gt: cursor }

      const records = normalizeToRecords(await source.find(query))
      for (const record of records) {
        if (record.updatedAt && record.updatedAt > maxUpdatedAt) {
          maxUpdatedAt = record.updatedAt
        }
      }
      if (records.length < SYNC_PAGE_LIMIT) break
      skip += SYNC_PAGE_LIMIT
    }
    if (maxUpdatedAt && maxUpdatedAt !== cursor) {
      await this.#store.setCursor(source.store, maxUpdatedAt)
    }
  }
}

function isServerPage(result: unknown): result is ServerPage {
  const page = result as Partial<ServerPage> | null
  return typeof page?.total === 'number' && Array.isArray(page.data)
}

/**
 * Heilt ein Voll-Pull diesen Fehler? Nur bei einem Bad Request des Query-Validators
 * (400/422) liegt es an der Delta-Query — dann kommt ein Pull ohne `updatedAt`-Filter
 * durch. Netz-, Auth- und Server-Fehler (offline, 401, 5xx) heilt er nicht: Dort wäre
 * der Voll-Pull nur der teurere zweite Fehlschlag, und zwar genau dann, wenn die
 * Leitung ohnehin klemmt. Solche Fehler protokolliert der Aufrufer; der
 * nächste Connect löst `syncAll()` erneut aus.
 */
function isRejectedDeltaQuery(error: unknown): boolean {
  const code = (error as { code?: number } | null)?.code
  return code === 400 || code === 422
}

function sourceOf(
  store: PosCacheSyncStore,
  service: { find: (params: { query: Record<string, unknown> }) => Promise<unknown> },
): CacheSyncSource {
  return { store, find: query => service.find({ query }) }
}
