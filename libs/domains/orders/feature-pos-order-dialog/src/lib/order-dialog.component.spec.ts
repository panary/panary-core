// JIT-Compiler zuerst laden: @angular/material ist partial-compiled; ohne Linker
// (kein analogjs-Plugin in dieser node-Vitest-Config) faellt Angular auf JIT zurueck.
import '@angular/compiler'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  ChangeDetectorRef,
  DestroyRef,
  Injector,
  runInInjectionContext,
  signal,
  ɵAfterRenderManager,
  ɵChangeDetectionScheduler,
  ɵEffectScheduler,
} from '@angular/core'
import { MatDialog } from '@angular/material/dialog'
import { NotificationService } from '@panary/shared/ui-notifications'
import { ALL_MODIFIERS_GROUP_ID } from './product-customize'
import { TranslateService } from '@ngx-translate/core'
import { of } from 'rxjs'

import { OrderCheckoutService, OrderInteractionService, OrderService } from '@panary/orders/data-access'
import { BusinessDayService } from '@panary/businessdays/data-access'
import { CorporateCustomerService } from '@panary/corporate-customers/data-access'
import { CLOSED_DAY_STATUS_TIMEOUT_MS } from '@panary/businessdays/feature-pos-closing-dialog'
import type { AppliedDiscount } from '@panary/orders/domain'
import { ProductGroupService } from '@panary/product-groups/data-access'
import { mergeActiveProducts, ProductService, removeProducts } from '@panary/products/data-access'
import type { ProductSchema } from '@panary/products/domain'
import { DiscountCodeService, DiscountService } from '@panary/discounts/data-access'
import type { Discount as ManagedDiscount } from '@panary/discounts/domain'
import { AuthService } from '@panary/auth/data-access'
import { DeviceOrderChannelService } from '@panary/devices/data-access'
import { PosHandednessService, UserService } from '@panary/users/data-access'
import { resolvePosHandedness } from '@panary/users/domain'
import { LocationService } from '@panary/locations/data-access'
import { PreOrderService } from '@panary/pre-orders/data-access'
import { ConnectionService, TenantSuspensionService } from '@panary/shared/data-access'
import { DeviceConfigService } from '@panary/shared/data-access-config'

import { KasseDraftRegistry } from './kasse-draft-registry'
import {
  LINE_DISCOUNT_BLOCKED_AMBIGUOUS,
  LINE_DISCOUNT_BLOCKED_NO_SELECTION,
  LINE_DISCOUNT_BLOCKED_STAFF_MEAL,
} from './line-discount'
import { OrderDialogComponent } from './order-dialog.component'
import { type PosLanguage, posInstant, posTranslateStub } from './pos-i18n.testing'
import { PROMO_CODE_BLOCKED_CLOUD_DIRECT, PROMO_CODE_BLOCKED_MANUAL, PROMO_CODE_BLOCKED_STAFF_MEAL } from './promo-code'

/**
 * Charakterisierungs-Specs der Rabatt- und Checkout-Verdrahtung (#231).
 *
 * Geprueft wird ausdruecklich **nicht** die Rabatt-Logik — die liegt in
 * `line-discount.ts` / `promo-code.ts` und hat dort eigene Specs. Hier steht die
 * Frage, ob die Komponente diese Extrakte an allen Stellen **aufruft**, an denen
 * sie es muss: Reset beim Loeschen, Gates vor dem Oeffnen der Picker, und der
 * Snapshot-Bau in `placeOrder`. Das faellt sonst erst am Bon auf.
 *
 * Aufbau wie `orders/data-access/.../order.service.spec.ts`: echte Instanz ohne
 * TestBed, alle `inject()`-Tokens als `useValue`-Mocks in einem eigenen Injector.
 * Kein TestBed, weil diese Lib mit `environment: 'node'` laeuft — TestBed braeuchte
 * jsdom plus Test-Environment-Setup, also mehr Gerüst als Tests (#231, ADR 0011).
 *
 * Alles je Test angelegt (`.claude/rules/code-style.md` §10): `setup()` erzeugt
 * Injector, Mocks und Aufzeichnungsobjekte pro Aufruf, nichts liegt im
 * `describe`-Scope.
 */

interface SetupOptions {
  /** Ergebnis von `discountService.activePosDiscounts()` — Quelle des zugewiesenen Personalessen-Rabatts. */
  activeDiscounts?: ManagedDiscount[]
  /** `staffMealDiscountId` des angemeldeten Benutzers. */
  staffMealDiscountId?: string
  /** Antwort auf `discountCodeService.redeem()` — Standard: Einloesung gelingt. */
  redeemResult?: Record<string, unknown>
  /** Produkte, aus denen `findProductById`/`findProductByExternalId` aufloesen (#273). */
  catalog?: ProductSchema[]
  /** `ConnectionService.connectionState().status` — Standard: online (`authenticated`). */
  connectionStatus?: string
  /** `ConnectionService.tier()` — Standard: Kasse am Edge (cloud#1429). */
  tier?: 'cloud-direct' | 'standalone' | 'edge-with-cloud' | 'unknown'
  /** `ConnectionService.cloudPaired()` — Standard: nicht gepairt, also kein Geschäftstag-Hinweis (core#1171). */
  cloudPaired?: boolean
  /** `ConnectionService.healthLoaded()` — Standard: Betriebsart bekannt. */
  healthLoaded?: boolean
  /** `ConnectionService.offlineModeActive()` — Standard: kein Offline-Override der Edge. */
  offlineModeActive?: boolean
  /** `posHandedness` des angemeldeten Mitarbeiters — fehlt es, gilt links (core#829). */
  posHandedness?: 'left' | 'right'
  /** `locationService.activeLocation` — Standard: Filiale schon geladen. Ein Signal spielt das Nachladen nach (core#868). */
  activeLocation?: () => unknown
  /**
   * `operationMode` der Filiale. Standard `orders-only`: Die bestehenden placeOrder-Specs prüfen den Weg ohne
   * Bezahlansicht; der Kassenbetrieb (`pos-cashier`) schaltet sie ein (core#831).
   */
  operationMode?: string
  /** Standard-Bestellart des Terminals (`DeviceOrderChannelService.channel`), Vorgabe: keine. */
  deviceOrderChannel?: 'pos' | 'telephone' | null
  /** Antwort von `OrderCheckoutService.payCash` — Standard: bezahlt. */
  payCashResult?: 'paid' | 'cash-session-declined' | 'failed' | 'timeout'
  /** Was `OrderService.createOrder` liefert — `null` spielt ein gescheitertes Anlegen nach. */
  createOrderResult?: number | null
  /** Die ersten n Aufrufe von `createOrder` scheitern (Netzfehler) — danach gilt `createOrderResult`. */
  createOrderFailures?: number
  /** Fehler je Aufruf von `createOrder` (Index = Aufruf); `undefined` an einer Stelle heißt: dieser Aufruf gelingt. */
  createOrderErrors?: unknown[]
  /** `createOrder` bleibt offen, bis der Test `releaseCreate()` ruft — spielt den Server-Roundtrip nach. */
  holdCreate?: boolean
  /** Die Ruhetag-Vorabfrage antwortet nie (Server ohne `getClosedDayStatus`, core#1216). */
  closedDayNeverAnswers?: boolean
  /** Antwort von `CorporateCustomerService.find` (core#1217) — ein `Error` spielt einen Ladefehler nach. */
  corporateCustomers?: Array<Record<string, unknown>> | { data: Array<Record<string, unknown>>; total: number } | Error
  /** Antworten der Reihe nach (mehrseitiges Laden); ersetzt `corporateCustomers`. */
  corporatePages?: Array<{ data: Array<Record<string, unknown>>; total: number }>
  /** Antwort der Ruhetag-Vorabfrage (#1133) — Standard: keine Freigabe nötig. Ein `Error` spielt Edge offline nach. */
  closedDayStatus?: Record<string, unknown> | Error
  /** Sprache des `TranslateService`-Stubs, gespeist aus den echten Sprachdateien (core#1598); Standard `de`. */
  language?: PosLanguage
}

const CURRENT_USER_ID = '018f0000-0000-7000-8000-000000000001'

/** Rabatt-Definition, wie sie die Cloud liefert (nur die im Snapshot benutzten Felder). */
const managedDiscount = (over: Partial<ManagedDiscount> = {}): ManagedDiscount =>
  ({
    _id: 'disc-20',
    name: '20 % Rabatt',
    valueType: 'percent',
    valuePercent: 20,
    valueCents: 0,
    isStaffMeal: false,
    ...over,
  }) as unknown as ManagedDiscount

/**
 * Produkt fuer `increaseLineItem`. `isMenu: true` macht daraus ein Bundle
 * (Legacy-Pfad in `BundleFlow.isBundleProduct`) — dort ist der Duplikat-Check
 * ausgesetzt, zwei Aufrufe ergeben also zwei Zeilen.
 */
/** Die eine Meldung nach dem Abschicken (core#1087) im deutschen Wortlaut der Sprachdatei. */
const ORDER_PLACED_MESSAGE = posInstant('de', 'ORDER_DIALOG.ORDER_PLACED')

const product = (id: string, over: Partial<ProductSchema> = {}): ProductSchema =>
  ({
    _id: id,
    externalId: `ext-${id}`,
    name: `Artikel ${id}`,
    price: 10,
    categoryIds: ['cat-1'],
    taxInside: 19,
    taxOutside: 7,
    ...over,
  }) as unknown as ProductSchema

function setup(options: SetupOptions = {}) {
  const createdOrders: Array<Record<string, unknown>> = []
  /** Zweites Argument von `createOrder` je Aufruf (`isExpectedError`, core#1351). */
  const createOptions: Array<{ isExpectedError?: (error: unknown) => boolean } | undefined> = []
  /** Aufrufe von `OrderService.refreshOrders` — nach dem Übernehmen einer vorhandenen Bestellung (core#1351). */
  const refreshCalls: number[] = []
  /** Aufrufe von `OrderCheckoutService.payCash` — die Bezahlansicht kassiert nur darüber (core#831). */
  const payCashCalls: Array<Record<string, unknown>> = []
  /** Offene `createOrder`-Aufrufe (`holdCreate`) — je Test eigene Liste (testing.md §10). */
  const heldCreates: Array<() => void> = []
  const redeemCalls: Array<Record<string, unknown>> = []
  const corporateFindCalls: Array<Record<string, unknown>> = []
  const openedDialogs: Array<{ data?: unknown; disableClose?: boolean }> = []
  /** Was der `closed`-Output gemeldet hat — die Route entscheidet daraus, wie es weitergeht (core#828). */
  const closeCalls: unknown[] = []
  const kasseDraft = new KasseDraftRegistry()
  /** Protokollierte Interaktionen (Abbruch u. a.) — `orderInteractionService.create`. */
  const interactions: Array<Record<string, unknown>> = []
  /** Echte Meldungsquelle (core#1026) — der einzige Meldeweg, der den Dialogschluss ueberlebt. */
  const notifications = new NotificationService()
  /** Was gemeldet wurde, in Aufrufreihenfolge. */
  const notices: Array<{ message: string; action?: string; sticky: boolean }> = []
  /** Die gezeigten Meldungen — `triggerAction()` spielt den Klick auf „Rueckgaengig" nach. */
  const noticeRefs: Array<{ triggerAction: () => void; readonly dismissed: boolean }> = []
  const notify = notifications.notify.bind(notifications)
  vi.spyOn(notifications, 'notify').mockImplementation((type, message, options) => {
    notices.push({ message, action: options?.action?.label, sticky: options?.sticky === true })
    const ref = notify(type, message, options)
    noticeRefs.push({
      triggerAction: () => notifications.runAction(ref.id),
      get dismissed() {
        return !notifications.notifications().some(n => n.id === ref.id)
      },
    })
    return ref
  })
  /** Was `matDialog.open()` als Auswahl zurueckgibt — pro Test gesetzt. */
  const dialogResult = { value: undefined as unknown }

  /** Standard-Bestellart des Terminals — pro Test per `deviceOrderChannel.set('telephone')` nachgezogen. */
  const deviceOrderChannel = signal<'pos' | 'telephone' | null>(options.deviceOrderChannel ?? null)

  /** Mandantensperre der Cloud (core#489) — pro Test per `suspended.set(true)` gesetzt. */
  const suspended = signal(false)

  /** Wahl im Avatar-Menü (core#833) — pro Test per `chosenHandedness.set('right')` gesetzt. */
  const chosenHandedness = signal<'left' | 'right' | undefined>(undefined)

  const currentUser = {
    _id: CURRENT_USER_ID,
    firstName: 'Anna',
    lastName: 'Alt',
    staffMealDiscountId: options.staffMealDiscountId,
    posHandedness: options.posHandedness,
  }

  const injector = Injector.create({
    providers: [
      {
        provide: OrderService,
        useValue: {
          productionTimes: [0, 5, 10],
          refreshOrders: () => refreshCalls.push(refreshCalls.length),
          createOrder: (payload: Record<string, unknown>, opts?: { isExpectedError?: (error: unknown) => boolean }) => {
            createdOrders.push(payload)
            createOptions.push(opts)
            const scripted = options.createOrderErrors?.[createdOrders.length - 1]
            if (scripted !== undefined) return Promise.reject(scripted)
            if (createdOrders.length <= (options.createOrderFailures ?? 0)) {
              return Promise.reject(new Error('Netz'))
            }
            const result = options.createOrderResult === undefined ? 0 : options.createOrderResult
            if (!options.holdCreate) return Promise.resolve(result)
            return new Promise(resolve => heldCreates.push(() => resolve(result)))
          },
        },
      },
      {
        provide: OrderCheckoutService,
        useValue: {
          payCash: (input: Record<string, unknown>) => {
            payCashCalls.push(input)
            return Promise.resolve(options.payCashResult ?? 'paid')
          },
        },
      },
      {
        provide: DiscountService,
        useValue: {
          loadActivePosDiscounts: () => Promise.resolve(),
          activePosDiscounts: () => options.activeDiscounts ?? [],
        },
      },
      {
        provide: DiscountCodeService,
        useValue: {
          redeem: (input: Record<string, unknown>) => {
            redeemCalls.push(input)
            return Promise.resolve(options.redeemResult ?? { ok: true, code: input['code'] })
          },
        },
      },
      {
        provide: AuthService,
        useValue: { user: () => currentUser, isAdmin: () => false, tenantId: () => 'tenant-1' },
      },
      {
        provide: UserService,
        useValue: { get: () => Promise.resolve(currentUser), currentUser: () => currentUser },
      },
      {
        provide: LocationService,
        useValue: {
          // Ohne aktive Filiale blockiert `blockingReason` die Kasse —
          // hier reicht die Minimalform, der Geschaeftstag spielt fuer Rabatte keine Rolle.
          activeLocation:
            options.activeLocation ??
            (() => ({ _id: 'loc-1', settings: {}, operationMode: options.operationMode ?? 'orders-only' })),
          currentBusinessDay: { businessDayId: 'bd-1', date: '2026-08-14' },
          // Spielt den lokalen Zeiger nach (core#1171), wenn der Test die Filiale als Signal übergibt.
          setCurrentBusinessDayLocally: (day: { _id?: unknown; date?: string }) => {
            const active = options.activeLocation as (() => unknown) & { set?: (value: unknown) => void }
            active?.set?.({
              ...(active() as object),
              currentBusinessDay: { businessDayId: String(day._id), date: day.date },
            })
          },
        },
      },
      {
        provide: ProductGroupService,
        useValue: {
          isLoaded: () => true,
          loadDocuments: () => Promise.resolve(),
          productGroups: signal([]),
          getProductGroupById: () => ({ name: 'Speisen' }),
        },
      },
      {
        provide: ProductService,
        useValue: {
          // „Alle Extras" im Sheet (#1085) liest die Modifier des Katalogs.
          extras: () => (options.catalog ?? []).filter(p => p.productType === 'MODIFIER'),
          // Schließen des Anpassen-Panels führt zurück ins Raster der Produktgruppe (#639).
          getProductsByGroupId: () => [],
          findProductById: (id: string) => (options.catalog ?? []).find(p => p._id === id),
          findProductByExternalId: (externalId: string) =>
            (options.catalog ?? []).find(p => p.externalId === externalId),
          // Ziffernblock-Suche nach Artikelnummer — im Test ohne Treffer (#795: Multiplikator).
          findProductsByIndex: () => [],
        },
      },
      {
        provide: MatDialog,
        useValue: {
          open: (_component: unknown, config?: { data?: unknown; disableClose?: boolean }) => {
            openedDialogs.push({ data: config?.data, disableClose: config?.disableClose })
            return { afterClosed: () => of(dialogResult.value) }
          },
        },
      },
      { provide: KasseDraftRegistry, useValue: kasseDraft },
      { provide: NotificationService, useValue: notifications },
      {
        provide: OrderInteractionService,
        useValue: {
          create: (payload: Record<string, unknown>) => {
            interactions.push(payload)
            return Promise.resolve()
          },
        },
      },
      { provide: PreOrderService, useValue: {} },
      {
        provide: CorporateCustomerService,
        useValue: {
          find: async (params: Record<string, unknown>) => {
            corporateFindCalls.push(params)
            if (options.corporatePages) {
              const page = options.corporatePages[corporateFindCalls.length - 1]
              if (!page) throw new Error('Seite nicht verfügbar')
              return page
            }
            if (options.corporateCustomers instanceof Error) throw options.corporateCustomers
            return options.corporateCustomers ?? []
          },
        },
      },
      {
        provide: BusinessDayService,
        useValue: {
          getClosedDayStatus: async () => {
            if (options.closedDayNeverAnswers) return new Promise<never>(() => undefined)
            if (options.closedDayStatus instanceof Error) throw options.closedDayStatus
            return (
              options.closedDayStatus ?? {
                approvalRequired: false,
                state: 'open',
                date: '',
                policy: 'manager-approval',
              }
            )
          },
        },
      },
      { provide: DeviceConfigService, useValue: {} },
      {
        provide: ConnectionService,
        useValue: {
          systemMode: () => 'connected',
          tier: () => options.tier ?? 'edge-with-cloud',
          healthLoaded: () => options.healthLoaded ?? true,
          cloudPaired: () => options.cloudPaired ?? false,
          offlineModeActive: () => options.offlineModeActive ?? false,
          connectionState: () => ({ status: options.connectionStatus ?? 'authenticated' }),
        },
      },
      { provide: TenantSuspensionService, useValue: { suspended } },
      {
        provide: DeviceOrderChannelService,
        useValue: { channel: deviceOrderChannel.asReadonly() },
      },
      {
        provide: PosHandednessService,
        useValue: { effective: (user: unknown) => chosenHandedness() ?? resolvePosHandedness(user as never) },
      },
      { provide: TranslateService, useValue: posTranslateStub(options.language) },
      // Ausserhalb einer gerenderten Komponente gibt es keinen echten
      // ChangeDetectorRef — markForCheck ist hier ohne Wirkung und ohne Belang.
      { provide: ChangeDetectorRef, useValue: { markForCheck: () => undefined, detectChanges: () => undefined } },
      // Der `effect()` im Konstruktor beobachtet die Produktgruppen-Sichtbarkeit und
      // braucht die Scheduler des Framework-Injectors, die ein `Injector.create` nicht
      // mitbringt (NG0201). Die Stubs halten den Effect ruhig: Er wird angelegt, aber
      // nie ausgefuehrt — die Rabatt-Verdrahtung haengt nicht an ihm.
      { provide: ɵChangeDetectionScheduler, useValue: { notify: () => undefined } },
      {
        provide: ɵEffectScheduler,
        useValue: { add: () => undefined, schedule: () => undefined, remove: () => undefined },
      },
      // `afterRenderEffect` (Warenkorb-Scroll, core#1047) meldet sich beim AfterRenderManager an — derselbe Fall wie
      // die Scheduler oben: angelegt, nie ausgefuehrt, weil hier nichts rendert.
      {
        provide: ɵAfterRenderManager,
        useValue: { impl: { register: () => undefined, unregister: () => undefined }, execute: () => undefined },
      },
      { provide: DestroyRef, useValue: { onDestroy: () => () => undefined } },
    ],
  })

  // Direkt instanziieren statt `createComponent` (Muster: device-assignment.spec):
  // geprueft wird die Verdrahtung, nicht das Rendering. `private`/`protected` sind
  // nur TS-Sichtbarkeiten; zur Laufzeit sind die Member da.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const component = runInInjectionContext(injector, () => new OrderDialogComponent()) as any
  component.closed.subscribe((reason: unknown) => closeCalls.push(reason))

  return {
    component,
    createdOrders,
    createOptions,
    refreshCalls,
    payCashCalls,
    releaseCreate: () => heldCreates.splice(0).forEach(release => release()),
    redeemCalls,
    corporateFindCalls,
    openedDialogs,
    closeCalls,
    kasseDraft,
    interactions,
    notices,
    noticeRefs,
    dialogResult,
    suspended,
    chosenHandedness,
    deviceOrderChannel,
  }
}

/** Legt `count` Zeilen desselben Bundle-Produkts an und gibt die `_id`s zurueck. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function addBundleLines(component: any, count: number, id = 'p-menu'): string[] {
  for (let i = 0; i < count; i++) component['increaseLineItem'](product(id, { isMenu: true } as never))
  return component['lineItems'].map((l: { _id: string }) => l._id)
}

/**
 * Setzt einen Positionsrabatt auf die Zeile an `index`.
 *
 * Die Zeilen-ID wird gelesen, nicht geraten: Seit #230 ist sie eine `uuidv7` und
 * nicht mehr die Produkt-ID, unter der ein Test sie vorher direkt ablegen konnte.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function discountLine(component: any, index: number, discount: ManagedDiscount = managedDiscount()): string {
  const id = component['lineItems'][index]._id as string
  component['lineDiscounts'].update((current: Record<string, ManagedDiscount>) => ({ ...current, [id]: discount }))
  return id
}

describe('OrderDialog — Reset-Pfade der Positionsrabatte', () => {
  it('deleteOrder() raeumt manuellen Rabatt, Code UND Positionsrabatte weg', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.selectedManualDiscount.set(managedDiscount())
    component.appliedCodeDiscount.set({ ok: true, code: 'SOMMER' })
    discountLine(component, 0)

    component.deleteOrder()

    expect(component.selectedManualDiscount()).toBeNull()
    expect(component.appliedCodeDiscount()).toBeNull()
    expect(component.lineDiscounts()).toEqual({})
  })

  it('der Funktionsknopf „Bestellung leeren" setzt Rabatt, Code und Positionsrabatte zurueck (core#734)', () => {
    const { component, dialogResult } = setup()
    dialogResult.value = true // Rückfrage seit #795 bestätigt
    component.increaseLineItem(product('p-1'))
    component.selectedManualDiscount.set(managedDiscount())
    component.appliedCodeDiscount.set({ ok: true, code: 'SOMMER' })
    discountLine(component, 0)

    component.setDeleteSubbuttons()
    const button = component.functionButtons.find((b: { _id?: string }) => b._id === 'deleteOrder') as
      { callback?: () => unknown } | undefined
    button?.callback?.()

    expect(component.lineItems).toEqual([])
    expect(component.selectedManualDiscount()).toBeNull()
    expect(component.appliedCodeDiscount()).toBeNull()
    expect(component.lineDiscounts()).toEqual({})
  })

  it('deleteSelection() nimmt die Zeile UND ihren Rabatt mit', () => {
    // Bis #269 tat das `decreaseQuantity()` bei Menge 1 — Loeschen und Verringern
    // teilten sich ein Ziel. Der Loesch-Pfad liegt jetzt allein hier (ADR 0034).
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    discountLine(component, 0)
    component.selectProduct(0)

    component.deleteSelection()

    expect(component.lineItems).toHaveLength(0)
    expect(component.lineDiscounts()).toEqual({})
  })

  it('decreaseSelectedQuantity() laesst den Rabatt stehen, solange die Zeile bleibt', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-1')) // Duplikat-Check erhoeht die Menge
    const id = discountLine(component, 0)
    component.selectProduct(0)

    component.decreaseSelectedQuantity()

    expect(component.lineItems).toHaveLength(1)
    expect(component.lineItems[0].amount).toBe(1)
    expect(component.lineDiscounts()[id]).toBeDefined()
  })

  it('decreaseLineItem() raeumt den Rabatt der geloeschten Zeile weg', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))
    discountLine(component, 0)
    const bleibt = discountLine(component, 1)
    component.selectProduct(0)

    component.decreaseLineItem()

    expect(component.lineDiscounts()).toEqual({ [bleibt]: expect.anything() })
  })

  it('decreaseCombination() raeumt die Rabatte aller Zeilen der Kombination weg', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))
    discountLine(component, 0)
    discountLine(component, 1)
    component.combineAllArticles()
    component['_selectedCombinationIndex'] = [0, null]

    component.decreaseCombination()

    expect(component.lineItems).toHaveLength(0)
    expect(component.lineDiscounts()).toEqual({})
  })

  it('der geloeschte Artikel bringt seinen Rabatt beim Neuanlegen NICHT zurueck', () => {
    // Die Zeilen-`_id` ist die Produkt-ID (#230) — ohne das Wegraeumen beim Loeschen
    // traefe der alte Rabatt die neue Zeile, ohne dass ihn jemand gesetzt hat.
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    discountLine(component, 0)
    component.selectProduct(0)
    component.deleteSelection()

    component.increaseLineItem(product('p-1'))

    expect(component.lineDiscounts()).toEqual({})
    expect(component.lineDiscountOf(component.lineItems[0])).toBeUndefined()
  })
})

/**
 * Mengensteuerung und Loeschen laufen seit #269 ueber die Funktionsleiste (Spalte 2)
 * und wirken auf die Markierung (ADR 0034). Geprueft wird die Verdrahtung: was die
 * Tasten bei welcher Markierung tun, wann sie deaktiviert sind, und dass „Rueckgaengig"
 * alle drei Wirkungen des Loeschens zuruecknimmt — Zeile, Positionsrabatt UND das
 * `item-delete`-Ereignis. Letzteres ist nur ueber `placeOrder` sichtbar (`#`-Feld).
 */
describe('OrderDialog — Funktionsleiste: Menge und Loeschen auf die Markierung (#269)', () => {
  it('ohne Markierung sind alle drei Tasten deaktiviert und die Methoden No-Ops', () => {
    const { component, notices } = setup()
    component.increaseLineItem(product('p-1'))

    expect(component.canMutateSelection()).toBe(false)
    expect(component.canDecreaseSelection()).toBe(false)

    component.increaseSelectedQuantity()
    component.decreaseSelectedQuantity()
    component.deleteSelection()

    expect(component.lineItems).toHaveLength(1)
    expect(component.lineItems[0].amount).toBe(1)
    expect(notices).toHaveLength(0)
  })

  it('+ auf die markierte Zeile erhoeht die Menge und bietet „Rueckgaengig" an', () => {
    const { component, notices, noticeRefs } = setup()
    component.increaseLineItem(product('p-1'))
    component.selectProduct(0)

    component.increaseSelectedQuantity()

    expect(component.lineItems[0].amount).toBe(2)
    expect(notices).toEqual([{ message: 'Menge: 2× Artikel p-1', action: 'Rückgängig', sticky: false }])

    noticeRefs[0].triggerAction()

    expect(component.lineItems[0].amount).toBe(1)
  })

  it('ein verfallenes „Rueckgaengig" tut nichts mehr', () => {
    // Zwei Faelle: ein neueres Angebot loest das aeltere ab, und nach dem Leeren
    // des Warenkorbs (placeOrder ruft deleteOrder) darf nichts zurueckkommen.
    const { component, noticeRefs } = setup()
    component.increaseLineItem(product('p-1'))
    component.selectProduct(0)
    component.increaseSelectedQuantity() // -> 2
    component.increaseSelectedQuantity() // -> 3

    noticeRefs[0].triggerAction() // das aeltere Angebot

    expect(component.lineItems[0].amount).toBe(3)

    component.deleteOrder()
    noticeRefs[1].triggerAction()

    expect(component.lineItems).toHaveLength(0)
  })

  it('ein neues „Rueckgaengig" schliesst das aeltere — es steht hoechstens eines (core#1026)', () => {
    const { component, noticeRefs } = setup()
    component.increaseLineItem(product('p-1'))
    component.selectProduct(0)
    component.increaseSelectedQuantity() // -> 2
    component.increaseSelectedQuantity() // -> 3

    expect(noticeRefs.map(ref => ref.dismissed)).toEqual([true, false])
  })

  it('Minus bei Menge 1 ist deaktiviert und loescht NICHT', () => {
    const { component, notices } = setup()
    component.increaseLineItem(product('p-1'))
    component.selectProduct(0)

    expect(component.canMutateSelection()).toBe(true)
    expect(component.canDecreaseSelection()).toBe(false)

    component.decreaseSelectedQuantity()

    expect(component.lineItems).toHaveLength(1)
    expect(component.lineItems[0].amount).toBe(1)
    expect(notices).toHaveLength(0)
  })

  it('„Rueckgaengig" nach dem Loeschen bringt die Zeile MIT Rabatt zurueck und nimmt das item-delete mit', async () => {
    const { component, createdOrders, noticeRefs } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))
    const id = discountLine(component, 0)
    component.selectProduct(0)

    component.deleteSelection()

    expect(component.lineItems.map((l: { name: string }) => l.name)).toEqual(['Artikel p-2'])
    expect(component.lineDiscounts()).toEqual({})

    noticeRefs[0].triggerAction()

    // An der alten Stelle, nicht hinten angehaengt.
    expect(component.lineItems.map((l: { name: string }) => l.name)).toEqual(['Artikel p-1', 'Artikel p-2'])
    expect(component.lineItems[0]._id).toBe(id)
    expect(component.lineDiscounts()[id]).toBeDefined()

    await component.placeOrder()

    // Sonst zaehlte die Auswertung ein Storno, das nie stattfand.
    expect(createdOrders[0]['orderInteractions']).toEqual([])
  })

  it('ein NICHT zurueckgenommenes Loeschen hinterlaesst genau ein item-delete', async () => {
    const { component, createdOrders } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-1')) // Menge 2
    component.selectProduct(0)

    component.deleteSelection()
    await component.placeOrder()

    const interactions = createdOrders[0]['orderInteractions'] as Array<Record<string, unknown>>
    expect(interactions.map(i => [i['type'], i['productId'], i['deletedQuantity']])).toEqual([
      ['item-delete', 'ext-p-1', 2],
    ])
  })

  it('markierte Kombination: + wirkt auf alle Positionen, Loeschen entfernt sie ganz', () => {
    const { component, noticeRefs } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))
    component.combineAllArticles()
    component.toggleCombinationSelection(0)

    component.increaseSelectedQuantity()

    expect(component.lineItems.map((l: { amount: number }) => l.amount)).toEqual([2, 2])

    component.deleteSelection()

    expect(component.lineItems).toHaveLength(0)

    noticeRefs[1].triggerAction()

    expect(component.lineItems).toHaveLength(2)
    expect(component.combinations).toHaveLength(1)
  })

  it('Kombination mit gemischten Mengen: Minus ist gesperrt, statt eine Position zu loeschen', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-1')) // Menge 2
    component.increaseLineItem(product('p-2')) // Menge 1
    component.combineAllArticles()
    component.toggleCombinationSelection(0)

    expect(component.canDecreaseSelection()).toBe(false)

    component.decreaseSelectedQuantity()

    expect(component.lineItems.map((l: { amount: number }) => l.amount)).toEqual([2, 1])
  })

  it('markierte Position IN der Kombination: Tasten wirken nur auf sie', () => {
    const { component, noticeRefs } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))
    component.combineAllArticles()
    component['_selectedCombinationIndex'] = [0, 1]

    component.increaseSelectedQuantity()

    expect(component.lineItems.map((l: { amount: number }) => l.amount)).toEqual([1, 2])

    component.deleteSelection()

    // Die auf eine Position geschrumpfte Kombination ist aufgeloest …
    expect(component.lineItems.map((l: { name: string }) => l.name)).toEqual(['Artikel p-1'])
    expect(component.combinations).toHaveLength(0)
    expect(component.lineItems[0].bundleNumber).toBeNull()

    noticeRefs[1].triggerAction()

    // … und nach „Rueckgaengig" wieder da, mit beiden Positionen.
    expect(component.combinations).toHaveLength(1)
    expect(component.combinations[0].map((l: { name: string }) => l.name)).toEqual(['Artikel p-1', 'Artikel p-2'])
  })

  it('der Header-Tap markiert die ganze Kombination, auch von einer Position aus; der zweite hebt sie auf (#795)', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))
    component.combineAllArticles()
    component['_selectedCombinationIndex'] = [0, 1]

    component.toggleCombinationSelection(0)

    // Bis #795 hob der Tap hier die Markierung auf — am Gerät sah das aus, als täte
    // der Kopf nichts.
    expect(component.selectedCombinationIndex).toEqual([0, null])
    expect(component.canMutateSelection()).toBe(true)

    const vorher = component.functionButtons
    component.toggleCombinationSelection(0)

    expect(component.selectedCombinationIndex).toEqual([null, null])
    // Seit core#829 räumt das Aufheben nichts ab: Raster und Funktionstasten bleiben stehen.
    expect(component.functionButtons).toBe(vorher)
  })

  it('decreaseLineItem() (ABBRUCH im Bundle-Flow) entfernt auch eine Position in der Kombination', () => {
    // Bis #269 spleisste der Pfad in eine Wegwerf-Kopie von `getCombinations` — die
    // Zeile blieb still im Warenkorb, nur das item-delete wurde geschrieben.
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))
    component.increaseLineItem(product('p-3'))
    component.combineAllArticles()
    component['_selectedCombinationIndex'] = [0, 1]

    component.decreaseLineItem()

    expect(component.lineItems.map((l: { name: string }) => l.name)).toEqual(['Artikel p-1', 'Artikel p-3'])
    expect(component.combinations).toHaveLength(1)
    expect(component.selectedCombinationIndex).toEqual([0, null])
  })
})

