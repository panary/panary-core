import { inject, NgZone } from '@angular/core'
import { Observable, Observer } from 'rxjs'

// Feathers/Connection Service & Typs
import type { Id, Paginated, Params } from '@feathersjs/feathers'
import { cloneDeep } from 'lodash'
import { BaseDocument, ExtendedParams } from '@panary/shared-common'
import { ServiceHelper } from '../utils/service-helper.service'
import { NotificationService } from '@panary/shared/ui-notifications'
import { TranslateService } from '@ngx-translate/core'
import { REALTIME_SCOPE_GUARD, RealtimeScopeGuard } from './realtime-scope-guard'
import { CachePolicy, normalizeToRecords, OfflineCachePort } from '@panary/shared-common'
import { DATA_ACCESS_AUTO_LOAD } from './auto-load.token'
import { OFFLINE_CACHE } from './offline-cache.token'
import { withPosOperatorToken } from '../utils/pos-operator-token'
import { applyCachedQuery, filterCachedRecords } from '../utils/cached-query'
import { ConnectionService } from './connection.service'

// Optional: Reusable type
export type PaginatedOrArray<T> = Promise<Paginated<T> | T[]>

/**
 * Opt-out der Fehlermeldung für einen einzelnen Aufruf (core#1091): Ein Aufrufer, der einen bestimmten,
 * erwarteten Fehler selbst behandelt, nennt ihn hier. Nur dieser Fehler bleibt still, jeder andere wird
 * weiter gemeldet. Der Schlüssel geht nicht an den Server.
 */
export interface ExpectedErrorParams {
  isExpectedError?: (error: unknown) => boolean
}

/**
 * Lesen ohne Rückfall auf den Offline-Cache (core#1718): für das Neuladen über einen Server-Stand. Verpasste
 * Löschungen zieht erst der Abgleich beim Verbinden nach (core#1721); bis dahin holte der Rückfall sie zurück.
 * Der Schlüssel geht nicht an den Server.
 */
export interface ServerOnlyParams {
  serverOnly?: boolean
}

/**
 * Abstract class. Creates a new resource or multiple resources and handles any errors that may occur during creation.
 *
 * @param {T | T[]} data - The data representing the resource(s) to be created.
 * @return {Promise<T | T[]>} A promise that resolves to the created resource(s).
 */
export abstract class BaseService<T> {
  /** INJECTION */
  protected helper: ServiceHelper = inject(ServiceHelper)
  protected notifications: NotificationService = inject(NotificationService)
  protected translate: TranslateService = inject(TranslateService)
  protected ngZone: NgZone = inject(NgZone)

  /**
   * Optionaler client-seitiger Scope-Guard (Defense-in-Depth). Ohne Provider
   * (null) werden alle Events akzeptiert — heutiges Verhalten. Mit Provider
   * werden Events fremder Tenants/Filialen verworfen, bevor sie in den State
   * gemerged werden. Server-seitige Channel-Isolation bleibt autoritativ.
   */
  protected scopeGuard: RealtimeScopeGuard | null = inject(REALTIME_SCOPE_GUARD, { optional: true })

  /**
   * Optionaler Offline-Cache (Connect-Tier). Wird nur in Apps bereitgestellt, die den
   * Cache aktivieren (POS); ohne Provider (`null`) verhält sich der Service exakt wie
   * bisher. Subklassen aktivieren ihn über `cachePolicy` (+ optional `cacheStoreName`).
   */
  protected cacheStore: OfflineCachePort | null = inject(OFFLINE_CACHE, { optional: true })

  /**
   * Verbindungsstatus für den Offline-Kurzschluss der Reads. Optional injiziert:
   * in Apps ohne ConnectionService (theoretisch) bleibt das Online-Verhalten.
   */
  #connection: ConnectionService | null = inject(ConnectionService, { optional: true })

  /**
   * App-weiter Auto-Load-Schalter (s. `DATA_ACCESS_AUTO_LOAD`, Default `true`).
   * Subklassen mit Konstruktor-Lade-Effect prüfen dieses Flag, BEVOR sie den
   * Effect registrieren — Konsumenten ohne Eager-Bedarf nutzen `ensureLoaded()`.
   */
  protected readonly autoLoadEnabled: boolean = inject(DATA_ACCESS_AUTO_LOAD)

