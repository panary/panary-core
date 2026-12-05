import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core'
import { formatEur, formatEurCents } from '@panary/shared/util-helpers'
import { CommonModule } from '@angular/common'
import { MatDialog } from '@angular/material/dialog'
import { Router } from '@angular/router'
import { NotificationService } from '@panary/shared/ui-notifications'
import { uuidv7 } from 'uuidv7'
import {
  CASH_PAYMENT_DIALOG_CONFIG,
  CancelOrderDialogComponent,
  CashPaymentDialogComponent,
  type CashPaymentDialogData,
  KasseReorderHandoff,
} from '@panary/orders/feature-pos-order-dialog'
import {
  calculateArticlePrice,
  calculateModifierPrice,
  menuComponentSurcharge,
  calculateTaxSummary,
  Order,
  OrderLineItem,
  OrderService,
} from '@panary/orders/data-access'
import {
  PrintDialogComponent,
  SplitOrderDialogComponent,
  type SplitOrderDialogData,
  type SplitOrderDialogResult,
} from '@panary/orders/data-access'
import {
  effectiveLineItems,
  fromCents,
  groupModifiersByMenuPart,
  groupOpenOrdersBySettlementScope,
  kasseReorderFor,
  type KasseReorder,
  type MenuPart,
  openOrderCircleTotalCents,
  settledOrdersInCircle,
  sumCents,
  tableCheckoutPlan,
  type TableCheckoutItem,
  isSyntheticSettlementScope,
  type AppliedDiscount,
  type ModifierLineItem,
  modifierQuantity,
} from '@panary/orders/domain'
import { DiscountService } from '@panary/discounts/data-access'
import type { Discount as ManagedDiscount } from '@panary/discounts/domain'
import { AuthService } from '@panary/auth/data-access'
import { LocationService } from '@panary/locations/data-access'
import { UserService } from '@panary/users/data-access'
import { User } from '@panary/users/domain'
import { CorporateCustomerService } from '@panary/corporate-customers/data-access'
import { CorporateCustomer } from '@panary/corporate-customers/domain'
import { TranslateModule, TranslateService } from '@ngx-translate/core'
import { IconComponent, PageHeaderComponent } from '@panary/shared/ui-common'

type OverlayView = 'actions' | 'staff-meal' | 'discount' | 'corporate'

// Freie Prozent-Presets gab es hier bis 2026-07-30. Sie schrieben einen
// Legacy-`discount` ohne `discountId`, ohne `isStaffMeal` und ohne jede
// Gültigkeitsregel — und umgingen damit die Rabatt-Stammdaten komplett.
// Rabatte kommen jetzt ausschließlich aus der gepflegten Liste (siehe
// `selectableDiscounts`).

// Pro-Order-Viewmodel: memoisiert alle Ableitungen (Filter/Gruppierung/Preisformatierung),
// die sonst pro CD-Zyklus im Template neu berechnet würden (zoneless + OnPush).
interface ModifierVm {
  id: string
  name: string
  icon?: string
  priceFormatted: string | null
  /** `extra`: „+ Name" mit Menge, `removed`: abgewählte Zutat, `without`: Minus-Marker; beide ohne Mengenangabe. */
  kind: 'extra' | 'removed' | 'without'
  /** Menge ohne Vorzeichen; bei `perUnit` die Menge je Stück. */
  amount: number
  /** Gilt die Menge je Stück der Zeile? Dann steht „je" davor, auch bei 1 (core#1589). */
  perUnit: boolean
}

interface MenuPartVm {
  key: string
  role: 'side' | 'drink'
  name: string
  /** Festgeschriebener Aufschlag wie auf dem Bon (core#1453), `null` ohne Aufschlag. */
  priceFormatted: string | null
  modifiers: ModifierVm[]
}

interface OrderLineVm {
  item: OrderLineItem
  lineTotalFormatted: string
  /** Modifier des Hauptartikels; die einer Beilage oder eines Getränks stehen unter der Komponente (#1127). */
  modifiers: ModifierVm[]
  /** Beilagen und Getränke des Menüs in Bestellreihenfolge, je mit ihren Extras (core#1570). */
  menuParts: MenuPartVm[]
}

interface OrderCardVm {
  order: Order
  unbundledLines: OrderLineVm[]
  combinations: OrderLineVm[][]
  totalFormatted: string
  itemsPaddingClass: string
  itemsGapClass: string
  /** Vorbelegung für „Nachbestellen" (core#1140); `null` ohne Tisch oder mit synthetischem Kreis. */
  reorder: KasseReorder | null
}

/** Kreis-Karte (core#1141): eine Karte je Abrechnungskreis mit mindestens zwei offenen Bestellungen. */
interface CircleCardVm {
  kind: 'circle'
  key: string
  table: string
  orderCount: number
  /** `null`, sobald eine Bestellung des Kreises ein Personalessen ist: Der Betrag bleibt am Terminal verborgen. */
  totalFormatted: string | null
  firstRecordingDate: string
  elapsedMinutes: number
  expanded: boolean
  reorder: KasseReorder | null
  /** Zahlliste für „Tisch kassieren" (core#1142); `null` mit Personalessen im Kreis. */
  checkout: TableCheckoutItem[] | null
  /** Schon kassierte Bestellungen des Kreises am Geschäftstag — der gezahlte Teil nach einem Abbruch. */
  settledCount: number
}