/**
 * Kacheltap bei markierter Kombination (#271). Bis dahin pushte `increaseLineItem`
 * in die Wegwerf-Kopie aus `getCombinations` — der Artikel war danach nirgends,
 * gemessen am 2026-09-12: drei Taps, zwei Zeilen. Geprueft wird, dass die Zeile in
 * `#lineItems` landet, die `bundleNumber` der Kombination traegt, und dass der
 * Bundle-Flow in der Kombination auf der tatsaechlich angelegten Zeile arbeitet.
 */
describe('OrderDialog — Kacheltap bei markierter Kombination (#271)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function combinedPair(component: any): void {
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))
    component.combineAllArticles()
    component.toggleCombinationSelection(0)
  }

  it('der Artikel wird Position der markierten Kombination', () => {
    const { component } = setup()
    combinedPair(component)

    component.increaseLineItem(product('p-3'))

    expect(component.lineItems.map((l: { name: string }) => l.name)).toEqual([
      'Artikel p-1',
      'Artikel p-2',
      'Artikel p-3',
    ])
    expect(component.combinations[0].map((l: { name: string }) => l.name)).toEqual([
      'Artikel p-1',
      'Artikel p-2',
      'Artikel p-3',
    ])
    expect(component.lineItems[2].bundleNumber).toBe(component.lineItems[0].bundleNumber)
    // Die Kombination bleibt markiert — der naechste Tap legt dort weiter ab.
    expect(component.selectedCombinationIndex).toEqual([0, null])
  })

  it('derselbe Artikel nochmal erhoeht die Menge IN der Kombination statt eine zweite Zeile anzulegen', () => {
    const { component } = setup()
    combinedPair(component)

    component.increaseLineItem(product('p-1'))

    expect(component.lineItems).toHaveLength(2)
    expect(component.lineItems[0].amount).toBe(2)
  })

  it('eine gleiche Zeile AUSSERHALB der Kombination zaehlt nicht als Duplikat', () => {
    // Die Pommes neben dem Menue sind nicht die Pommes im Menue.
    const { component } = setup()
    component.increaseLineItem(product('p-3'))
    combinedPair(component) // kombiniert ALLE drei — deshalb erst p-3 wieder herausloesen:
    component['_selectedCombinationIndex'] = [0, 0]
    component.deleteSelection()
    component.increaseLineItem(product('p-3')) // ohne Markierung: normale Zeile
    component.toggleCombinationSelection(0)

    component.increaseLineItem(product('p-3'))

    const rows = component.lineItems.map((l: { name: string; amount: number; bundleNumber: unknown }) => [
      l.name,
      l.amount,
      l.bundleNumber !== null,
    ])
    expect(rows).toEqual([
      ['Artikel p-1', 1, true],
      ['Artikel p-2', 1, true],
      ['Artikel p-3', 1, false],
      ['Artikel p-3', 1, true],
    ])
  })

  it('ein Bundle-Produkt in der Kombination startet den Flow auf der angelegten Zeile', () => {
    const { component } = setup()
    combinedPair(component)
    const menu = product('p-menu', {
      productType: 'BUNDLE',
      optionGroups: [{ id: 'og-1', name: 'Beilage', minSelections: 1, maxSelections: 1, options: [] }],
    } as never)

    component.increaseLineItem(menu)

    expect(component['_isBlocked']).toBe(true)
    expect(component.selectedCombinationIndex).toEqual([0, 2])
    expect(component['getCurrentSelectedLineItem']()?.name).toBe('Artikel p-menu')
    expect(component.lineItems[2].bundleNumber).toBe(component.lineItems[0].bundleNumber)

    // ABBRUCH-Pfad: die Zeile geht wieder, die Kombination bleibt.
    component.decreaseLineItem()

    expect(component.lineItems.map((l: { name: string }) => l.name)).toEqual(['Artikel p-1', 'Artikel p-2'])
    expect(component.combinations).toHaveLength(1)
  })

  it('eine Markierung auf eine Kombination, die es nicht mehr gibt, faellt auf den Normalmodus zurueck', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component['_selectedCombinationIndex'] = [4, null]

    component.increaseLineItem(product('p-2'))

    expect(component.lineItems.map((l: { name: string; bundleNumber: unknown }) => [l.name, l.bundleNumber])).toEqual([
      ['Artikel p-1', null],
      ['Artikel p-2', null],
    ])
    expect(component.selectedCombinationIndex).toEqual([null, null])
  })
})

/**
 * Extras-Tap ohne stillen Rueckweg (#273). Kundenmeldung 2026-09-12: Tap auf „Mayo"
 * tat nichts und sagte nichts — `increaseExtra` kehrte bei einem Produkt ohne
 * `productType: MODIFIER` wortlos zurueck, obwohl die Optionsgruppe die Kachel
 * zeigt. Geprueft wird, dass jeder Tap ein sichtbares Ergebnis hat: Buchung oder
 * Begruendung (dieselbe Regel wie ADR 0034, vgl. #269/#271).
 */
describe('OrderDialog — Extras-Tap meldet statt still zurueckzukehren (#273)', () => {
  /** Produkt einer Optionsgruppe — `productType` steuert, ob es als Extra buchbar ist. */
  const extraProduct = (id: string, over: Partial<ProductSchema> = {}): ProductSchema =>
    product(id, { productType: 'MODIFIER', price: 0.5, ...over } as Partial<ProductSchema>)

  it('Tap auf ein Produkt, das kein Modifier ist, bucht nichts und nennt den Produkttyp', () => {
    const { component } = setup()
    component.increaseLineItem(product('pommes'))
    component.selectProduct(0)

    component.increaseExtra(extraProduct('mayo', { name: 'Mayo', productType: 'PRODUCT' }))

    expect(component.lineItems[0].modifiers).toEqual([])
    expect(component.infoBoxText).toBe(
      '„Mayo" ist kein Extra (Produkttyp: PRODUCT): im Admin den Produkttyp auf „Extra“ stellen',
    )
    expect(component.notice()?.tone).toBe('danger')
  })

  it('ein fehlendes `productType` steht als „fehlt" in der Meldung', () => {
    // Genau der Fall aus der Kundenmeldung: Der Cloud-CSV-Import ohne Typ-Spalte
    // laesst das Feld leer bzw. setzt PRODUCT — beides ist am Geraet unbedienbar.
    const { component } = setup()
    component.increaseLineItem(product('pommes'))
    component.selectProduct(0)

    component.increaseExtra(extraProduct('mayo', { name: 'Mayo', productType: undefined }))

    expect(component.infoBoxText).toBe(
      '„Mayo" ist kein Extra (Produkttyp: fehlt): im Admin den Produkttyp auf „Extra“ stellen',
    )
  })

  it('ohne markierte Zeile meldet der Tap die fehlende Markierung', () => {
    // Das Extras-Raster kann stehenbleiben, waehrend die Markierung schon weg ist.
    const { component } = setup()
    component.increaseLineItem(product('pommes'))

    component.increaseExtra(extraProduct('mayo', { name: 'Mayo' }))

    expect(component.lineItems[0].modifiers).toEqual([])
    expect(component.infoBoxText).toBe('Erst eine Position im Warenkorb antippen')
    expect(component.notice()?.tone).toBe('danger')
  })

  it('der Gutfall bucht unveraendert unter die markierte Zeile', () => {
    const { component } = setup()
    component.increaseLineItem(product('pommes'))
    component.selectProduct(0)

    component.increaseExtra(extraProduct('mayo', { name: 'Mayo' }))

    expect(component.lineItems[0].modifiers).toHaveLength(1)
    expect(component.lineItems[0].modifiers[0]).toMatchObject({ name: 'Mayo', amount: 1 })
  })

  it('Minus: derselbe Tap meldet dasselbe und legt keine „ohne"-Zeile an', () => {
    const { component } = setup()
    component.increaseLineItem(product('pommes'))
    component.selectProduct(0)

    component.decreaseExtra(extraProduct('mayo', { name: 'Mayo', productType: 'PRODUCT' }))

    expect(component.lineItems[0].modifiers).toEqual([])
    expect(component.infoBoxText).toBe(
      '„Mayo" ist kein Extra (Produkttyp: PRODUCT): im Admin den Produkttyp auf „Extra“ stellen',
    )
  })

  it('Minus akzeptiert Legacy-Extras genauso wie Plus', () => {
    // Vor #273 pruefte `decreaseExtra` ohne die Legacy-Flags: Ein Alt-Katalog-Extra
    // liess sich hinzufuegen, aber nicht abwaehlen — und haette faelschlich
    // „ist kein Extra" gemeldet ueber eine Kachel, die im PLUS-Modus funktioniert.
    // Seit #639 nimmt Minus nur Gebuchtes zurueck, einen OHNE-Marker legt es nicht mehr an.
    const { component } = setup()
    component.increaseLineItem(product('pommes'))
    component.selectProduct(0)
    const mayo = () =>
      extraProduct('mayo', { name: 'Mayo', productType: undefined, isExtra: true } as Partial<ProductSchema>)

    component.increaseExtra(mayo())
    component.decreaseExtra(mayo())

    expect(component.lineItems[0].modifiers).toEqual([])
    expect(component.infoBoxText).not.toContain('ist kein Extra')
  })

  it('das Anpassen-Sheet kennzeichnet falsch typisierte Optionen, bevor jemand tippt', () => {
    const mayo = product('mayo', { name: 'Mayo', productType: 'PRODUCT' } as Partial<ProductSchema>)
    const ketchup = product('ketchup', { name: 'Ketchup', productType: 'MODIFIER' } as Partial<ProductSchema>)
    const pommes = product('pommes', {
      optionGroups: [
        {
          id: 'group-1',
          name: 'Dips',
          minSelections: 0,
          maxSelections: 2,
          freeQuantity: 0,
          options: [{ productId: 'mayo' }, { productId: 'ketchup' }],
        },
      ],
    } as unknown as Partial<ProductSchema>)
    const { component } = setup({ catalog: [pommes, mayo, ketchup] })
    component.increaseLineItem(pommes)

    // Das frühere Extras-Raster gibt es seit #1085 nicht mehr — die Kennzeichnung trägt allein das Sheet.
    component.selectProduct(0)
    expect(
      component
        .customizeModel()
        ?.groups[0].options.map((o: { name: string; isModifier: boolean }) => [o.name, o.isModifier]),
    ).toEqual([
      ['Mayo', false],
      ['Ketchup', true],
    ])
  })
})

describe('OrderDialog — Zeilen-Identitaet (#230)', () => {
  it('jede Zeile bekommt eine eigene ID, nicht die des Produkts', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))

    const line = component.lineItems[0]
    expect(line._id).not.toBe('p-1')
    // Die Produkt-Identitaet steht weiterhin auf der Zeile — sie traegt jetzt nur
    // ein anderes Feld.
    expect(line.externalId).toBe('ext-p-1')
  })

  it('derselbe Nicht-Bundle-Artikel zweimal erhoeht die Menge statt eine zweite Zeile anzulegen', () => {
    // Bestandsverhalten, das die ID-Umstellung NICHT aendern darf: Der Duplikat-Check
    // laeuft seit #230 ueber `externalId` statt ueber `_id`.
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-1'))

    expect(component.lineItems).toHaveLength(1)
    expect(component.lineItems[0].amount).toBe(2)
  })

  it('zwei verschiedene Artikel bleiben zwei Zeilen', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))

    expect(component.lineItems).toHaveLength(2)
  })

  it('Artikel ohne externalId fallen NICHT zu einer Zeile zusammen', () => {
    // Das Schema erlaubt `externalId: null`; `increaseLineItem` macht daraus `''`.
    // Ohne die Leer-Absicherung im Duplikat-Check haetten alle Alt-Produkte denselben
    // Schluessel und der Warenkorb fiele zu einer einzigen Zeile zusammen.
    const { component } = setup()
    component.increaseLineItem(product('p-1', { externalId: null } as never))
    component.increaseLineItem(product('p-2', { externalId: null } as never))

    expect(component.lineItems).toHaveLength(2)
    expect(component.lineItems[0]._id).not.toBe(component.lineItems[1]._id)
  })

  it('isMenuComplete() loest das Produkt weiterhin auf — ueber externalId', () => {
    // Die Menue-Vollstaendigkeit faerbt die Zeile im Warenkorb rot. Sie loeste das
    // Produkt ueber `lineItem._id` auf; nach #230 findet der Katalog darunter nichts
    // mehr. Hier zaehlt, DASS der Lookup die Zeile trifft — die Legacy-Flags dahinter
    // (`isMenuSideDish`/`isMenuDrink`) stehen nicht mehr im ProductSchema, siehe PR.
    const gefunden: string[] = []
    const { component } = setup()
    component['productService'].findProductByExternalId = (ext: string) => {
      gefunden.push(ext)
      return { isMenuSideDish: true } as never
    }
    component.increaseLineItem(product('p-menu', { isMenu: true } as never))

    expect(component.isMenuComplete(component.lineItems[0])).toBe(false)
    expect(gefunden).toEqual(['ext-p-menu'])
  })

  it('die Mehrdeutigkeits-Sperre aus #179 feuert im Normalbetrieb nicht mehr', () => {
    // Sie bleibt als Rueckfallsicherung stehen (Bestands-Orders, kuenftige Regressionen),
    // darf aber keinen regulaeren Vorgang mehr blockieren.
    const { component } = setup()
    addBundleLines(component, 3)

    for (let i = 0; i < 3; i++) {
      component.selectProduct(i)
      expect(component.canApplyLineDiscount()).toBe(true)
    }
    expect(new Set(component.lineItems.map((l: { _id: string }) => l._id)).size).toBe(3)
  })
})

describe('OrderDialog — Gate-Verdrahtung der Rabatt-Picker', () => {
  it('canApplyLineDiscount() ist bei Personalessen gesperrt', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.selectProduct(0)
    component.setAsStaffMealOrder()

    expect(component.canApplyLineDiscount()).toBe(false)
  })

  it('canApplyLineDiscount() ist ohne markierte Zeile gesperrt', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))

    expect(component.canApplyLineDiscount()).toBe(false)
  })

  it('zwei gleiche Menues sind zwei unterscheidbare Zeilen — der Positionsrabatt ist erlaubt', () => {
    // Kern von #230: Der Bundle-Pfad setzt den Duplikat-Check bewusst aus (zwei Menues
    // sind zwei Zeilen). Vorher trugen beide die Produkt-ID, und die Mehrdeutigkeits-
    // Sperre aus #179 verhinderte den Rabatt. Jetzt hat jede Zeile ihre eigene `uuidv7`.
    const { component } = setup()
    const ids = addBundleLines(component, 2)
    component.selectProduct(0)

    expect(component.lineItems).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
    expect(ids).not.toContain('p-menu')
    expect(component.canApplyLineDiscount()).toBe(true)
  })

  it('ein Rabatt auf das erste Menue laesst das zweite unberuehrt', () => {
    const { component } = setup()
    const ids = addBundleLines(component, 2)

    discountLine(component, 0)

    expect(component.lineDiscountOf(component.lineItems[0])).toBeDefined()
    expect(component.lineDiscountOf(component.lineItems[1])).toBeUndefined()
    expect(Object.keys(component.lineDiscounts())).toEqual([ids[0]])
  })

  it('canApplyLineDiscount() erlaubt den Normalfall', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.selectProduct(0)

    expect(component.canApplyLineDiscount()).toBe(true)
  })

  it('openLineDiscountPicker() oeffnet nichts und meldet, wenn das Gate sperrt', () => {
    const { component, openedDialogs } = setup()
    component.increaseLineItem(product('p-1')) // Zeile da, aber nicht markiert

    component.openLineDiscountPicker()

    expect(openedDialogs).toHaveLength(0)
    expect(component.infoBoxText).toBe('Erst eine Position im Warenkorb antippen')
  })

  it('openLineDiscountPicker() legt die Auswahl unter der Zeilen-ID ab', () => {
    const { component, openedDialogs, dialogResult } = setup()
    component.increaseLineItem(product('p-1'))
    component.selectProduct(0)
    dialogResult.value = managedDiscount()

    component.openLineDiscountPicker()

    expect(openedDialogs[0].data).toEqual({ scope: 'line', lineItemName: 'Artikel p-1' })
    expect(component.lineDiscounts()[component.lineItems[0]._id]).toBeDefined()
  })

  it('openDiscountPicker() oeffnet bei Personalessen nicht', () => {
    const { component, openedDialogs } = setup()
    component.setAsStaffMealOrder()

    component.openDiscountPicker()

    expect(openedDialogs).toHaveLength(0)
    expect(component.infoBoxText).toBe('Personalessen: kein zusätzlicher Rabatt möglich')
  })

  it('openPromoCodeDialog() oeffnet bei Personalessen nicht', () => {
    const { component, openedDialogs } = setup()
    component.setAsStaffMealOrder()

    component.openPromoCodeDialog()

    expect(openedDialogs).toHaveLength(0)
    expect(component.appliedCodeDiscount()).toBeNull()
  })

  it('openPromoCodeDialog() oeffnet im Tarif cloud-direct nicht und nennt den Grund (cloud#1429)', () => {
    const { component, openedDialogs } = setup({ tier: 'cloud-direct' })

    component.openPromoCodeDialog()

    expect(openedDialogs).toHaveLength(0)
    expect(component.infoBoxText).toBe('Rabattcodes sind an dieser Kasse (Cloud direkt) noch nicht verfügbar')
  })

  it('openPromoCodeDialog() oeffnet nicht, solange ein manueller Rabatt gewaehlt ist', () => {
    const { component, openedDialogs } = setup()
    component.selectedManualDiscount.set(managedDiscount())

    component.openPromoCodeDialog()

    expect(openedDialogs).toHaveLength(0)
    expect(component.infoBoxText).toBe('Es ist bereits ein Rabatt gewählt. Erst entfernen.')
  })
})

describe('OrderDialog — Snapshot-Bau in placeOrder', () => {
  const staffMealDiscount = managedDiscount({ _id: 'disc-staff', name: 'Personalessen', isStaffMeal: true })

  it('Personalessen traegt genau einen Rabatt — auch wenn Positionsrabatte gesetzt sind', async () => {
    const { component, createdOrders } = setup({
      staffMealDiscountId: 'disc-staff',
      activeDiscounts: [staffMealDiscount],
    })
    component.increaseLineItem(product('p-1'))
    discountLine(component, 0)
    component.setAsStaffMealOrder()

    await component.placeOrder()

    const applied = createdOrders[0]['appliedDiscounts'] as AppliedDiscount[]
    expect(applied).toHaveLength(1)
    expect(applied[0]).toMatchObject({ discountId: 'disc-staff', target: 'order', isStaffMeal: true })
    expect(createdOrders[0]['staffMealDetails']).toMatchObject({ userId: CURRENT_USER_ID, isPaid: false })
  })

  it('Personalessen raeumt einen zuvor gewaehlten Order-Rabatt sichtbar weg', () => {
    // Reihenfolge erst Rabatt, dann Personalessen. Fachlich entfaellt der Rabatt
    // ohnehin (assertStaffMealDiscountExclusivity) — er darf aber nicht bis zum
    // Abschluss im Dialog stehenbleiben und dann stumm verschwinden (#234).
    const { component } = setup({ staffMealDiscountId: 'disc-staff', activeDiscounts: [staffMealDiscount] })
    component.increaseLineItem(product('p-1'))
    component.selectedManualDiscount.set(managedDiscount({ _id: 'disc-manual', name: 'Kulanz' }))

    component.setAsStaffMealOrder()

    expect(component.selectedManualDiscount()).toBeNull()
    expect(component.infoBoxText).toBe('Personalessen: gewählter Rabatt wurde entfernt')
  })

  it('Personalessen ohne gewaehlten Rabatt meldet nichts', () => {
    // Sonst stuende die Meldung bei jedem Druck auf die Taste da und waere in genau
    // dem Fall, der sie braucht, nicht mehr zu unterscheiden.
    const { component } = setup({ staffMealDiscountId: 'disc-staff', activeDiscounts: [staffMealDiscount] })
    component.increaseLineItem(product('p-1'))

    component.setAsStaffMealOrder()

    expect(component.infoBoxText).not.toBe('Personalessen: gewählter Rabatt wurde entfernt')
  })

  it('Personalessen abwaehlen raeumt keinen Rabatt weg', () => {
    // Geraeumt wird nur beim EINschalten. Der hier hergestellte Zustand
    // („Personalessen aktiv UND Rabatt gesetzt") ist ueber die UI nicht erreichbar,
    // weil `openDiscountPicker()` dann sperrt — die Richtungspruefung im Code haelt
    // aber fest, dass das Abwaehlen nichts wegnimmt. Ohne diesen Test faellt sie beim
    // naechsten Aufraeumen weg, und dann loescht ein Abwaehlen fremde Auswahl.
    const { component } = setup({ staffMealDiscountId: 'disc-staff', activeDiscounts: [staffMealDiscount] })
    component.increaseLineItem(product('p-1'))
    component.setAsStaffMealOrder()
    component.selectedManualDiscount.set(managedDiscount({ _id: 'disc-manual', name: 'Kulanz' }))
    component.setInfoBoxText('Bitte wählen Sie eine Produktkategorie')

    component.setAsStaffMealOrder()

    expect(component.selectedManualDiscount()).not.toBeNull()
    expect(component.infoBoxText).toBe('Bitte wählen Sie eine Produktkategorie')
  })

  it('Personalessen traegt auch nach einer verworfenen Rabattwahl genau den Personalessen-Rabatt', async () => {
    const { component, createdOrders } = setup({
      staffMealDiscountId: 'disc-staff',
      activeDiscounts: [staffMealDiscount],
    })
    component.increaseLineItem(product('p-1'))
    component.selectedManualDiscount.set(managedDiscount({ _id: 'disc-manual', name: 'Kulanz' }))
    component.setAsStaffMealOrder()

    await component.placeOrder()

    const applied = createdOrders[0]['appliedDiscounts'] as AppliedDiscount[]
    expect(applied).toHaveLength(1)
    expect(applied[0].discountId).toBe('disc-staff')
  })

  it('ein manuell gewaehlter Personalessen-Rabatt hat Vorrang vor dem zugewiesenen', async () => {
    const { component, createdOrders } = setup({
      staffMealDiscountId: 'disc-staff',
      activeDiscounts: [staffMealDiscount],
    })
    component.increaseLineItem(product('p-1'))
    component.selectedManualDiscount.set(
      managedDiscount({ _id: 'disc-staff-manuell', name: 'Personalessen 50 %', isStaffMeal: true }),
    )

    await component.placeOrder()

    const applied = createdOrders[0]['appliedDiscounts'] as AppliedDiscount[]
    expect(applied).toHaveLength(1)
    expect(applied[0].discountId).toBe('disc-staff-manuell')
    // Der manuell gewaehlte Personalessen-Rabatt macht die Bestellung selbst zum
    // Personalessen — auch ohne Druck auf die Personalessen-Taste.
    expect(createdOrders[0]['staffMealDetails']).toMatchObject({ userId: CURRENT_USER_ID })
  })

  it('Personalessen ohne aufloesbaren Rabatt laeuft ohne Nachlass durch statt zu scheitern', async () => {
    const { component, createdOrders } = setup({ staffMealDiscountId: 'gibt-es-nicht', activeDiscounts: [] })
    component.increaseLineItem(product('p-1'))
    component.setAsStaffMealOrder()

    await component.placeOrder()

    expect(createdOrders[0]['appliedDiscounts']).toBeUndefined()
    expect(createdOrders[0]['staffMealDetails']).toBeDefined()
  })

  it('Normalfall kombiniert Positions-, Kunden-, manuellen und Code-Rabatt in dieser Reihenfolge', async () => {
    const { component, createdOrders, redeemCalls } = setup({
      redeemResult: {
        ok: true,
        code: 'SOMMER',
        discountCodeId: 'dc-1',
        discount: { name: 'Sommer', valueType: 'percent', valuePercent: 10 },
      },
    })
    component.increaseLineItem(product('p-1'))
    const lineId = discountLine(component, 0)
    // Der Kundenrabatt kommt aus den Stammdaten; der Setter zieht Firmenkunden-Logik
    // nach, die hier nichts beitraegt — deshalb direkt das Feld.
    component['_customer'] = {
      _id: 'cust-1',
      name1: 'Muster GmbH',
      discountDetails: { discountType: 'percent', discount: 5 },
    }
    component.selectedManualDiscount.set(managedDiscount({ _id: 'disc-manual', name: 'Kulanz' }))
    component.appliedCodeDiscount.set({ ok: true, code: 'SOMMER' })

    await component.placeOrder()

    const applied = createdOrders[0]['appliedDiscounts'] as AppliedDiscount[]
    expect(applied.map(a => [a.target, a.method, a.name])).toEqual([
      ['line', 'manual', '20 % Rabatt'],
      // Der Kundenrabatt kommt aus den Stammdaten, nicht aus der Rabatt-Verwaltung —
      // er traegt deshalb den Kundennamen und keine `discountId`.
      ['order', 'manual', 'Muster GmbH'],
      ['order', 'manual', 'Kulanz'],
      ['order', 'code', 'Sommer'],
    ])
    expect(applied[0].lineItemId).toBe(lineId)
    expect(applied[1].discountId).toBeNull()
    expect(redeemCalls[0]).toMatchObject({ code: 'SOMMER', customerId: 'cust-1' })
  })

  it('die Betraege bleiben 0 — gerechnet wird ausschliesslich in der Engine', async () => {
    const { component, createdOrders } = setup()
    component.increaseLineItem(product('p-1'))
    discountLine(component, 0)
    component.selectedManualDiscount.set(managedDiscount({ _id: 'disc-manual' }))

    await component.placeOrder()

    const applied = createdOrders[0]['appliedDiscounts'] as AppliedDiscount[]
    expect(applied.every(a => a.computedAmountCents === 0)).toBe(true)
  })

  it('der Rabatt einer inzwischen geloeschten Zeile landet nicht im Snapshot', async () => {
    const { component, createdOrders } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))
    // Beide Zeilen rabattiert, danach faellt p-2 weg — ohne Filterung druckte der
    // Bon eine Rabattzeile ueber 0,00 € (die Engine faende keine Atome mehr).
    const bleibt = discountLine(component, 0)
    discountLine(component, 1)
    component.lineItems.splice(1, 1)

    await component.placeOrder()

    const applied = createdOrders[0]['appliedDiscounts'] as AppliedDiscount[]
    expect(applied.map(a => a.lineItemId)).toEqual([bleibt])
  })

  it('eine eingeloeste Code-Bestellung traegt die ID der Einloesung', async () => {
    const { component, createdOrders, redeemCalls } = setup({
      redeemResult: {
        ok: true,
        code: 'SOMMER',
        discountCodeId: 'dc-1',
        discount: { valueType: 'amount', valueCents: 200 },
      },
    })
    component.increaseLineItem(product('p-1'))
    component.appliedCodeDiscount.set({ ok: true, code: 'SOMMER' })

    await component.placeOrder()

    expect(createdOrders[0]['_id']).toBe(redeemCalls[0]['orderId'])
    expect(createdOrders[0]['_id']).toBeTruthy()
  })

  it('eine gescheiterte Einloesung laesst die Bestellung ohne Code durchlaufen', async () => {
    const { component, createdOrders, closeCalls } = setup({ redeemResult: { ok: false, reason: 'exhausted' } })
    component.increaseLineItem(product('p-1'))
    component.appliedCodeDiscount.set({ ok: true, code: 'AUFGEBRAUCHT' })

    await component.placeOrder()

    expect(createdOrders[0]['appliedDiscounts']).toBeUndefined()
    // Ohne Einloesung vergibt der Server die ID wie gewohnt.
    expect(createdOrders[0]['_id']).toBeUndefined()
    expect(component.appliedCodeDiscount()).toBeNull()
    expect(closeCalls).toHaveLength(1)
  })

  it('eine gescheiterte Einloesung meldet den Grund ueber den Dialogschluss hinaus', async () => {
    // Der Kern von #234: Die Meldung muss den Dialogschluss ueberleben. Die Infobox
    // tut das nicht — `unselectProduct()` ueberschreibt sie noch in `placeOrder`,
    // und `close()` nimmt sie mit. Beides wird hier mitgeprueft, damit ein Rueckbau
    // auf `setInfoBoxText` auffaellt statt still zu passieren.
    const { component, closeCalls, notices } = setup({ redeemResult: { ok: false, reason: 'exhausted' } })
    component.increaseLineItem(product('p-1'))
    component.appliedCodeDiscount.set({ ok: true, code: 'AUFGEBRAUCHT' })

    await component.placeOrder()

    // Neben der Bestätigung „Bestellung abgeschickt" (core#1087) genau diese eine Meldung.
    const codeNotices = notices.filter(n => n.message !== ORDER_PLACED_MESSAGE)
    expect(codeNotices).toHaveLength(1)
    expect(codeNotices[0].message).toMatch(/^Rabattcode nicht eingelöst: /)
    // Quittierpflichtig: kein Ablauf, nur das × schliesst sie.
    expect(codeNotices[0].sticky).toBe(true)

    // Gegenprobe: Die Infobox traegt die Meldung nicht (mehr) — sie waere unsichtbar.
    expect(component.infoBoxText).toBe('Bitte wählen Sie eine Produktkategorie')
    expect(closeCalls).toHaveLength(1)
  })

  it('das Undo-Aufraeumen beim Abschluss schliesst die Rabattcode-Meldung nicht (core#531)', async () => {
    // `placeOrder` meldet den gescheiterten Code und ruft danach `deleteOrder()`, das ein
    // offenes „Rueckgaengig" verfallen laesst. Bis core#531 tat es das per
    // `matSnackBar.dismiss()` — und das schloss die gerade offene Snackbar, also genau
    // die Rabattcode-Meldung. Sie war damit in JEDEM Fall sofort weg.
    const { component, notices, noticeRefs } = setup({
      redeemResult: { ok: false, reason: 'exhausted' },
    })
    component.increaseLineItem(product('p-1'))
    component.selectProduct(0)
    component.increaseSelectedQuantity() // bietet „Rueckgaengig" an
    component.appliedCodeDiscount.set({ ok: true, code: 'AUFGEBRAUCHT' })

    await component.placeOrder()

    expect(notices.filter(c => c.message !== ORDER_PLACED_MESSAGE).map(c => [c.action, c.sticky])).toEqual([
      ['Rückgängig', false],
      [undefined, true],
    ])
    expect(noticeRefs[0].dismissed).toBe(true) // das Undo-Angebot verfaellt
    expect(noticeRefs[1].dismissed).toBe(false) // die Rabattcode-Meldung bleibt
  })

  it('eine geglueckte Einloesung meldet nichts', async () => {
    const { component, notices } = setup({
      redeemResult: {
        ok: true,
        code: 'SOMMER',
        discountCodeId: 'dc-1',
        discount: { valueType: 'amount', valueCents: 200 },
      },
    })
    component.increaseLineItem(product('p-1'))
    component.appliedCodeDiscount.set({ ok: true, code: 'SOMMER' })

    await component.placeOrder()

    // Nur die Bestätigung des Abschickens (core#1087), keine Rabattcode-Meldung.
    expect(notices.filter(n => n.message !== ORDER_PLACED_MESSAGE)).toHaveLength(0)
  })

  it('nach dem Abschicken ist der Rabattzustand leer', async () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    discountLine(component, 0)
    component.selectedManualDiscount.set(managedDiscount({ _id: 'disc-manual' }))

    await component.placeOrder()

    expect(component.lineItems).toHaveLength(0)
    expect(component.lineDiscounts()).toEqual({})
    expect(component.selectedManualDiscount()).toBeNull()
  })
})