  /** Cache-Strategie dieses Services. `none` = kein Cache (Default). */
  protected cachePolicy: CachePolicy = 'none'

  /** Store-/Tabellenname im Cache. Default = `serviceName`; Subklassen setzen i.d.R. den Feathers-Pfad. */
  protected cacheStoreName: string | null = null

  /** i18n-Key für den Entitätsnamen — Subklassen überschreiben diesen Wert */
  protected entityLabelKey = 'ENTITY.DOCUMENT'

  /**
   * `find`/`get`/`count` tragen das Bediener-Token mit (panary/panary-core#713). Nur für
   * Dienste, deren Lese-Scope am Edge am belegten Bediener hängt
   * (`restrictCashSessionToOwner`): Ohne Token filtert der Edge auf das Gerät und
   * antwortet mit einer leeren Liste. Kein Default, weil der Edge jedes Token
   * samt Konto-Lookup prüft — für jeden Lesezugriff wäre das Last ohne Wirkung.
   */
  protected readsCarryPosOperatorToken = false

  /** PRIVATE PROPERTIES */
  protected service: any
  protected serviceName: string

  /**
   * Constructs an instance of the class.
   *
   * @param {any} service - The feathers service instance.
   * @param {string} serviceName - The name of the service (for logging/errors).
   */
  protected constructor(service: any, serviceName: string) {
    this.serviceName = serviceName
    this.service = service
    this.configureSocketListeners()
  }

  /**
   * Configures socket listeners for handling various item events such as creation, updates, patches, and removals.
   * The corresponding handler methods are invoked for each event type, and a notification is displayed using a snackbar.
   *
   * @return {void} No value is returned as this method is used to set up socket event listeners.
   */
  private configureSocketListeners(): void {
    if (!this.service || typeof this.service.on !== 'function') {
      return
    }

    this.service
      .on('created', (item: T): void => {
        if (!this.acceptsRealtimeItem(item)) return
        this.#cacheUpsert(item)
        this.ngZone.run(() => {
          this.handleItemCreated(item)
          this.showSnackbar(Array.isArray(item) ? 'SNACKBAR.CREATED_PLURAL' : 'SNACKBAR.CREATED')
        })
      })
      .on('updated', (item: T): void => {
        if (!this.acceptsRealtimeItem(item)) return
        this.#cacheUpsert(item)
        this.ngZone.run(() => {
          this.handleItemUpdated(item)
          this.showSnackbar(Array.isArray(item) ? 'SNACKBAR.UPDATED_PLURAL' : 'SNACKBAR.UPDATED')
        })
      })
      .on('patched', (item: T): void => {
        if (!this.acceptsRealtimeItem(item)) return
        this.#cacheUpsert(item)
        this.ngZone.run(() => {
          this.handleItemUpdated(item)
          this.showSnackbar(Array.isArray(item) ? 'SNACKBAR.CHANGED_PLURAL' : 'SNACKBAR.CHANGED')
        })
      })
      .on('removed', (item: T): void => {
        if (!this.acceptsRealtimeItem(item)) return
        this.#cacheRemove(item)
        this.ngZone.run(() => {
          this.handleItemRemoved(item)
          this.showSnackbar(Array.isArray(item) ? 'SNACKBAR.DELETED_PLURAL' : 'SNACKBAR.DELETED')
        })
      })
  }

  /**
   * Defense-in-Depth-Filter: fragt den optionalen {@link REALTIME_SCOPE_GUARD},
   * ob das eingehende Event zum Scope des Clients gehoert. Ohne Guard (kein
   * Provider) werden alle Events akzeptiert.
   */
  private acceptsRealtimeItem(item: T): boolean {
    return this.scopeGuard?.shouldAccept(item) ?? true
  }

