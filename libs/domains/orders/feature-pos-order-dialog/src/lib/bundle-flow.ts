import type { ProductSchema } from '@panary/products/domain'
import type { OrderLineItem } from '@panary/orders/data-access'
import {
  fromCents,
  LineComponent,
  menuComponentSurchargeOfChoiceCents,
  withFixedBundleMainComponent,
} from '@panary/orders/domain'

/** Obergrenze von `optionGroupName` im Order-Schema. */
const OPTION_GROUP_NAME_MAX = 120

/**
 * Katalog-Lookups des Bundle-Flows — als Funktionen injiziert, damit die Klasse
 * ohne Angular-DI (und damit ohne TestBed) testbar bleibt.
 */
export interface BundleFlowCatalog {
  findProductById: (id: string) => ProductSchema | undefined
  findProductByExternalId: (externalId: string) => ProductSchema | undefined
  /** Gruppenname der ersten Kategorie eines Produkts (Order-`topic`). */
  topicForProduct: (product: ProductSchema) => string
}

/**
 * Menü-/Bundle-Flow des Bestelldialogs: OptionGroup-Sequenz (Reihenfolge des
 * Produkts), HIGHEST-Preisregel und FIXED_PROPORTIONAL-Komponentenaufbau.
 * Bewusst eine plain class ohne Angular-Abhängigkeiten — die UI-Orchestrierung
 * (Buttons, Blocking, InfoBox) bleibt in der OrderDialogComponent.
 */
export class BundleFlow {
  #completedGroups = new Set<string>()

  constructor(private readonly catalog: BundleFlowCatalog) {}

  /** Beginnt einen neuen Bundle-Durchlauf (vergisst abgeschlossene Gruppen). */
  reset(): void {
    this.#completedGroups = new Set()
  }

  markCompleted(groupId: string): void {
    this.#completedGroups.add(groupId)
  }

  /** Prüft ob ein Produkt ein BUNDLE mit Pflicht-Optionen ist */
  isBundleProduct(product: ProductSchema): boolean {
    // Neues Schema: productType + optionGroups
    if (product.productType === 'BUNDLE' && (product.optionGroups?.length ?? 0) > 0) return true
    // Legacy-Fallback: isMenu-Flag
    return (product as any).isMenu === true
  }