/**
 * Fertigungszeit „Sofort" (#343).
 *
 * Geprueft wird die Verdrahtung des Abschluss-Pfades, nicht das Rendering: Fuehrt
 * `INNEN` am Minutenraster vorbei, traegt `AUSSEN` eine Sofort-Kachel, und landet in
 * beiden Faellen die richtige Zahl in `productionTime`? Die Bon-Seite (`SOFORT` unter
 * dem Badge) liegt in #342 und hat dort eigene Specs.
 *
 * `placeOrder()` wird aus `setProductionTimeSubbuttons` per `void` gestartet — die
 * Tests warten deshalb einen Makrotask ab, bevor sie `createdOrders` lesen.
 */
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('OrderDialog — Fertigungszeit „Sofort" (#343)', () => {
  /** Kachel aus dem Minutenraster bzw. dem Funktionsblock holen. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tile = (buttons: any[], name: string) => buttons.find(b => b.name === name)

  describe('INNEN fragt nicht nach einer Fertigungszeit', () => {
    it('schliesst direkt ab und bucht productionTime 0 — ohne Minutenklick', async () => {
      const { component, createdOrders } = setup()
      component.increaseLineItem(product('p-1'))

      component.selectDineLocation('INSIDE')
      await flush()

      expect(createdOrders).toHaveLength(1)
      expect(createdOrders[0]['productionTime']).toBe(0)
      expect(createdOrders[0]['dineLocation']).toBe('dine-in')
    })

    it('baut gar kein Minutenraster auf', async () => {
      const { component } = setup()
      component.increaseLineItem(product('p-1'))

      component.selectDineLocation('INSIDE')
      await flush()

      expect(component.productButtons).toHaveLength(0)
      expect(tile(component.functionButtons, 'Sofort')).toBeUndefined()
    })

    it('ueberspringt das Raster auch ohne gewaehlte Bestellart', async () => {
      // `placeOrder` bucht eine fehlende Auswahl als DINE_IN. Zeigte der Dialog hier
      // ein Minutenraster, waehlte der Kassierer eine Zeit fuer eine Bestellung, die
      // als INNEN in der Datenbank landet.
      const { component, createdOrders } = setup()
      component.increaseLineItem(product('p-1'))

      component.setProductionTimeSubbuttons()
      await flush()

      expect(component.productButtons).toHaveLength(0)
      expect(createdOrders[0]['productionTime']).toBe(0)
      expect(createdOrders[0]['dineLocation']).toBe('dine-in')
    })

    it('laesst Pager- und Tischabfrage unberuehrt', async () => {
      // Die Abzweigung sitzt am gemeinsamen Endpunkt, nicht in `selectDineLocation` —
      // sonst faehrt INNEN an Pager und Tisch vorbei.
      const { component, createdOrders } = setup()
      component.increaseLineItem(product('p-1'))
      component.locationService.showPagers = true
      component.locationService.showTables = false
      component.locationService.pagers = [7, 8]

      component.selectDineLocation('INSIDE')

      // Erst die Pagerwahl, noch keine Bestellung.
      expect(createdOrders).toHaveLength(0)
      expect(tile(component.productButtons, '7')).toBeDefined()

      tile(component.productButtons, '7').callback()
      await flush()

      expect(createdOrders).toHaveLength(1)
      expect(createdOrders[0]['pager']).toBe(7)
      expect(createdOrders[0]['productionTime']).toBe(0)
    })
  })

  describe('AUSSEN behaelt das Raster und bekommt „Sofort" dazu', () => {
    it('zeigt Sofort im Funktionsblock, nicht im Minutenraster', () => {
      // Der Ort ist die eigentliche Aussage: Eine vorangestellte Kachel IM Raster
      // wuerde jeden Minutenwert um eine Position verschieben, und der Griff nach
      // „15 min" landete auf „10 min". Wandert Sofort spaeter doch ins Raster, faellt
      // dieser Test — das ist Absicht.
      const { component } = setup()
      component.increaseLineItem(product('p-1'))

      component.selectDineLocation('OUTSIDE')

      expect(tile(component.functionButtons, 'Sofort')).toBeDefined()
      expect(tile(component.productButtons, 'Sofort')).toBeUndefined()
    })

    it('laesst die Minutenkacheln an ihren Positionen', () => {
      // `productionTimes` des Harness ist [0, 5, 10]; entscheidend ist, dass Reihenfolge
      // und Index unveraendert aus der Quelle kommen.
      const { component } = setup()
      component.increaseLineItem(product('p-1'))

      component.selectDineLocation('OUTSIDE')

      expect(component.productButtons.map((b: { name: string }) => b.name)).toEqual(['0 min', '5 min', '10 min'])
      expect(component.productButtons.map((b: { index: number }) => b.index)).toEqual([0, 1, 2])
    })

    it('bucht bei Sofort die Fertigungszeit 0', async () => {
      const { component, createdOrders } = setup()
      component.increaseLineItem(product('p-1'))
      component.selectDineLocation('OUTSIDE')

      tile(component.functionButtons, 'Sofort').callback()
      await flush()

      expect(createdOrders).toHaveLength(1)
      expect(createdOrders[0]['productionTime']).toBe(0)
      expect(createdOrders[0]['dineLocation']).toBe('take-out')
    })

    it('bucht bei einer Minutenkachel deren Wert', async () => {
      const { component, createdOrders } = setup()
      component.increaseLineItem(product('p-1'))
      component.selectDineLocation('OUTSIDE')

      tile(component.productButtons, '10 min').callback()
      await flush()

      expect(createdOrders).toHaveLength(1)
      expect(createdOrders[0]['productionTime']).toBe(10)
    })
  })

  describe('Zuruecksetzen', () => {
    it('stellt die Fertigungszeit beim Einstieg in den Abschluss auf 0', async () => {
      // Heute kann nichts stehenbleiben (jeder Dialogaufruf ist eine frische Instanz).
      // Der Test haelt die Eigenschaft fest, damit ein kuenftiger Weg zurueck in die
      // Bestellart-Auswahl keine verworfene Minutenwahl mitschleppt.
      const { component, createdOrders } = setup()
      component.increaseLineItem(product('p-1'))
      component.selectDineLocation('OUTSIDE')
      tile(component.productButtons, '10 min').callback()
      await flush()

      component.increaseLineItem(product('p-2'))
      component.setTaxRateSubbuttons()
      component.selectDineLocation('OUTSIDE')
      tile(component.functionButtons, 'Sofort').callback()
      await flush()

      expect(createdOrders).toHaveLength(2)
      expect(createdOrders[1]['productionTime']).toBe(0)
    })
  })
})

describe('OrderDialog — Mandantensperre (#489)', () => {
  it('placeOrder bucht bei gesperrtem Mandanten nichts und meldet es', async () => {
    const { component, createdOrders, notices, suspended, closeCalls } = setup()
    component.increaseLineItem(product('p-1'))
    suspended.set(true)

    await component.placeOrder()

    expect(createdOrders).toHaveLength(0)
    expect(notices.map(c => c.message)).toEqual(['Konto gesperrt: bitte den Inhaber kontaktieren'])
    // Der Warenkorb bleibt stehen: Nach dem Ende der Sperre geht derselbe Bon durch.
    expect(component.lineItems).toHaveLength(1)
    // Die Kasse bleibt mit dem Warenkorb offen (core#828).
    expect(closeCalls).toEqual([])
  })

  it('ohne Sperre bucht placeOrder wie bisher', async () => {
    const { component, createdOrders } = setup()
    component.increaseLineItem(product('p-1'))

    await component.placeOrder()

    expect(createdOrders).toHaveLength(1)
  })
})

describe('OrderDialog — Anpassen-Panel (#639)', () => {
  const KETCHUP = '018f0000-0000-7000-8000-00000000a001'
  const ketchup = () => ({
    externalId: KETCHUP,
    version: 1,
    ingredientName: 'Ketchup',
    initialQuantity: 1,
    quantity: 1,
    onlyOutsideConsumption: false,
    isRemovable: true,
    priceAdjustment: -0.3,
  })
  const ui = (showOptionsAuto: boolean) => ({ index: 1, showOptionsAuto, hideOnMainScreen: false })
  const burger = (showOptionsAuto: boolean) =>
    product('burger', { ui: ui(showOptionsAuto), ingredientReferences: [ketchup()] } as never)
  const cheese = () => product('cheese', { name: 'Käse', price: 0.5, productType: 'MODIFIER' } as never)
  const burgerWithExtras = (minSelections = 0) =>
    product('burger', {
      ui: ui(true),
      optionGroups: [
        {
          id: 'g-1',
          name: 'Extras',
          minSelections,
          maxSelections: 2,
          freeQuantity: 0,
          options: [{ productId: 'cheese' }],
        },
      ],
    } as never)

  it('öffnet das Panel beim Antippen eines Produkts mit ui.showOptionsAuto', () => {
    const p = burger(true)
    const { component } = setup({ catalog: [p] })

    component.increaseLineItem(p)

    expect(component.customizeModel()?.ingredients).toEqual([
      { externalId: KETCHUP, name: 'Ketchup', priceAdjustment: -0.3, removed: false },
    ])
    expect(component.selectedProductIndex).toBe(0)
  })

  it('legt beim Öffnen keinen Hinweis über das Sheet — der Kopf nennt das Produkt schon (core#909)', () => {
    const p = burger(false)
    const { component } = setup({ catalog: [p] })
    component.increaseLineItem(p)

    component.selectProduct(0)

    expect(component.customizeModel()?.name).toBe('Artikel burger')
    expect(component.notice()).toBeNull()
  })

  it('ohne das Flag wird nur gebucht — das Panel öffnet erst der Tipp auf die Position', () => {
    const p = burger(false)
    const { component } = setup({ catalog: [p] })

    component.increaseLineItem(p)
    expect(component.customizeModel()).toBeNull()

    component.selectProduct(0)
    expect(component.customizeModel()?.name).toBe('Artikel burger')
  })

  it('führt zwei unveränderte Tipps eines auto-anpassbaren Produkts zu einer Zeile zusammen (#699, D7)', () => {
    const p = burger(true)
    const { component } = setup({ catalog: [p] })

    component.increaseLineItem(p)
    component.increaseLineItem(p)

    // Bis #699 je Tipp eine eigene Zeile. Jetzt endet mit dem zweiten Tipp die erste Sitzung,
    // gleiche Konfigurationen werden eine Zeile — eine Anpassung spaltet danach ein Stück ab.
    expect(component.lineItems.map((l: { amount: number }) => l.amount)).toEqual([2])
    expect(component.customizeModel()?.amount).toBe(2)
    expect(component.customizeScope()).toBe('one')
  })

  it('Zutat abwählen und wieder anwählen hinterlässt genau einen bzw. keinen „Ohne"-Modifier', () => {
    const p = burger(true)
    const { component } = setup({ catalog: [p] })
    component.increaseLineItem(p)

    component.onCustomizeIngredientToggled(KETCHUP)
    expect(component.lineItems[0].modifiers.map((m: { name: string; price: number }) => [m.name, m.price])).toEqual([
      ['Ohne Ketchup', -0.3],
    ])
    expect(component.customizeModel()?.summary).toEqual([{ kind: 'removed', name: 'Ketchup', amount: 1 }])

    component.onCustomizeIngredientToggled(KETCHUP)
    expect(component.lineItems[0].modifiers).toEqual([])
  })

  it('eine abwählbare Rezeptur erscheint im Raster und lässt sich als ganze abwählen (#1626)', () => {
    const SAUCE = '018f0000-0000-7000-8000-00000000b001'
    const pizza = product('pizza', {
      ui: ui(true),
      recipeReferences: [
        {
          externalId: SAUCE,
          version: 1,
          recipeName: 'Pizzasauce',
          displayName: 'Tomatensauce',
          recipeBaseUnit: 'kg',
          recipeBaseQuantity: 1,
          recipeIngredients: [],
          initialQuantity: 1,
          quantity: 1,
          isRemovable: true,
          priceAdjustment: -0.5,
        },
      ],
    } as never)
    const { component } = setup({ catalog: [pizza] })
    component.increaseLineItem(pizza)

    expect(component.customizeModel()?.ingredients).toEqual([
      { externalId: SAUCE, name: 'Tomatensauce', priceAdjustment: -0.5, removed: false },
    ])

    component.onCustomizeIngredientToggled(SAUCE)
    expect(component.lineItems[0].modifiers).toEqual([
      expect.objectContaining({ name: 'Ohne Pizzasauce', price: -0.5, removesIngredientExternalId: SAUCE }),
    ])
    expect(component.customizeModel()?.summary).toEqual([{ kind: 'removed', name: 'Tomatensauce', amount: 1 }])

    component.onCustomizeIngredientToggled(SAUCE)
    expect(component.lineItems[0].modifiers).toEqual([])
  })

  it('„Abbrechen" stellt die Modifier vom Öffnen wieder her, „Fertig" behält sie', () => {
    const p = burger(true)
    const { component } = setup({ catalog: [p] })
    component.increaseLineItem(p)
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeCancelled()

    expect(component.lineItems[0].modifiers).toEqual([])
    expect(component.customizeModel()).toBeNull()

    component.selectProduct(0)
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeFinished()

    expect(component.lineItems[0].modifiers.map((m: { name: string }) => m.name)).toEqual(['Ohne Ketchup'])
    expect(component.customizeModel()).toBeNull()
  })

  it('Extras per Plus und Minus; Minus auf ein ungebuchtes Extra legt keinen OHNE-Marker an', () => {
    const p = burgerWithExtras()
    const { component } = setup({ catalog: [p, cheese()] })
    component.increaseLineItem(p)

    component.onCustomizeOptionDecreased({ groupId: 'g-1', groupName: 'Extras', productId: 'cheese' })
    expect(component.lineItems[0].modifiers).toEqual([])

    component.onCustomizeOptionIncreased({ groupId: 'g-1', groupName: 'Extras', productId: 'cheese' })
    component.onCustomizeOptionIncreased({ groupId: 'g-1', groupName: 'Extras', productId: 'cheese' })
    expect(component.customizeModel()?.groups[0].selected).toBe(2)

    // maxSelections 2 erreicht — ein drittes Plus bucht nichts
    component.onCustomizeOptionIncreased({ groupId: 'g-1', groupName: 'Extras', productId: 'cheese' })
    expect(component.lineItems[0].modifiers.map((m: { amount: number; topic: string }) => [m.amount, m.topic])).toEqual(
      [[2, 'Extras']],
    )

    component.onCustomizeOptionDecreased({ groupId: 'g-1', groupName: 'Extras', productId: 'cheese' })
    component.onCustomizeOptionDecreased({ groupId: 'g-1', groupName: 'Extras', productId: 'cheese' })
    expect(component.lineItems[0].modifiers).toEqual([])
  })

  it('„Fertig" schließt nicht, solange eine Pflichtgruppe fehlt', () => {
    const p = burgerWithExtras(1)
    const { component } = setup({ catalog: [p, cheese()] })
    component.increaseLineItem(p)

    component.onCustomizeFinished()
    expect(component.customizeModel()).not.toBeNull()

    component.onCustomizeOptionIncreased({ groupId: 'g-1', groupName: 'Extras', productId: 'cheese' })
    component.onCustomizeFinished()
    expect(component.customizeModel()).toBeNull()
  })

  it('ein Wechsel der Produktgruppe schließt das Panel', () => {
    const p = burger(true)
    const { component } = setup({ catalog: [p] })
    component.increaseLineItem(p)

    component.createProductButtons({ _id: 'cat-1', name: 'Speisen' })

    expect(component.customizeModel()).toBeNull()
  })

  it('Plus bucht auf die Zeile des Panels, auch wenn die Auswahl inzwischen gewechselt hat', () => {
    const p = burgerWithExtras()
    const { component } = setup({ catalog: [p, cheese(), product('cola')] })
    component.increaseLineItem(product('cola'))
    component.increaseLineItem(p) // Zeile 1, Panel offen
    component._selectedProductIndex = 0 // Auswahl wandert ohne Ansichtswechsel

    component.onCustomizeOptionIncreased({ groupId: 'g-1', groupName: 'Extras', productId: 'cheese' })

    expect(component.lineItems[0].modifiers).toEqual([])
    expect(component.lineItems[1].modifiers.map((m: { name: string }) => m.name)).toEqual(['Käse'])
  })

  it('wechselt die Auswahl per Pfeil, zieht das Panel mit — auch auf ein Produkt ohne Extras (#1085)', () => {
    const a = burger(true)
    const b = product('cola')
    const { component } = setup({ catalog: [a, b] })
    component.increaseLineItem(b)
    component.increaseLineItem(a) // Zeile 1, Panel offen

    component.decreaseSelectedIndex() // auf Zeile 0 — ohne Zutaten und Extras
    expect(component.customizeModel()?.name).toBe('Artikel cola')
    expect(component.customizeModel()?.empty).toBe(true)
    expect(component.selectedProductIndex).toBe(0)

    component.selectProduct(1)
    expect(component.customizeModel()?.name).toBe('Artikel burger')
  })

  it('der Tipp auf eine Position IN einer Kombination markiert sie, „Anpassen" öffnet das Panel, der zweite Tipp schließt es (core#829)', () => {
    const p = burger(false)
    const cola = product('cola')
    const { component } = setup({ catalog: [p, cola] })
    component.increaseLineItem(p)
    component.increaseLineItem(cola)
    component.combineAllArticles()
    component.unselectProduct()

    component.selectCombinationByIndex(0, 0)

    expect(component.selectedCombinationIndex).toEqual([0, 0])
    expect(component.customizeModel()).toBeNull()

    component.customizeSelection()

    expect(component.customizeModel()?.name).toBe('Artikel burger')

    component.selectCombinationByIndex(0, 0)

    expect(component.selectedCombinationIndex).toEqual([0, null])
    expect(component.customizeModel()).toBeNull()
  })

  it('Löschen der angepassten Zeile schließt das Panel', () => {
    const p = burger(true)
    const { component } = setup({ catalog: [p] })
    component.increaseLineItem(p)

    component.deleteSelection()

    expect(component.lineItems).toHaveLength(0)
    expect(component.customizeModel()).toBeNull()
  })

  it('die Menge aus Spalte 2 kommt im Panel an', () => {
    const p = burger(true)
    const { component } = setup({ catalog: [p] })
    component.increaseLineItem(p)

    component.increaseSelectedQuantity()

    expect(component.customizeModel()?.amount).toBe(2)
  })

  it('ein Menü öffnet über den Warenkorb-Tipp das Sheet, aber ohne seine Menüschritte (#1085)', () => {
    const menu = product('menu', {
      isMenu: true,
      ingredientReferences: [ketchup()],
      optionGroups: [
        {
          id: 'g-drink',
          name: 'Getränk',
          minSelections: 1,
          maxSelections: 1,
          freeQuantity: 1,
          options: [{ productId: 'cola' }],
        },
      ],
    } as never)
    const { component } = setup({ catalog: [menu, product('cola')] })
    component.increaseLineItem(menu)
    component._isBlocked = false
    component.unselectProduct()

    component.selectProduct(0)

    // Bis #1085 zeigte ein Menü hier das alte Extras-Raster; Pflicht-Menüschritte im Sheet sperrten „Fertig".
    expect(component.customizeModel()?.groups).toEqual([])
    expect(component.customizeModel()?.canFinish).toBe(true)
  })

  it('ohne Extras gibt es weder OHNE-Taste noch Raster — das Sheet zeigt den Leerzustand (#1085)', () => {
    const { component } = setup({ catalog: [product('pommes')] })
    component.increaseLineItem(product('pommes'))

    component.selectProduct(0)

    expect(component.functionButtons.map((b: { name: string }) => b.name)).not.toContain('OHNE')
    expect(component.customizeModel()?.empty).toBe(true)
  })
})

describe('OrderDialog — Zeilen aufspalten und zusammenführen (#699)', () => {
  const KETCHUP = '018f0000-0000-7000-8000-00000000a001'
  const ketchup = () => ({
    externalId: KETCHUP,
    version: 1,
    ingredientName: 'Ketchup',
    initialQuantity: 1,
    quantity: 1,
    onlyOutsideConsumption: false,
    isRemovable: true,
    priceAdjustment: -0.3,
  })
  const ui = (showOptionsAuto: boolean) => ({ index: 1, showOptionsAuto, hideOnMainScreen: false })
  const burger = (showOptionsAuto = false) =>
    product('burger', { ui: ui(showOptionsAuto), ingredientReferences: [ketchup()] } as never)
  type Line = {
    amount: number
    modifiers: Array<{ name: string; amount: number }>
    modifierScope?: string
    _id: string
  }
  const shape = (component: { lineItems: Line[] }) =>
    component.lineItems.map(l => [l.amount, l.modifiers.map(m => m.name).join(',')])

  /** 2× Burger aus dem Warenkorb, Panel an der Zeile geöffnet. */
  function twoBurgersInPanel() {
    const p = burger()
    const ctx = setup({ catalog: [p] })
    ctx.component.increaseLineItem(p)
    ctx.component.increaseLineItem(p)
    ctx.component.selectProduct(0)
    return { ...ctx, p }
  }

  it('neue Zeilen tragen modifierScope unit', () => {
    const p = burger()
    const { component } = setup({ catalog: [p] })
    component.increaseLineItem(p)
    expect((component.lineItems[0] as Line).modifierScope).toBe('unit')
  })

  it('Fall 2/4: aus dem Warenkorb gilt eine Anpassung für ein Stück — es wird abgespalten und markiert', () => {
    const { component } = twoBurgersInPanel()
    expect(component.customizeScope()).toBe('one')

    component.onCustomizeIngredientToggled(KETCHUP)

    expect(shape(component)).toEqual([
      [1, ''],
      [1, 'Ohne Ketchup'],
    ])
    expect(component.selectedProductIndex).toBe(1)
    expect(component.customizeModel()?.amount).toBe(1)
    expect(component.customizeScopeLocked()).toBe(true)
  })

  it('Fall 7: mehrere Griffe in einer Sitzung spalten nur einmal ab', () => {
    const { component } = twoBurgersInPanel()
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeIngredientToggled(KETCHUP)
    expect(shape(component)).toEqual([
      [1, ''],
      [1, 'Ohne Ketchup'],
    ])
  })

  it('Fall 3: bekommt die Restzeile dieselbe Anpassung, werden beide bei „Fertig" wieder eine Zeile', () => {
    const { component } = twoBurgersInPanel()
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeFinished()

    component.selectProduct(0)
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeFinished()

    expect(shape(component)).toEqual([[2, 'Ohne Ketchup']])
  })

  it('Fall 9: wird die Anpassung zurückgenommen, führt „Fertig" wieder zusammen', () => {
    const { component } = twoBurgersInPanel()
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeIngredientToggled(KETCHUP) // dasselbe Stück wieder mit Ketchup
    component.onCustomizeFinished()
    expect(shape(component)).toEqual([[2, '']])
  })

  it('Fall 37: „Abbrechen" nimmt auch das Abspalten zurück', () => {
    const { component } = twoBurgersInPanel()
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeCancelled()
    expect(shape(component)).toEqual([[2, '']])
  })

  it('„alle n" gilt für die ganze Zeile; nach der ersten Änderung ist der Umschalter fest', () => {
    const { component } = twoBurgersInPanel()
    component.onCustomizeScopeChanged('all')
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeScopeChanged('one') // fest — kein nachträglicher Split
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeIngredientToggled(KETCHUP)
    expect(shape(component)).toEqual([[2, 'Ohne Ketchup']])
    expect(component.customizeScope()).toBe('all')
  })

  it('Fall 15 (D2): im Hinzufügen-Ablauf gilt die Anpassung für alle Stück des Multiplikators', () => {
    const p = burger(true)
    const { component } = setup({ catalog: [p] })
    component.multiplier = 3
    component.increaseLineItem(p)

    expect(component.customizeScope()).toBe('all')
    component.onCustomizeIngredientToggled(KETCHUP)
    expect(shape(component)).toEqual([[3, 'Ohne Ketchup']])
  })

  it('Fall 10/11: ein neuer Tipp landet nicht auf einer angepassten Zeile, sondern auf einer gleichen', () => {
    const { component, p } = twoBurgersInPanel()
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeFinished() // [1×, 1× ohne Ketchup]

    component.increaseLineItem(p)
    expect(shape(component)).toEqual([
      [2, ''],
      [1, 'Ohne Ketchup'],
    ])
  })

  it('Fall 10: steht nur eine angepasste Zeile im Warenkorb, entsteht für den neuen Tipp eine eigene', () => {
    const { component, p } = twoBurgersInPanel()
    component.onCustomizeScopeChanged('all')
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeFinished() // [2× ohne Ketchup]

    component.increaseLineItem(p)
    expect(shape(component)).toEqual([
      [2, 'Ohne Ketchup'],
      [1, ''],
    ])
  })

  it('Fall 13: der Multiplikator auf eine vorhandene Zeile addiert die ganze Menge', () => {
    const p = burger()
    const { component } = setup({ catalog: [p] })
    component.increaseLineItem(p)
    component.multiplier = 3
    component.increaseLineItem(p)
    expect(shape(component)).toEqual([[4, '']])
  })

  it('D5: ein Prozent-Positionsrabatt geht beim Abspalten mit, ein Festbetrag bleibt an der Restzeile', () => {
    const percent = twoBurgersInPanel()
    const first = discountLine(percent.component, 0)
    percent.component.selectProduct(0)
    percent.component.onCustomizeIngredientToggled(KETCHUP)
    const discounts = percent.component.lineDiscounts()
    expect(Object.keys(discounts)).toEqual([first, percent.component.lineItems[1]._id])

    const fixed = twoBurgersInPanel()
    const id = discountLine(
      fixed.component,
      0,
      managedDiscount({ _id: 'fix', valueType: 'amount', valueCents: 150 } as never),
    )
    fixed.component.selectProduct(0)
    fixed.component.onCustomizeIngredientToggled(KETCHUP)
    expect(Object.keys(fixed.component.lineDiscounts())).toEqual([id])
  })

  it('D5: Zeilen mit unterschiedlichem Rabatt werden nicht zusammengeführt', () => {
    const { component } = twoBurgersInPanel()
    component.onCustomizeIngredientToggled(KETCHUP)
    component.onCustomizeFinished() // [1×, 1× ohne]
    discountLine(component, 0, managedDiscount({ _id: 'fix', valueType: 'amount', valueCents: 150 } as never))

    component.selectProduct(1)
    component.onCustomizeIngredientToggled(KETCHUP) // zurück auf „mit Ketchup" — gleiche Ware, anderer Rabatt
    component.onCustomizeFinished()
    expect(shape(component)).toEqual([
      [1, ''],
      [1, ''],
    ])
  })

  describe('Review-Nachträge', () => {
    const cheese = () => product('cheese', { name: 'Käse', price: 0.5, productType: 'MODIFIER' } as never)
    /** Plus am Extra in „Alle Extras" im Sheet — seit #1085 der Weg, der das frühere Raster ersetzt. */
    function tapRasterExtra(component: any, id = 'cheese') {
      if (!component.customizeShowAll()) component.onCustomizeShowAllModifiers()
      component.onCustomizeOptionIncreased({
        groupId: ALL_MODIFIERS_GROUP_ID,
        groupName: 'Alle Extras',
        productId: id,
      })
    }

    it('Fall 40: ein Extra aus „Alle Extras" an einer Mehrstück-Zeile spaltet ab, ein zweites auf den Rest führt zusammen', () => {
      const pommes = product('pommes')
      const { component } = setup({ catalog: [pommes, cheese()] })
      component.increaseLineItem(pommes)
      component.increaseLineItem(pommes)
      component.selectProduct(0)

      tapRasterExtra(component)
      expect(shape(component)).toEqual([
        [1, ''],
        [1, 'Käse'],
      ])
      expect(component.selectedProductIndex).toBe(1)

      component.selectProduct(0)
      tapRasterExtra(component)
      // Im Sheet führt erst „Fertig" zusammen; das Raster tat es nach jedem Tipp.
      component.onCustomizeFinished()
      expect(shape(component)).toEqual([[2, 'Käse']])
    })

    it('„Alle Extras" nach „alle n" spaltet nicht ab', () => {
      const p = product('burger', { ui: ui(false), ingredientReferences: [ketchup()] } as never)
      const { component } = setup({ catalog: [p, cheese()] })
      component.increaseLineItem(p)
      component.increaseLineItem(p)
      component.selectProduct(0)
      component.onCustomizeScopeChanged('all')
      component.onCustomizeShowAllModifiers()

      tapRasterExtra(component)
      expect(shape(component)).toEqual([[2, 'Käse']])
    })

    it('im Hinzufügen-Ablauf gilt ein Extra aus „Alle Extras" für alle Stück', () => {
      const p = burger(true)
      const { component } = setup({ catalog: [p, cheese()] })
      component.multiplier = 3
      component.increaseLineItem(p)
      component.onCustomizeShowAllModifiers()

      tapRasterExtra(component)
      tapRasterExtra(component)
      expect(component.lineItems.map((l: Line) => [l.amount, l.modifiers.map(m => m.amount)])).toEqual([[3, [2]]])
    })

    it('„Abbrechen" behält eine währenddessen hinzugefügte Zeile', () => {
      const cola = product('cola')
      const { component } = twoBurgersInPanel()
      component.onCustomizeIngredientToggled(KETCHUP)
      component.increaseLineItem(cola)
      component.onCustomizeCancelled()

      expect(component.lineItems.map((l: Line & { name: string }) => [l.amount, l.name])).toEqual([
        [2, 'Artikel burger'],
        [1, 'Artikel cola'],
      ])
    })

    it('„Abbrechen" nimmt den kopierten Positionsrabatt des Stücks mit', () => {
      const { component } = twoBurgersInPanel()
      const id = discountLine(component, 0)
      component.selectProduct(0)
      component.onCustomizeIngredientToggled(KETCHUP)
      component.onCustomizeCancelled()
      expect(Object.keys(component.lineDiscounts())).toEqual([id])
    })

    it('ein offenes „Rückgängig" der Menge verfällt, sobald ein Stück abgespalten wird', () => {
      const p = burger()
      const { component, noticeRefs } = setup({ catalog: [p] })
      component.multiplier = 3
      component.increaseLineItem(p)
      component.selectProduct(0) // Panel offen, 3×, „1 Stück"
      component.decreaseSelectedQuantity() // 2×, Undo „zurück auf 3" angeboten
      component.onCustomizeIngredientToggled(KETCHUP) // spaltet ab: 1× + 1× ohne

      // Ohne Verfall setzte das Undo die Restzeile auf 3 — vier Burger statt zwei.
      noticeRefs[0].triggerAction()
      expect(shape(component)).toEqual([
        [1, ''],
        [1, 'Ohne Ketchup'],
      ])
    })

    it('Bestellen führt gleiche Zeilen zusammen, auch wenn das Panel per Ansichtswechsel verlassen wurde', async () => {
      const { component, createdOrders } = twoBurgersInPanel()
      component.onCustomizeIngredientToggled(KETCHUP)
      component.onCustomizeIngredientToggled(KETCHUP) // Stück wieder wie die Restzeile
      component.createProductButtons({ _id: 'cat-1', name: 'Speisen' }) // Ansichtswechsel statt „Fertig"
      expect(component.lineItems).toHaveLength(2)

      await component.placeOrder()
      const lines = createdOrders[0]['lineItems'] as Line[]
      expect(lines.map(l => l.amount)).toEqual([2])
    })

    it('D6: ein Menü mit mehreren Stück wird für ein Raster-Extra aufgespalten, aber nie zusammengeführt', () => {
      const menu = product('menu', { isMenu: true } as never)
      const { component } = setup({ catalog: [menu, cheese()] })
      component.increaseLineItem(menu)
      component.unselectProduct()
      component.toggleProductSelection(0)
      component.increaseSelectedQuantity() // 2× Menü
      component.customizeSelection() // Sheet mit „1 Stück" — mehrere Stück, nicht frisch

      tapRasterExtra(component)
      expect(shape(component)).toEqual([
        [1, ''],
        [1, 'Käse'],
      ])
    })
  })
})