interface OrderEntryVm {
  kind: 'order'
  key: string
  vm: OrderCardVm
}

type ActiveEntryVm = CircleCardVm | OrderEntryVm

const ELAPSED_TICK_MS = 30_000
const ZOOM_STORAGE_KEY = 'pos_active_orders_zoom'
const ZOOM_DEFAULT = 0.85
const ZOOM_MIN = 0.5
const ZOOM_MAX = 1.2
const ZOOM_STEP = 0.1

// Rundung auf 2 Stellen: 0.85 + 0.1 würde sonst als 0.9500000000000001 gespeichert
const clampZoom = (value: number) => Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value)) * 100) / 100

const readStoredZoom = (): number => {
  try {
    const stored = Number(localStorage.getItem(ZOOM_STORAGE_KEY))
    return Number.isFinite(stored) && stored > 0 ? clampZoom(stored) : ZOOM_DEFAULT
  } catch {
    return ZOOM_DEFAULT
  }
}

@Component({
  selector: 'lib-active-orders',
  standalone: true,
  imports: [IconComponent, CommonModule, TranslateModule, PageHeaderComponent],
  templateUrl: './active-orders.component.html',
  styleUrl: './active-orders.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ActiveOrdersComponent {
  #orderService = inject(OrderService)
  #authService = inject(AuthService)
  #locationService = inject(LocationService)
  #matDialog = inject(MatDialog)
  #notifications = inject(NotificationService)
  #userService = inject(UserService)
  #corporateCustomerService = inject(CorporateCustomerService)
  #discountService = inject(DiscountService)
  #translate = inject(TranslateService)
  #router = inject(Router)
  #reorderHandoff = inject(KasseReorderHandoff)

  // Sort orders by recordingDate descending (Newest first).
  // Spread zwingend: ordersActive() ist ein memoisiertes computed — in-place sort
  // würde das geteilte Array für alle anderen Konsumenten mutieren.
  sortedOrders = computed(() => {
    return [...this.#orderService.ordersActive()].sort((a, b) => {
      return new Date(b.recordingDate).getTime() - new Date(a.recordingDate).getTime()
    })
  })

  // Memoisiertes Pro-Order-VM — rechnet nur bei Order-Änderungen, nicht pro CD-Zyklus
  orderVms = computed(() => this.sortedOrders().map(order => this.#buildOrderVm(order)))

  /** Aktuelle Zeit für „seit der ersten Bestellung"; tickt, damit die Karte ohne neue Order-Events weiterläuft. */
  readonly #now = signal(Date.now())

  /** Aufgeklappte Kreis-Karten (Schlüssel = Abrechnungskreis). */
  readonly expandedCircles = signal<ReadonlySet<string>>(new Set())

  /**
   * Einträge der Liste: eine Karte je Abrechnungskreis, Bestellungen ohne Tisch einzeln. Aufgeklappt folgen der
   * Kreis-Karte ihre Einzelbestellungen als gewohnte Karten (core#1141).
   */
  readonly #groups = computed(() => groupOpenOrdersBySettlementScope(this.sortedOrders()))

  /** Summe je Kreis, nur bei Order-Änderungen neu gerechnet — der Minuten-Takt fasst die Engine nicht an. */
  readonly #circleTotals = computed(() => {
    const totals = new Map<string, string | null>()
    for (const entry of this.#groups()) {
      if (entry.kind !== 'circle') continue
      const cents = openOrderCircleTotalCents(entry.orders, order => this.calculateTotal(order))
      totals.set(entry.key, cents === null ? null : this.formatPrice(fromCents(cents)))
    }
    return totals
  })

  entries = computed<ActiveEntryVm[]>(() => {
    const vmById = new Map(this.orderVms().map(vm => [vm.order._id, vm]))
    const expanded = this.expandedCircles()
    const totals = this.#circleTotals()
    const now = this.#now()
    const result: ActiveEntryVm[] = []
    for (const entry of this.#groups()) {
      if (entry.kind === 'order') {
        result.push({
          kind: 'order',
          key: entry.key,
          vm: vmById.get(entry.order._id) ?? this.#buildOrderVm(entry.order),
        })
        continue
      }
      const isExpanded = expanded.has(entry.key)
      const elapsedMs = now - Date.parse(entry.firstRecordingDate)
      result.push({
        kind: 'circle',
        key: entry.key,
        table: entry.table,
        orderCount: entry.orders.length,
        totalFormatted: totals.get(entry.key) ?? null,
        firstRecordingDate: entry.firstRecordingDate,
        elapsedMinutes: Number.isFinite(elapsedMs) ? Math.max(0, Math.floor(elapsedMs / 60_000)) : 0,
        expanded: isExpanded,
        reorder: kasseReorderFor(entry),
        checkout: tableCheckoutPlan(entry.orders, order => this.calculateTotal(order)),
        settledCount: settledOrdersInCircle(this.#orderService.orders(), {
          settlementScope: entry.settlementScope,
          businessDayId: entry.orders[0]?.businessDayId,
        }),
      })
      if (isExpanded) {
        for (const order of entry.orders) {
          result.push({ kind: 'order', key: order._id, vm: vmById.get(order._id) ?? this.#buildOrderVm(order) })
        }
      }
    }
    return result
  })

  orders = this.sortedOrders
  /** `orders-only` schließt nur ab; das Label der Kreis-Aktion folgt dem Modus wie „Abschließen". */
  protected readonly isCashierMode = computed(() => this.#isCashierMode())
  protected readonly isSyntheticSettlementScope = isSyntheticSettlementScope

  /** Das Kürzel „T“ passt nur zu Tischnummern, nicht zu Namen wie „Terrasse am Fenster“. */
  protected tableChipLabel(table: string): string {
    return /^\d+$/.test(table) ? `T${table}` : table
  }

  zoomLevel: WritableSignal<number> = signal(readStoredZoom())
  selectedOrderId: WritableSignal<string | null> = signal(null)

  // max-height der Karte in CSS-Koordinaten, korrigiert um den Zoom-Faktor:
  // Verfügbare visuelle Höhe = 100dvh − Main-Padding(3rem) − Seitenkopf(3.5rem)
  // Im Zoom-Koordinatensystem: ÷ zoom − Buttons(3rem) − Gap(0.5rem)
  cardMaxHeight = computed(() => `calc((100dvh - 3rem - 4.25rem) / ${this.zoomLevel()} - 3.5rem)`)

  // Steuert aktive Sub-Ansicht im Overlay
  overlayView: WritableSignal<OverlayView> = signal('actions')

  // Mitarbeiter mit Personalessen-Berechtigung
  staffEligibleUsers: WritableSignal<User[]> = signal([])
  staffUsersLoading: WritableSignal<boolean> = signal(false)

  // Storno (Flow im CancelOrderDialogComponent)

  // Rabatt
  /**
   * Am POS wählbare Rabatte: aktive, manuelle Rabatt-Definitionen aus der Cloud.
   *
   * Personalessen-Rabatte sind bewusst ausgenommen — die laufen über „Personalessen
   * eintragen" (dort greift die Zuweisung am Mitarbeiter) und sind rabatt-exklusiv,
   * ein zweiter Rabatt würde serverseitig ohnehin mit 400 abgelehnt.
   */
  protected readonly selectableDiscounts = computed(() =>
    this.#discountService.activePosDiscounts().filter(d => !d.isStaffMeal),
  )

  // Firma
  corporateCustomers = signal<CorporateCustomer[]>([])
  corporateCustomersLoading = signal(false)

  /**
   * Bon-Split (#350): zunächst nur im Bestellbetrieb freigegeben. Das Ausblenden ist
   * KEINE Zugangskontrolle — der Edge lehnt im Kassenbetrieb selbst ab
   * (`order-split/fiscal-mode-unsupported`, Geschäftstag-Snapshot).
   */
  protected readonly splitEnabled = computed(() => !this.#isCashierMode())

  /** Nach einem Split kurz hervorgehobene Bestellungen (Quelle + Ziel). */
  readonly #highlightedOrderIds = signal<ReadonlySet<string>>(new Set())
  #highlightTimer: ReturnType<typeof setTimeout> | null = null
  protected static readonly SPLIT_HIGHLIGHT_MS = 8000

  // Scroll-State pro Bestellung: trackt ob oben/unten noch Inhalt existiert
  #itemsScrollState = signal<Record<string, { atTop: boolean; atBottom: boolean }>>({})

  constructor() {
    const nowTimer = setInterval(() => this.#now.set(Date.now()), ELAPSED_TICK_MS)
    inject(DestroyRef).onDestroy(() => {
      clearInterval(nowTimer)
      if (this.#highlightTimer !== null) clearTimeout(this.#highlightTimer)
    })

    // Nach jedem Render-Zyklus (orders-Änderung) Scroll-States neu prüfen.
    // sortedOrders() bewusst getrackt; Aktion via untracked() entkoppelt (angular.md §2.1).
    effect(() => {
      this.sortedOrders()
      untracked(() => {
        Promise.resolve().then(() => this.#checkAllScrollStates())
      })
    })
  }

  #checkAllScrollStates() {
    document.querySelectorAll<HTMLElement>('[data-order-items]').forEach(el => {
      const orderId = el.dataset['orderId']
      if (orderId) this.#updateScrollState(el, orderId)
    })
  }

  #updateScrollState(el: HTMLElement, orderId: string) {
    const atTop = el.scrollTop <= 2
    const atBottom = el.scrollHeight <= el.clientHeight + 2 || el.scrollTop + el.clientHeight >= el.scrollHeight - 2
    // Nur bei tatsächlicher Kanten-Änderung schreiben — sonst dirtied jeder
    // Scroll-Frame die Komponente (zoneless: Signal-Write = CD-Zyklus)
    const prev = this.#itemsScrollState()[orderId]
    if (prev && prev.atTop === atTop && prev.atBottom === atBottom) return
    this.#itemsScrollState.update(s => ({ ...s, [orderId]: { atTop, atBottom } }))
  }

  onItemsScroll(event: Event, orderId: string) {
    this.#updateScrollState(event.target as HTMLElement, orderId)
  }

  hasMoreAbove(orderId: string): boolean {
    return !(this.#itemsScrollState()[orderId]?.atTop ?? true)
  }

  hasMoreBelow(orderId: string): boolean {
    return !(this.#itemsScrollState()[orderId]?.atBottom ?? true)
  }

  increaseZoom() {
    this.#setZoom(this.zoomLevel() + ZOOM_STEP)
  }

  decreaseZoom() {
    this.#setZoom(this.zoomLevel() - ZOOM_STEP)
  }

  #setZoom(value: number) {
    const clamped = clampZoom(value)
    this.zoomLevel.set(clamped)
    try {
      localStorage.setItem(ZOOM_STORAGE_KEY, String(clamped))
    } catch {
      // Speicher gesperrt: Zoom gilt dann nur bis zum Neuladen
    }
  }

  /**
   * Nachbestellen (ADR 0063 Nr. 1 und 6, core#1140): öffnet die Kasse mit Tisch und Kreis der offenen Bestellung. Die
   * Positionen kommen in eine neue Bestellung, nie an die bestehende.
   */
  reorder(preset: KasseReorder) {
    this.#reorderHandoff.offer(preset)
    // Kommt die Kasse nicht zustande (Sperre, Guard), darf die Vorbelegung nicht an der nächsten Kasse kleben.
    void this.#router.navigate(['/kasse']).then(
      navigated => {
        if (!navigated) this.#reorderHandoff.take()
      },
      () => this.#reorderHandoff.take(),
    )
  }

  /**
   * „Tisch kassieren" (ADR 0063 Nr. 5, core#1142): ein Bezahlvorgang über alle offenen Bestellungen des Kreises,
   * je Bestellung ein Abschluss und ein Beleg. Im Bestellbetrieb (`orders-only`) nur abschließen, wie die Einzelkarte.
   * Ein abgebrochener Ablauf lässt die übrigen Bestellungen offen; der nächste Tipp kassiert nur sie.
   */
  async checkoutCircle(entry: { table: string; checkout: TableCheckoutItem[] | null }) {
    const plan = entry.checkout
    if (!plan || plan.length === 0) return

    if (!this.#isCashierMode()) {
      for (const item of plan) {
        try {
          await this.#orderService.complete(item.orderId)
        } catch {
          // handleError hat gemeldet; der Rest bleibt offen und lässt sich erneut abschließen.
          return
        }
      }
      return
    }

    const performedById = this.#resolveCashierId()
    if (!performedById) {
      this.#notifications.warning(this.#translate.instant('ACTIVE_ORDERS.FINALIZE_NO_USER'))
      return
    }
    // Beträge und Summe aus denselben Cent-Werten (`tableCheckoutPlan`): Was der Gast zahlt, ist die Summe dessen,
    // was je Bestellung gebucht wird.
    const data: CashPaymentDialogData = {
      circle: {
        table: entry.table,
        orders: plan.map(item => ({ orderId: item.orderId, total: fromCents(item.totalCents) })),
      },
      total: fromCents(sumCents(plan.map(item => item.totalCents))),
      cashierId: performedById,
    }
    this.#matDialog.open<CashPaymentDialogComponent, CashPaymentDialogData, boolean>(CashPaymentDialogComponent, {
      ...CASH_PAYMENT_DIALOG_CONFIG,
      data,
    })
  }

  toggleCircle(key: string) {
    this.expandedCircles.update(current => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }

  toggleSelection(orderId: string) {
    if (this.selectedOrderId() === orderId) {
      this.selectedOrderId.set(null)
      this.overlayView.set('actions')
      this.staffEligibleUsers.set([])
      this.corporateCustomers.set([])
    } else {
      this.selectedOrderId.set(orderId)
      this.overlayView.set('actions')
    }
  }

  // Actions
  printOrder(event: Event, order: Order) {
    event.stopPropagation()
    this.#matDialog.open(PrintDialogComponent, { data: order })
  }

  /**
   * Eine generische Abschluss-Aktion (ersetzt die getrennten „Fertig"- und
   * „Kassieren"-Buttons). Verhalten haengt vom `Location.operationMode` ab:
   *
   *   - `pos-cashier` (Default): oeffnet die Bezahlansicht (core#834); sie kassiert ueber
   *     `OrderCheckoutService.payCash` — Bar-Transaktion mit `performedBy = aktueller User`
   *     (Basis fuer die Pro-Kassierer-Kassenabstimmung) und Status COMPLETED.
   *   - `orders-only`: reines Bestellsystem ohne Kassier-Funktion — nur Status
   *     auf COMPLETED setzen, KEIN Payment.
   */
  async finalizeOrder(event: Event, order: Order) {
    event.stopPropagation()
    if (!order._id) {
      // Ohne ID kann der Service nicht aufgerufen werden — der User braucht trotzdem
      // ein Feedback, sonst wirkt der Klick wie ein toter Button (siehe Bug-Report).
      this.#notifications.error(this.#translate.instant('ACTIVE_ORDERS.FINALIZE_INVALID_ORDER'))
      return
    }

    if (!this.#isCashierMode()) {
      // orders-only: nur abschliessen, kein Payment. try/catch verhindert eine
      // unhandled rejection (BaseService re-throwt nach handleError); die
      // Fehler-Notification kommt bereits aus handleError → keine zweite Snackbar.
      try {
        await this.#orderService.complete(order._id)
      } catch {
        /* handleError hat bereits eine Fehler-Notification angezeigt */
      }
      return
    }

    // Kassierer ermitteln: im POS hängt der eingeloggte Mitarbeiter NICHT an
    // AuthService (Verbindung läuft über Geräte-Auth via API-Key), sondern in
    // `pos_current_user` (PIN-Login). Daher wie im Bestell-Dialog: AuthService
    // zuerst, dann `pos_current_user` als Fallback.
    const performedById = this.#resolveCashierId()
    if (!performedById) {
      // Reiner Client-Abbruch ohne Service-Call → eigenes Feedback nötig.
      this.#notifications.warning(this.#translate.instant('ACTIVE_ORDERS.FINALIZE_NO_USER'))
      return
    }

    // Gleiche Bezahlansicht wie in der Kasse (core#834): Betrag, Gegeben, Rückgeld. Kassiert wird dort über
    // `OrderCheckoutService.payCash` (inkl. Manager-PIN-Freigabe bei BD_6004) — hier keine zweite Kassierlogik.
    const data: CashPaymentDialogData = {
      orderId: order._id,
      total: this.calculateTotal(order),
      cashierId: performedById,
    }
    this.#matDialog.open<CashPaymentDialogComponent, CashPaymentDialogData, boolean>(CashPaymentDialogComponent, {
      ...CASH_PAYMENT_DIALOG_CONFIG,
      data,
    })
  }

  /**
   * Aktueller Kassierer für `performedBy`. POS-Mitarbeiter sind über
   * `pos_current_user` (PIN-Login) angemeldet, nicht über AuthService
   * (Geräte-Auth). Reihenfolge wie im Bestell-Dialog: AuthService zuerst, dann
   * `pos_current_user`. Gibt `null` zurück, wenn keiner ermittelbar ist.
   */
  #resolveCashierId(): string | null {
    const authUserId = this.#authService.user()?._id
    if (authUserId) return authUserId.toString()
    try {
      const stored = localStorage.getItem('pos_current_user')
      if (stored) {
        const parsed = JSON.parse(stored) as { _id?: string }
        if (parsed?._id) return parsed._id
      }
    } catch {
      /* defekter pos_current_user-Eintrag → wie kein User behandeln */
    }
    return null
  }

  /** `orders-only` deaktiviert die Kassier-Funktion; Default ist `pos-cashier`. */
  #isCashierMode(): boolean {
    const mode = (this.#locationService.activeLocation() as { operationMode?: string } | undefined)?.operationMode
    return mode !== 'orders-only'
  }

  // --- Personalessen-Flow ---

  openStaffMealView() {
    this.overlayView.set('staff-meal')
    this.loadStaffEligibleUsers()
  }

  async loadStaffEligibleUsers() {
    this.staffUsersLoading.set(true)
    try {
      const result = await this.#userService.find({ query: { $limit: 200 } })
      const users: User[] = Array.isArray(result) ? result : (result as any).data
      // SQLite speichert Booleans als 0/1 — truthy-Prüfung statt striktem Vergleich
      this.staffEligibleUsers.set(users.filter(u => !!u.allowStaffMealOrders))
      // Rabatt-Bestand mitladen: die Zuweisung am Benutzer ist eine Referenz
      // (`staffMealDiscountId`) und wird für Anzeige und Buchung hier aufgelöst.
      await this.#discountService.loadActivePosDiscounts().catch(() => undefined)
    } catch (e) {
      console.error(e)
      this.staffEligibleUsers.set([])
    } finally {
      this.staffUsersLoading.set(false)
    }
  }

  async applyStaffMeal(order: Order, user: User) {
    const userName = `${user.firstName} ${user.lastName}`.trim() || user.loginname
    const patch: any = {
      staffPaymentInfo: {
        userId: user._id,
        userName,
        isPaid: false,
      },
    }
    // Personalessen ist rabatt-exklusiv (assertStaffMealDiscountExclusivity): der
    // zugewiesene Rabatt ersetzt alles, was vorher auf der Bestellung lag — sonst
    // lehnt der Exklusivitäts-Hook den Patch mit 400 ab.
    const assigned = this.#resolveAssignedStaffMealDiscount(user)
    patch.appliedDiscounts = assigned ? [assigned] : []
    try {
      await this.#orderService.patch(order._id, patch)
      this.selectedOrderId.set(null)
      this.overlayView.set('actions')
      this.staffEligibleUsers.set([])
      this.#notifications.success(this.#translate.instant('ACTIVE_ORDERS.STAFF_MEAL_BOOKED', { name: userName }))
    } catch (e) {
      console.error(e)
      this.#notifications.error(this.#translate.instant('ACTIVE_ORDERS.STAFF_MEAL_ERROR'))
    }
  }

  backToActions() {
    this.overlayView.set('actions')
    this.staffEligibleUsers.set([])
    this.corporateCustomers.set([])
  }

  getUserInitials(user: User): string {
    const first = user.firstName?.[0] ?? ''
    const last = user.lastName?.[0] ?? ''
    return (first + last).toUpperCase() || user.loginname?.slice(0, 2).toUpperCase() || '?'
  }

  formatDiscount(user: User): string {
    const assigned = this.#findAssignedStaffMealDiscount(user)
    if (!assigned) return this.#translate.instant('ACTIVE_ORDERS.NO_DISCOUNT')
    if (assigned.valueType === 'percent') {
      return `${assigned.valuePercent} % ${this.#translate.instant('ACTIVE_ORDERS.DISCOUNT_LABEL')}`
    }
    return `${formatEurCents(assigned.valueCents)} ${this.#translate.instant('ACTIVE_ORDERS.DISCOUNT_LABEL')}`
  }

  /**
   * Findet die Rabatt-Definition, die dem Benutzer als Personalessen-Rabatt
   * zugewiesen ist. `null`, wenn nichts zugewiesen ist oder die Referenz ins Leere
   * läuft (archiviert/gelöscht/noch nicht synchronisiert).
   */
  #findAssignedStaffMealDiscount(user: User): ManagedDiscount | null {
    const assignedId = user.staffMealDiscountId
    if (!assignedId) return null
    const match = this.#discountService.activePosDiscounts().find(d => d._id === assignedId)
    return match?.isStaffMeal ? match : null
  }

  /** Snapshot des zugewiesenen Personalessen-Rabatts für den Order-Patch. */
  #resolveAssignedStaffMealDiscount(user: User): AppliedDiscount | null {
    const d = this.#findAssignedStaffMealDiscount(user)
    if (!d) return null
    return {
      _id: uuidv7(),
      discountId: d._id,
      name: d.name,
      method: 'manual',
      target: 'order',
      valueType: d.valueType,
      valuePercent: d.valueType === 'percent' ? d.valuePercent : 0,
      valueCents: d.valueType === 'amount' ? d.valueCents : 0,
      computedAmountCents: 0,
      appliedBy: this.#authService.user()?._id ?? null,
      appliedAt: new Date().toISOString(),
      isStaffMeal: true,
    }
  }

  // --- Storno-Flow (delegiert an shared CancelOrderDialogComponent) ---

  cancelOrder(order: Order) {
    const ref = this.#matDialog.open(CancelOrderDialogComponent, {
      data: order,
      panelClass: 'rounded-dialog',
    })

    ref.afterClosed().subscribe(result => {
      if (result?.success) {
        this.resetOverlay()
      }
    })
  }

  // --- Split-Flow (#350) ---

  openSplit(order: Order) {
    const data: SplitOrderDialogData = { order, performedBy: this.#resolveCashierId() }
    const ref = this.#matDialog.open<SplitOrderDialogComponent, SplitOrderDialogData, SplitOrderDialogResult>(
      SplitOrderDialogComponent,
      { data, panelClass: 'rounded-dialog', maxWidth: '96vw' },
    )

    ref.afterClosed().subscribe(result => {
      if (!result) return
      this.resetOverlay()
      this.#highlight([result.sourceOrderId, result.targetOrderId])
      this.#notifications.success(
        this.#translate.instant('SPLIT_ORDER.SUCCESS', {
          source: order.dailySequenceNumber,
          target: result.targetSequenceNumber ?? '',
        }),
      )
    })
  }

  isHighlighted(orderId: string): boolean {
    return this.#highlightedOrderIds().has(orderId)
  }

  #highlight(orderIds: string[]) {
    if (this.#highlightTimer !== null) clearTimeout(this.#highlightTimer)
    this.#highlightedOrderIds.set(new Set(orderIds))
    this.#highlightTimer = setTimeout(() => {
      this.#highlightTimer = null
      this.#highlightedOrderIds.set(new Set())
    }, ActiveOrdersComponent.SPLIT_HIGHLIGHT_MS)
  }

  // --- Rabatt-Flow ---

  enterDiscount() {
    this.overlayView.set('discount')
    // Bestand nachladen — der Nutzer kann den Rabatt-Bereich öffnen, ohne vorher
    // eine Bestellung angefasst zu haben.
    void this.#discountService.loadActivePosDiscounts().catch(() => undefined)
  }

  /** Anzeige-Wert eines Rabatts auf der Auswahl-Kachel („15 %" bzw. „2,50 €"). */
  protected formatDiscountValue(d: ManagedDiscount): string {
    return d.valueType === 'percent' ? `${d.valuePercent} %` : formatEurCents(d.valueCents)
  }

  /**
   * Wendet einen gepflegten Rabatt auf die Bestellung an.
   *
   * Schreibt einen `appliedDiscounts`-Snapshot mit `discountId` (nachvollziehbar,
   * auswertbar) statt des früheren Legacy-`discount` mit freiem Prozentwert.
   */
  async applyDiscount(order: Order, discount: ManagedDiscount) {
    try {
      await this.#orderService.patch(order._id, {
        appliedDiscounts: [
          {
            _id: uuidv7(),
            discountId: discount._id,
            name: discount.name,
            method: 'manual',
            target: 'order',
            valueType: discount.valueType,
            valuePercent: discount.valueType === 'percent' ? discount.valuePercent : 0,
            valueCents: discount.valueType === 'amount' ? discount.valueCents : 0,
            computedAmountCents: 0,
            appliedBy: this.#authService.user()?._id ?? null,
            appliedAt: new Date().toISOString(),
            isStaffMeal: false,
          },
        ],
      } as never)
      this.resetOverlay()
      this.#notifications.success(this.#translate.instant('ACTIVE_ORDERS.DISCOUNT_APPLIED', { name: discount.name }))
    } catch (e) {
      console.error(e)
      this.#notifications.error(this.#translate.instant('ACTIVE_ORDERS.DISCOUNT_ERROR'))
    }
  }

  // --- Firma-Flow ---

  recordCorporateOrder() {
    this.overlayView.set('corporate')
    this.loadCorporateCustomers()
  }

  private async loadCorporateCustomers() {
    this.corporateCustomersLoading.set(true)
    try {
      const result = await this.#corporateCustomerService.find({ query: { $limit: 200 } })
      const customers: CorporateCustomer[] = Array.isArray(result) ? result : (result as any).data
      this.corporateCustomers.set(customers)
    } catch (e) {
      console.error(e)
      this.corporateCustomers.set([])
    } finally {
      this.corporateCustomersLoading.set(false)
    }
  }

  async applyCorporateCustomer(order: Order, customer: CorporateCustomer) {
    const patch: any = {
      customerPaymentInfo: {
        customerId: customer._id,
        customerName: customer.name1,
        isPaid: false,
      },
    }
    // Vertragsrabatt des Firmenkunden als `appliedDiscounts`-Snapshot (ADR 0030).
    // Das frühere `patch.discount` war der letzte Legacy-Schreibzugriff im POS: Auf
    // einer Bestellung, die bereits `appliedDiscounts` trug (Automatik- oder
    // Picker-Rabatt), wurde er gespeichert, aber von der Tax-Engine ignoriert —
    // ein Rabatt ohne Wirkung auf Preis, taxSnapshot und Bon (#181).
    // Ersetzend wie `applyDiscount`/`applyStaffMeal`: ein Vertragsrabatt trägt kein
    // `combinable`-Metadatum, Stapeln wäre also nicht validierbar.
    const contractDiscount = this.#toCorporateAppliedDiscount(customer)
    if (contractDiscount) {
      patch.appliedDiscounts = [contractDiscount]
    }
    try {
      await this.#orderService.patch(order._id, patch)
      this.resetOverlay()
      this.#notifications.success(this.#translate.instant('ACTIVE_ORDERS.COMPANY_ASSIGNED', { name: customer.name1 }))
    } catch (e) {
      console.error(e)
      this.#notifications.error(this.#translate.instant('ACTIVE_ORDERS.COMPANY_ERROR'))
    }
  }

  /**
   * Snapshot des Firmenkunden-Vertragsrabatts für den Order-Patch. `null`, wenn der
   * Kunde keine Konditionen hinterlegt hat — dann bleibt die Rabattlage der
   * Bestellung unberührt (Zuweisen eines Firmenkunden ist keine Rabatt-Aktion).
   *
   * `discountId: null`, weil die Konditionen aus den Kunden-Stammdaten stammen und
   * nicht aus einer verwalteten Rabatt-Definition; der Kundenname macht den Eintrag
   * im Audit trotzdem zuordenbar.
   */
  #toCorporateAppliedDiscount(customer: CorporateCustomer): AppliedDiscount | null {
    const d = customer.discountDetails
    if (!d) return null
    return {
      _id: uuidv7(),
      discountId: null,
      name: customer.name1,
      method: 'manual',
      target: 'order',
      valueType: d.discountType,
      valuePercent: d.discountType === 'percent' ? d.discount : 0,
      // Die Konditionen der Stammdaten stehen in Euro, `valueCents` ist Integer-Cent.
      valueCents: d.discountType === 'amount' ? Math.round(d.discount * 100) : 0,
      computedAmountCents: 0,
      appliedBy: this.#authService.user()?._id ?? null,
      appliedAt: new Date().toISOString(),
      isStaffMeal: false,
    }
  }

  formatCorporateDiscount(customer: CorporateCustomer): string {
    if (!customer.discountDetails) return ''
    if (customer.discountDetails.discountType === 'percent') {
      return `${customer.discountDetails.discount} % ${this.#translate.instant('ACTIVE_ORDERS.DISCOUNT_LABEL')}`
    }
    return `${formatEur(customer.discountDetails.discount)} ${this.#translate.instant('ACTIVE_ORDERS.DISCOUNT_LABEL')}`
  }

  // --- Gemeinsame Hilfsmethoden ---

  private resetOverlay() {
    this.selectedOrderId.set(null)
    this.overlayView.set('actions')
    this.staffEligibleUsers.set([])
    this.corporateCustomers.set([])
  }

  formatPrice(price: number): string {
    return formatEur(price)
  }

  // Kanonische Gesamtsumme: dieselbe Engine (`computeOrderTax` via
  // `calculateTaxSummary`), die auch den `taxSnapshot` berechnet. Damit gilt
  // `payment.totalAmount === taxSnapshot.brutto` immer — die frühere
  // `Σ price×amount`-Logik ignorierte Modifier/Menü-Komponenten und divergierte
  // vom Snapshot (Ursache `financials.tax_split_mismatch`).
  calculateTotal(order: Order): number {
    if (!order.lineItems) return 0
    return calculateTaxSummary(order).brutto
  }

  isOverdue(order: Order): boolean {
    const productionTimeMs = (order.estimatedDuration || 0) * 60 * 1000
    const now = new Date().getTime()
    const orderTime = new Date(order.recordingDate).getTime()
    return now - orderTime > productionTimeMs
  }

  getRandomDelay(orderId: string): string {
    if (!orderId) return '0s'
    const seed = orderId.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0)
    return `-${(seed % 2000) / 1000}s`
  }

  // 🚨 Beide Ableitungen lesen `effectiveLineItems`, nicht `order.lineItems`: Nach
  // einem Split (#349) stehen die abgegebenen Mengen weiter in `lineItems` (A5).
  // Die Karte zeigte sonst die volle Ursprungsliste, während Summe und Bon schon
  // den Rest ausweisen.
  getCombinations(order: Order): OrderLineItem[][] {
    if (!order.lineItems) return []
    const bundles = new Map<number, OrderLineItem[]>()
    effectiveLineItems(order).forEach((item: OrderLineItem) => {
      if (item.bundleNumber !== undefined && item.bundleNumber !== null) {
        if (!bundles.has(item.bundleNumber)) {
          bundles.set(item.bundleNumber, [])
        }
        bundles.get(item.bundleNumber)?.push(item)
      }
    })
    return Array.from(bundles.values())
  }

  getUnbundledLineItems(order: Order): OrderLineItem[] {
    if (!order.lineItems) return []
    return effectiveLineItems(order).filter(
      (item: any) => item.bundleNumber === undefined || item.bundleNumber === null,
    )
  }

  // --- Pro-Order-Viewmodel (memoisiert via orderVms-computed) ---

  #buildOrderVm(order: Order): OrderCardVm {
    const unbundled = this.getUnbundledLineItems(order)
    const count = unbundled.length
    return {
      order,
      unbundledLines: unbundled.map(item => this.#buildLineVm(item)),
      combinations: this.getCombinations(order).map(combo => combo.map(item => this.#buildLineVm(item))),
      totalFormatted: this.formatPrice(this.calculateTotal(order)),
      // Karten mit 1–2 Positionen bekommen mehr Luft (identisch zur früheren
      // ngClass-Ternär-Logik im Template)
      itemsPaddingClass: count === 1 ? 'px-4 py-10' : count === 2 ? 'px-4 py-6' : 'p-4',
      itemsGapClass: count === 1 ? 'gap-4' : count === 2 ? 'gap-3.5' : 'gap-3',
      reorder: kasseReorderFor(order),
    }
  }

  #buildLineVm(item: OrderLineItem): OrderLineVm {
    // Extras zählen zu ihrem Bestandteil, alles andere (auch Extras einer Soße oder eines Extras aus `components[]`)
    // bleibt am Hauptartikel statt zu verschwinden.
    const groups = groupModifiersByMenuPart(item)
    return {
      item,
      lineTotalFormatted: this.formatPrice(calculateArticlePrice(item)),
      modifiers: groups.main.map(extra => this.#buildModifierVm(item, extra)),
      // Dieselbe Regel wie im Warenkorb und auf dem Bon: nur der an der Zeile festgeschriebene Aufschlag,
      // beim Festpreis-Menü und ohne Feld nichts (core#807, core#1453).
      menuParts: groups.parts.map(({ part, modifiers }, index) => ({
        key: `${part.role}-${index}`,
        role: part.role,
        name: part.name,
        priceFormatted: this.#menuSurchargeFormatted(item, part.component),
        modifiers: modifiers.map(extra => this.#buildModifierVm(item, extra)),
      })),
    }
  }

  #buildModifierVm(item: OrderLineItem, extra: ModifierLineItem): ModifierVm {
    const { amount, perUnit } = modifierQuantity(item, extra)
    // Wie im Verlauf: „Ohne X" mit Menge über 0 ist eine abgewählte Zutat, Menge unter 0 ein Minus-Marker.
    const kind = extra.amount < 0 ? 'without' : extra.name.startsWith('Ohne ') ? 'removed' : 'extra'
    return {
      kind,
      amount,
      perUnit,
      id: extra._id,
      name: extra.name,
      icon: extra.icon,
      // Betrag wie Engine und Bon (#698): bei `modifierScope: 'unit'` für alle Stück. Ohne „+“ wie auf dem Bon:
      // Die Hauptzeile trägt den Positionsbetrag samt Extras, die Unterzeile ist ein Posten darin (core#1453,
      // löst die „+“-Konvention aus core#1126 für diese Ansicht ab).
      priceFormatted: extra.price > 0 ? this.formatPrice(calculateModifierPrice(item, extra)) : null,
    }
  }

  #menuSurchargeFormatted(item: OrderLineItem, component: MenuPart['component']): string | null {
    const surcharge = menuComponentSurcharge(item, component)
    return surcharge > 0 ? this.formatPrice(surcharge) : null
  }
}