  /** Aktiver Cache-Store-Schlüssel — oder `null`, wenn der Cache für diesen Service inaktiv ist. */
  #cacheKey(): string | null {
    if (this.cachePolicy === 'none') return null
    if (!this.cacheStore?.isReady()) return null
    return this.cacheStoreName ?? this.serviceName
  }

  /**
   * Offline = Socket nicht (mehr) verbunden. Wichtig: Socket.IO PUFFERT Emits im
   * Disconnect (kein `throw`, der Call hängt unendlich) → cache-bewusste Reads dürfen
   * NICHT auf den Server-Call warten, sondern direkt aus dem Cache lesen. Nur
   * `authenticated`/`connected` gelten als online; disconnected/connecting/error = offline.
   */
  #isOffline(): boolean {
    const status = this.#connection?.connectionState().status
    if (!status) return false
    return status !== 'authenticated' && status !== 'connected'
  }

  /**
   * Beantwortet dieser Service Reads gerade aus dem Cache (Cache bereit **und** offline)?
   * Liest nur Signale, ist in einem `effect()` also reaktiv. Stammdaten-Services richten
   * daran ihren Auto-Load aus, statt an `isAuthenticated()` — ein Socket mit
   * Verbindungsfehler kann noch authentifiziert gelten und liest trotzdem aus dem Cache.
   */
  protected readsFromCache(): boolean {
    return this.#cacheKey() !== null && this.#isOffline()
  }

  /**
   * Zahl der Verbindungsabbrüche, siehe `ConnectionService.connectionLosses` (core#1718). Tolerant gelesen: Die Cloud
   * setzt am Token `ConnectionService` ihren eigenen Dienst ein (`useExisting`), der den Zähler nicht führt. Dort
   * bleibt er 0 und das Verhalten wie bisher.
   */
  protected connectionLosses(): number {
    return this.#connection?.connectionLosses?.() ?? 0
  }

  /** Cache-Liste lesen und die Query darauf anwenden (Parität zum Online-Read, core#649). */
  async #readCachedList(cacheKey: string, params: ExtendedParams): Promise<T[]> {
    const cached = ((await this.cacheStore?.readAll(cacheKey)) ?? []) as unknown as T[]
    return applyCachedQuery(cached, params?.query as Record<string, unknown> | undefined)
  }

  /** Anzahl der Cache-Einträge, die die Filter der Query erfüllen (ohne Paginierung). */
  async #countCached(cacheKey: string, query: Params['query']): Promise<number> {
    const cached = ((await this.cacheStore?.readAll(cacheKey)) ?? []) as unknown as T[]
    return filterCachedRecords(cached, query as Record<string, unknown> | undefined).length
  }

  #readParams<TParams extends Params>(params: TParams): TParams {
    return this.readsCarryPosOperatorToken ? (withPosOperatorToken(params) as TParams) : params
  }

  /** Schreibt ein Ergebnis/Event in den Cache (Upsert, fire-and-forget). Scope ist bereits geprüft. */
  #cacheUpsert(item: unknown): void {
    const cacheKey = this.#cacheKey()
    if (!cacheKey) return
    void this.cacheStore?.upsertMany(cacheKey, normalizeToRecords(item))
  }

  /** Entfernt ein Ergebnis/Event aus dem Cache (fire-and-forget). */
  #cacheRemove(item: unknown): void {
    const cacheKey = this.#cacheKey()
    if (!cacheKey) return
    for (const record of normalizeToRecords(item)) {
      void this.cacheStore?.removeOne(cacheKey, record._id)
    }
  }

  /** Zeigt eine übersetzte Erfolgsmeldung mit dem Entitätsnamen (Realtime-Ereignisse). */
  protected showSnackbar(messageKey: string): void {
    const entity = this.translate.instant(this.entityLabelKey)
    this.notifications.success(this.translate.instant(messageKey, { entity }))
  }

  protected generateUniqueId(): string {
    return Math.random().toString(36).substring(2, 9)
  }

  /** PRIVATE HELP METHODS to prevent the code in the socket listeners from becoming too large. */
  protected handleItemCreated(document: T | Array<T>): void {
    // Bsp.: Items in einem Subject/Signal updaten
    // ...
  }

  protected handleItemUpdated(document: T | Array<T>): void {
    // ...
  }

  protected handleItemRemoved(document: T | Array<T>): void {
    // ...
  }

  /**
   * Abstract method to load documents. This method should be implemented by subclasses
   * to define the specific logic for loading documents.
   *
   * @return {void} No return value.
   */
  protected abstract loadDocuments(): void

  /**
   * Handles the FileReader onLoad event when processing files.
   *
   * @param {FileReader} fileReader - The FileReader instance used to read the file.
   * @param {Observer<any>} observer - The observer to emit events based on the read operation.
   * @param {Object} context - Additional context and data related to the file reading process.
   * @param {string[]} context.errorMessages - An array to store error messages encountered during processing.
   * @param {string[]} context.warnMessages - An array to store warning messages encountered during processing.
   * @param {number} context.successCount - A counter for successfully processed items.
   * @param {boolean} context.multi - A flag indicating if the operation is handling multiple files.
   * @return {void} This method does not return a value.
   */
  protected abstract fileReaderOnLoad(
    fileReader: FileReader,
    observer: Observer<any>,
    context: {
      errorMessages: string[]
      warnMessages: string[]
      successCount: number
      multi: boolean
    },
  ): void

  /**
   * Detects the most frequently occurring delimiter in the provided sample text from a predefined set of delimiters.
   *
   * @param {string} sampleText - The text in which the delimiter is to be detected. The text is analyzed to determine
   *                              the frequency of specific delimiters.
   * @return {string} Returns the detected delimiter. Defaults to ';' if no other delimiters are found.
   */
  protected detectDelimiter(sampleText: string): string {
    const delimiters = [',', ';', '\t', '|']
    const delimiterCounts: { [key: string]: number } = {}

    delimiters.forEach(delimiter => {
      delimiterCounts[delimiter] = 0
      const regex = new RegExp(`\\${delimiter}`, 'g')
      const matches = sampleText.match(regex)
      delimiterCounts[delimiter] = matches ? matches.length : 0
    })

    // Finde den Delimiter mit den meisten Treffern
    let detectedDelimiter = ';' // Standardwert
    let maxCount = 0
    for (const delimiter of delimiters) {
      if (delimiterCounts[delimiter] > maxCount) {
        maxCount = delimiterCounts[delimiter]
        detectedDelimiter = delimiter
      }
    }

    return detectedDelimiter
  }

  /** PUBLIC METHODS **/
  /**
   * Retrieves data based on the provided parameters.
   *
   * @param {ExtendedParams} [params={}] - The parameters used to filter or modify the data retrieval.
   * @return {Promise<PaginatedOrArray<T>>} A promise that resolves to the retrieved data, which can be paginated or an array of items.
   */
  async find(params: ExtendedParams & ServerOnlyParams = {}): PaginatedOrArray<T> {
    const { serverOnly, ...serviceParams } = params
    const cacheKey = serverOnly ? null : this.#cacheKey()
    // Offline-Kurzschluss: Im Disconnect puffert Socket.IO den Emit (kein throw, der
    // find hängt unendlich) → direkt aus dem Cache lesen, statt nie aufzulösen.
    if (cacheKey && this.#isOffline()) {
      return this.#readCachedList(cacheKey, params)
    }
    try {
      // Das Token geht nur an den Server — der Cache-Filter oben und unten sieht die Query ohne.
      const result = await this.service.find(this.#readParams(serviceParams))
      this.#cacheUpsert(result)
      return result
    } catch (error: unknown) {
      // Offline-Fallback: bei Netzfehler aus dem Cache liefern statt zu werfen.
      if (cacheKey) {
        const cached = await this.#readCachedList(cacheKey, params)
        if (cached.length > 0) return cached
      }
      this.helper.handleError(this.serviceName, error)
      throw error
    }
  }

  /**
   * Retrieves a resource by its unique identifier.
   *
   * @param {Id} id - The unique identifier of the resource to be retrieved.
   * @param {Params} [params={}] - Optional parameters that may influence the retrieval process.
   * @return {Promise<T>} A promise that resolves to the resource of type T.
   */
  async get(id: Id, params: Params = {}): Promise<T> {
    const cacheKey = this.#cacheKey()
    // Offline-Kurzschluss (siehe find): nicht auf den hängenden Socket-get warten.
    if (cacheKey && this.#isOffline()) {
      const cached = await this.cacheStore?.get(cacheKey, String(id))
      if (cached) return cached as unknown as T
      throw new Error('OFFLINE_NOT_CACHED')
    }
    try {
      const result = await this.service.get(id, this.#readParams(params))
      if (result) this.#cacheUpsert(result)
      return result
    } catch (error: unknown) {
      const cached = cacheKey ? await this.cacheStore?.get(cacheKey, String(id)) : undefined
      if (cached) {
        return cached as unknown as T
      }
      this.helper.handleError(this.serviceName, error)
      throw error
    }
  }

  /**
   * Updates an existing resource with the specified data.
   *
   * @param {Id | null} id - The identifier of the resource to update. Pass `null` if the service supports multi-record updates.
   * @param {T} data - The data object to update the resource with.
   * @param {Params} [params={}] - Additional parameters to be sent with the update request.
   * @return {Promise<T | T[]>} A promise that resolves with the updated resource(s) or rejects with an error.
   */
  async update(id: Id | null, data: T, params: Params = {}): Promise<T | T[]> {
    // Schreibende Aufrufe tragen am POS das Bediener-Token (#619, ADR 0053).
    const result = await this.service.update(id, data, withPosOperatorToken(params)).catch((error: unknown) => {
      this.helper.handleError(this.serviceName, error)
      throw error
    })
    this.#cacheUpsert(result)
    return result
  }

  /**
   * Updates an existing resource or multiple resources with the given partial data.
   *
   * @param {Id | null} id - The identifier of the resource to patch. Use `null` to apply changes to multiple resources if supported.
   * @param {Partial<T>} data - The partial data to update the resource(s) with.
   * @param {Params} [params={}] - Additional parameters or query options to customize the patch operation.
   * @return {Promise<T | T[]>} A promise that resolves to the patched resource(s).
   */
  async patch(id: Id | Id[] | null, data: Partial<T>, params: Params & ExpectedErrorParams = {}): Promise<T | T[]> {
    const { isExpectedError, ...serviceParams } = params
    const result = await this.service.patch(id, data, withPosOperatorToken(serviceParams)).catch((error: unknown) => {
      if (!isExpectedError?.(error)) this.helper.handleError(this.serviceName, error)
      throw error
    })
    this.#cacheUpsert(result)
    return result
  }

  /**
   * Creates a new resource or multiple resources and handles any errors that may occur during creation.
   *
   * @param {T | T[]} data - The data representing the resource(s) to be created.
   * @param {Params} [params={}] - Additional parameters or query options to customize the patch operation.
   * @return {Promise<T | T[]>} A promise that resolves to the created resource(s).
   */
  async create(
    data: Omit<T, '_id' | 'locationId' | 'tenantId'> | Omit<T, '_id' | 'locationId' | 'tenantId'>[],
    params: Params & ExpectedErrorParams = {},
  ): Promise<T | T[]> {
    const { isExpectedError, ...serviceParams } = params
    const result = await this.service.create(data, withPosOperatorToken(serviceParams)).catch((error: unknown) => {
      if (!isExpectedError?.(error)) this.helper.handleError(this.serviceName, error)
      throw error
    })
    this.#cacheUpsert(result)
    return result
  }

  /**
   * Removes an existing resource or resources identified by the given ID.
   *
   * @param {Id|null} id - The ID of the resource to be removed. If null, this may remove multiple resources depending on the implementation.
   * @param {Params} [params={}] - Additional parameters that may be used during the removal operation.
   * @return {Promise<T|T[]>} A promise that resolves to the removed resource(s). The return type could be a single resource or an array of resources depending on the operation.
   */
  async remove(id: Id | null, params: Params = {}): Promise<T | T[]> {
    const result = await this.service.remove(id, withPosOperatorToken(params)).catch((error: unknown) => {
      this.helper.handleError(this.serviceName, error)
      throw error
    })
    this.#cacheRemove(result)
    return result
  }

  /**
   * Counts the total number of items available in the service using a query with a limit of 0.
   * The method retrieves the total count by querying the service and extracting the "total" from the resulting paginated response.
   *
   * @param {Params['query']} [query={}] - Optional query parameters to filter the count.
   * @return {Promise<number>} A promise that resolves with the total count of items.
   */
  async count(query: Params['query'] = {}, options: ServerOnlyParams = {}): Promise<number> {
    const cacheKey = options.serverOnly ? null : this.#cacheKey()
    // Offline-Kurzschluss (siehe find): Der Socket puffert den Emit, ohne ihn hing
    // `count` bis zum Reconnect — und mit ihm jeder Lader, der zuerst die Seitenzahl
    // ermittelt (core#649: offline keine Produktgruppen im Bestelldialog).
    if (cacheKey && this.#isOffline()) {
      return this.#countCached(cacheKey, query)
    }
    try {
      const result: Paginated<T> = await this.service.find(this.#readParams({ query: { ...query, $limit: 0 } }))
      return result.total
    } catch (error: unknown) {
      if (cacheKey) {
        const cached = await this.#countCached(cacheKey, query)
        if (cached > 0) return cached
      }
      throw error
    }
  }

  /**
   * Fetches the neighbouring documents based on the provided criteria.
   *
   * @param {Id} currentId - The identifier of the current item to find the neighbour for.
   * @param {Params['query']} [baseQuery={}] - The base query parameters used to filter items.
   * @param {string} [sortField='_id'] - The field used to sort items and locate the neighbour.
   * @param {boolean} [descending=true] - Determines the sorting order; true for descending, false for ascending.
   * @return {Promise<Id | null>} A promise that resolves to the neighbour's ID if found, otherwise null.
   */
  async fetchNeighbour(
    currentId: Id,
    baseQuery: Params['query'] = {},
    sortField = '_id',
    descending = true,
  ): Promise<Id | null> {
    const sortDirection: number = descending ? -1 : 1
    const cmp: string = descending ? '$lt' : '$gt'

    const query = {
      ...baseQuery,
      [sortField]: { [cmp]: currentId },
      $sort: { [sortField]: sortDirection },
      $limit: 1,
    }

    const response: Paginated<T> | T[] = await this.find({ query })
    const data: T[] = Array.isArray(response) ? response : response.data

    return (data[0] as any)?._id ?? null
  }

  /**
   * Creates a duplicate of the provided document, assigns a new unique identifier,
   * modifies its name to indicate that it's a duplicate, and saves it through the service.
   *
   * @param {T} document - The document to be duplicated. Must be an object inheriting from BaseDocument.
   * @return {Promise<T>} A promise resolving to the duplicated document.
   * @throws {Error} If the provided document is invalid or an issue occurs during duplication.
   */
  async duplicate<T extends BaseDocument>(document: T): Promise<T> {
    if (!document || typeof document !== 'object') {
      throw new Error('Invalid input: document is required and must be an object.')
    }

    try {
      const duplicate: T = cloneDeep(document)

      duplicate._id = this.generateUniqueId()
      duplicate.name = `${duplicate.name} (Duplikat)`

      return this.service.create(duplicate).catch((error: unknown) => {
        this.helper.handleError(this.serviceName, error)
        throw error
      })
    } catch (error) {
      this.notifications.error('Artikel konnte nicht dupliziert werden!')
      throw error // Re-throw the error after logging
    }
  }

  /**
   * Imports a file in SSV (semicolon-separated values) format and processes its contents.
   * This method reads the file and emits the result through an observable,
   * including the number of successfully processed entries, errors, and warnings.
   *
   * @param {File} file The input file to be processed in SSV format.
   * @param {boolean} [multi=true] A flag indicating if the file contains multiple entries to process. Defaults to true.
   * @return {Observable<any>} An observable that emits an object containing `successCount`, `errorMessages`, and `warnMessages`.
   */
  importSSV(file: File, multi = true): Observable<any> {
    return new Observable(observer => {
      const fileReader = new FileReader()
      const errorMessages: string[] = []
      const warnMessages: string[] = []
      const successCount = 0

      fileReader.onload = () => {
        this.fileReaderOnLoad(fileReader, observer, {
          errorMessages,
          warnMessages,
          successCount,
          multi,
        })
      }

      fileReader.onerror = () => {
        const error = 'Fehler beim Einlesen der Datei.'
        console.error(error)
        observer.next({
          successCount,
          errorMessages,
          warnMessages,
        })
        observer.complete()
      }

      fileReader.readAsText(file, 'UTF-8')
    })
  }
}