describe('OrderDialog — Raster ohne hideOnMainScreen (#697)', () => {
  const ui = (hideOnMainScreen: boolean) => ({ index: 1, showOptionsAuto: false, hideOnMainScreen })
  const catalog = () => [
    product('burger', { ui: ui(false) } as never),
    product('sosse', { name: 'Extra Soße', productType: 'MODIFIER', ui: ui(true) } as never),
    product('cola'),
  ]
  const names = (component: { productButtons: Array<{ name: string }> }) => component.productButtons.map(b => b.name)

  it('blendet Menü-Modifier im Kategorie-Raster aus', () => {
    const { component } = setup()
    component['productService'].getProductsByGroupId = () => catalog()

    component.createProductButtons({ _id: 'cat-1', name: 'Hauptgerichte' } as never)

    expect(names(component)).toEqual(['Artikel burger', 'Artikel cola'])
  })

  it('blendet sie auch beim Zurück ins Raster der Gruppe aus (setProductButtonsByGroupId)', () => {
    const { component } = setup()
    component['productService'].getProductsByGroupId = () => catalog()
    component['productGroupService'].getProductGroupById = () => ({ _id: 'cat-1', name: 'Hauptgerichte' })

    component.setProductButtonsByGroupId('cat-1')

    expect(names(component)).toEqual(['Artikel burger', 'Artikel cola'])
  })

  it('blendet sie im Nachfolger-Raster aus (setSuccessorSubButtons)', () => {
    const { component } = setup()
    component['productService'].getProductsByGroupId = () => catalog()
    component['productGroupService'].getProductGroupByExternId = () => ({ _id: 'cat-2', name: 'Getränke dazu' })

    component.setSuccessorSubButtons(product('menu', { nextProductGroupExternalId: 'grp-2' } as never))

    expect(names(component)).toEqual(['Artikel burger', 'Artikel cola'])
  })
})

// Gelöschtes Produkt blieb an der Kasse stehen, bis die Seite neu lud: Das Raster war eine Kopie von beim Öffnen
// der Gruppe. Der Katalog ist hier ein Signal wie im ProductService, und die Änderungen laufen durch dessen Funktionen.
describe('OrderDialog — Raster folgt dem Katalog (core#1717)', () => {
  const group = { _id: 'cat-1', name: 'Hauptgerichte' }
  const burger = (over: Partial<ProductSchema> = {}) =>
    product('burger', { name: 'Burger', status: 'ACTIVE', ...over } as never)
  const cola = () => product('cola', { name: 'Cola', status: 'ACTIVE' } as never)

  function setupCatalog() {
    const context = setup()
    const catalog = signal<ProductSchema[]>([burger(), cola()])
    context.component['productService'].getProductsByGroupId = () => catalog()
    context.component['productGroupService'].getProductGroupById = () => group
    context.component['productGroupService'].getProductGroupByExternId = () => group
    const change = (doc: ProductSchema) => catalog.update(current => mergeActiveProducts(current, doc))
    const remove = (doc: ProductSchema) => catalog.update(current => removeProducts(current, doc))
    const tiles = () => context.component.productButtons as Array<{ name: string; callback: () => void }>
    const names = () => tiles().map(tile => tile.name)
    const tap = (name: string) =>
      tiles()
        .find(tile => tile.name === name)!
        .callback()
    return { ...context, change, remove, names, tap }
  }

  const openings: Array<[string, (component: ReturnType<typeof setup>['component']) => void]> = [
    ['Tipp auf die Gruppe', component => component.createProductButtons(group as never)],
    ['Rückweg ins Gruppenraster', component => component.setProductButtonsByGroupId('cat-1')],
    [
      'Nachfolger-Gruppe',
      component => component.setSuccessorSubButtons(product('menu', { nextProductGroupExternalId: 'grp-2' } as never)),
    ],
  ]

  it.each(openings)('nimmt ein gelöschtes Produkt aus dem offenen Raster (%s)', (_way, open) => {
    const { component, remove, names } = setupCatalog()
    open(component)
    expect(names()).toEqual(['Burger', 'Cola'])

    remove(burger())

    expect(names()).toEqual(['Cola'])
  })

  it('nimmt ein deaktiviertes Produkt heraus', () => {
    const { component, change, names } = setupCatalog()
    component.createProductButtons(group as never)
    expect(names()).toEqual(['Burger', 'Cola'])

    change(burger({ status: 'DRAFT' } as never))

    expect(names()).toEqual(['Cola'])
  })

  it('zeigt den neuen Namen', () => {
    const { component, change, names } = setupCatalog()
    component.createProductButtons(group as never)
    expect(names()).toEqual(['Burger', 'Cola'])

    change(burger({ name: 'Cheeseburger' }))

    expect(names()).toEqual(['Cheeseburger', 'Cola'])
  })

  it('bucht nach einer Preisänderung den neuen Preis, gebuchte Zeilen behalten ihren', () => {
    const { component, change, names, tap } = setupCatalog()
    component.createProductButtons(group as never)
    expect(names()).toEqual(['Burger', 'Cola'])
    tap('Burger')

    change(burger({ price: 12 }))
    expect(component['lineItems'].map((line: { price: number }) => line.price)).toEqual([10])
    tap('Burger')

    expect(component['lineItems'].map((line: { price: number; amount: number }) => [line.price, line.amount])).toEqual([
      [10, 1],
      [12, 1],
    ])
  })

  it('holt das Gruppenraster nicht zurück, sobald das Raster etwas anderes zeigt', () => {
    const { component, change, names } = setupCatalog()
    component.createProductButtons(group as never)

    component.unselectProduct()
    change(burger({ name: 'Cheeseburger' }))

    expect(names()).toEqual([])
  })
})

describe('OrderDialog — Numpad-Artikelsuche (#709)', () => {
  const withIndex = (id: string, index: number, hideOnMainScreen = false, name = `Artikel ${id}`) =>
    product(id, { name, ui: { index, showOptionsAuto: false, hideOnMainScreen } } as never)

  function searchFor(catalog: ProductSchema[], digits: number[]) {
    const { component } = setup()
    component['productService'].findProductsByIndex = (index: number) => catalog.filter(p => p.ui?.index === index)
    for (const digit of digits) component['concatProductSearch'](digit)
    return component
  }

  it('bucht das Produkt mit der eingetippten Nummer', () => {
    const component = searchFor([withIndex('burger', 12)], [1, 2])

    expect(component.numpadValue).toBe('Artikel burger')
    component.applyProductSearch()

    expect(component.lineItems.map((l: { name: string }) => l.name)).toEqual(['Artikel burger'])
  })

  it('findet einen Menü-Modifier mit hideOnMainScreen nicht und bucht nichts', () => {
    const component = searchFor([withIndex('sosse', 5, true, 'Extra Soße')], [5])

    expect(component.numpadValue).toBe('')
    component.applyProductSearch()

    expect(component.lineItems).toEqual([])
  })

  it('bucht das sichtbare Produkt, wenn ein versteckter Modifier dieselbe Nummer trägt', () => {
    const component = searchFor([withIndex('sosse', 5, true, 'Extra Soße'), withIndex('pommes', 5)], [5])

    expect(component.numpadValue).toBe('Artikel pommes')
    component.applyProductSearch()

    expect(component.lineItems.map((l: { name: string }) => l.name)).toEqual(['Artikel pommes'])
  })

  it('bucht bei doppelt vergebener Nummer nichts und nennt beide Produkte in der Infobox', () => {
    const component = searchFor([withIndex('cola', 3), withIndex('fanta', 3)], [3])

    expect(component.numpadValue).toBe('Nummer mehrfach vergeben')
    component.applyProductSearch()

    expect(component.lineItems).toEqual([])
    expect(component.infoBoxText).toBe(
      'Artikelnummer 3 ist mehrfach vergeben (Artikel cola, Artikel fanta). Bitte im Raster wählen.',
    )
  })

  it('bucht nach dem Doppel-Hinweis die Kachel einmal, nicht mit der Artikelnummer als Menge (#779)', () => {
    const cola = withIndex('cola', 22)
    const { component } = setup()
    component['productService'].findProductsByIndex = (index: number) =>
      [cola, withIndex('wasser', 22)].filter(p => p.ui?.index === index)
    component.numpadAction(2)
    component.numpadAction(2)

    component.applyProductSearch()
    component.increaseLineItem(cola)

    expect(component.lineItems.map((l: { name: string; amount: number }) => [l.name, l.amount])).toEqual([
      ['Artikel cola', 1],
    ])
    expect(component.numpadValue).toBe('')
  })
})

/**
 * Das X schloss die Bestellung bis #795 ohne Rückfrage — ein Fehltipp verwarf, was schon
 * eingegeben war. Ohne jede Eingabe schließt es weiter sofort.
 */
describe('OrderDialog — Schließen fragt nach, sobald etwas eingegeben wurde (#795)', () => {
  it('ohne jede Eingabe schließt das X sofort und ohne Rückfrage', async () => {
    const { component, openedDialogs, closeCalls } = setup()

    await component.leave()

    expect(openedDialogs).toEqual([])
    expect(closeCalls).toEqual(['cancelled'])
  })

  it('mit Positionen fragt es nach — nicht wegklickbar — und bleibt bei „Weiter bearbeiten" offen', async () => {
    const { component, openedDialogs, closeCalls, dialogResult } = setup()
    component.increaseLineItem(product('p-1'))
    dialogResult.value = false

    await component.leave()

    expect(openedDialogs).toHaveLength(1)
    expect(openedDialogs[0].disableClose).toBe(true)
    expect(closeCalls).toEqual([])
    expect(component.lineItems).toHaveLength(1)
  })

  it('auch wenn alles wieder gelöscht wurde, fragt es nach; „Verwerfen" schließt', async () => {
    const { component, openedDialogs, closeCalls, dialogResult } = setup()
    component.increaseLineItem(product('p-1'))
    component.selectProduct(0)
    component.deleteSelection()
    expect(component.lineItems).toHaveLength(0)
    dialogResult.value = true

    await component.leave()

    expect(openedDialogs).toHaveLength(1)
    expect(closeCalls).toEqual(['cancelled'])
  })
})

/**
 * Seit core#828 ist die Kasse eine Route: Browser-Zurück und jeder Routenwechsel fragen über
 * `confirmLeave()` nach wie das X — ohne selbst zu melden, denn die Navigation läuft schon.
 */
describe('Kasse — Verlassen per Navigation (core#828)', () => {
  it('ohne Eingabe darf sie ohne Rückfrage verlassen werden und protokolliert den Abbruch', async () => {
    const { component, openedDialogs, closeCalls, interactions } = setup()

    expect(await component.confirmLeave()).toBe(true)

    expect(openedDialogs).toEqual([])
    expect(interactions.map(i => i['type'])).toEqual(['order-cancel'])
    expect(closeCalls).toEqual([])
  })

  it('eine Folge-Bestellung ohne Eingabe ist kein Abbruch — sie hat niemand geöffnet', async () => {
    const { component, interactions } = setup()
    component.isFollowUp = () => true

    expect(await component.confirmLeave()).toBe(true)

    expect(interactions).toEqual([])
  })

  it('mit Eingabe fragt sie nach; „Weiter bearbeiten" hält die Navigation auf und lässt den Warenkorb stehen', async () => {
    const { component, openedDialogs, dialogResult, interactions } = setup()
    component.increaseLineItem(product('p-1'))
    dialogResult.value = false

    expect(await component.confirmLeave()).toBe(false)

    expect(openedDialogs).toHaveLength(1)
    expect(interactions).toEqual([])
    expect(component.lineItems).toHaveLength(1)
  })

  it('„Verwerfen" gibt die Navigation frei und protokolliert den Abbruch mit Positionen', async () => {
    const { component, dialogResult, interactions } = setup()
    component.increaseLineItem(product('p-1'))
    dialogResult.value = true

    expect(await component.confirmLeave()).toBe(true)

    expect(interactions).toHaveLength(1)
    expect(interactions[0]).toMatchObject({ type: 'order-cancel', hadLineItems: true })
  })

  it('ein weggeklickter Rückfrage-Dialog (kein Ergebnis) zählt als „Weiter bearbeiten"', async () => {
    const { component, dialogResult } = setup()
    component.increaseLineItem(product('p-1'))
    dialogResult.value = undefined

    expect(await component.confirmLeave()).toBe(false)
  })
})

describe('Kasse — Ende einer Bestellung (core#828)', () => {
  it('Bestellen meldet „order-placed" — die Kasse bleibt offen, die Route baut sie frisch auf', async () => {
    const { component, closeCalls, createdOrders } = setup()
    component.increaseLineItem(product('p-1'))

    await component.placeOrder()

    expect(createdOrders).toHaveLength(1)
    expect(closeCalls).toEqual(['order-placed'])
  })
})

/**
 * Der Inaktivitäts-Logout setzt aus, solange in der Kasse etwas eingegeben ist. Als Dialog hieß
 * das „Dialog offen"; die Route ist dauernd offen, also zählt die Eingabe (core#828).
 */
describe('Kasse — Entwurf für den Inaktivitäts-Logout (core#828)', () => {
  it('eine leere Kasse hält den Logout nicht auf, eine Eingabe schon', () => {
    const { component, kasseDraft } = setup()
    expect(kasseDraft.hasDraft()).toBe(false)

    component.increaseLineItem(product('p-1'))

    expect(kasseDraft.hasDraft()).toBe(true)
  })

  it('ohne angehängte Kasse gibt es keinen Entwurf', () => {
    expect(new KasseDraftRegistry().hasDraft()).toBe(false)
  })

  it('das Lösen einer alten Kasse hängt eine neuere nicht ab', () => {
    const registry = new KasseDraftRegistry()
    const draft = (input: boolean) => ({
      hasInput: () => input,
      confirmLeave: async () => true,
      discard: () => undefined,
    })
    const detachOld = registry.attach(draft(false))
    registry.attach(draft(true))

    detachOld()

    expect(registry.hasDraft()).toBe(true)
  })
})

/**
 * Abmelden fragt wie der Seitenwechsel, der Inaktivitäts-Logout verwirft ohne Frage und protokolliert
 * den Abbruch (core#1064). Beides läuft über die Registry, die die Shell kennt.
 */
describe('Kasse — Abmelden mit angefangener Bestellung (core#1064)', () => {
  it('die Rückfrage vor dem Abmelden ist die des Seitenwechsels', async () => {
    const { component, kasseDraft } = setup()
    component.increaseLineItem(product('p-1'))
    const confirm = vi.spyOn(component, 'confirmLeave').mockResolvedValue(false)

    expect(await kasseDraft.confirmLeave()).toBe(false)
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('ein zweiter Tipp während der offenen Rückfrage öffnet keine zweite', async () => {
    const registry = new KasseDraftRegistry()
    let answer: (value: boolean) => void = () => undefined
    const confirmLeave = vi.fn(() => new Promise<boolean>(resolve => (answer = resolve)))
    registry.attach({ hasInput: () => true, confirmLeave, discard: () => undefined })

    const first = registry.confirmLeave()
    const second = registry.confirmLeave()
    answer(true)

    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(confirmLeave).toHaveBeenCalledTimes(1)
  })

  it('die Kasse protokolliert beim Inaktivitäts-Logout den Abbruch mit ihren Positionen und steht danach leer', () => {
    const { component, kasseDraft, interactions } = setup()
    component.increaseLineItem(product('p-1'))

    kasseDraft.discardDraft()
    kasseDraft.discardDraft()

    expect(interactions).toEqual([
      expect.objectContaining({ type: 'order-cancel', hadLineItems: true, lineItemCountAtCancel: 1 }),
    ])
    expect(component.lineItems).toEqual([])
    expect(kasseDraft.hasDraft()).toBe(false)
  })

  it('nach „Bestellung verwerfen" vor dem Abmelden steht die Kasse leer — scheitert das Abmelden, gibt es keinen zweiten Abbruch', async () => {
    const { component, kasseDraft } = setup()
    component.increaseLineItem(product('p-1'))
    vi.spyOn(component, 'confirmLeave').mockResolvedValue(true)

    expect(await kasseDraft.confirmLeave()).toBe(true)

    expect(component.lineItems).toEqual([])
    expect(kasseDraft.hasDraft()).toBe(false)
  })

  it('ohne Kasse darf sofort abgemeldet werden', async () => {
    expect(await new KasseDraftRegistry().confirmLeave()).toBe(true)
  })

  it('der Inaktivitäts-Logout protokolliert eine angefangene Bestellung als abgebrochen, eine leere nicht', () => {
    const discard = vi.fn()
    const registry = new KasseDraftRegistry()
    let input = false
    registry.attach({ hasInput: () => input, confirmLeave: async () => true, discard })

    registry.discardDraft()
    expect(discard).not.toHaveBeenCalled()

    input = true
    registry.discardDraft()
    expect(discard).toHaveBeenCalledTimes(1)
  })
})

/**
 * „1x Ketchup +2,10 €" bei 3× Currywurst las sich wie ein Rechenfehler (#795), die Gesamtzahl „4x Mayo“ neben „2×
 * Pommes“ wie die Menge je Stück (core#1589). Angezeigt wird jetzt die Menge je Stück mit „je“, der Betrag gilt für
 * alle Stück — gleiche Entscheidung wie der Bon.
 */
describe('OrderDialog — Modifier-Menge im Warenkorb (#795, core#1589)', () => {
  const extra = { amount: 1, price: 0.7, name: 'Ketchup' }

  it('je Stück gebucht: die Menge je Stück mit „je“, nicht die Gesamtzahl über alle Stücke', () => {
    const { component } = setup()
    expect(component.modifierQty({ amount: 3, modifierScope: 'unit', modifiers: [extra] }, extra)).toEqual({
      perUnit: true,
      amount: 1,
    })
    const zwei = { ...extra, amount: 2 }
    expect(component.modifierQty({ amount: 2, modifierScope: 'unit', modifiers: [zwei] }, zwei)).toEqual({
      perUnit: true,
      amount: 2,
    })
  })

  it('je Zeile gebucht oder ein Stück: die Menge bleibt, wie sie gespeichert ist, ohne „je“', () => {
    const { component } = setup()
    expect(component.modifierQty({ amount: 3, modifierScope: 'line', modifiers: [extra] }, extra)).toEqual({
      perUnit: false,
      amount: 1,
    })
    expect(component.modifierQty({ amount: 1, modifierScope: 'unit', modifiers: [extra] }, extra)).toEqual({
      perUnit: false,
      amount: 1,
    })
  })
})

describe('OrderDialog — „Bestellung leeren" fragt nach (#795)', () => {
  it('„Abbrechen" in der Rückfrage lässt den Warenkorb stehen; die Rückfrage ist nicht wegklickbar', () => {
    const { component, openedDialogs, dialogResult } = setup()
    component.increaseLineItem(product('p-1'))
    dialogResult.value = false

    component.setDeleteSubbuttons()
    component.functionButtons.find((b: { _id?: string }) => b._id === 'deleteOrder').callback()

    expect(openedDialogs).toHaveLength(1)
    expect(openedDialogs[0].disableClose).toBe(true)
    expect(component.lineItems).toHaveLength(1)
  })

  it('das Menü bietet keinen zweiten Weg zum Löschen einer Kombination mehr', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))

    component.setDeleteSubbuttons()

    expect(component.functionButtons.map((b: { _id?: string }) => b._id)).toEqual(['deleteOrder'])
  })
})

/**
 * Lösen und Löschen einer markierten Kombination sitzen seit core#829 in der Steuerleiste unter der
 * Kombination (Konzept §5). Bis dahin waren es Funktionstasten über dem Raster (#795), die das Raster
 * verdrängten — ein Kacheltap in die markierte Kombination (#271) war dann gar nicht möglich.
 */
describe('OrderDialog — markierte Kombination in der Steuerleiste (core#829)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function combinedPair(component: any): void {
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))
    component.combineAllArticles()
    component.unselectProduct()
  }

  it('der Header-Tap markiert nur — keine Funktionstasten über dem Raster', () => {
    const { component } = setup()
    combinedPair(component)

    component.toggleCombinationSelection(0)

    expect(component.isWholeCombinationSelected()).toBe(true)
    expect(component.functionButtons).toEqual([])
    expect(component.selectionQuantity()).toBeNull()
  })

  it('„Kombi lösen" macht freie Zeilen daraus und hebt die Markierung auf', () => {
    const { component } = setup()
    combinedPair(component)
    component.toggleCombinationSelection(0)

    component.resolveSelectedCombination()

    expect(component.combinations).toHaveLength(0)
    expect(component.lineItems).toHaveLength(2)
    expect(component.selectedCombinationIndex).toEqual([null, null])
  })

  it('„Kombi lösen" tut nichts, solange nur eine Position markiert ist', () => {
    const { component } = setup()
    combinedPair(component)
    component.selectCombinationByIndex(0, 1)

    component.resolveSelectedCombination()

    expect(component.combinations).toHaveLength(1)
  })

  it('Löschen entfernt die ganze Kombination, mit Rückgängig', () => {
    const { component, noticeRefs } = setup()
    combinedPair(component)
    component.toggleCombinationSelection(0)
    expect(component.canMutateSelection()).toBe(true)

    component.deleteSelection()

    expect(component.lineItems).toHaveLength(0)
    noticeRefs[noticeRefs.length - 1].triggerAction()
    expect(component.combinations).toHaveLength(1)
  })

  it('das Kombi-Menü bietet kein Auflösen mehr — das sitzt an der markierten Kombination', () => {
    const { component } = setup()
    combinedPair(component)

    component.setCombiSubButtons()

    expect(component.functionButtons.map((b: { _id?: string }) => b._id)).not.toContain('resolveCombination')
  })
})

/**
 * 3× Schnitzel + Rotwein: Bis #795 wanderten beim Kombinieren immer alle drei Schnitzel in die
 * Kombination, und aus einer Kombination ließ sich kein einzelnes Stück wieder lösen. Eine
 * Kombination ordnet Stücke einer Person zu — sie muss deshalb Stückzahlen kennen.
 */