  /**
   * Gibt die nächste noch nicht abgeschlossene OptionGroup zurück, in der Reihenfolge des Produkts (core#1572).
   * Optionale Gruppen (minSelections === 0) stehen an ihrer Stelle und sind überspringbar; eine Pflichtgruppe
   * dahinter wird erst danach abgefragt. Der Name stammt aus der Zeit „Pflicht zuerst“.
   */
  getNextMandatoryGroup(product: ProductSchema): any | null {
    return product.optionGroups?.find(g => !this.#completedGroups.has(g.id)) ?? null
  }

  /** Noch nicht abgearbeitete OptionGroups eines (Unter-)Produkts. */
  pendingGroups(product: ProductSchema): NonNullable<ProductSchema['optionGroups']> {
    return (product.optionGroups ?? []).filter(g => !this.#completedGroups.has(g.id))
  }

  /** Erstellt ein GenericLineItem aus einem Produkt (für menuSideDish, menuDrink, modifiers) */
  toGenericLineItem(product: ProductSchema): any {
    return {
      _id: product._id,
      externalId: product.externalId ?? '',
      amount: 1,
      name: product.name,
      price: product.price || 0,
      taxInside: product.taxInside || 19,
      taxOutside: product.taxOutside || 7,
      ingredientReferences: (product as any).ingredientReferences || [],
      recipeReferences: product.recipeReferences || [],
      topic: this.catalog.topicForProduct(product),
    }
  }

  /**
   * Findet die Optionsgruppe eines LineItem-Produkts, deren Name dem `topic`
   * entspricht. Dient dem klassischen Extras-Pfad (`increaseExtra`), der nur den
   * `topic` kennt, um `pricingMode`/`freeQuantity` der Herkunftsgruppe aufzulösen.
   */
  findOptionGroupByTopic(
    lineItem: OrderLineItem,
    topic: string,
  ): { pricingMode?: 'SUM' | 'HIGHEST'; freeQuantity?: number } | undefined {
    // `externalId` zuerst: Seit #230 ist `lineItem._id` die Zeilen-Identität (uuidv7)
    // und findet im Katalog nichts mehr. Der `_id`-Zweig bleibt als Fallback für
    // BESTANDS-Zeilen — gespeicherte Orders tragen dort weiterhin die Produkt-ID,
    // weil sie bewusst nicht migriert wurden.
    const product =
      (lineItem.externalId ? this.catalog.findProductByExternalId(lineItem.externalId) : undefined) ??
      this.catalog.findProductById(lineItem._id)
    return product?.optionGroups?.find(g => g.name === topic)
  }

  /**
   * HIGHEST-Preisregel für eine Modifier-Gruppe (`topic`): Von allen gewählten
   * Optionen wird nur der HÖCHSTE Aufpreis wirksam, die übrigen kostenpflichtigen
   * werden auf 0 gesetzt. Reihenfolge (Auswahl-Reihenfolge im modifiers-Array):
   *   1. Die ersten `freeQty` Optionen der Gruppe sind Freimenge → Preis 0.
   *   2. Unter den verbleibenden kostenpflichtigen Optionen behält nur die mit
   *      dem höchsten KATALOG-Aufpreis ihren Preis; alle anderen → 0.
   *
   * Der Katalog-Preis wird pro Item frisch gelesen (Modifier-`_id` = product._id),
   * damit wiederholte Auswahl (ein teureres Item kommt dazu) ein zuvor genulltes
   * Item korrekt wieder bepreist. Rein preisliche Mutation der Order-Zeile —
   * keine Auswahl wird entfernt.
   */
  applyHighestPricingToGroup(lineItem: OrderLineItem, topic: string, freeQty: number): void {
    const groupMods = lineItem.modifiers.filter(m => m.topic === topic)
    if (groupMods.length === 0) return

    // Katalog-Aufpreis pro Item (Fallback: aktueller Item-Preis, falls Lookup fehlt).
    const catalogPrice = (m: (typeof groupMods)[number]): number =>
      this.catalog.findProductById(m._id)?.price ?? m.price ?? 0

    // Freimengen zuerst (Auswahl-Reihenfolge) → 0; Rest ist kostenpflichtig.
    const paid = groupMods.slice(freeQty)
    groupMods.slice(0, freeQty).forEach(m => (m.price = 0))
    if (paid.length === 0) return

    const maxPrice = Math.max(...paid.map(catalogPrice))
    // Nur EINE Option gewinnt: die erste mit Max-Preis behält, alle anderen → 0.
    let winnerAssigned = false
    for (const m of paid) {
      const price = catalogPrice(m)
      if (!winnerAssigned && price === maxPrice) {
        m.price = price
        winnerAssigned = true
      } else {
        m.price = 0
      }
    }
  }

  /** Rolle einer Bundle-Komponente aus dem OptionGroup-Namen (Bon/UI-Gruppierung). */
  roleFromGroupName(name: string): LineComponent['role'] {
    const n = (name || '').toLowerCase()
    if (n.includes('beilage') || n.includes('side')) return 'side'
    if (n.includes('getränk') || n.includes('getraenk') || n.includes('drink')) return 'drink'
    if (n.includes('sauce') || n.includes('soße') || n.includes('sosse') || n.includes('dip')) return 'sauce'
    return 'extra'
  }

  /**
   * Rolle der Komponente einer Gruppe: die gesetzte Art (`kind`), sonst am Namen erkannt. Bestandsgruppen ohne
   * Art behalten so `sauce` für Soße/Dip und `drink` für „Getraenke“, die Bestelldetails zeigen weiter dasselbe.
   */
  roleOfGroup(group: { name?: string; kind?: string | null } | null | undefined): LineComponent['role'] {
    const kind = group?.kind
    if (kind === 'side' || kind === 'drink' || kind === 'extra') return kind
    return this.roleFromGroupName(group?.name ?? '')
  }

  /**
   * Generische Bundle-Komponente (Engine-Eingabe) mit NORMALPREIS-Gewicht. Anders
   * als der Legacy-Slot wird hier bewusst der volle Normalpreis geführt (kein
   * freeQuantity-0): bei FIXED_PROPORTIONAL ist er das Marktwert-Gewicht der
   * Festpreis-Verteilung, nicht der berechnete Aufpreis. `optionGroupName` hält den Namen der Gruppe zum
   * Buchungszeitpunkt fest (Snapshot, core#1572): Anzeige und Bon lesen ihn dort statt im Katalog.
   */
  toComponent(product: ProductSchema, group: { id?: string; name?: string; kind?: string | null }): LineComponent {
    return {
      ...this.toGenericLineItem(product),
      price: product.price || 0,
      optionGroupId: group?.id,
      ...(group?.name ? { optionGroupName: group.name.slice(0, OPTION_GROUP_NAME_MAX) } : {}),
      role: this.roleOfGroup(group),
    } as LineComponent
  }

  /**
   * Aufschlag der Wahl in Euro brutto je Stück (core#1454): Preis der Wahl minus Preis der günstigsten Option
   * derselben Pflichtgruppe, in einer freiwilligen Gruppe der volle Preis. Bezugsgröße ist die Gruppe des Menüs,
   * nie ein Filialpreis (ADR 0071). Optionen, die der Katalog nicht auflöst, zählen nicht mit: Sonst setzte ein
   * fehlendes Produkt die Messlatte auf 0 und jede Wahl bekäme ihren vollen Preis als Aufschlag.
   */
  surchargeOfChoice(
    product: ProductSchema,
    group: { options?: ReadonlyArray<{ productId?: string }>; minSelections?: number },
  ): number {
    const optionPrices = (group.options ?? [])
      .map(option => (option.productId ? this.catalog.findProductById(option.productId) : undefined))
      .filter((option): option is ProductSchema => !!option)
      .map(option => option.price || 0)
    return fromCents(
      menuComponentSurchargeOfChoiceCents({
        choicePrice: product.price || 0,
        optionPrices,
        minSelections: group.minSelections ?? 0,
      }),
    )
  }

  /**
   * Schreibt die Wahl aus einer Beilagen- oder Getränkegruppe als Komponente der Zeile (core#1450).
   * Die Engine versteuert eine Komponente zu ihrem EIGENEN Satz; ohne sie läuft das Getränk eines
   * 7-%-Menüs über den Satz der Zeile. Eine neue Wahl in derselben Gruppe ERSETZT den Eintrag mit
   * gleicher `optionGroupId`: Ein angehängter zweiter Eintrag würde in der Engine doppelt gezählt. Mit dem
   * Eintrag verschwindet auch der Aufschlag der früheren Wahl; `surcharge` (Euro je Stück, core#1454) steht nur
   * an der neuen Komponente, wenn er größer als 0 ist.
   * Die Legacy-Slots (`menuSideDish`/`menuDrink`) pflegt der Aufrufer weiter, sie speisen Verbrauch,
   * Bon-Gruppierung und alte Leser.
   */
  recordSlotComponent(
    lineItem: OrderLineItem,
    product: ProductSchema,
    group: { id?: string; name?: string; kind?: string | null },
    surcharge = 0,
  ): void {
    const component = this.toComponent(product, group)
    if (surcharge > 0) component.surcharge = surcharge
    const current = lineItem.components ?? []
    const index = group?.id ? current.findIndex(c => c.optionGroupId === group.id) : -1
    lineItem.components = index >= 0 ? current.map((c, i) => (i === index ? component : c)) : [...current, component]
  }

  /**
   * Bucht die Wahl einer Beilagen- oder Getränkegruppe (core#1572): Komponente je Gruppe (`recordSlotComponent`)
   * und den Legacy-Slot für alte Leser. Mehrere Gruppen derselben Art überschreiben einander nicht mehr:
   * - Der Slot trägt die erste gewählte Wahl dieser Art. Eine weitere Gruppe lässt ihn stehen und lebt nur als
   *   Komponente; eine Neuwahl derselben Gruppe ersetzt ihn, ebenso ein Slot ohne Komponente (Bestand).
   * - Die Extras der ersetzten Wahl gehen mit (#1127), die Extras der übrigen Bestandteile bleiben. Trägt ein
   *   anderer Bestandteil dasselbe Produkt, bleiben auch die Extras des ersetzten.
   */
  recordSlotChoice(
    lineItem: OrderLineItem,
    kind: 'side' | 'drink',
    product: ProductSchema,
    genericItem: any,
    group: { id?: string; name?: string; kind?: string | null },
    surcharge = 0,
  ): void {
    const slotKey = kind === 'side' ? 'menuSideDish' : 'menuDrink'
    const slot = lineItem[slotKey]
    const previous = group?.id ? (lineItem.components ?? []).find(c => c.optionGroupId === group.id) : undefined
    // Die Komponente, die der Slot trägt: bei demselben Produkt in zwei Gruppen die erste, also die der ersten Wahl.
    // Ein Slot ohne Komponente (oder ohne `externalId`) stammt von einem älteren Weg (Bestandszeile) und gehört der
    // neuen Wahl wie vorher.
    const slotComponent = slot?.externalId
      ? (lineItem.components ?? []).find(c => c.externalId === slot.externalId)
      : undefined
    const ownsSlot = !slot || !slotComponent || slotComponent === previous
    const replacedRef = previous?.externalId ?? (ownsSlot ? slot?.externalId : undefined)
    const keptByOther = (lineItem.components ?? []).some(c => c !== previous && c.externalId === replacedRef)
    if (replacedRef && replacedRef !== genericItem.externalId && !keptByOther) {
      lineItem.modifiers = lineItem.modifiers.filter(mod => mod.componentExternalId !== replacedRef)
    }

    if (ownsSlot) lineItem[slotKey] = genericItem
    this.recordSlotComponent(lineItem, product, group, surcharge)
  }

  /**
   * Schließt eine FIXED_PROPORTIONAL-Bundle-Zeile ab: ergänzt das Hauptgericht als
   * Komponente (role 'main') mit Normalpreis-Gewicht. Quelle: product.mainPrice;
   * fehlt der Wert, dient der Restbetrag (Festpreis − Σ übrige Komponenten) als
   * Gewicht — so bleibt die Engine-Verteilung summen-exakt == Festpreis. Idempotenz
   * (kein Doppel-main) und Cents-Arithmetik liegen in der Domain-Funktion.
   */
  finalizeFixedBundle(lineItem: OrderLineItem, product: ProductSchema): void {
    if (product.bundlePricingMode !== 'FIXED_PROPORTIONAL') return

    lineItem.components = withFixedBundleMainComponent(
      lineItem.components ?? [],
      {
        ...this.toGenericLineItem(product),
        taxInside: product.taxInside || 19,
        taxOutside: product.taxOutside || 7,
        topic: 'main',
      },
      product.price,
      product.mainPrice,
    )
  }
}