describe('OrderDialog — Stückzahlen beim Kombinieren und Herauslösen (#795)', () => {
  type Line = { name: string; amount: number; bundleNumber?: number | null }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const shape = (component: any) => ({
    combinations: component.combinations.map((c: Line[]) => c.map(l => `${l.amount}×${l.name}`)),
    free: component.lineItems
      .filter((l: Line) => l.bundleNumber === null || l.bundleNumber === undefined)
      .map((l: Line) => `${l.amount}×${l.name}`),
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function threeSchnitzelAndWine(component: any): void {
    for (let i = 0; i < 3; i++) component.increaseLineItem(product('schnitzel'))
    component.increaseLineItem(product('wein'))
    component.unselectProduct()
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tile = (component: any, index: number) =>
    component.productButtons.find((b: { _id?: string }) => b._id === `combiButton${index}`)

  it('jeder Tipp auf die Kachel zählt ein Stück hoch, nach dem letzten ist sie aus', () => {
    const { component } = setup()
    threeSchnitzelAndWine(component)
    component.setCombiSubButtons()

    tile(component, 0).callback()
    expect(tile(component, 0).pressed).toBe(true)
    expect(tile(component, 0).countLabel).toBe('1/3')
    tile(component, 0).callback()
    expect(tile(component, 0).countLabel).toBe('2/3')
    tile(component, 0).callback()
    tile(component, 0).callback()

    expect(tile(component, 0).pressed).toBe(false)
    expect(tile(component, 0).countLabel).toBeUndefined()
  })

  it('KOMBINIEREN nimmt nur die gezählten Stück, der Rest bleibt frei', () => {
    const { component } = setup()
    threeSchnitzelAndWine(component)
    component.setCombiSubButtons()

    tile(component, 0).callback() // 1/3
    tile(component, 1).callback() // Wein
    component.increaseCombination()

    expect(shape(component)).toEqual({
      combinations: [['1×Artikel schnitzel', '1×Artikel wein']],
      free: ['2×Artikel schnitzel'],
    })
  })

  it('„Alle Artikel kombinieren" nimmt weiterhin ganze Zeilen', () => {
    const { component } = setup()
    threeSchnitzelAndWine(component)

    component.combineAllArticles()

    expect(shape(component)).toEqual({ combinations: [['3×Artikel schnitzel', '1×Artikel wein']], free: [] })
  })

  it('„Alle Artikel kombinieren" hebt die Markierung auf — „Pos.-Rab." ist danach gesperrt (#1011)', () => {
    const { component } = setup()
    component.increaseLineItem(product('schnitzel'))
    component.increaseLineItem(product('wein'))
    component.selectProduct(0)
    expect(component.canApplyLineDiscount()).toBe(true)

    component.combineAllArticles()

    expect(component.canApplyLineDiscount()).toBe(false)
  })

  it('Herauslösen nimmt so viele Stück, wie der Multiplikator zeigt, und liefert die Zahl', () => {
    const { component } = setup()
    threeSchnitzelAndWine(component)
    component.combineAllArticles()
    component.selectCombinationByIndex(0, 0)
    component.numpadAction(2)

    expect(component.releaseCount()).toBe(2)
    component.releaseFromCombination()

    expect(shape(component)).toEqual({
      combinations: [['1×Artikel schnitzel', '1×Artikel wein']],
      free: ['2×Artikel schnitzel'],
    })
    expect(component.multiplier).toBe(1)
  })

  it('ohne Multiplikator löst es ein Stück und führt es mit einer gleichen freien Zeile zusammen', () => {
    const { component } = setup()
    threeSchnitzelAndWine(component)
    component.setCombiSubButtons()
    tile(component, 0).callback()
    tile(component, 0).callback() // 2/3
    tile(component, 1).callback()
    component.increaseCombination() // Kombination 2× Schnitzel + Wein, frei 1× Schnitzel
    component.selectCombinationByIndex(0, 0)

    expect(component.releaseCount()).toBe(1)
    component.releaseFromCombination()

    expect(shape(component)).toEqual({
      combinations: [['1×Artikel schnitzel', '1×Artikel wein']],
      free: ['2×Artikel schnitzel'],
    })
  })

  it('bleibt nur eine Position übrig, löst sich die Kombination auf', () => {
    const { component } = setup()
    component.increaseLineItem(product('schnitzel'))
    component.increaseLineItem(product('wein'))
    component.combineAllArticles()
    component.selectCombinationByIndex(0, 1)

    component.releaseFromCombination()

    expect(shape(component)).toEqual({ combinations: [], free: ['1×Artikel schnitzel', '1×Artikel wein'] })
  })

  it('ein Multiplikator über der Stückzahl löst die ganze Position', () => {
    const { component } = setup()
    threeSchnitzelAndWine(component)
    component.combineAllArticles()
    component.selectCombinationByIndex(0, 0)
    component.numpadAction(9)

    expect(component.releaseCount()).toBe(3)
  })

  it('an einer freien Zeile gibt es nichts herauszulösen', () => {
    const { component } = setup()
    threeSchnitzelAndWine(component)
    component.selectProduct(0)

    expect(component.releaseCount()).toBeNull()
  })
})

/**
 * Kassenbildschirm B1 (core#829): Der Tipp auf eine Zeile wählt nur aus, die Steuerleiste darunter
 * trägt −, +, Anpassen und Löschen (Konzept §5 „Zeilenauswahl"). Bis dahin öffnete der Tipp sofort
 * das Panel und nahm das Raster weg, auch wenn nur die Menge zu ändern war.
 */
describe('Kasse — Zeilenauswahl und Steuerleiste (core#829)', () => {
  const ui = { index: 1, showOptionsAuto: false, hideOnMainScreen: false }
  const ketchup = {
    externalId: '018f0000-0000-7000-8000-00000000a001',
    version: 1,
    ingredientName: 'Ketchup',
    initialQuantity: 1,
    quantity: 1,
    onlyOutsideConsumption: false,
    isRemovable: true,
    priceAdjustment: 0,
  }
  // Anpassbar ist, was Zutaten trägt — beide Artikel öffnen damit das Panel.
  const customizable = (id: string) => product(id, { ui, ingredientReferences: [ketchup] } as never)
  const burger = () => customizable('burger')

  it('der Tipp wählt die Zeile aus, ohne das Panel zu öffnen; der zweite hebt die Auswahl auf', () => {
    const p = burger()
    const { component } = setup({ catalog: [p] })
    component.increaseLineItem(p)
    component.unselectProduct()

    component.toggleProductSelection(0)

    expect(component.selectedProductIndex).toBe(0)
    expect(component.customizeModel()).toBeNull()

    component.toggleProductSelection(0)

    expect(component.selectedProductIndex).toBeNull()
  })

  it('„Anpassen" öffnet das Panel für die markierte Zeile', () => {
    const p = burger()
    const { component } = setup({ catalog: [p] })
    component.increaseLineItem(p)
    component.unselectProduct()
    component.toggleProductSelection(0)

    component.customizeSelection()

    expect(component.customizeModel()?.name).toBe('Artikel burger')
  })

  it('ist das Panel offen, schließt der Tipp auf eine andere Zeile es und markiert sie (core#1086)', () => {
    const p = burger()
    const fries = customizable('fries')
    const { component } = setup({ catalog: [p, fries] })
    component.increaseLineItem(p)
    component.increaseLineItem(fries)
    component.unselectProduct()
    component.toggleProductSelection(0)
    component.customizeSelection()

    component.toggleProductSelection(1)

    // Bis core#1086 zog das Panel zur neuen Zeile mit — am Gerät war nicht zu erkennen, welche man bearbeitet.
    expect(component.customizeModel()).toBeNull()
    expect(component.selectedProductIndex).toBe(1)
  })

  it('der Tipp auf die offene Zeile schließt das Panel', () => {
    const p = burger()
    const { component } = setup({ catalog: [p] })
    component.increaseLineItem(p)
    component.unselectProduct()
    component.toggleProductSelection(0)
    component.customizeSelection()

    component.toggleProductSelection(0)

    expect(component.customizeModel()).toBeNull()
  })

  it('die Steuerleiste zeigt die Menge der markierten Zeile; Minus ist bei 1 aus', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.unselectProduct()
    component.toggleProductSelection(0)

    expect(component.selectionQuantity()).toBe(1)
    expect(component.canDecreaseSelection()).toBe(false)

    component.increaseSelectedQuantity()

    expect(component.selectionQuantity()).toBe(2)
    expect(component.canDecreaseSelection()).toBe(true)
  })

  it('zählt für „Gesamt · n Artikel" Stücke, nicht Zeilen', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))

    expect(component.articleCount()).toBe(3)
  })
})

describe('Kasse — Seite des Warenkorbs je Mitarbeiter (core#829)', () => {
  it('ohne Wahl links, wie bisher', () => {
    const { component } = setup()

    expect(component.handedness()).toBe('left')
  })

  it('folgt posHandedness des angemeldeten Mitarbeiters', () => {
    const { component } = setup({ posHandedness: 'right' })

    expect(component.handedness()).toBe('right')
  })

  it('folgt einer Wahl im Avatar-Menü sofort, ohne neu geladenen Mitarbeiter (core#833)', () => {
    const { component, chosenHandedness } = setup({ posHandedness: 'left' })

    chosenHandedness.set('right')

    expect(component.handedness()).toBe('right')
  })
})

describe('Kasse — Blocker folgt dem Standort (core#868)', () => {
  it('verschwindet, sobald der Standort nach dem Neuladen auf /kasse eintrifft', async () => {
    const activeLocation = signal<unknown>(undefined)
    const { component } = setup({ activeLocation })
    await component.ngOnInit()
    component.ngOnDestroy()

    expect(component.blockingReason()).toBe('Standort konnte nicht geladen werden.')

    activeLocation.set({ _id: 'loc-1', settings: {}, operationMode: 'full' })

    expect(component.blockingReason()).toBeNull()
  })

  it('blockiert wieder, wenn der Standort wegfällt', () => {
    const activeLocation = signal<unknown>({ _id: 'loc-1', settings: {}, operationMode: 'full' })
    const { component } = setup({ activeLocation })

    expect(component.blockingReason()).toBeNull()

    activeLocation.set(undefined)

    expect(component.blockingReason()).toBe('Standort konnte nicht geladen werden.')
  })
})

describe('OrderDialog — Standard-Bestellart des Terminals (core#1166)', () => {
  it('ohne Terminal-Wert gilt der Betriebsmodus wie bisher', () => {
    expect(setup({ operationMode: 'pos-cashier' }).component.orderChannel()).toBe('pos')
    expect(setup({ operationMode: 'orders-only' }).component.orderChannel()).toBe('telephone')
  })

  it('der Terminal-Wert schlaegt den Betriebsmodus in beide Richtungen', () => {
    expect(setup({ operationMode: 'pos-cashier', deviceOrderChannel: 'telephone' }).component.orderChannel()).toBe(
      'telephone',
    )
    expect(setup({ operationMode: 'orders-only', deviceOrderChannel: 'pos' }).component.orderChannel()).toBe('pos')
  })

  it('der Umschalter ueberschreibt die Vorbelegung dieser einen Bestellung', () => {
    const { component } = setup({ operationMode: 'pos-cashier', deviceOrderChannel: 'telephone' })
    component.toggleOrderChannel()
    expect(component.orderChannel()).toBe('pos')
  })

  it('eine Server-Aenderung waehrend der Bestellung ueberschreibt die Wahl des Kassierers nie', () => {
    const { component, deviceOrderChannel } = setup({ operationMode: 'pos-cashier', deviceOrderChannel: 'telephone' })
    component.toggleOrderChannel() // Kassierer waehlt Kasse

    deviceOrderChannel.set('telephone') // Realtime-Event: Owner stellt um
    deviceOrderChannel.set(null)

    expect(component.orderChannel()).toBe('pos')
  })

  it('eine Server-Aenderung wirkt erst ab der naechsten Bestellung', () => {
    const first = setup({ operationMode: 'pos-cashier', deviceOrderChannel: 'telephone' })
    first.deviceOrderChannel.set('pos')
    expect(first.component.orderChannel()).toBe('telephone')

    expect(setup({ operationMode: 'pos-cashier', deviceOrderChannel: 'pos' }).component.orderChannel()).toBe('pos')
  })

  it('der gesendete Kanal ist der vorbelegte', async () => {
    const { component, createdOrders } = setup({ operationMode: 'orders-only', deviceOrderChannel: 'pos' })
    component.increaseLineItem(product('p-1'))
    await component.placeOrder()
    expect(createdOrders[0]['orderChannel']).toBe('pos')
  })
})

describe('OrderDialog — Bezahlansicht „nur Bar" (core#831)', () => {
  const cashier = { operationMode: 'pos-cashier' }

  it('heißt im Kassenbetrieb „Bezahlen", im Bestellbetrieb bleibt es beim Bestellen', () => {
    expect(setup(cashier).component.paysAtCounter()).toBe(true)
    expect(setup({ operationMode: 'orders-only' }).component.paysAtCounter()).toBe(false)
  })

  it('bezahlt im Bestellbetrieb nie, auch wenn der Kanal auf Kasse umgeschaltet wird', () => {
    // Im Bestellbetrieb steht der Kanal vorbelegt auf Telefon; das Umschalten auf Kasse darf daran nichts ändern.
    const { component } = setup({ operationMode: 'orders-only' })
    component.toggleOrderChannel()

    expect(component.orderChannel()).toBe('pos')
    expect(component.paysAtCounter()).toBe(false)
  })

  it('kassiert die Summe nach Rabatt, wie sie die Primärtaste zeigt', async () => {
    const { component } = setup(cashier)
    component.increaseLineItem(product('p-1'))
    component.selectedManualDiscount.set(managedDiscount())

    await component.placeOrder()

    expect(component.payment()?.total).toBe(8)
  })

  it('bezahlt nur Barverkäufe an der Kasse: Telefon, Personalessen und Firmenkunde gehen den alten Weg', () => {
    const phone = setup(cashier)
    phone.component.toggleOrderChannel()
    expect(phone.component.paysAtCounter()).toBe(false)

    const customer = setup(cashier)
    customer.component._customer = { _id: 'c-1', name1: 'Firma' }
    expect(customer.component.paysAtCounter()).toBe(false)
  })

  it('legt die Bestellung mit vorab vergebener ID an, öffnet die Bezahlansicht und bleibt in der Kasse', async () => {
    const { component, createdOrders, closeCalls } = setup(cashier)
    component.increaseLineItem(product('p-1'))

    await component.placeOrder()

    expect(createdOrders).toHaveLength(1)
    const orderId = createdOrders[0]['_id'] as string
    expect(orderId).toMatch(/^[0-9a-f-]{36}$/)
    expect(component.payment()).toEqual({ orderId, total: 10 })
    expect(component.sheetOpen()).toBe(true)
    // Geschlossen wird erst nach Kassieren oder „Offen lassen" — vorher darf die Route nicht neu aufbauen.
    expect(closeCalls).toEqual([])
    // Der Warenkorb ist leer: Die Bestellung steht schon auf dem Server.
    expect(component.lineItems).toEqual([])
  })

  it('ohne Kassenbetrieb legt placeOrder wie bisher an und schließt sofort', async () => {
    const { component, createdOrders, closeCalls } = setup({ operationMode: 'orders-only' })
    component.increaseLineItem(product('p-1'))

    await component.placeOrder()

    expect(createdOrders[0]['_id']).toBeUndefined()
    expect(component.payment()).toBeNull()
    expect(closeCalls).toEqual(['order-placed'])
  })

  it('behält die Positionen, wenn das Anlegen scheitert, und öffnet keine Bezahlansicht', async () => {
    const { component, closeCalls } = setup({ ...cashier, createOrderResult: null })
    component.increaseLineItem(product('p-1'))

    await component.placeOrder()

    expect(component.payment()).toBeNull()
    expect(closeCalls).toEqual([])
    expect(component.lineItems).toHaveLength(1)
  })

  it('kassiert über OrderCheckoutService.payCash mit der Summe der Primärtaste und schließt danach', async () => {
    const { component, createdOrders, payCashCalls, closeCalls } = setup(cashier)
    component.increaseLineItem(product('p-1'))
    await component.placeOrder()

    await component.onCollect()

    expect(payCashCalls).toHaveLength(1)
    expect(payCashCalls[0]).toMatchObject({ orderId: createdOrders[0]['_id'], total: 10, cashierId: CURRENT_USER_ID })
    expect(component.payment()).toBeNull()
    expect(closeCalls).toEqual(['order-placed'])
  })

  it('bleibt in der Bezahlansicht, wenn das Kassieren scheitert, und kassiert nicht doppelt', async () => {
    const { component, payCashCalls, closeCalls } = setup({ ...cashier, payCashResult: 'failed' })
    component.increaseLineItem(product('p-1'))
    await component.placeOrder()

    await component.onCollect()

    expect(component.payment()).not.toBeNull()
    expect(closeCalls).toEqual([])
    expect(component.paying()).toBe(false)
    await component.onCollect()
    expect(payCashCalls).toHaveLength(2)
  })

  it('meldet eine verweigerte Kassen-Freigabe und lässt die Bestellung offen stehen', async () => {
    const { component, notices, closeCalls } = setup({ ...cashier, payCashResult: 'cash-session-declined' })
    component.increaseLineItem(product('p-1'))
    await component.placeOrder()

    await component.onCollect()

    expect(notices.map(c => c.message)).toEqual(['Kasse nicht freigegeben. Die Bestellung bleibt offen.'])
    expect(component.payment()).not.toBeNull()
    expect(closeCalls).toEqual([])
  })

  it('meldet eine ausbleibende Antwort quittierpflichtig und lässt die Bezahlansicht stehen (core#1348)', async () => {
    const { component, notices, closeCalls } = setup({ ...cashier, payCashResult: 'timeout' })
    component.increaseLineItem(product('p-1'))
    await component.placeOrder()

    await component.onCollect()

    expect(notices).toEqual([
      { message: posInstant('de', 'ORDER_DIALOG.PAYMENT_TIMEOUT'), action: undefined, sticky: true },
    ])
    expect(component.payment()).not.toBeNull()
    expect(closeCalls).toEqual([])
    expect(component.paying()).toBe(false)
  })

  describe('Frist beim Anlegen (core#1351)', () => {
    /** So meldet `applySocketDeadline` eine Frist: `data.reason` ist `frist` oder `trennung`. */
    const deadline = (reason: 'frist' | 'trennung' = 'frist') =>
      Object.assign(new Error('Keine Antwort von orders.create'), { code: 408, data: { reason } })
    /** So lehnt die Edge eine schon vorhandene `_id` ab (`rejectDuplicateOrderId`). */
    const duplicate = () =>
      Object.assign(new Error('Diese Bestellung ist bereits angelegt.'), { code: 409, data: { code: 'ORDER_7002' } })

    it('meldet die Frist quittierpflichtig, behält den Warenkorb und schickt beim nächsten Versuch dieselbe ID', async () => {
      const { component, createdOrders, notices, createOptions } = setup({
        ...cashier,
        createOrderErrors: [deadline('trennung')],
      })
      component.increaseLineItem(product('p-1'))

      await component.placeOrder()

      expect(notices).toEqual([
        { message: posInstant('de', 'ORDER_DIALOG.ORDER_TIMEOUT'), action: undefined, sticky: true },
      ])
      expect(component.payment()).toBeNull()
      expect(component.lineItems).toHaveLength(1)
      // Die eigene Meldung ersetzt die allgemeine aus `handleError`.
      expect(createOptions[0]?.isExpectedError?.(deadline())).toBe(true)

      await component.placeOrder()

      expect(createdOrders).toHaveLength(2)
      expect(createdOrders[1]['_id']).toBe(createdOrders[0]['_id'])
      expect(component.payment()).toEqual({ orderId: createdOrders[0]['_id'], total: 10 })
    })

    it('übernimmt die vorhandene Bestellung, wenn die Edge die wiederholte ID mit 409 ablehnt', async () => {
      const { component, createdOrders, notices, createOptions, refreshCalls, closeCalls } = setup({
        ...cashier,
        createOrderErrors: [deadline(), duplicate()],
      })
      component.increaseLineItem(product('p-1'))
      await component.placeOrder()

      await component.placeOrder()

      expect(createOptions[1]?.isExpectedError?.(duplicate())).toBe(true)
      expect(component.payment()).toEqual({ orderId: createdOrders[0]['_id'], total: 10 })
      expect(component.lineItems).toEqual([])
      expect(refreshCalls).toHaveLength(1)
      expect(notices.map(n => n.message)).toEqual([
        posInstant('de', 'ORDER_DIALOG.ORDER_TIMEOUT'),
        posInstant('de', 'ORDER_DIALOG.ORDER_ADOPTED'),
      ])
      expect(closeCalls).toEqual([])
    })

    it('vergibt eine neue ID, wenn der Warenkorb nach der Frist geändert wurde', async () => {
      const { component, createdOrders } = setup({ ...cashier, createOrderErrors: [deadline()] })
      component.increaseLineItem(product('p-1'))
      await component.placeOrder()

      component.increaseLineItem(product('p-2'))
      await component.placeOrder()

      expect(createdOrders).toHaveLength(2)
      expect(createdOrders[1]['_id']).not.toBe(createdOrders[0]['_id'])
    })

    it('vergibt eine neue ID, wenn ein Positionsrabatt nach der Frist auf eine andere Zeile wandert', async () => {
      const { component, createdOrders } = setup({ ...cashier, createOrderErrors: [deadline()] })
      component.increaseLineItem(product('p-1'))
      component.increaseLineItem(product('p-2'))
      discountLine(component, 0)
      await component.placeOrder()

      // Gleiche Summe, gleiche Positionen, nur der Rabatt sitzt auf der anderen Zeile.
      component.lineDiscounts.set({})
      discountLine(component, 1)
      await component.placeOrder()

      expect(createdOrders).toHaveLength(2)
      expect(createdOrders[1]['_id']).not.toBe(createdOrders[0]['_id'])
    })

    it('behält die ID nach einer Ablehnung des Servers nicht', async () => {
      const { component, createdOrders, createOptions } = setup({ ...cashier, createOrderErrors: [new Error('Netz')] })
      component.increaseLineItem(product('p-1'))
      await component.placeOrder()

      await component.placeOrder()

      expect(createOptions[0]?.isExpectedError?.(new Error('Netz'))).toBe(false)
      expect(createdOrders[1]['_id']).not.toBe(createdOrders[0]['_id'])
    })

    it('übernimmt bei einer 409 ohne vorherige Frist nichts und lässt `handleError` melden', async () => {
      const { component, createOptions, refreshCalls } = setup({ ...cashier, createOrderErrors: [duplicate()] })
      component.increaseLineItem(product('p-1'))

      await component.placeOrder()

      expect(createOptions[0]?.isExpectedError?.(duplicate())).toBe(false)
      expect(component.payment()).toBeNull()
      expect(component.lineItems).toHaveLength(1)
      expect(refreshCalls).toEqual([])
    })
  })

  it('legt bei zwei schnellen Tipps nur eine Bestellung an, solange das Anlegen läuft', async () => {
    const { component, createdOrders, releaseCreate } = setup({ ...cashier, holdCreate: true })
    component.increaseLineItem(product('p-1'))

    const first = component.placeOrder()
    const second = component.placeOrder()
    expect(component.placing()).toBe(true)
    expect(component.sheetOpen()).toBe(true)
    // Erst wenn `createOrder` aufgerufen und offen ist, kann der „Server" antworten.
    await new Promise(resolve => setTimeout(resolve, 0))
    releaseCreate()
    await Promise.all([first, second])

    expect(createdOrders).toHaveLength(1)
    expect(component.placing()).toBe(false)
  })

  // core#1217: `setCustomerSubButtons` rief den Firmenkunden-Loader nicht mehr auf (auskommentiert).
  describe('Kunden-Button: Firmenkunden laden (core#1217)', () => {
    const acme = { _id: 'c-1', name1: 'Acme GmbH' }
    const beta = { _id: 'c-2', name1: 'Beta GmbH' }

    it('lädt die Firmenkunden sortiert nach Name und zeigt sie an', async () => {
      const { component, corporateFindCalls } = setup({ corporateCustomers: { data: [acme, beta], total: 2 } })

      component.setCustomerSubButtons()
      await vi.waitFor(() => expect(component.corporateCustomers).toEqual([acme, beta]))

      expect(corporateFindCalls).toEqual([{ query: { $sort: { name1: 1, _id: 1 }, $limit: 200, $skip: 0 } }])
      expect(component.totalCorporateCustomers).toBe(2)
    })

    it('holt weitere Seiten nach, bis alle Firmenkunden da sind, und sortiert ohne Groß-/Kleinschreibung', async () => {
      const first = Array.from({ length: 200 }, (_, i) => ({
        _id: `c-${i}`,
        name1: `Kunde ${String(i).padStart(3, '0')}`,
      }))
      const last = { _id: 'c-x', name1: 'acme' }
      const { component, corporateFindCalls } = setup({
        corporatePages: [
          { data: first, total: 201 },
          { data: [last], total: 201 },
        ],
      })

      component.setCustomerSubButtons()
      await vi.waitFor(() => expect(component.corporateCustomers).toHaveLength(201))

      expect(corporateFindCalls.map(c => (c as { query: { $skip: number } }).query.$skip)).toEqual([0, 200])
      expect(component.corporateCustomers[0].name1).toBe('acme')
    })

    it('behält die bisher geladenen Firmenkunden, wenn eine Folgeseite scheitert', async () => {
      const first = Array.from({ length: 200 }, (_, i) => ({
        _id: `c-${i}`,
        name1: `Kunde ${String(i).padStart(3, '0')}`,
      }))
      const { component, corporateFindCalls } = setup({ corporatePages: [{ data: first, total: 450 }] })

      component.setCustomerSubButtons()
      await vi.waitFor(() => expect(component.corporateCustomers).toHaveLength(200))

      expect(corporateFindCalls).toHaveLength(2)
    })

    it('filtert nach Buchstaben, setzt per Reset zurück und blättert', async () => {
      const many = Array.from({ length: 30 }, (_, i) => ({
        _id: `a-${i}`,
        name1: `Alpha ${String(i).padStart(2, '0')}`,
      }))
      const { component } = setup({ corporateCustomers: { data: [...many, beta], total: 31 } })
      component.setCustomerSubButtons()
      await vi.waitFor(() => expect(component.corporateCustomers).toHaveLength(31))

      component.applyCharacterFilter('B')
      expect(component.pagedCorporateCustomers).toEqual([beta])
      component.applyCharacterFilter('A')
      expect(component.customerPageCount).toBe(2)
      component.changeCustomerPage(1)
      expect(component.pagedCorporateCustomers).toHaveLength(6)
      component.changeCustomerPage(1)
      expect(component.customerPage).toBe(1)
      component.resetCharacterFilter()
      expect(component.customerCharacter).toBeNull()
      expect(component.customerPage).toBe(0)
      expect(component.pagedCorporateCustomers).toHaveLength(24)
    })

    // core#1224: Statt eines stummen oder fehlenden Panels sagt die Kasse, warum keine Liste da ist.
    it('zeigt beim Laden einen Hinweis und nach dem Laden die Liste ohne Hinweis', async () => {
      const { component } = setup({ corporateCustomers: { data: [acme], total: 1 } })

      component.setCustomerSubButtons()
      expect(component.customerNotice).toBe('Firmenkunden werden geladen …')

      await vi.waitFor(() => expect(component.corporateCustomers).toEqual([acme]))
      expect(component.customerNotice).toBeNull()
    })

    it('sagt offline, dass die Firmenkunden nicht verfügbar sind, wenn auch der Cache leer ist', async () => {
      const { component } = setup({ corporateCustomers: [], connectionStatus: 'disconnected' })

      component.setCustomerSubButtons()

      await vi.waitFor(() => expect(component.customerNotice).toMatch(/^Offline:/))
    })

    it('meldet ein Ladefehler online im Panel statt still zu bleiben', async () => {
      const { component } = setup({ corporateCustomers: new Error('boom') })

      component.setCustomerSubButtons()

      await vi.waitFor(() => expect(component.customerNotice).toBe('Die Firmenkunden konnten nicht geladen werden.'))
    })

    it('sagt offline auch bei einem Ladefehler Offline statt „nicht geladen“', async () => {
      const { component } = setup({ corporateCustomers: new Error('boom'), connectionStatus: 'disconnected' })

      component.setCustomerSubButtons()

      await vi.waitFor(() => expect(component.customerNotice).toMatch(/^Offline:/))
    })

    it('lässt einen späten Ladefehler keinen Hinweis in eine inzwischen gewechselte Ansicht schreiben', async () => {
      const { component } = setup({ corporateCustomers: new Error('boom') })

      component.setCustomerSubButtons()
      component.clearButtons()
      await new Promise(resolve => setTimeout(resolve, 20))

      expect(component.customerNotice).toBeNull()
    })

    it('sagt online ohne Firmenkunden, dass noch keine angelegt sind', async () => {
      const { component } = setup({ corporateCustomers: [] })

      component.setCustomerSubButtons()

      await vi.waitFor(() => expect(component.customerNotice).toBe('Es sind noch keine Firmenkunden angelegt.'))
    })

    it('kommt auch mit einer Antwort ohne Paginierung zurecht', async () => {
      const { component } = setup({ corporateCustomers: [acme] })

      component.setCustomerSubButtons()
      await vi.waitFor(() => expect(component.corporateCustomers).toEqual([acme]))

      expect(component.totalCorporateCustomers).toBe(1)
    })

    it('lässt die Liste leer, wenn das Laden scheitert', async () => {
      const { component, corporateFindCalls } = setup({ corporateCustomers: new Error('offline') })

      component.setCustomerSubButtons()
      await vi.waitFor(() => expect(corporateFindCalls).toHaveLength(1))
      await new Promise(resolve => setTimeout(resolve, 0))

      expect(component.corporateCustomers).toEqual([])
    })

    it('verwirft eine späte Antwort, wenn die Ansicht inzwischen gewechselt hat', async () => {
      const { component, corporateFindCalls } = setup({ corporateCustomers: [acme] })

      component.setCustomerSubButtons()
      component.clearButtons()
      await vi.waitFor(() => expect(corporateFindCalls).toHaveLength(1))
      await new Promise(resolve => setTimeout(resolve, 0))

      expect(component.corporateCustomers).toEqual([])
    })

    it('übernimmt die Wahl eines Firmenkunden als Kunden der Bestellung', async () => {
      const { component } = setup({ corporateCustomers: [acme] })
      component.setCustomerSubButtons()
      await vi.waitFor(() => expect(component.corporateCustomers).toEqual([acme]))

      component.setCustomer(acme)

      expect(component.customer).toEqual(acme)
      expect(component.corporateCustomers).toEqual([])
    })
  })

  // core#1216: Eine Vorabfrage ohne Antwort hielt `placing` offen. `sheetOpen` sperrte damit „Bestellen" und das
  // Schließen, obwohl nichts gesendet wurde.
  it('gibt `placing` frei und geht in die Bezahlansicht, auch wenn die Ruhetag-Vorabfrage nie antwortet', async () => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { component, createdOrders } = setup({ ...cashier, closedDayNeverAnswers: true })
    component.increaseLineItem(product('p-1'))

    const placed = component.placeOrder()
    await vi.advanceTimersByTimeAsync(0)
    expect(component.sheetOpen()).toBe(true)

    await vi.advanceTimersByTimeAsync(CLOSED_DAY_STATUS_TIMEOUT_MS)

    // Vor `await placed`: Ohne Timeout löst `placed` nie auf, und die Zusicherung soll statt des Test-Timeouts scheitern.
    expect(component.placing()).toBe(false)
    await placed
    // Weiter in die Bezahlansicht; dass das Blatt jetzt offen ist, liegt an ihr, nicht an `placing`.
    expect(component.payment()).not.toBeNull()
    expect(createdOrders).toHaveLength(1)
  })

  it('löst einen Rabattcode nach gescheitertem Anlegen nicht ein zweites Mal ein', async () => {
    const { component, createdOrders, redeemCalls } = setup({ ...cashier, createOrderFailures: 1 })
    component.increaseLineItem(product('p-1'))
    component.appliedCodeDiscount.set({ ok: true, code: 'SOMMER' })

    await component.placeOrder()
    expect(component.payment()).toBeNull()
    await component.placeOrder()

    expect(redeemCalls).toHaveLength(1)
    expect(createdOrders).toHaveLength(2)
    // Dieselbe ID und derselbe Rabatt-Snapshot beim zweiten Versuch.
    expect(createdOrders[1]['_id']).toBe(createdOrders[0]['_id'])
    expect(createdOrders[1]['appliedDiscounts']).toEqual(createdOrders[0]['appliedDiscounts'])
    expect(component.payment()?.orderId).toBe(createdOrders[0]['_id'])
  })

  it('nimmt die Einlösung eines Codes nach geglücktem Anlegen nicht in die nächste Bestellung mit', async () => {
    const { component, createdOrders, redeemCalls } = setup(cashier)
    component.increaseLineItem(product('p-1'))
    component.appliedCodeDiscount.set({ ok: true, code: 'SOMMER' })
    await component.placeOrder()
    component.onKeepOpen()

    component.increaseLineItem(product('p-2'))
    component.appliedCodeDiscount.set({ ok: true, code: 'WINTER' })
    await component.placeOrder()

    expect(redeemCalls.map(call => call['code'])).toEqual(['SOMMER', 'WINTER'])
    expect(createdOrders[1]['_id']).not.toBe(createdOrders[0]['_id'])
  })

  it('öffnet bei einem Personalessen-Rabatt keine Bezahlansicht', async () => {
    const { component, closeCalls } = setup(cashier)
    component.increaseLineItem(product('p-1'))
    component.selectedManualDiscount.set(managedDiscount({ isStaffMeal: true }))

    expect(component.paysAtCounter()).toBe(false)
    await component.placeOrder()

    expect(component.payment()).toBeNull()
    expect(closeCalls).toEqual(['order-placed'])
  })

  it('„Offen lassen" kassiert nichts und schließt wie heute', async () => {
    const { component, payCashCalls, closeCalls } = setup(cashier)
    component.increaseLineItem(product('p-1'))
    await component.placeOrder()

    component.onKeepOpen()

    expect(payCashCalls).toEqual([])
    expect(component.payment()).toBeNull()
    expect(closeCalls).toEqual(['order-placed'])
  })

  it('sperrt Kassieren, solange ein Abschluss läuft', async () => {
    const { component, payCashCalls } = setup(cashier)
    component.increaseLineItem(product('p-1'))
    await component.placeOrder()
    component.paying.set(true)

    await component.onCollect()
    component.onKeepOpen()

    expect(payCashCalls).toEqual([])
    expect(component.payment()).not.toBeNull()
  })
})

// core#1453: Die Bestellannahme zeigt an einer Menü-Komponente nur den festgeschriebenen Aufschlag der Zeile,
// nie den Komponentenpreis und nichts aus der Filiale.
describe('OrderDialog — Aufschlag der Menü-Komponenten (core#1453)', () => {
  const line = (over: Record<string, unknown> = {}) => ({ amount: 1, ...over }) as never
  const slot = (over: Record<string, unknown> = {}) => ({ name: 'Cola', price: 5.5, amount: 1, ...over }) as never

  it('zeigt den festgeschriebenen Aufschlag, nicht den Komponentenpreis', () => {
    const { component } = setup()
    expect(component.menuSurcharge(line(), slot({ surcharge: 0.6 }))).toBe(0.6)
  })

  it('zeigt ohne Feld keinen Betrag, auch bei teurer Komponente', () => {
    const { component } = setup()
    expect(component.menuSurcharge(line(), slot())).toBe(0)
  })

  it('skaliert mit der Zeilenmenge und zeigt beim Festpreis-Menü nichts', () => {
    const { component } = setup()
    expect(component.menuSurcharge(line({ amount: 2 }), slot({ surcharge: 0.6 }))).toBe(1.2)
    expect(
      component.menuSurcharge(line({ amount: 2, bundlePricingMode: 'FIXED_PROPORTIONAL' }), slot({ surcharge: 0.6 })),
    ).toBe(0)
  })
})

// core#878: Seit die Kasse eine Route ist (core#828), erzeugt ein Neuladen auf `/kasse` die Komponente, bevor
// `LocationService.activeLocation()` gesetzt ist. Die Kanal-Vorbelegung wurde aber im Konstruktor einmal gelesen und
// blieb auf Telefon. (Die Pauschalpreise für Beilage und Getränk entfielen mit core#1453.)
describe('OrderDialog — Standort kommt nach dem Aufbau (core#878)', () => {
  const location = (over: Record<string, unknown> = {}) => ({
    _id: 'loc-1',
    operationMode: 'pos-cashier',
    ...over,
  })

  it('belegt den Kanal mit Kasse vor, sobald die Filiale im Kassenbetrieb geladen ist', () => {
    const activeLocation = signal<unknown>(undefined)
    const { component } = setup({ activeLocation: () => activeLocation() })
    expect(component.orderChannel()).toBe('telephone')

    activeLocation.set(location())

    expect(component.orderChannel()).toBe('pos')
  })

  it('belegt im Bestellbetrieb weiter Telefon vor', () => {
    const activeLocation = signal<unknown>(undefined)
    const { component } = setup({ activeLocation: () => activeLocation() })

    activeLocation.set(location({ operationMode: 'orders-only' }))

    expect(component.orderChannel()).toBe('telephone')
  })

  it('lässt die Wahl des Kassierers stehen, wenn der Standort neu geladen wird, ohne dass sich der Modus ändert', () => {
    const activeLocation = signal<unknown>(location())
    const { component } = setup({ activeLocation: () => activeLocation() })
    component.toggleOrderChannel()
    expect(component.orderChannel()).toBe('telephone')

    // Ein Refresh liefert ein neues Objekt mit demselben Modus.
    activeLocation.set(location({ _id: 'loc-1' }))

    expect(component.orderChannel()).toBe('telephone')
  })
})

// core#837: Die erste Ziffer ersetzt die Startmenge 1. Als erste Ziffer 0 stand der Multiplikator auf 0, und die
// nächste Kachel buchte eine Position mit Menge 0 (Summe 0 €, Zeile „0×").
describe('OrderDialog — Multiplikator beginnt nie mit 0 (core#837)', () => {
  const lineAmounts = (component: { lineItems: Array<{ amount: number }> }) => component.lineItems.map(l => l.amount)

  it('bucht nach einer Null als erster Ziffer mit Menge 1, nicht mit Menge 0', () => {
    const { component } = setup()

    component.numpadAction(0)
    component.increaseLineItem(product('p-1'))

    expect(lineAmounts(component)).toEqual([1])
  })

  it('zeigt den Multiplikator nach der Null weiter als × 1', () => {
    const { component } = setup()

    component.numpadAction(0)

    expect(component.multiplier).toBe(1)
  })

  it('lässt eine Null nach einer Ziffer gelten: 1, 0 → 10', () => {
    const { component } = setup()

    component.numpadAction(1)
    component.numpadAction(0)

    expect(component.multiplier).toBe(10)
  })

  it('nimmt nach der ignorierten Null die erste echte Ziffer als Menge: 0, 5 → 5', () => {
    const { component } = setup()

    component.numpadAction(0)
    component.numpadAction(5)
    component.increaseLineItem(product('p-1'))

    expect(lineAmounts(component)).toEqual([5])
  })

  it('mehrere führende Nullen bleiben ohne Wirkung: 0, 0, 3 → 3', () => {
    const { component } = setup()

    component.numpadAction(0)
    component.numpadAction(0)
    component.numpadAction(3)

    expect(component.multiplier).toBe(3)
  })

  it('setzt C wie bisher auf 1 zurück', () => {
    const { component } = setup()
    component.numpadAction(7)

    component.numpadReset()

    expect(component.multiplier).toBe(1)
  })
})

// core#908: Die Infozeile über der Gruppenleiste ist weg; Meldungen erscheinen als Hinweis über dem Raster und
// blenden sich aus. Stumm bleiben Leerlauf-Text und das Echo dessen, was Leiste und Funktionsblock schon zeigen.
describe('Kasse — Hinweis statt Infozeile (core#908)', () => {
  function withFakeTimers() {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
  }

  it('zeigt einen Fehler rot und blendet ihn nach sechs Sekunden aus, nicht schon nach vier', () => {
    withFakeTimers()
    const { component } = setup()

    component.setInfoBoxText('Erst eine Position im Warenkorb antippen', 'red')

    expect(component.notice()).toEqual({ text: 'Erst eine Position im Warenkorb antippen', tone: 'danger' })
    vi.advanceTimersByTime(4000)
    expect(component.notice()).not.toBeNull()
    vi.advanceTimersByTime(2000)
    expect(component.notice()).toBeNull()
  })

  it('zeigt eine Meldung ohne Farbe neutral und blendet sie nach vier Sekunden aus', () => {
    withFakeTimers()
    const { component } = setup()

    component.setInfoBoxText('Rabattcode SOMMER übernommen')

    expect(component.notice()).toEqual({ text: 'Rabattcode SOMMER übernommen', tone: 'neutral' })
    vi.advanceTimersByTime(4000)
    expect(component.notice()).toBeNull()
  })

  it('lässt eine neue Meldung ihre volle Zeit stehen, auch wenn die alte gerade ablief', () => {
    withFakeTimers()
    const { component } = setup()

    component.setInfoBoxText('erste')
    vi.advanceTimersByTime(3000)
    component.setInfoBoxText('zweite')
    vi.advanceTimersByTime(3000)

    expect(component.notice()?.text).toBe('zweite')
  })

  it('bleibt beim Leerlauf-Text und bei der Wahl einer Gruppe stumm und räumt einen offenen Hinweis ab', () => {
    const { component } = setup()

    component.setInfoBoxText('Für die Kombination werden min. 2 Artikel benötigt.', 'red')
    component.unselectProduct()
    expect(component.notice()).toBeNull()

    component.setInfoBoxText('Für die Kombination werden min. 2 Artikel benötigt.', 'red')
    component.createProductButtons({ _id: 'g-1', name: 'Getränke', color: '#0ea5e9' } as never)
    expect(component.notice()).toBeNull()
  })

  it('wiederholt nicht, was der Funktionsblock schon als Überschrift trägt', () => {
    const { component } = setup()
    ;(component as unknown as { _functionBlockLabel: string })._functionBlockLabel = 'Beilage'

    component.setInfoBoxText('Beilage')

    expect(component.notice()).toBeNull()
    expect(component.infoBoxText).toBe('Beilage')
  })
})

// core#965: Der Hauptbildschirm zeigt keine Funktionstasten; „Kombination" sitzt in der Warenkorb-Leiste.
describe('Kasse — Hauptbereich ohne Funktionstasten (core#965)', () => {
  it('zeigt ohne laufenden Ablauf keine Funktionstasten', () => {
    const { component } = setup()

    expect(component.functionButtons).toEqual([])
    expect(component.boardFunctionButtons).toEqual([])
  })

  it('öffnet setCombiSubButtons die Kombinationsansicht, deren Tasten dann allein stehen', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))

    component.setCombiSubButtons()

    expect(component.functionBlockLabel).toBe('Kombination')
    expect(component.boardFunctionButtons).toBe(component.functionButtons)
    expect(component.boardFunctionButtons.length).toBeGreaterThan(0)
  })

  it('meldet über setCombiSubButtons, wenn für eine Kombination Artikel fehlen', () => {
    const { component } = setup()

    component.setCombiSubButtons()

    expect(component.notice()).toEqual({ text: 'Für die Kombination werden min. 2 Artikel benötigt.', tone: 'danger' })
    expect(component.boardFunctionButtons).toEqual([])
  })
})

// core#1068: Die Gruppenleiste hebt die Gruppe hervor, deren Produkte das Raster zeigt.
describe('Kasse — aktive Produktgruppe (core#1068)', () => {
  it('merkt sich die gewählte Gruppe und wechselt mit der nächsten', () => {
    const { component } = setup()

    expect(component.activeProductGroupId()).toBeNull()
    component.createProductButtons({ _id: 'g-1', name: 'Getränke', color: '#0ea5e9' } as never)
    expect(component.activeProductGroupId()).toBe('g-1')
    component.createProductButtons({ _id: 'g-2', name: 'Speisen', color: '#e05d5d' } as never)
    expect(component.activeProductGroupId()).toBe('g-2')
  })

  it('hebt die Gruppe auch auf dem Rückweg ins Raster hervor (setProductButtonsByGroupId)', () => {
    const { component } = setup()
    component['productGroupService'].getProductGroupById = () => ({ _id: 'cat-1', name: 'Hauptgerichte' })
    component.setDeleteSubbuttons()

    component.setProductButtonsByGroupId('cat-1')

    expect(component.activeProductGroupId()).toBe('cat-1')
  })

  it('meldet die gewählte Gruppe hinter dem Burger, eine sichtbare nicht', () => {
    const { component } = setup()
    const versteckt = { _id: 'g-9', name: 'Saisonales', color: '#3cb0a0' }
    component.overflowProductGroups = [versteckt as never]

    component.createProductButtons({ _id: 'g-1', name: 'Getränke', color: '#0ea5e9' } as never)
    expect(component.activeOverflowGroup()).toBeUndefined()
    component.createProductButtons(versteckt as never)
    expect(component.activeOverflowGroup()).toEqual(versteckt)
  })

  it('verliert die Hervorhebung, sobald ein Ablauf das Raster ersetzt', () => {
    const { component } = setup()
    component.createProductButtons({ _id: 'g-1', name: 'Getränke', color: '#0ea5e9' } as never)

    component.setDeleteSubbuttons()

    expect(component.activeProductGroupId()).toBeNull()
  })
})

// core#1069: Schrittkopf der Abschlusskette, beschriftete Pager- und Tischkacheln, Ansichtsschlüssel für das Hereingleiten.
describe('Kasse — Schrittkopf und Ansichtswechsel (core#1069)', () => {
  const byName = (buttons: Array<{ name: string }>, name: string) => buttons.find(b => b.name === name) as any
  const states = (component: any) =>
    component.closingStepViews.map((s: any) => `${s.key}:${s.state}${s.value ? `=${s.value}` : ''}`)

  function chain() {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.locationService.showPagers = true
    component.locationService.showTables = true
    component.locationService.pagers = [7, 8]
    component.locationService.tables = ['3', '4']
    return component
  }

  it('führt Pager → Tisch → Zeit außer Haus mit den gewählten Werten', () => {
    const component = chain()

    component.selectDineLocation('OUTSIDE')
    expect(states(component)).toEqual(['pager:current', 'table:next', 'time:next'])

    byName(component.productButtons, '7').callback()
    expect(states(component)).toEqual(['pager:done=Pager 7', 'table:current', 'time:next'])

    byName(component.productButtons, '3').callback()
    expect(states(component)).toEqual(['pager:done=Pager 7', 'table:done=Tisch 3', 'time:current'])
  })

  it('zeigt im Haus keinen Zeit-Schritt', () => {
    const component = chain()

    component.selectDineLocation('INSIDE')

    expect(states(component)).toEqual(['pager:current', 'table:next'])
  })

  it('vergisst den Schritt, sobald eine andere Ansicht das Raster übernimmt', () => {
    const component = chain()
    component.selectDineLocation('OUTSIDE')

    component.createProductButtons({ _id: 'g-1', name: 'Getränke' } as never)

    expect(component.closingStepViews).toEqual([])
  })

  it('beschriftet Pager- und Tischkacheln mit ihrer Art', () => {
    const component = chain()
    component.selectDineLocation('OUTSIDE')
    expect(byName(component.productButtons, '7').kindLabel).toBe('Pager')

    byName(component.productButtons, '7').callback()
    expect(byName(component.productButtons, '3').kindLabel).toBe('Tisch')
  })

  it('hält den Ansichtsschlüssel, solange das Anpassen-Sheet offen ist', () => {
    const { component } = setup()
    component.createProductButtons({ _id: 'g-1', name: 'Getränke' } as never)
    const vorher = component.viewKey

    component.customizeModel.set({} as never)
    component.clearButtons()
    component.customizeModel.set({} as never)

    expect(component.viewKey).toBe(vorher)
  })

  it('beginnt jede Kette ohne Pager und Tisch eines abgebrochenen Versuchs', () => {
    const component = chain()
    component.selectDineLocation('OUTSIDE')
    byName(component.productButtons, '7').callback()
    byName(component.productButtons, '3').callback()
    component.createProductButtons({ _id: 'g-1', name: 'Getränke' } as never)

    component.selectDineLocation('OUTSIDE')
    expect(states(component)).toEqual(['pager:current', 'table:next', 'time:next'])
    byName(component.functionButtons, 'KEIN PAGER').callback()
    expect(states(component)).toEqual(['pager:done', 'table:current', 'time:next'])
    byName(component.functionButtons, 'KEIN TISCH').callback()

    expect(states(component)).toEqual(['pager:done', 'table:done', 'time:current'])
  })

  it('fragt den Tisch auch nach „KEIN PAGER" (core#1308)', () => {
    const component = chain()
    component.selectDineLocation('INSIDE')

    byName(component.functionButtons, 'KEIN PAGER').callback()

    expect(states(component)).toEqual(['pager:done', 'table:current'])
    expect(byName(component.productButtons, '3').kindLabel).toBe('Tisch')
  })

  it('vergisst den Pager bei „KEIN PAGER", auch wenn er schon gewählt war', () => {
    const component = chain()
    component.selectDineLocation('OUTSIDE')
    ;(component as unknown as { _pager: number })._pager = 8

    byName(component.functionButtons, 'KEIN PAGER').callback()

    expect(states(component)[0]).toBe('pager:done')
  })

  it('wechselt den Ansichtsschlüssel mit Schritt und Gruppe, nicht beim Buchen', () => {
    const { component } = setup()
    component['productService'].getProductsByGroupId = () => [product('p-1')]
    component.createProductButtons({ _id: 'g-1', name: 'Getränke' } as never)
    const gruppe1 = component.viewKey

    component.increaseLineItem(product('p-1'))
    expect(component.viewKey).toBe(gruppe1)

    component.createProductButtons({ _id: 'g-2', name: 'Speisen' } as never)
    expect(component.viewKey).not.toBe(gruppe1)

    component.locationService.showPagers = true
    component.locationService.pagers = [7]
    const vorher = component.viewKey
    component.selectDineLocation('OUTSIDE')
    expect(component.viewKey).not.toBe(vorher)
  })
})

describe('OrderDialog — ein Anpassen-Sheet für jedes Produkt (#1085)', () => {
  const cheese = () => product('cheese', { name: 'Käse', price: 0.5, productType: 'MODIFIER' } as never)
  const bacon = () => product('bacon', { name: 'Bacon', price: 1.5, productType: 'MODIFIER' } as never)
  /** Wie das Schnitzel am Gerät: keine abwählbare Zutat, keine Optionsgruppe. */
  const schnitzel = () => product('schnitzel', { name: 'Schnitzel' } as never)
  const pizza = () =>
    product('pizza', {
      name: 'Pizza',
      optionGroups: [
        {
          id: 'g-pizza',
          name: 'Belag',
          minSelections: 0,
          maxSelections: 3,
          freeQuantity: 0,
          options: [{ productId: 'cheese' }],
        },
      ],
    } as never)

  it('„Anpassen" an einem Produkt ohne Zutaten und Extras öffnet das Sheet mit Leerzustand statt des alten Rasters', () => {
    const { component } = setup({ catalog: [schnitzel()] })
    component.increaseLineItem(schnitzel())
    component.unselectProduct()
    component.toggleProductSelection(0)

    component.customizeSelection()

    expect(component.customizeModel()?.name).toBe('Schnitzel')
    expect(component.customizeModel()?.empty).toBe(true)
    expect(component.functionBlockLabel).not.toBe('Extras auswählen')
    expect(component.functionButtons.map((b: { name: string }) => b.name)).not.toContain('ABBRUCH')
    expect(component.functionButtons.map((b: { name: string }) => b.name)).not.toContain('Alle Modifier anzeigen')
  })

  it('Schnitzel und Pizza öffnen dieselbe Ansicht — nur der Inhalt unterscheidet sich', () => {
    const { component } = setup({ catalog: [schnitzel(), pizza(), cheese()] })
    component.increaseLineItem(schnitzel())
    component.increaseLineItem(pizza())

    component.selectProduct(0)
    expect(component.customizeModel()?.name).toBe('Schnitzel')
    component.onCustomizeFinished()

    component.selectProduct(1)
    expect(component.customizeModel()?.name).toBe('Pizza')
    expect(component.customizeModel()?.groups.map((g: { name: string }) => g.name)).toEqual(['Belag'])
    expect(component.customizeModel()?.empty).toBe(false)
  })

  it('„Alle Extras" blendet die Katalog-Modifier als Gruppe im Sheet ein und bucht sie unter dem Extra-Thema', () => {
    const { component } = setup({ catalog: [pizza(), cheese(), bacon()] })
    component.increaseLineItem(pizza())
    component.selectProduct(0)

    component.onCustomizeShowAllModifiers()
    const all = component.customizeModel()?.groups.find((g: { id: string }) => g.id === ALL_MODIFIERS_GROUP_ID)
    // Käse steht schon im Belag — doppelt zählte die Menge in beiden Gruppen.
    expect(all?.options.map((o: { name: string }) => o.name)).toEqual(['Bacon'])
    expect(component.customizeModel()?.showingAllModifiers).toBe(true)

    component.onCustomizeOptionIncreased({
      groupId: ALL_MODIFIERS_GROUP_ID,
      groupName: 'Alle Extras',
      productId: 'bacon',
    })
    const bacons = component.lineItems[0].modifiers.filter((m: { _id: string }) => m._id === 'bacon')
    expect(bacons.map((m: { amount: number; topic: string }) => [m.amount, m.topic])).toEqual([[1, 'Extras']])

    component.onCustomizeShowAllModifiers()
    expect(component.customizeModel()?.showingAllModifiers).toBe(false)
    // Ausgeblendet bleibt nur das gebuchte Extra stehen, nicht der ganze Katalog.
    expect(
      component
        .customizeModel()
        ?.groups.map((g: { id: string; options: Array<{ name: string }> }) => [g.id, g.options.map(o => o.name)]),
    ).toEqual([
      ['g-pizza', ['Käse']],
      [ALL_MODIFIERS_GROUP_ID, ['Bacon']],
    ])
  })

  it('ein Extra aus „Alle Extras" bleibt sichtbar — nach dem Ausblenden und nach dem Wiederöffnen', () => {
    const { component } = setup({ catalog: [schnitzel(), bacon()] })
    component.increaseLineItem(schnitzel())
    component.selectProduct(0)
    component.onCustomizeShowAllModifiers()
    component.onCustomizeOptionIncreased({
      groupId: ALL_MODIFIERS_GROUP_ID,
      groupName: 'Alle Extras',
      productId: 'bacon',
    })

    component.onCustomizeShowAllModifiers() // ausblenden
    expect(component.customizeModel()?.empty).toBe(false)
    expect(component.customizeModel()?.summary).toEqual([{ kind: 'extra', name: 'Bacon', amount: 1 }])

    component.onCustomizeFinished()
    component.selectProduct(0)
    const all = component.customizeModel()?.groups.find((g: { id: string }) => g.id === ALL_MODIFIERS_GROUP_ID)
    expect(all?.options.map((o: { name: string; amount: number }) => [o.name, o.amount])).toEqual([['Bacon', 1]])

    component.onCustomizeOptionDecreased({
      groupId: ALL_MODIFIERS_GROUP_ID,
      groupName: 'Alle Extras',
      productId: 'bacon',
    })
    expect(component.lineItems[0].modifiers).toEqual([])
  })

  it('ein Menü zeigt seine Menüschritte nicht als Extras', () => {
    const cola = product('cola')
    const menu = product('menu', {
      name: 'Menü',
      productType: 'BUNDLE',
      optionGroups: [
        {
          id: 'g-drink',
          name: 'Getränk',
          minSelections: 1,
          maxSelections: 1,
          freeQuantity: 1,
          options: [{ productId: 'cola' }],
        },
      ],
    } as never)
    const { component } = setup({ catalog: [menu, cola] })
    component.increaseLineItem(schnitzel())
    // Zeile direkt anlegen: der Menü-Ablauf selbst ist hier nicht Gegenstand.
    component.lineItems.push({ ...component.lineItems[0], _id: 'line-menu', externalId: 'ext-menu', name: 'Menü' })
    component.unselectProduct()
    component.toggleProductSelection(1)

    component.customizeSelection()

    expect(component.customizeModel()?.name).toBe('Menü')
    expect(component.customizeModel()?.groups).toEqual([])
  })
})

describe('OrderDialog — Zeilen-Tipp bei offenem Anpassen (#1086)', () => {
  const cheese = () => product('cheese', { name: 'Käse', price: 0.5, productType: 'MODIFIER' } as never)
  const schnitzel = () => product('schnitzel', { name: 'Schnitzel' } as never)
  const pizza = () =>
    product('pizza', {
      name: 'Pizza',
      optionGroups: [
        {
          id: 'g-pizza',
          name: 'Belag',
          minSelections: 0,
          maxSelections: 3,
          freeQuantity: 0,
          options: [{ productId: 'cheese' }],
        },
      ],
    } as never)

  it('Tipp auf eine andere Zeile schließt das Sheet und markiert die neue Zeile', () => {
    const { component } = setup({ catalog: [schnitzel(), pizza(), cheese()] })
    component.increaseLineItem(schnitzel())
    component.increaseLineItem(pizza())
    component.selectProduct(0)
    expect(component.customizeModel()?.name).toBe('Schnitzel')

    component.toggleProductSelection(1)

    expect(component.customizeModel()).toBeNull()
    expect(component.selectedProductIndex).toBe(1)

    component.customizeSelection()
    expect(component.customizeModel()?.name).toBe('Pizza')
  })

  it('übernimmt die Änderungen wie „Fertig" und markiert die Zeile auch nach dem Zusammenführen', () => {
    const { component } = setup({ catalog: [pizza(), cheese(), schnitzel()] })
    component.increaseLineItem(pizza())
    component.increaseLineItem(pizza()) // 2× Pizza
    component.increaseLineItem(schnitzel())
    component.selectProduct(0) // „1 Stück"
    component.onCustomizeOptionIncreased({ groupId: 'g-pizza', groupName: 'Belag', productId: 'cheese' })
    component.onCustomizeOptionDecreased({ groupId: 'g-pizza', groupName: 'Belag', productId: 'cheese' })
    // Das abgespaltene Stück ist wieder gleich der Restzeile — der Tipp führt beide zusammen.
    expect(component.lineItems.map((l: { name: string }) => l.name)).toEqual(['Pizza', 'Pizza', 'Schnitzel'])

    component.toggleProductSelection(2)

    expect(component.customizeModel()).toBeNull()
    expect(component.lineItems.map((l: { name: string; amount: number }) => [l.name, l.amount])).toEqual([
      ['Pizza', 2],
      ['Schnitzel', 1],
    ])
    expect(component.selectedProductIndex).toBe(1)
  })

  it('Tipp auf eine Position oder den Kopf einer Kombination schließt das Sheet und markiert sie', () => {
    const { component } = setup({ catalog: [schnitzel(), pizza(), cheese(), product('cola')] })
    component.increaseLineItem(schnitzel())
    component.increaseLineItem(product('cola'))
    component.combineAllArticles()
    component.unselectProduct()
    component.increaseLineItem(pizza())
    component.unselectProduct()
    component.selectProduct(component.lineItems.findIndex((l: { name: string }) => l.name === 'Pizza'))
    expect(component.customizeModel()?.name).toBe('Pizza')

    component.selectCombinationByIndex(0, 1)
    expect(component.customizeModel()).toBeNull()
    expect(component.selectedCombinationIndex).toEqual([0, 1])

    component.customizeSelection()
    expect(component.customizeModel()?.name).toBe('Artikel cola')
    component.toggleCombinationSelection(0)
    expect(component.customizeModel()).toBeNull()
    expect(component.selectedCombinationIndex).toEqual([0, null])
    expect(component.infoBoxText).toBe('Kombination 1 ausgewählt')
  })

  it('„1 Stück": Tipp auf die Restzeile führt das unveränderte Stück zurück und markiert die Restzeile', () => {
    const { component } = setup({ catalog: [pizza(), cheese(), schnitzel()] })
    component.increaseLineItem(pizza())
    component.increaseLineItem(pizza())
    component.increaseLineItem(schnitzel())
    component.selectProduct(0) // „1 Stück", das erste Plus spaltet ab
    component.onCustomizeOptionIncreased({ groupId: 'g-pizza', groupName: 'Belag', productId: 'cheese' })
    expect(component.lineItems.map((l: { amount: number }) => l.amount)).toEqual([1, 1, 1])

    component.toggleProductSelection(0)

    expect(component.customizeModel()).toBeNull()
    // Das Stück mit Käse bleibt eigene Zeile, die Markierung steht auf der getippten Restzeile.
    expect(
      component.lineItems.map((l: { name: string; modifiers: Array<{ name: string }> }) => [
        l.name,
        l.modifiers.map(m => m.name),
      ]),
    ).toEqual([
      ['Pizza', []],
      ['Pizza', ['Käse']],
      ['Schnitzel', []],
    ])
    expect(component.selectedProductIndex).toBe(0)
  })

  it('eine offene Pflichtgruppe hält den Tipp nicht auf — wie jeder Ansichtswechsel', () => {
    const pflicht = product('pflicht', {
      name: 'Pflicht',
      optionGroups: [
        {
          id: 'g-p',
          name: 'Sauce',
          minSelections: 1,
          maxSelections: 1,
          freeQuantity: 0,
          options: [{ productId: 'cheese' }],
        },
      ],
    } as never)
    const { component } = setup({ catalog: [pflicht, cheese(), schnitzel()] })
    component.increaseLineItem(schnitzel())
    component.increaseLineItem(pflicht)
    component.selectProduct(1)
    expect(component.customizeModel()?.canFinish).toBe(false)

    component.toggleProductSelection(0)

    expect(component.customizeModel()).toBeNull()
    expect(component.selectedProductIndex).toBe(0)
  })

  it('der Tipp auf die angepasste Zeile selbst schließt das Sheet und hebt die Markierung auf', () => {
    const { component } = setup({ catalog: [schnitzel(), pizza(), cheese()] })
    component.increaseLineItem(schnitzel())
    component.increaseLineItem(pizza())
    component.selectProduct(1)
    component.onCustomizeOptionIncreased({ groupId: 'g-pizza', groupName: 'Belag', productId: 'cheese' })

    component.toggleProductSelection(1)

    expect(component.customizeModel()).toBeNull()
    expect(component.selectedProductIndex).toBeNull()
    expect(component.lineItems[1].modifiers.map((m: { name: string }) => m.name)).toEqual(['Käse'])
  })
})

describe('OrderDialog — genau eine Meldung nach dem Abschicken (core#1087)', () => {
  const cashier = { operationMode: 'pos-cashier' }
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve()
  }

  it('ohne Kassenbetrieb: genau „Bestellung abgeschickt", sobald das Anlegen gelungen ist', async () => {
    const { component, notices, releaseCreate } = setup({ operationMode: 'orders-only', holdCreate: true })
    component.increaseLineItem(product('p-1'))

    await component.placeOrder()
    // Geschlossen ist schon, bestätigt wird erst, wenn der Server angenommen hat.
    expect(notices).toEqual([])

    releaseCreate()
    await flush()
    expect(notices.map(n => n.message)).toEqual([ORDER_PLACED_MESSAGE])
  })

  it('kein Erfolg, wenn das Anlegen scheitert', async () => {
    const { component, notices } = setup({ operationMode: 'orders-only', createOrderResult: null })
    component.increaseLineItem(product('p-1'))

    await component.placeOrder()
    await flush()

    expect(notices.map(n => n.message)).not.toContain(ORDER_PLACED_MESSAGE)
  })

  it('im Kassenbetrieb: genau eine Meldung nach dem Kassieren, keine schon beim Anlegen', async () => {
    const { component, notices } = setup(cashier)
    component.increaseLineItem(product('p-1'))

    await component.placeOrder()
    await flush()
    expect(notices).toEqual([])

    await component.onCollect()
    await flush()
    expect(notices.map(n => n.message)).toEqual([ORDER_PLACED_MESSAGE])
  })

  it('„Offen lassen" bestätigt ebenfalls genau einmal', async () => {
    const { component, notices } = setup(cashier)
    component.increaseLineItem(product('p-1'))
    await component.placeOrder()

    component.onKeepOpen()
    await flush()

    expect(notices.map(n => n.message)).toEqual([ORDER_PLACED_MESSAGE])
  })
})

// core#1116: Nach jedem Hinzufügen zeigt der Warenkorb die betroffene Zeile und hebt sie kurz hervor. Ziel von
// Mitscrollen und Hervorhebung ist `cartPing`; was der Scroll-Helfer daraus macht, prüft cart-scroll.spec.ts.
describe('Kasse — Hinzufügen zeigt die Zeile (core#1116)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ids = (component: any): string[] => component.lineItems.map((l: { _id: string }) => l._id)

  it('eine neue Position ist die letzte Zeile und fährt ein', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))

    expect(component.cartPing()).toEqual({ lineId: ids(component)[1], kind: 'new', seq: 2 })
  })

  it('dasselbe Produkt nochmal zählt die bestehende Zeile hoch und zeigt auf sie', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))

    component.increaseLineItem(product('p-1'))

    expect(component.lineItems).toHaveLength(2)
    expect(component.cartPing()).toEqual({ lineId: ids(component)[0], kind: 'more', seq: 3 })
  })

  it('gilt auch für Positionen einer markierten Kombination', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    component.increaseLineItem(product('p-2'))
    component.combineAllArticles()
    component.toggleCombinationSelection(0)

    component.increaseLineItem(product('p-3'))
    expect(component.cartPing()).toMatchObject({ lineId: ids(component)[2], kind: 'new' })

    component.increaseLineItem(product('p-1'))
    expect(component.cartPing()).toMatchObject({ lineId: ids(component)[0], kind: 'more' })
  })

  it('+ in der Steuerleiste ist kein Hinzufügen und lässt die Liste stehen', () => {
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    const before = component.cartPing()
    component.toggleProductSelection(0)

    component.increaseSelectedQuantity()

    expect(component.lineItems[0].amount).toBe(2)
    expect(component.cartPing()).toEqual(before)
  })

  it('räumt die Hervorhebung nach dem Ausblenden ab, damit ein Umbau der Liste sie nicht wiederholt', () => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { component } = setup()
    component.increaseLineItem(product('p-1'))
    vi.advanceTimersByTime(1000)
    component.increaseLineItem(product('p-1'))

    vi.advanceTimersByTime(1000)
    expect(component.cartPing()).toMatchObject({ kind: 'more', seq: 2 })
    vi.advanceTimersByTime(500)
    expect(component.cartPing()).toBeNull()
  })
})

/**
 * Modifier aus dem Unterschritt einer Menü-Komponente tragen deren Zuordnung (#1127): Die Mayonnaise aus
 * „Pommes → Soßen" gehört zur Pommes, nicht zum Burger. Preis und Freimenge bleiben unberührt.
 */
describe('OrderDialog — Modifier je Menü-Komponente (#1127)', () => {
  const POMMES = '019ecd00-0000-7000-8000-000000000001'
  const SALAT = '019ecd00-0000-7000-8000-000000000002'
  const mayo = () => product('mayo', { name: 'Mayo', price: 0.5, productType: 'MODIFIER' } as never)
  const cola = () => product('cola', { name: 'Cola' } as never)
  const sauces = { id: 'g-sauce', name: 'Soßen', minSelections: 0, maxSelections: 2, options: [{ productId: 'mayo' }] }
  const pommes = (externalId = POMMES) =>
    product('pommes', { name: 'Pommes', externalId, optionGroups: [sauces] } as never)
  const salat = () => product('salat', { name: 'Salat', externalId: SALAT } as never)
  const menu = () =>
    product('menu', {
      name: 'Burger-Menü',
      productType: 'BUNDLE',
      optionGroups: [
        { id: 'g-side', name: 'Beilage', minSelections: 1, maxSelections: 1, options: [{ productId: 'pommes' }] },
        { id: 'g-drink', name: 'Getränk', minSelections: 1, maxSelections: 1, options: [{ productId: 'cola' }] },
      ],
    } as never)
  const tap = (component: any, name: string) => component.productButtons.find((b: any) => b.name === name).callback()
  const mods = (component: any) =>
    component.lineItems[0].modifiers.map((m: { name: string; componentExternalId?: string }) => [
      m.name,
      m.componentExternalId,
    ])

  it('ordnet die Soße aus dem Unterschritt der Beilage zu', () => {
    const { component } = setup({ catalog: [menu(), pommes(), mayo(), cola()] })
    component.increaseLineItem(menu())

    tap(component, 'Pommes')
    tap(component, 'Mayo')
    tap(component, 'Cola')

    expect(component.lineItems[0].menuSideDish?.name).toBe('Pommes')
    expect(component.lineItems[0].menuDrink?.name).toBe('Cola')
    expect(mods(component)).toEqual([['Mayo', POMMES]])
    // Preis wie vorher: die Zuordnung ist reine Anzeige.
    expect(component.lineItems[0].modifiers[0].price).toBe(0.5)
  })

  it('setzt keine Zuordnung, wenn die Komponente keine UUID trägt — der Sync lehnte sie sonst ab', () => {
    const { component } = setup({ catalog: [menu(), pommes('ext-pommes'), mayo(), cola()] })
    component.increaseLineItem(menu())

    tap(component, 'Pommes')
    tap(component, 'Mayo')

    expect(mods(component)).toEqual([['Mayo', undefined]])
  })

  it('das Extras-Raster bucht eine zweite Mayo für den Burger, statt die der Pommes zu erhöhen (Review #1127)', () => {
    const { component } = setup({ catalog: [menu(), pommes(), mayo(), cola()] })
    component.increaseLineItem(menu())
    tap(component, 'Pommes')
    tap(component, 'Mayo')
    tap(component, 'Cola')
    const line = component.lineItems[0]

    component.increaseExtra(mayo() as never, 'Extras', line)
    expect(mods(component)).toEqual([
      ['Mayo', POMMES],
      ['Mayo', undefined],
    ])

    // Minus nimmt die Burger-Mayo zurück und lässt die der Pommes stehen.
    component.decreaseExtra(mayo() as never, 'Extras', line)
    expect(mods(component)).toEqual([['Mayo', POMMES]])
    component.decreaseExtra(mayo() as never, 'Extras', line)
    expect(mods(component)).toEqual([['Mayo', POMMES]])
  })

  it('bucht eine Gruppe „Salat“ mit kind side in den Beilagen-Platz (core#1569)', () => {
    const { component } = setup({ catalog: [menu(), salat()] })
    component.increaseLineItem(menu())

    component['selectOptionGroupItem'](salat(), { id: 'g-salat', name: 'Salat', kind: 'side' }, menu())

    expect(component.lineItems[0].menuSideDish?.name).toBe('Salat')
  })

  it('bucht eine Gruppe „Beilage“ mit kind extra als Modifier, nicht in den Beilagen-Platz (core#1569)', () => {
    const { component } = setup({ catalog: [menu(), mayo()] })
    component.increaseLineItem(menu())

    component['selectOptionGroupItem'](mayo(), { id: 'g-extra', name: 'Beilage', kind: 'extra' }, menu())

    expect(component.lineItems[0].menuSideDish ?? null).toBeNull()
    expect(mods(component)).toEqual([['Mayo', undefined]])
  })

  it('nimmt die zugeordneten Modifier mit, wenn die Beilage ersetzt wird', () => {
    const { component } = setup({ catalog: [menu(), pommes(), salat(), mayo(), cola()] })
    component.increaseLineItem(menu())
    tap(component, 'Pommes')
    tap(component, 'Mayo')
    component.lineItems[0].modifiers.push({ name: 'Bacon', _id: 'bacon', amount: 1, price: 1 } as never)

    component['selectOptionGroupItem'](salat(), { id: 'g-side', name: 'Beilage' }, menu())

    expect(component.lineItems[0].menuSideDish?.name).toBe('Salat')
    expect(mods(component)).toEqual([['Bacon', undefined]])
  })
})

describe('OrderDialog — mehrere Beilagen je Menü (core#1572)', () => {
  const POMMES = '019ecd00-0000-7000-8000-000000000011'
  const KRAUT = '019ecd00-0000-7000-8000-000000000012'
  const mayo = () => product('mayo', { name: 'Mayo', price: 0.5, productType: 'MODIFIER' } as never)
  const cola = () => product('cola', { name: 'Cola' } as never)
  const kraut = () => product('kraut', { name: 'Krautsalat', externalId: KRAUT } as never)
  const sauces = { id: 'g-sauce', name: 'Soßen', minSelections: 0, maxSelections: 2, options: [{ productId: 'mayo' }] }
  const pommes = () => product('pommes', { name: 'Pommes', externalId: POMMES, optionGroups: [sauces] } as never)
  const menu = (groups?: unknown[]) =>
    product('menu', {
      name: 'Burger-Menü',
      productType: 'BUNDLE',
      optionGroups: groups ?? [
        { id: 'g-side', name: 'Beilage', minSelections: 1, maxSelections: 1, options: [{ productId: 'pommes' }] },
        { id: 'g-side-2', name: 'Beilage 2', minSelections: 0, maxSelections: 1, options: [{ productId: 'kraut' }] },
        { id: 'g-drink', name: 'Getränk', minSelections: 1, maxSelections: 1, options: [{ productId: 'cola' }] },
      ],
    } as never)
  const tap = (component: any, name: string) => component.productButtons.find((b: any) => b.name === name).callback()
  const buttonNames = (component: any) => component.productButtons.map((b: any) => b.name)

  it('Pommes + Mayo, Krautsalat, Cola: drei Bestandteile, nichts überschrieben, Mayo bleibt an den Pommes', () => {
    const { component } = setup({ catalog: [menu(), pommes(), kraut(), mayo(), cola()] })
    component.increaseLineItem(menu())

    tap(component, 'Pommes')
    tap(component, 'Mayo')
    tap(component, 'Krautsalat')
    tap(component, 'Cola')

    const line = component.lineItems[0]
    expect(line.components.map((c: any) => [c.role, c.name, c.optionGroupName])).toEqual([
      ['side', 'Pommes', 'Beilage'],
      ['side', 'Krautsalat', 'Beilage 2'],
      ['drink', 'Cola', 'Getränk'],
    ])
    expect(line.menuSideDish.name).toBe('Pommes')
    expect(line.menuDrink.name).toBe('Cola')
    expect(line.modifiers.map((m: any) => [m.name, m.componentExternalId])).toEqual([['Mayo', POMMES]])
  })

  it('fragt die Gruppen in der Reihenfolge des Produkts ab, die optionale zwischen den Pflichtgruppen', () => {
    const { component } = setup({ catalog: [menu(), pommes(), kraut(), mayo(), cola()] })
    component.increaseLineItem(menu())

    expect(buttonNames(component)).toEqual(['Pommes'])
    tap(component, 'Pommes')
    expect(buttonNames(component)).toEqual(['Mayo'])
    tap(component, 'Mayo')
    expect(buttonNames(component)).toEqual(['Krautsalat'])
    tap(component, 'Krautsalat')
    expect(buttonNames(component)).toEqual(['Cola'])
  })

  it('eine Gruppe „Salat“ mit Art side wird Beilage mit Gruppennamen und eigenem Steuersatz', () => {
    const salat = () => product('salat', { name: 'Salat', price: 3, taxInside: 7, taxOutside: 19 } as never)
    const parent = menu([])
    const { component } = setup({ catalog: [parent, salat()] })
    component.increaseLineItem(parent)
    component['_selectedProductIndex'] = 0

    component['selectOptionGroupItem'](salat(), { id: 'g-salat', name: 'Salat', kind: 'side' }, parent)

    const line = component.lineItems[0]
    expect(line.components[0]).toMatchObject({
      role: 'side',
      optionGroupName: 'Salat',
      optionGroupId: 'g-salat',
      price: 3,
      taxInside: 7,
      taxOutside: 19,
    })
    expect(line.menuSideDish.name).toBe('Salat')
  })

  it('Bestandsprodukt ohne Art: Gruppen Hauptgericht, Beilage, Getränk laufen wie vorher', () => {
    const groups = [
      { id: 'g-main', name: 'Hauptgericht', minSelections: 1, maxSelections: 1, options: [{ productId: 'kraut' }] },
      { id: 'g-side', name: 'Beilage', minSelections: 1, maxSelections: 1, options: [{ productId: 'pommes' }] },
      { id: 'g-drink', name: 'Getränk', minSelections: 1, maxSelections: 1, options: [{ productId: 'cola' }] },
    ]
    const { component } = setup({ catalog: [menu(groups), pommes(), kraut(), mayo(), cola()] })
    component.increaseLineItem(menu(groups))

    expect(buttonNames(component)).toEqual(['Krautsalat'])
    tap(component, 'Krautsalat')
    expect(buttonNames(component)).toEqual(['Pommes'])
    tap(component, 'Pommes')
    tap(component, 'Mayo')
    expect(buttonNames(component)).toEqual(['Cola'])
    tap(component, 'Cola')

    const line = component.lineItems[0]
    expect(line.menuSideDish.name).toBe('Pommes')
    expect(line.menuDrink.name).toBe('Cola')
    expect(line.modifiers.map((m: any) => m.name)).toEqual(['Krautsalat', 'Mayo'])
  })
})

describe('OrderDialogComponent — Ruhetag-Freigabe vor dem Anlegen (#1133)', () => {
  const CLOSED = { approvalRequired: true, state: 'closed', date: '2026-10-26', policy: 'manager-approval' }

  it('fragt am Ruhetag vor dem Anlegen und legt nach der Freigabe an', async () => {
    const { component, createdOrders, openedDialogs, dialogResult } = setup({ closedDayStatus: CLOSED })
    dialogResult.value = { approved: true, businessDayId: 'bd-1', date: '2026-10-26', policy: 'manager-approval' }
    component.increaseLineItem(product('p-1'))

    await component.placeOrder()

    expect(openedDialogs).toContainEqual(
      expect.objectContaining({ data: expect.objectContaining({ date: '2026-10-26' }) }),
    )
    expect(createdOrders).toHaveLength(1)
  })

  it('legt ohne Freigabe nichts an und lässt den Warenkorb stehen', async () => {
    const { component, createdOrders, notices, dialogResult } = setup({ closedDayStatus: CLOSED })
    dialogResult.value = null
    component.increaseLineItem(product('p-1'))

    await component.placeOrder()

    expect(createdOrders).toHaveLength(0)
    expect(component.lineItems).toHaveLength(1)
    expect(notices.map(n => n.message)).toContain(posInstant('de', 'CLOSED_DAY.DECLINED'))
  })

  it('legt an, wenn die Vorabfrage scheitert — erzwungen wird an der Edge', async () => {
    const { component, createdOrders, openedDialogs } = setup({ closedDayStatus: new Error('offline') })
    component.increaseLineItem(product('p-1'))

    await component.placeOrder()

    expect(createdOrders).toHaveLength(1)
    expect(openedDialogs).toHaveLength(0)
  })
})

// core#1218: Der Warenkorb ordnet die Extras eines Menüs wie „Offen" der Beilage, dem Getränk und dem Hauptartikel
// zu. Reine Anzeige: die Summen rechnen weiter über alle Modifier der Zeile.
describe('OrderDialog — Extras je Menü-Komponente im Warenkorb (core#1218)', () => {
  type MenuRow = {
    role: string
    groupName: string | null
    name: string | null
    modifiers: { name: string }[]
  }
  const SIDE = '019ecd00-0000-7000-8000-000000000001'
  const DRINK = '019ecd00-0000-7000-8000-000000000003'
  const extra = (name: string, price: number, componentExternalId?: string) => ({
    _id: `mod-${name}`,
    name,
    price,
    amount: 1,
    ...(componentExternalId ? { componentExternalId } : {}),
  })
  const menuLine = () =>
    ({
      _id: 'line-1',
      name: 'Hamburger 100gr',
      price: 11.9,
      amount: 1,
      isMenu: true,
      menuSideDish: { name: 'Pommes', externalId: SIDE },
      menuDrink: { name: 'Cola', externalId: DRINK },
      modifiers: [extra('Mayonaise', 0.7, SIDE), extra('Bacon', 1.9), extra('Eis', 0, DRINK)],
    }) as never

  it('ordnet die Soße der Beilage zu, das Extra dem Burger und das Getränk-Extra dem Getränk', () => {
    const { component } = setup()

    const groups = component.modifierGroups(menuLine())

    expect(groups.rows.map((r: MenuRow) => [r.name, r.modifiers.map((m: { name: string }) => m.name)])).toEqual([
      ['Pommes', ['Mayonaise']],
      ['Cola', ['Eis']],
    ])
    expect(groups.main.map((m: { name: string }) => m.name)).toEqual(['Bacon'])
  })

  it('lässt Positionspreis und Steuerbasis unberührt: die Zuordnung ändert die Summe nicht', () => {
    const { component } = setup()
    const line = menuLine()
    const before = component.calculateArticlePrice(line)

    component.modifierGroups(line)

    expect(component.calculateArticlePrice(line)).toBe(before)
    expect(before).toBeCloseTo(11.9 + 0.7 + 1.9, 2)
    expect((line as { modifiers: unknown[] }).modifiers).toHaveLength(3)
  })

  it('zeigt Extras einer reinen components[]-Komponente am Hauptartikel, statt sie zu verlieren', () => {
    const { component } = setup()
    const OTHER = '0190a000-0000-7000-8000-0000000000aa'
    const line = {
      ...(menuLine() as object),
      components: [{ role: 'extra', externalId: OTHER, name: 'Dip' }],
      modifiers: [extra('Chili', 0.5, OTHER)],
    } as never

    const groups = component.modifierGroups(line)

    expect(groups.main.map((m: { name: string }) => m.name)).toEqual(['Chili'])
  })

  it('belässt Extras ohne Zuordnung bei einer Einzelposition am Hauptartikel', () => {
    const { component } = setup()
    const line = { ...(menuLine() as object), isMenu: false, menuSideDish: undefined, menuDrink: undefined } as never

    const groups = component.modifierGroups(line)

    expect(groups.main).toHaveLength(3)
    expect(groups.rows.map((r: MenuRow) => [r.role, r.name])).toEqual([
      ['side', null],
      ['drink', null],
    ])
  })

  it('zeigt zwei Beilagen mit ihrer Gruppenüberschrift und je eigenen Extras (core#1570)', () => {
    const { component } = setup()
    const SALAT = '0190a000-0000-7000-8000-0000000000bb'
    const line = {
      ...(menuLine() as object),
      components: [
        { role: 'side', externalId: SIDE, name: 'Pommes', optionGroupName: 'Beilage 1' },
        { role: 'side', externalId: SALAT, name: 'Salat', optionGroupName: 'Salat dazu' },
      ],
      modifiers: [extra('Mayonaise', 0.7, SIDE), extra('Dressing', 0, SALAT)],
    } as never

    const groups = component.modifierGroups(line)

    expect(
      groups.rows.map((r: MenuRow) => [r.role, r.groupName, r.name, r.modifiers.map((m: { name: string }) => m.name)]),
    ).toEqual([
      ['side', 'Beilage 1', 'Pommes', ['Mayonaise']],
      ['side', 'Salat dazu', 'Salat', ['Dressing']],
      ['drink', null, 'Cola', []],
    ])
  })

  it('zeigt „ohne“ für eine fehlende Beilage und ein fehlendes Getränk, wie bisher', () => {
    const { component } = setup()
    const line = { ...(menuLine() as object), menuSideDish: null, menuDrink: null, modifiers: [] } as never

    expect(component.modifierGroups(line).rows.map((r: MenuRow) => [r.role, r.name])).toEqual([
      ['side', null],
      ['drink', null],
    ])
  })
})

describe('Kasse — Hinweis auf fehlenden Geschäftstag (core#1171)', () => {
  const ohneTag = () => signal<unknown>({ _id: 'loc-1', settings: {}, operationMode: 'orders-only' })

  it('cloud-direkt ohne Tag: Hinweis mit Eröffnen am Gerät, die Kasse bleibt bedienbar', () => {
    const { component } = setup({ tier: 'cloud-direct', activeLocation: ohneTag() })

    expect(component.businessDayHint()).toBe('open-here')
    expect(component.blockingReason()).toBeNull()
  })

  it('Edge gepairt ohne Tag: Hinweis auf den Cloud-Admin', () => {
    const { component } = setup({ tier: 'edge-with-cloud', cloudPaired: true, activeLocation: ohneTag() })

    expect(component.businessDayHint()).toBe('open-in-admin')
  })

  it('ohne Filiale kein Hinweis: das Sperr-Overlay steht, der Hinweis läge unsichtbar darunter', () => {
    const { component } = setup({ tier: 'cloud-direct', activeLocation: signal<unknown>(undefined) })

    expect(component.blockingReason()).not.toBeNull()
    expect(component.businessDayHint()).toBeNull()
  })

  it('Edge gepairt mit Offline-Override ohne Tag: kein Hinweis, die Edge rotiert selbst', () => {
    const { component } = setup({
      tier: 'edge-with-cloud',
      cloudPaired: true,
      offlineModeActive: true,
      activeLocation: ohneTag(),
    })

    expect(component.businessDayHint()).toBeNull()
  })

  it('Standalone-Edge ohne Tag: kein Hinweis, die erste Bestellung legt den Tag an', () => {
    const { component } = setup({ tier: 'standalone', activeLocation: ohneTag() })

    expect(component.businessDayHint()).toBeNull()
  })

  it('kein Hinweis, solange die Betriebsart unbekannt ist oder das Gerät offline', () => {
    expect(
      setup({ tier: 'cloud-direct', healthLoaded: false, activeLocation: ohneTag() }).component.businessDayHint(),
    ).toBeNull()
    expect(
      setup({
        tier: 'cloud-direct',
        connectionStatus: 'disconnected',
        activeLocation: ohneTag(),
      }).component.businessDayHint(),
    ).toBeNull()
  })

  it('„Tag eröffnen" öffnet den Eröffnungsdialog und setzt danach den Zeiger lokal — der Hinweis verschwindet', async () => {
    const activeLocation = ohneTag()
    const { component, openedDialogs, dialogResult } = setup({ tier: 'cloud-direct', activeLocation })
    dialogResult.value = { _id: 'bd-neu', date: '2026-11-02' }

    await component.openBusinessDayFromHint()

    expect(openedDialogs).toEqual([
      { data: { locationId: 'loc-1', operationMode: 'orders-only' }, disableClose: undefined },
    ])
    expect(component.businessDayHint()).toBeNull()
  })

  it('„Tag eröffnen" im Kassenbetrieb übergibt den Modus pos-cashier wie das Mehr-Menü', async () => {
    const activeLocation = signal<unknown>({ _id: 'loc-1', settings: {}, operationMode: 'pos-cashier' })
    const { component, openedDialogs } = setup({ tier: 'cloud-direct', activeLocation })

    await component.openBusinessDayFromHint()

    expect(openedDialogs.map(d => d.data)).toEqual([{ locationId: 'loc-1', operationMode: 'pos-cashier' }])
  })

  it('abgebrochener Eröffnungsdialog: der Hinweis bleibt', async () => {
    const activeLocation = ohneTag()
    const { component, dialogResult } = setup({ tier: 'cloud-direct', activeLocation })
    dialogResult.value = null

    await component.openBusinessDayFromHint()

    expect(component.businessDayHint()).toBe('open-here')
  })
})

describe('Menü-Auswahl schreibt components[] (core#1450)', () => {
  const gruppe = (id: string, name: string, items: ProductSchema[]) => ({
    id,
    name,
    minSelections: 1,
    maxSelections: 1,
    items,
  })
  const cola = () => product('p-cola', { name: 'Cola', price: 3, taxInside: 19, taxOutside: 19 })
  const wasser = () => product('p-wasser', { name: 'Wasser', price: 2, taxInside: 19, taxOutside: 7 })
  const pommes = () => product('p-pommes', { name: 'Pommes', price: 2, taxInside: 7, taxOutside: 7 })
  const menue = (over: Partial<ProductSchema> = {}) =>
    product('p-menu', {
      isMenu: true,
      price: 8,
      taxInside: 7,
      taxOutside: 7,
      ...over,
    } as never)

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function waehle(component: any, parent: ProductSchema, group: any, selected: ProductSchema) {
    // Ohne weitere Gruppe schließt die Auswahl den Durchlauf und hebt die Markierung auf (`setProductButtonsByGroupId`).
    component['_selectedProductIndex'] = 0
    component['selectOptionGroupItem'](selected, group, parent)
  }

  it('ROLLUP-Menü: Beilage und Getränk stehen mit eigenem Satz in components[], die Slots bleiben gefüllt', () => {
    const { component } = setup()
    const parent = menue({ bundlePricingMode: 'ROLLUP' } as never)
    component['increaseLineItem'](parent)
    component['_selectedProductIndex'] = 0

    waehle(component, parent, gruppe('g-side', 'Beilage', [pommes()]), pommes())
    waehle(component, parent, gruppe('g-drink', 'Getränk', [cola()]), cola())

    const line = component['lineItems'][0]
    expect(line.components).toHaveLength(2)
    expect(line.components[0]).toMatchObject({ _id: 'p-pommes', role: 'side', taxInside: 7, optionGroupId: 'g-side' })
    expect(line.components[1]).toMatchObject({ _id: 'p-cola', role: 'drink', taxOutside: 19, optionGroupId: 'g-drink' })
    expect(line.menuSideDish._id).toBe('p-pommes')
    expect(line.menuDrink._id).toBe('p-cola')
  })

  it('Menü ohne bundlePricingMode (Legacy-Katalog) verhält sich wie ROLLUP', () => {
    const { component } = setup()
    const parent = menue()
    component['increaseLineItem'](parent)
    component['_selectedProductIndex'] = 0

    waehle(component, parent, gruppe('g-drink', 'Getränk', [cola()]), cola())

    expect(component['lineItems'][0].components).toHaveLength(1)
  })

  it('geänderte Getränkewahl ersetzt den Eintrag und doppelt die Komponente nicht', () => {
    const { component } = setup()
    const parent = menue({ bundlePricingMode: 'ROLLUP' } as never)
    component['increaseLineItem'](parent)
    component['_selectedProductIndex'] = 0
    const drinks = gruppe('g-drink', 'Getränk', [cola(), wasser()])

    waehle(component, parent, drinks, cola())
    waehle(component, parent, drinks, wasser())

    const line = component['lineItems'][0]
    expect(line.components).toHaveLength(1)
    expect(line.components[0]).toMatchObject({ _id: 'p-wasser', taxOutside: 7 })
    expect(line.menuDrink._id).toBe('p-wasser')
  })

  it('FIXED_PROPORTIONAL: die Getränkewahl steht genau einmal in components[] (kein Doppeleintrag durch den Festpreis-Pfad)', () => {
    const { component } = setup()
    const parent = menue({ bundlePricingMode: 'FIXED_PROPORTIONAL' } as never)
    component['increaseLineItem'](parent)

    waehle(component, parent, gruppe('g-drink', 'Getränk', [cola()]), cola())

    // Der Abschluss ergänzt zusätzlich das Hauptgericht (role 'main'); das Getränk darf nur einmal vorkommen.
    const components = component['lineItems'][0].components as Array<{ role: string }>
    expect(components.filter(c => c.role === 'drink')).toHaveLength(1)
  })

  it('eine Soße (Modifier-Gruppe) bleibt Modifier und erzeugt keine Komponente', () => {
    const { component } = setup()
    const parent = menue({ bundlePricingMode: 'ROLLUP' } as never)
    component['increaseLineItem'](parent)
    component['_selectedProductIndex'] = 0

    waehle(
      component,
      parent,
      gruppe('g-sauce', 'Soße', [product('p-ketchup', { price: 0.5 })]),
      product('p-ketchup', { price: 0.5 }),
    )

    const line = component['lineItems'][0]
    expect(line.components ?? []).toHaveLength(0)
    expect(line.modifiers).toHaveLength(1)
  })
})

describe('Menü-Auswahl schreibt den Aufschlag fest (core#1454)', () => {
  const cola = () => product('p-cola', { name: 'Cola', price: 2.3, taxInside: 19, taxOutside: 19 })
  const bier = () => product('p-bier', { name: 'Weizenbier', price: 2.9, taxInside: 19, taxOutside: 19 })
  const gruppe = (minSelections: number) => ({
    id: 'g-drink',
    name: 'Getränk',
    minSelections,
    maxSelections: 1,
    options: [{ productId: 'p-cola' }, { productId: 'p-bier' }],
  })
  const menue = (bundlePricingMode: string) =>
    product('p-menu', { isMenu: true, price: 8, taxInside: 7, taxOutside: 7, bundlePricingMode } as never)

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function waehle(component: any, parent: ProductSchema, group: any, selected: ProductSchema) {
    component['_selectedProductIndex'] = 0
    component['selectOptionGroupItem'](selected, group, parent)
  }

  function starte(bundlePricingMode: string) {
    const { component } = setup({ catalog: [cola(), bier()] })
    const parent = menue(bundlePricingMode)
    component['increaseLineItem'](parent)
    component['_selectedProductIndex'] = 0
    return { component, parent }
  }

  it('Pflichtgruppe: die teurere Wahl trägt die Differenz an Slot und Komponente, die günstigste nichts', () => {
    const { component, parent } = starte('ROLLUP')

    waehle(component, parent, gruppe(1), bier())
    const line = component['lineItems'][0]
    expect(line.menuDrink.surcharge).toBe(0.6)
    expect(line.components[0].surcharge).toBe(0.6)

    waehle(component, parent, gruppe(1), cola())
    expect(line.components).toHaveLength(1)
    expect(line.menuDrink).not.toHaveProperty('surcharge')
    expect(line.components[0]).not.toHaveProperty('surcharge')
  })

  it('freiwillige Gruppe: der volle Preis der Wahl ist der Aufschlag', () => {
    const { component, parent } = starte('ROLLUP')

    waehle(component, parent, gruppe(0), cola())

    const line = component['lineItems'][0]
    expect(line.menuDrink.surcharge).toBe(2.3)
    expect(line.components[0].surcharge).toBe(2.3)
  })

  it('FIXED_PROPORTIONAL stempelt nichts: alles ist im Festpreis enthalten', () => {
    const { component, parent } = starte('FIXED_PROPORTIONAL')

    waehle(component, parent, gruppe(1), bier())

    const line = component['lineItems'][0]
    expect(line.menuDrink).not.toHaveProperty('surcharge')
    expect(line.components.find((c: { role: string }) => c.role === 'drink')).not.toHaveProperty('surcharge')
  })

  it('der Aufschlag ändert den Zeilenbetrag nicht (reine Anzeige)', () => {
    const { component, parent } = starte('ROLLUP')
    const vorher = component['lineItems'][0].price

    waehle(component, parent, gruppe(1), bier())

    expect(component['lineItems'][0].price).toBe(vorher)
  })
})

// core#1598: Funktionsleiste in der Sprache des Geräts. Der Stub liest die echten Sprachdateien; ein fester deutscher
// Text, der an der Übersetzung vorbei in eine Kachel oder Überschrift gelangt, taucht hier auf.
describe('OrderDialog — Funktionsleiste in der Gerätesprache (core#1598)', () => {
  /** Alles, was die Funktionsleiste und der Schrittkopf in der aktuellen Ebene als Text zeigen. */
  const texts = (component: any): string[] =>
    [
      component.functionBlockLabel,
      ...component.functionButtons.map((b: any) => b.name),
      ...component.productButtons.flatMap((b: any) => [b.name, b.kindLabel]),
      ...component.closingStepViews.flatMap((v: any) => [v.label, v.value]),
    ].filter((t: unknown): t is string => typeof t === 'string' && t !== '')

  const t = (lang: PosLanguage, key: string, params?: Record<string, unknown>) =>
    posInstant(lang, `ORDER_DIALOG.${key}`, params)

  const tap = (buttons: any[], name: string) => buttons.find(b => b.name === name).callback()

  /** Schlüssel dieser Funktionsleiste, deren Wortlaut sich je Sprache unterscheidet; ihr deutscher Text darf nicht erscheinen. */
  const KEYS = [
    'STEP_PRODUCTION_TIME',
    'SELECT_TABLE',
    'SELECT_PAGER',
    'MORE_ACTIONS',
    'BLOCK_COMBINATION',
    'BUTTON_IMMEDIATE',
    'BUTTON_NO_TABLE',
    'BUTTON_NO_PAGER',
    'BUTTON_ABORT',
    'BUTTON_SKIP',
    'BUTTON_COMBINE_ALL',
    'BUTTON_COMBINE',
    'BUTTON_DELETE_CUSTOMER',
    'BUTTON_CLEAR_ORDER',
    'CLOSING_STEP_TABLE',
    'CLOSING_STEP_TIME',
  ]
  const germanOnly = (lang: PosLanguage) =>
    KEYS.map(key => t('de', key)).filter(german => !KEYS.some(key => t(lang, key) === german))

  /** Die Ebenen der Abschlusskette, nacheinander aufgebaut; liefert je Ebene die gezeigten Texte. */
  function closingChain(lang: PosLanguage) {
    const { component } = setup({ language: lang })
    component.increaseLineItem(product('p-1'))
    component.locationService.showPagers = true
    component.locationService.showTables = true
    component.locationService.pagers = [7]
    component.locationService.tables = ['3']
    component.selectDineLocation('OUTSIDE')
    const pager = texts(component)
    tap(component.productButtons, '7')
    const table = texts(component)
    tap(component.productButtons, '3')
    const time = texts(component)
    return { pager, table, time }
  }

  for (const lang of ['en', 'tr'] as const) {
    describe(lang, () => {
      it('beschriftet Pager-, Tisch- und Zeitebene samt Schrittkopf in der Sprache', () => {
        const { pager, table, time } = closingChain(lang)
        expect(pager).toEqual(
          expect.arrayContaining([
            t(lang, 'SELECT_PAGER'),
            t(lang, 'BUTTON_NO_PAGER'),
            t(lang, 'CLOSING_STEP_PAGER'),
            t(lang, 'CLOSING_STEP_TABLE'),
            t(lang, 'CLOSING_STEP_TIME'),
          ]),
        )
        expect(table).toEqual(
          expect.arrayContaining([
            t(lang, 'SELECT_TABLE'),
            t(lang, 'BUTTON_NO_TABLE'),
            `${t(lang, 'CLOSING_STEP_PAGER')} 7`,
          ]),
        )
        expect(time).toEqual(
          expect.arrayContaining([
            t(lang, 'STEP_PRODUCTION_TIME'),
            t(lang, 'BUTTON_IMMEDIATE'),
            t(lang, 'BUTTON_MINUTES', { value: 5 }),
            `${t(lang, 'CLOSING_STEP_TABLE')} 3`,
          ]),
        )
      })

      it('beschriftet „Weitere Aktionen“ samt Kunden-Taste in der Sprache', () => {
        const { component } = setup({ language: lang })
        component['_customer'] = { _id: 'c-1', name1: 'Firma' } as never
        component.setDeleteSubbuttons()
        expect(texts(component)).toEqual(
          expect.arrayContaining([
            t(lang, 'MORE_ACTIONS'),
            t(lang, 'BUTTON_CLEAR_ORDER'),
            t(lang, 'BUTTON_DELETE_CUSTOMER'),
          ]),
        )
      })

      it('beschriftet die Kombinations-Ebene in der Sprache', () => {
        const { component } = setup({ language: lang })
        component.increaseLineItem(product('p-1'))
        component.increaseLineItem(product('p-2'))
        component.setCombiSubButtons()
        expect(texts(component)).toEqual(
          expect.arrayContaining([
            t(lang, 'BLOCK_COMBINATION'),
            t(lang, 'BUTTON_COMBINE'),
            t(lang, 'BUTTON_COMBINE_ALL'),
          ]),
        )
      })

      it('beschriftet ABBRUCH und ÜBERSPRINGEN einer optionalen Menü-Gruppe in der Sprache', () => {
        const kraut = product('kraut', { name: 'Krautsalat' } as never)
        const menu = product('menu', {
          name: 'Burger-Menü',
          productType: 'BUNDLE',
          optionGroups: [
            { id: 'g-side', name: 'Beilage', minSelections: 0, maxSelections: 1, options: [{ productId: 'kraut' }] },
          ],
        } as never)
        const { component } = setup({ language: lang, catalog: [menu, kraut] })
        component.increaseLineItem(menu)
        expect(texts(component)).toEqual(expect.arrayContaining([t(lang, 'BUTTON_ABORT'), t(lang, 'BUTTON_SKIP')]))
      })

      it('beschriftet die Soßen-Ebene samt Überspringen in der Sprache', () => {
        const { component } = setup({ language: lang })
        component.increaseLineItem(product('p-1'))
        component['_selectedProductIndex'] = 0
        component.setSauceSubButtons(['mayo'])
        expect(texts(component)).toEqual(
          expect.arrayContaining([t(lang, 'SELECT_SAUCE'), t(lang, 'BUTTON_ABORT'), t(lang, 'BUTTON_SKIP')]),
        )
      })

      it('zeigt auf keiner Ebene den deutschen Text', () => {
        const german = germanOnly(lang)
        expect(german.length).toBeGreaterThan(8)
        const { pager, table, time } = closingChain(lang)
        const { component } = setup({ language: lang })
        component['_customer'] = { _id: 'c-1', name1: 'Firma' } as never
        component.setDeleteSubbuttons()
        const all = [...pager, ...table, ...time, ...texts(component)]
        expect(all.filter(text => german.includes(text))).toEqual([])
      })
    })
  }

  it('liefert in de die bekannten deutschen Texte', () => {
    const { time } = closingChain('de')
    expect(time).toEqual(expect.arrayContaining(['Fertigungszeit', 'Sofort', '5 min', 'Tisch 3']))
  })
})

// core#1598 Schritt 2: Die Infobox (Hinweise, Fragen, Sperrgründe) in der Sprache des Geräts. Jede Zeile löst einen Hinweis
// aus und erwartet den Text der Sprachdatei; ein festes deutsches Literal oder ein nicht übersetzter Helfer-Text fiele auf.
describe('OrderDialog — Infobox in der Gerätesprache (core#1598)', () => {
  const t = (lang: PosLanguage, key: string, params?: Record<string, unknown>) =>
    posInstant(lang, `ORDER_DIALOG.${key}`, params)

  const withItem = (language: PosLanguage, options: Partial<Parameters<typeof setup>[0]> = {}) => {
    const { component } = setup({ language, ...options })
    component.increaseLineItem(product('p-1'))
    return component as any
  }

  const extra = (over: Partial<ProductSchema>) =>
    product('mayo', { productType: 'MODIFIER', price: 0.5, ...over } as Partial<ProductSchema>)

  const staffMealDiscount = { _id: 'disc-staff', name: 'Personal', isStaffMeal: true } as unknown as ManagedDiscount

  interface Case {
    name: string
    key: string
    params?: Record<string, unknown>
    run: (lang: PosLanguage) => any
  }

  const cases: Case[] = [
    {
      name: 'leere Bestellung bei der Produktionszeit',
      key: 'INFO_ADD_ARTICLE_FIRST',
      run: lang => {
        const { component } = setup({ language: lang })
        component.setProductionTimeSubbuttons()
        return component
      },
    },
    {
      name: 'Frage nach der Produktionszeit',
      key: 'INFO_PRODUCTION_TIME_QUESTION',
      run: lang => {
        const component = withItem(lang)
        component.locationService.showPagers = true
        component.locationService.showTables = true
        component.locationService.pagers = [7]
        component.locationService.tables = ['3']
        component.selectDineLocation('OUTSIDE')
        component.productButtons.find((b: any) => b.name === '7').callback()
        component.productButtons.find((b: any) => b.name === '3').callback()
        return component
      },
    },
    {
      name: 'Frage nach dem Tisch',
      key: 'INFO_WHICH_TABLE',
      run: lang => {
        const component = withItem(lang)
        component.locationService.tables = ['3']
        component.setTableSubbuttons()
        return component
      },
    },
    {
      name: 'keine Tische angelegt',
      key: 'INFO_ADD_TABLE_FIRST',
      run: lang => {
        const component = withItem(lang)
        component.locationService.tables = []
        component.setTableSubbuttons()
        return component
      },
    },
    {
      name: 'Frage nach dem Pager',
      key: 'INFO_WHICH_PAGER',
      run: lang => {
        const component = withItem(lang)
        component.locationService.pagers = [7]
        component.setPagerSubbuttons()
        return component
      },
    },
    {
      name: 'keine Pager angelegt',
      key: 'INFO_ADD_PAGER_FIRST',
      run: lang => {
        const component = withItem(lang)
        component.locationService.pagers = []
        component.setPagerSubbuttons()
        return component
      },
    },
    {
      name: '„Weitere Aktionen“',
      key: 'INFO_WHAT_TO_DO',
      run: lang => {
        const component = withItem(lang)
        component.setDeleteSubbuttons()
        return component
      },
    },
    {
      name: 'Soßen-Frage',
      key: 'INFO_ADD_SAUCE',
      run: lang => {
        const component = withItem(lang)
        component['_selectedProductIndex'] = 0
        component.setSauceSubButtons(['mayo'])
        return component
      },
    },
    {
      name: 'Soßen-Frage einer inklusiven Soße',
      key: 'INFO_INCLUSIVE_ADD_SAUCE',
      run: lang => {
        const component = withItem(lang)
        component['_selectedProductIndex'] = 0
        component.setSauceSubButtons(['mayo'], true)
        return component
      },
    },
    {
      name: 'Beilagen-Frage eines Menüs',
      key: 'INFO_ADD_SIDE_DISH',
      run: lang => {
        const component = withItem(lang)
        component['_selectedProductIndex'] = 0
        component.setMenuSideDishButtons([])
        return component
      },
    },
    {
      name: 'Soßen-Frage eines Menüs',
      key: 'INFO_ADD_SAUCE',
      run: lang => {
        const component = withItem(lang)
        component['_selectedProductIndex'] = 0
        component.setMenuSauceButtons([])
        return component
      },
    },
    {
      name: 'Getränke-Frage eines Menüs',
      key: 'INFO_ADD_DRINK',
      run: lang => {
        const component = withItem(lang)
        component['_selectedProductIndex'] = 0
        component.setMenuDrinkButtons([])
        return component
      },
    },
    {
      name: 'Kombination ohne markierten Artikel',
      key: 'INFO_SELECT_TWO_ARTICLES',
      run: lang => {
        const component = withItem(lang)
        component.combineAllArticles()
        return component
      },
    },
    {
      name: 'Kombinations-Ebene ohne Kombinationen',
      key: 'INFO_WHICH_COMBINATION',
      run: lang => {
        const component = withItem(lang)
        component.increaseLineItem(product('p-2'))
        component.setCombiSubButtons()
        return component
      },
    },
    {
      name: 'Zeile verkleinern ohne markierte Zeile',
      key: 'INFO_SELECT_ARTICLE_FIRST',
      run: lang => {
        const component = withItem(lang)
        component.unselectProduct()
        component.decreaseLineItem()
        return component
      },
    },
    {
      name: 'Kombination auflösen ohne Kombinationen',
      key: 'INFO_NO_COMBINATIONS',
      run: lang => {
        const component = withItem(lang)
        component.decreaseCombination()
        return component
      },
    },
    {
      name: 'Kombination auflösen ohne Auswahl',
      key: 'INFO_SELECT_COMBINATION_FIRST',
      run: lang => {
        const component = withItem(lang)
        component.increaseLineItem(product('p-2'))
        component.combineAllArticles()
        component['_selectedCombinationIndex'] = [null, null]
        component.decreaseCombination()
        return component
      },
    },
    {
      name: 'Kombinations-Ebene mit nur einer Zeile',
      key: 'INFO_COMBINATION_MIN_TWO',
      run: lang => {
        const component = withItem(lang)
        component.setCombiSubButtons()
        return component
      },
    },
    {
      name: 'Rabattcode bei gewähltem Rabatt gesperrt (Sperrgrund des Helfers)',
      key: 'INFO_PROMO_MANUAL_ACTIVE',
      run: lang => {
        const component = withItem(lang)
        component.selectedManualDiscount.set(managedDiscount({ _id: 'disc-manual', name: 'Kulanz' }))
        component.openPromoCodeDialog()
        return component
      },
    },
    {
      name: 'Kanal wechseln auf Telefon',
      key: 'INFO_CHANNEL_PHONE',
      run: lang => {
        const { component } = setup({ language: lang })
        component.toggleOrderChannel()
        component.toggleOrderChannel()
        return component
      },
    },
    {
      name: 'Kanal wechseln auf Kasse',
      key: 'INFO_CHANNEL_POS',
      run: lang => {
        const { component } = setup({ language: lang })
        component.toggleOrderChannel()
        return component
      },
    },
    {
      name: 'Extras-Tap auf ein Produkt ohne Modifier-Typ, Produkttyp genannt',
      key: 'INFO_EXTRA_NOT_MODIFIER',
      params: { name: 'Mayo', type: 'PRODUCT' },
      run: lang => {
        const component = withItem(lang)
        component.selectProduct(0)
        component.increaseExtra(extra({ name: 'Mayo', productType: 'PRODUCT' }))
        return component
      },
    },
    {
      name: 'Extras-Tap ohne Produkttyp',
      key: 'INFO_EXTRA_NOT_MODIFIER',
      params: { name: 'Mayo', type: '__TYPE_MISSING__' },
      run: lang => {
        const component = withItem(lang)
        component.selectProduct(0)
        component.increaseExtra(extra({ name: 'Mayo', productType: undefined }))
        return component
      },
    },
    {
      name: 'Positionsrabatt ohne markierte Zeile (Sperrgrund des Helfers)',
      key: 'INFO_LINE_DISCOUNT_NO_SELECTION',
      run: lang => {
        const component = withItem(lang)
        component.unselectProduct()
        component.openLineDiscountPicker()
        return component
      },
    },
    {
      name: 'Rabatt bei Personalessen gesperrt',
      key: 'INFO_STAFF_MEAL_NO_DISCOUNT',
      run: lang => {
        const component = withItem(lang)
        component.setAsStaffMealOrder()
        component.openDiscountPicker()
        return component
      },
    },
    {
      name: 'Rabattcode bei Personalessen gesperrt (Sperrgrund des Helfers)',
      key: 'INFO_STAFF_MEAL_NO_DISCOUNT',
      run: lang => {
        const component = withItem(lang)
        component.setAsStaffMealOrder()
        component.openPromoCodeDialog()
        return component
      },
    },
    {
      name: 'Rabattcode im Tarif cloud-direct (Sperrgrund des Helfers)',
      key: 'INFO_PROMO_CLOUD_DIRECT',
      run: lang => withItem(lang, { tier: 'cloud-direct' }),
      // Der Sperrgrund entsteht erst beim Öffnen; `run` baut nur die Komponente, der Auslöser folgt unten.
    },
    {
      name: 'Personalessen räumt einen gewählten Rabatt weg',
      key: 'INFO_STAFF_MEAL_DISCOUNT_REMOVED',
      run: lang => {
        const component = withItem(lang, { staffMealDiscountId: 'disc-staff', activeDiscounts: [staffMealDiscount] })
        component.selectedManualDiscount.set(managedDiscount({ _id: 'disc-manual', name: 'Kulanz' }))
        component.setAsStaffMealOrder()
        return component
      },
    },
  ]
  // Der cloud-direct-Fall braucht den Aufruf nach dem Aufbau; die übrigen Fälle lösen ihren Hinweis in `run` aus.
  const cloudDirect = cases.find(c => c.key === 'INFO_PROMO_CLOUD_DIRECT')!
  const buildCloudDirect = cloudDirect.run
  cloudDirect.run = lang => {
    const component = buildCloudDirect(lang)
    component.openPromoCodeDialog()
    return component
  }

  for (const lang of ['en', 'tr'] as const) {
    describe(lang, () => {
      for (const { name, key, params, run } of cases) {
        it(`zeigt ${name} in der Sprache`, () => {
          const resolved =
            params && params['type'] === '__TYPE_MISSING__'
              ? { ...params, type: t(lang, 'INFO_PRODUCT_TYPE_MISSING') }
              : params
          const expected = t(lang, key, resolved)
          const component = run(lang)
          expect(component.infoBoxText).toBe(expected)
          // Kein Rückfall auf den deutschen Text: Der Wortlaut dieser Sprache unterscheidet sich vom deutschen.
          const german = t(
            'de',
            key,
            params && params['type'] === '__TYPE_MISSING__'
              ? { ...params, type: t('de', 'INFO_PRODUCT_TYPE_MISSING') }
              : params,
          )
          expect(expected).not.toBe(german)
        })
      }

      it('nennt bei doppelt vergebener Artikelnummer beide Produkte in der Sprache', () => {
        const { component } = setup({ language: lang })
        const withIndex = (id: string) =>
          product(id, { name: `Artikel ${id}`, ui: { index: 3, showOptionsAuto: false } } as never)
        const catalog = [withIndex('cola'), withIndex('fanta')]
        component['productService'].findProductsByIndex = (index: number) => catalog.filter(p => p.ui?.index === index)
        component['concatProductSearch'](3)
        component.applyProductSearch()
        expect(component.infoBoxText).toBe(
          t(lang, 'INFO_NUMBER_AMBIGUOUS', { number: 3, names: 'Artikel cola, Artikel fanta' }),
        )
        expect(component.infoBoxText).toContain('Artikel cola, Artikel fanta')
      })

      it('zeigt den Leerlauf-Text nie als Hinweis, auch nicht in dieser Sprache', () => {
        const { component } = setup({ language: lang })
        expect(component.infoBoxText).toBe(`${t(lang, 'INFO_IDLE')}!`)
        component.setInfoBoxText(t(lang, 'INFO_IDLE'))
        expect(component.notice()).toBeNull()
        component.setInfoBoxText(`${t(lang, 'INFO_IDLE')}!`)
        expect(component.notice()).toBeNull()
        // Gegenprobe: Ein echter Hinweis erscheint weiterhin.
        component.setInfoBoxText(t(lang, 'INFO_WHAT_TO_DO'))
        expect(component.notice()?.text).toBe(t(lang, 'INFO_WHAT_TO_DO'))
      })
    })
  }

  it('löst jeden Sperrgrund der Helfer in allen drei Sprachen auf einen echten Text auf', () => {
    const keys = [
      LINE_DISCOUNT_BLOCKED_STAFF_MEAL,
      LINE_DISCOUNT_BLOCKED_NO_SELECTION,
      LINE_DISCOUNT_BLOCKED_AMBIGUOUS,
      PROMO_CODE_BLOCKED_STAFF_MEAL,
      PROMO_CODE_BLOCKED_MANUAL,
      PROMO_CODE_BLOCKED_CLOUD_DIRECT,
    ]
    for (const lang of ['de', 'en', 'tr'] as const) {
      for (const key of keys) expect(t(lang, key)).not.toBe(`ORDER_DIALOG.${key}`)
    }
  })

  it('hält in de den Wortlaut der Infobox wortgleich', () => {
    expect(t('de', 'INFO_IDLE')).toBe('Bitte wählen Sie eine Produktkategorie')
    expect(t('de', 'INFO_WHICH_TABLE')).toBe('Auf welchem Tisch befindet sich die Bestellung?')
    expect(t('de', 'INFO_CHANNEL_POS')).toBe('Kanal: Kasse (vor Ort)')
    expect(t('de', 'INFO_LINES_DETACHED', { count: 2, name: 'Pizza' })).toBe('2× Pizza aus der Kombination gelöst')
  })
})

// core#1598 Schritt 3: Meldungen auf der globalen Ebene, Rückfragen, Kundenhinweise und Numpad-Anzeige in der Gerätesprache.
describe('OrderDialog — Meldungen und Rückfragen in der Gerätesprache (core#1598)', () => {
  const t = (lang: PosLanguage, key: string, params?: Record<string, unknown>) =>
    posInstant(lang, `ORDER_DIALOG.${key}`, params)

  const cashier = { operationMode: 'pos-cashier' }

  /** Ein Fall: Auslöser, danach die erwarteten Texte der Sprache. `actual` liest, was der Nutzer sieht. */
  interface Case {
    name: string
    key: string
    params?: Record<string, unknown>
    actual: (lang: PosLanguage) => unknown | Promise<unknown>
  }

  const cases: Case[] = [
    {
      name: 'Mengen-Änderung samt „Rückgängig“',
      key: 'UNDO_QUANTITY',
      params: { amount: 2, name: 'Artikel p-1' },
      actual: lang => {
        const { component, notices } = setup({ language: lang })
        component.increaseLineItem(product('p-1'))
        component.selectProduct(0)
        component.increaseSelectedQuantity()
        expect(notices[0].action).toBe(t(lang, 'UNDO_LABEL'))
        return notices[0].message
      },
    },
    {
      name: 'Mengen-Änderung einer ganzen Kombination',
      key: 'UNDO_QUANTITY_COMBINATION',
      params: { items: '2× Artikel p-1, 2× Artikel p-2' },
      actual: lang => {
        const { component, notices } = setup({ language: lang })
        component.increaseLineItem(product('p-1'))
        component.increaseLineItem(product('p-2'))
        component.combineAllArticles()
        component.toggleCombinationSelection(0)
        component.increaseSelectedQuantity()
        return notices[notices.length - 1].message
      },
    },
    {
      name: 'Löschen einer Zeile',
      key: 'UNDO_DELETED',
      params: { amount: 1, name: 'Artikel p-1' },
      actual: lang => {
        const { component, notices } = setup({ language: lang })
        component.increaseLineItem(product('p-1'))
        component.selectProduct(0)
        component.deleteSelection()
        return notices[0].message
      },
    },
    {
      name: 'Löschen einer Kombination',
      key: 'UNDO_COMBINATION_DELETED',
      actual: lang => {
        const { component, notices } = setup({ language: lang })
        component.increaseLineItem(product('p-1'))
        component.increaseLineItem(product('p-2'))
        component.combineAllArticles()
        component.toggleCombinationSelection(0)
        component.deleteSelection()
        return notices[notices.length - 1].message
      },
    },
    {
      name: 'gesperrter Mandant',
      key: 'TENANT_SUSPENDED',
      actual: async lang => {
        const { component, notices, suspended } = setup({ language: lang })
        component.increaseLineItem(product('p-1'))
        suspended.set(true)
        await component.placeOrder()
        return notices[0].message
      },
    },
    {
      name: 'abgeschickte Bestellung',
      key: 'ORDER_PLACED',
      actual: async lang => {
        const { component, notices } = setup({ language: lang })
        component.increaseLineItem(product('p-1'))
        await component.placeOrder()
        return notices[notices.length - 1].message
      },
    },
    {
      name: 'nicht eingelöster Rabattcode samt Grund',
      key: 'CODE_NOT_REDEEMED',
      params: { reason: '__EXPIRED__' },
      actual: async lang => {
        const { component, notices } = setup({ language: lang, redeemResult: { ok: false, reason: 'expired' } })
        component.increaseLineItem(product('p-1'))
        component.appliedCodeDiscount.set({ ok: true, code: 'ALT' })
        await component.placeOrder()
        return notices.find(n => n.sticky)?.message
      },
    },
    {
      name: 'verweigerte Kassen-Freigabe',
      key: 'PAYMENT_CASH_SESSION_DECLINED',
      actual: async lang => {
        const { component, notices } = setup({ language: lang, ...cashier, payCashResult: 'cash-session-declined' })
        component.increaseLineItem(product('p-1'))
        await component.placeOrder()
        await component.onCollect()
        return notices[notices.length - 1].message
      },
    },
    {
      name: 'fehlender Standort',
      key: 'BLOCKING_NO_LOCATION',
      actual: lang => setup({ language: lang, activeLocation: () => undefined }).component.blockingReason(),
    },
    {
      name: 'doppelt vergebene Artikelnummer in der Numpad-Anzeige',
      key: 'NUMPAD_AMBIGUOUS',
      actual: lang => {
        const { component } = setup({ language: lang })
        const withIndex = (id: string) =>
          product(id, { name: `Artikel ${id}`, ui: { index: 3, showOptionsAuto: false } } as never)
        const catalog = [withIndex('cola'), withIndex('fanta')]
        component['productService'].findProductsByIndex = (index: number) => catalog.filter(p => p.ui?.index === index)
        component['concatProductSearch'](3)
        return component.numpadValue
      },
    },
    {
      name: 'Hinweis beim Laden der Firmenkunden',
      key: 'CUSTOMER_NOTICE_LOADING',
      actual: lang => {
        const { component } = setup({ language: lang, corporateCustomers: { data: [], total: 0 } })
        component.setCustomerSubButtons()
        return component.customerNotice
      },
    },
    {
      name: 'Hinweis ohne Firmenkunden',
      key: 'CUSTOMER_NOTICE_NONE',
      actual: async lang => {
        const { component } = setup({ language: lang, corporateCustomers: { data: [], total: 0 } })
        component.setCustomerSubButtons()
        await vi.waitFor(() => expect(component.customerNotice).not.toBe(t(lang, 'CUSTOMER_NOTICE_LOADING')))
        return component.customerNotice
      },
    },
  ]

  for (const lang of ['en', 'tr'] as const) {
    describe(lang, () => {
      for (const { name, key, params, actual } of cases) {
        it(`zeigt ${name} in der Sprache`, async () => {
          const resolved = params?.['reason'] === '__EXPIRED__' ? { reason: t(lang, 'CODE_REASON_EXPIRED') } : params
          const german = params?.['reason'] === '__EXPIRED__' ? { reason: t('de', 'CODE_REASON_EXPIRED') } : params
          const expected = t(lang, key, resolved)
          expect(await actual(lang)).toBe(expected)
          // Der Wortlaut dieser Sprache unterscheidet sich vom deutschen, kein stiller Rückfall.
          expect(expected).not.toBe(t('de', key, german))
        })
      }

      it('fragt beim Verlassen in der Sprache nach', async () => {
        const { component, openedDialogs, dialogResult } = setup({ language: lang })
        component.increaseLineItem(product('p-1'))
        dialogResult.value = false
        await component.leave()
        expect(openedDialogs[0].data).toMatchObject({
          title: t(lang, 'DISCARD_TITLE'),
          message: t(lang, 'DISCARD_MESSAGE'),
          confirmText: t(lang, 'DISCARD_CONFIRM'),
          cancelText: t(lang, 'DISCARD_KEEP'),
        })
      })

      it('fragt vor dem Leeren der Bestellung in der Sprache nach', () => {
        const { component, openedDialogs, dialogResult } = setup({ language: lang })
        component.increaseLineItem(product('p-1'))
        dialogResult.value = false
        component.setDeleteSubbuttons()
        component.functionButtons.find((b: { _id?: string }) => b._id === 'deleteOrder').callback()
        expect(openedDialogs[0].data).toMatchObject({
          title: t(lang, 'CLEAR_TITLE'),
          message: t(lang, 'CLEAR_MESSAGE'),
          confirmText: t(lang, 'CLEAR_CONFIRM'),
          cancelText: posInstant(lang, 'COMMON.CANCEL'),
        })
        expect(posInstant(lang, 'COMMON.CANCEL')).not.toBe(posInstant('de', 'COMMON.CANCEL'))
      })
    })
  }
})
