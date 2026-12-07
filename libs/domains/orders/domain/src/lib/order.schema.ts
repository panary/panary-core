import { querySyntax, Static, StringEnum, Type } from '@feathersjs/typebox'
import { baseSchema, ingredientReferenceSchema, recipeReferenceSchema } from '@panary/shared-common'

//#region Enums & Constants
export const OrderChannel = {
  TELEPHONE: 'telephone',
  ONLINE: 'online',
  POS: 'pos',
  APP: 'app',
} as const

// Order-Lifecycle:
//
//   ACTIVE      → Bestellung eingegangen, wartet auf Produktionsstart
//   PRODUCTION  → Kueche in Bearbeitung (heute auf KDS sichtbar)
//   PRODUCED    → Produktion fertig, Ware aus dem Bestand gebucht; wartet
//                 auf Uebergabe (zukuenftige Abholtafel-Sicht)
//   COMPLETED   → Order an Kunde uebergeben / Bezahlung abgeschlossen
//   ABORTED     → Storniert (vor oder nach PRODUCED). Wenn nach PRODUCED:
//                 SALES_OUT_REVERSAL-Movement wird erzeugt.
//   UNCLAIMED   → War COMPLETED, aber nach TTL nicht abgeholt (Sonderfall)
//
// Stock-Buchung erfolgt beim Uebergang `→ PRODUCED`. Defensiv triggert der
// order-stock-update-Hook auch bei `→ COMPLETED` (Uebergangs-Strategie, solange
// das Frontend direkt PRODUCTION → COMPLETED setzt). Idempotenz ueber
// `stockBookedAt`-Marker.
export const OrderStatus = {
  ACTIVE: 'active',
  PRODUCTION: 'production',
  PRODUCED: 'produced',
  COMPLETED: 'completed',
  ABORTED: 'aborted',
  UNCLAIMED: 'unclaimed',
} as const

export const TransactionMethod = {
  CASH: 'cash',
  CARD: 'card',
  ONLINE: 'online',
  OTHER: 'other',
} as const

export const PaymentState = {
  PENDING: 'pending',
  PARTIALLY_PAID: 'partially_paid',
  PAID: 'paid',
  REFUNDED: 'refunded',
} as const

export const DineLocation = {
  DINE_IN: 'dine-in',
  TAKE_OUT: 'take-out',
} as const

export const DiscountType = {
  PERCENT: 'percent',
  AMOUNT: 'amount',
} as const

// TSE-Signierstatus eines Bons (KassenSichV). 'unavailable' = TSE war beim
// Signieren ausgefallen (§146a) → nachzusignieren; 'failed' = anderer Fehler.
export const OrderTseStatus = {
  STARTED: 'started',
  SIGNED: 'signed',
  FAILED: 'failed',
  UNAVAILABLE: 'unavailable',
} as const

export const taxSummerySchema = Type.Object({
  taxes: Type.Array(
    Type.Object({
      taxRate: Type.Number(),
      amount: Type.Number(),
      tax: Type.Number(),
    }),
  ),
  netto: Type.Number(),
  brutto: Type.Number(),
})
//#endregion

//#region Sub-Schemas
export const taxSummarySchema = Type.Object({
  taxes: Type.Array(
    Type.Object({
      taxRate: Type.Number(),
      amount: Type.Number(),
      tax: Type.Number(),
    }),
  ),
  netto: Type.Number(),
  brutto: Type.Number(),
})

// Konditionen-Shape der STAMMDATEN (`discountDetails` an Kunde, Firmenkunde, User,
// Filiale) — NICHT mehr ein Feld der Order. Das gleichnamige Order-Feld `discount` ist
// mit ADR 0030 entfallen; dieses Schema bleibt, weil der POS die Stammdaten-Konditionen
// damit typsicher einliest (`#toDiscount`) und daraus einen `AppliedDiscount` baut.
export const discountSchema = Type.Object({
  discountType: StringEnum(Object.values(DiscountType)),
  discount: Type.Number({ minimum: 0 }),
})

// Snapshot eines auf die Order angewandten Rabatts — die einzige Rabattquelle.
// Order-Level (`target: 'order'`) und
// positionsbezogen (`target: 'line'` + `lineItemId`). `computedAmountCents` ist
// der von der Tax-Engine berechnete, tatsächlich abgezogene Brutto-Betrag (Cents).
// Werte (valueType/valuePercent/valueCents) sind ein Snapshot der Rabatt-Definition
// zum Anwendungszeitpunkt — spätere Definitionsänderungen verändern Bons nicht.
export const appliedDiscountSchema = Type.Object({
  _id: Type.String({ format: 'uuid' }),
  discountId: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
  discountCodeId: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
  code: Type.Optional(Type.Union([Type.String({ maxLength: 64 }), Type.Null()])),
  name: Type.String({ maxLength: 120 }),
  method: StringEnum(['manual', 'automatic', 'code']),
  target: StringEnum(['order', 'line']),
  valueType: StringEnum(Object.values(DiscountType)),
  valuePercent: Type.Number({ minimum: 0, maximum: 100 }),
  valueCents: Type.Integer({ minimum: 0 }),
  computedAmountCents: Type.Number({ minimum: 0 }),
  lineItemId: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
  appliedBy: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
  appliedAt: Type.String({ format: 'date-time' }),
  isStaffMeal: Type.Optional(Type.Boolean()),
})

export const cancellationSchema = Type.Object({
  canceledBy: Type.String({ maxLength: 200 }),
  reason: Type.String({ maxLength: 500 }),
  canceledAt: Type.String({ format: 'date-time' }),
})

export const customerPaymentInfoSchema = Type.Object({
  customerId: Type.String({ format: 'uuid' }), // Was ObjectId
  customerName: Type.String({ maxLength: 200 }),
  isPaid: Type.Boolean(),
  payedAt: Type.Optional(Type.String({ format: 'date-time' })), // legacy typo 'payedAt' kept for now, or should fix to paidAt? Keeping structure.
})

export const staffPaymentInfoSchema = Type.Object({
  userId: Type.String({ format: 'uuid' }), // Was ObjectId
  userName: Type.String({ maxLength: 200 }),
  isPaid: Type.Boolean(),
  payedAt: Type.Optional(Type.String({ format: 'date-time' })),
})

export const genericLineItemSchema = Type.Object({
  // _id: ObjectIdSchema(), // subdoc ID? usually string in array
  _id: Type.String({ format: 'uuid' }),
  externalId: Type.String({ format: 'uuid' }),
  amount: Type.Number({ minimum: 0 }),
  name: Type.String({ maxLength: 200 }),
  icon: Type.Optional(Type.String({ maxLength: 16 })), // Emoji-Icon (nur UI-Anzeige)
  parentId: Type.Optional(Type.String({ format: 'uuid' })),
  price: Type.Number({ minimum: 0 }),

  recipeReferences: Type.Array(recipeReferenceSchema, { maxItems: 200 }),
  ingredientReferences: Type.Array(ingredientReferenceSchema, { maxItems: 200 }),

  taxInside: Type.Number({ minimum: 0 }),
  taxOutside: Type.Number({ minimum: 0 }),
  topic: Type.String({ maxLength: 200 }),
  // Preis-Aggregations-Modus der Herkunfts-Optionsgruppe, beim Erzeugen der Order
  // GESTEMPELT (die Order ist ein immutabler Snapshot → nicht später aus dem Katalog
  // nachschlagen). 'HIGHEST' = pro `topic`-Gruppe wird nur der höchste Aufpreis
  // wirksam; fehlt/'SUM' = alle Aufpreise summieren (Bestandsdaten verhalten sich
  // unverändert wie SUM).
  pricingMode: Type.Optional(StringEnum(['SUM', 'HIGHEST'])),
})

/**
 * Modifier-Zeile („Extras") einer Order-Position. Unterscheidet sich vom
 * generischen LineItem in zwei Feldern, weil der POS zwei verschiedene
 * „OHNE"-Mechanismen hat:
 *
 * 1. `amount` darf −1 sein — der Marker für „OHNE <Modifier>", gesetzt von
 *    `decreaseExtra()` (OHNE-Toggle + Tipp auf einen Modifier, der noch nicht
 *    auf der Position liegt) und vom Bon-Renderer als „OHNE …" ausgegeben. −1
 *    ist der Boden: die UI erzeugt keine kleineren Werte (weiteres
 *    Dekrementieren ist No-Op, Inkrementieren springt direkt auf 1).
 * 2. `price` darf negativ sein — `toggleRemovableIngredient()` übernimmt für
 *    entfernbare Rezept-Zutaten den konfigurierten `priceAdjustment` als Abzug
 *    (das Admin-UI schlägt dort −1,00 vor). Bewusst ohne `minimum`: der
 *    Katalog führt `priceAdjustment` ebenfalls unbegrenzt, eine engere Schranke
 *    hier wäre genau die Schema-Drift, die diese Klasse von 400ern erzeugt. Die
 *    Kappung passiert fachlich in `computeOrderTax` (Zeile nie negativ).
 *
 * Hauptartikel und Bundle-Komponenten bleiben bei `minimum: 0` — dort haben
 * negative Werte keine Bedeutung und würden nur negativen Verbrauch/Umsatz
 * erzeugen.
 */
export const modifierLineItemSchema = Type.Object({
  ...genericLineItemSchema.properties,
  amount: Type.Number({ minimum: -1 }),
  price: Type.Number(),
  // Kennzeichnet den Modifier „Ohne X" als Abwahl einer Zutat oder ganzen Rezeptur der Position: die
  // `externalId` der `ingredientReference` bzw. `recipeReference`, die `explodeOrderConsumption` dann
  // nicht verbucht (#640, Rezeptur #1626). Optional — Bestandsbestellungen und andere Clients tragen es nicht.
  removesIngredientExternalId: Type.Optional(Type.String({ format: 'uuid' })),
  // Zu welcher Menü-Komponente der Modifier gewählt wurde (#1127): die `externalId` der Beilage,
  // des Getränks oder eines `components[]`-Eintrags derselben Zeile, z. B. die Mayonnaise aus dem
  // Unterschritt „Pommes → Soßen". Fehlt = Hauptartikel; so lesen sich auch Bestandsbestellungen.
  // Reine Anzeige-Zuordnung (Bon-Karte, Druck): Preis, Steuer und Verbrauch bleiben an der Zeile.
  // Nur UUIDs — ein anderer Wert lehnt die Cloud nach dem Pin-Bump am Sync ab.
  componentExternalId: Type.Optional(Type.String({ format: 'uuid' })),
})
export type ModifierLineItem = Static<typeof modifierLineItemSchema>

// Aufschlag einer Menü-Komponente (core#1452, Anker core#1445): Euro brutto je Stück der Komponente, wie `price`.
// Beim Buchen GESTEMPELT (die Order ist ein immutabler Snapshot, nicht später aus dem Katalog nachschlagen):
// Preis der gewählten Option minus Preis der günstigsten Option derselben Auswahlgruppe. Fehlt das Feld
// (Bestand, ältere Kassen), zeigt keine Anzeige an der Komponente einen Betrag, es gibt keinen Backfill. Rein
// additiv und optional; er geht nie in den Positionsbetrag ein (der bleibt `lineItemGrossCents`), die steuerliche
// Aufteilung nach ADR 0004 ändert er nicht. Gelesen wird er nur über `menuComponentSurchargePerUnitCents` und
// `menuComponentSurchargeLineCents`.
const menuComponentSurchargeSchema = Type.Object({
  surcharge: Type.Optional(Type.Number({ minimum: 0 })),
})

// Slot `menuSideDish` / `menuDrink` der Legacy-Form: generische Zeile plus festgeschriebener Aufschlag.
export const menuComponentSlotSchema = Type.Intersect([genericLineItemSchema, menuComponentSurchargeSchema])

/**
 * Generische Bundle-Komponente einer Order-Zeile — ersetzt die hartkodierten
 * menuDrink/menuSideDish-Slots. Trägt einen EIGENEN Steuersatz (taxInside/
 * taxOutside aus genericLineItemSchema), damit mehrsatzige Menüs korrekt
 * gesplittet werden, plus optional die Herkunfts-OptionGroup + eine Rolle zur
 * Gruppierung in Bon/UI.
 */
export const lineComponentSchema = Type.Intersect([
  genericLineItemSchema,
  menuComponentSurchargeSchema,
  Type.Object({
    optionGroupId: Type.Optional(Type.String({ format: 'uuid' })),
    // Name der Gruppe zum Buchungszeitpunkt (Snapshot, wie Preis und Steuer): Anzeige und Bon lesen ihn hier statt
    // im Katalog nachzuschlagen. Schreibt noch niemand (core#1568, Schritt Kasse).
    optionGroupName: Type.Optional(Type.String({ maxLength: 120 })),
    // 'main' = Hauptgericht eines Bundles (trägt bei FIXED_PROPORTIONAL sein
    // Normalpreis-Gewicht); übrige Rollen gruppieren in Bon/UI.
    role: Type.Optional(StringEnum(['main', 'drink', 'side', 'sauce', 'extra'])),
  }),
])
export type LineComponent = Static<typeof lineComponentSchema>

export const orderLineItemSchema = Type.Intersect([
  genericLineItemSchema,
  Type.Object({
    acronym: Type.Optional(Type.String()),
    productGroupExternalId: Type.String({ format: 'uuid' }),
    bundleNumber: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
    modifiers: Type.Array(modifierLineItemSchema, { maxItems: 100 }),
    // Wofür gilt ein Modifier dieser Zeile (#698)? 'unit' = je Stück: die Zeile hat gleiche
    // Stücke, Preis und Verbrauch skalieren mit `amount`. Fehlt oder 'line' = Bestandsverhalten,
    // der Modifier zählt im Legacy-Pfad einmal je Zeile. Optional und nie nachträglich gesetzt,
    // weil Nachdruck, Rabatt-Patch und Berichte gespeicherte Bestellungen neu rechnen — ohne das
    // Merkmal rechnen sie bitgenau wie zum Zeitpunkt der Bestellung (ADR 0004, kein Backfill).
    modifierScope: Type.Optional(StringEnum(['line', 'unit'])),
    index: Type.Optional(Type.Number()),
    // Neues Modell: generische Bundle-Komponenten (optional/rückwärtskompatibel).
    // Reader bevorzugen components[], fallen sonst auf menuDrink/menuSideDish.
    components: Type.Optional(Type.Array(lineComponentSchema, { maxItems: 100 })),
    // Preismodus des Bundles auf Order-Ebene: 'ROLLUP' = Σ Komponenten,
    // 'FIXED_PROPORTIONAL' = Festpreis (line.price) proportional über Komponenten
    // verteilt. Fehlt = à-la-carte/ROLLUP-Verhalten.
    bundlePricingMode: Type.Optional(StringEnum(['ROLLUP', 'FIXED_PROPORTIONAL'])),
    // --- Legacy (deprecated; Sunset nach abgeschlossener Migration) ---
    isMenu: Type.Optional(Type.Boolean()),
    menuDrink: Type.Optional(Type.Union([menuComponentSlotSchema, Type.Null()])),
    menuSideDish: Type.Optional(Type.Union([menuComponentSlotSchema, Type.Null()])),
  }),
])

export const transactionSchema = Type.Object({
  _id: Type.String({ format: 'uuid' }), // Was ObjectId
  method: StringEnum(Object.values(TransactionMethod)),
  amount: Type.Number({ minimum: 0 }),
  currency: Type.String({ default: 'EUR', pattern: '^[A-Z]{3}$' }),
  timestamp: Type.String({ format: 'date-time' }),
  referenceId: Type.Optional(Type.String({ maxLength: 200 })),
  // Heterogene Zahlungs-Provider-Payload (Terminal-Response, Bargeld-Metadaten, …)
  // — bewusst strukturoffen. `Unknown` statt `Any` zwingt Konsumenten zum Narrowing,
  // statt ungeprueft auf Felder zuzugreifen (AJV-Validierung bleibt identisch offen).
  data: Type.Optional(Type.Unknown()),
  performedBy: Type.Optional(Type.String({ format: 'uuid' })), // Was ObjectId
})

export const paymentSchema = Type.Object({
  state: StringEnum(Object.values(PaymentState)),
  totalAmount: Type.Number({ minimum: 0 }),
  tipAmount: Type.Number({ default: 0, minimum: 0 }),
  transactions: Type.Array(transactionSchema, { maxItems: 100 }),
})

export const creationContextSchema = Type.Object({
  createdBy: Type.String({ format: 'uuid' }),
  createdVia: Type.Optional(Type.String({ format: 'uuid' })),
  // Snapshot des Geraetenamens zum Buchungszeitpunkt (panary/panary-core#1303).
  // Die Edge stempelt ihn ausschliesslich aus der Geraete-Session, nie aus dem
  // Body, und patcht ihn nie nach — eine spaetere Umbenennung aendert alte Bons
  // nicht. Grenze wie `device.name`.
  createdViaName: Type.Optional(Type.String({ maxLength: 100 })),
})

// Eingebetteter TSE-Snapshot (KassenSichV). Strukturell identisch zu
// `OrderTseInfo` aus `@panary/tse/domain` — bewusst hier dupliziert, um eine
// Cross-Domain-Abhängigkeit orders→tse zu vermeiden. Vom Edge-Hook
// `signOrderTse*` gesetzt; im Cloud-Modus read-only synchronisiert.
export const orderTseSchema = Type.Object({
  status: StringEnum(Object.values(OrderTseStatus)),
  provider: Type.String({ maxLength: 40 }),
  clientId: Type.String({ maxLength: 200 }),
  transactionNumber: Type.Number({ minimum: 0 }),
  simulated: Type.Boolean(),
  startedAt: Type.Optional(Type.String({ format: 'date-time' })),
  signatureCounter: Type.Optional(Type.Number({ minimum: 0 })),
  signatureValue: Type.Optional(Type.String({ maxLength: 4096 })),
  signatureAlgorithm: Type.Optional(Type.String({ maxLength: 80 })),
  logTime: Type.Optional(Type.String({ format: 'date-time' })),
  processType: Type.Optional(Type.String({ maxLength: 60 })),
  errorReason: Type.Optional(Type.String({ maxLength: 500 })),
  // Storno-/Refund-Signatur (KassenSichV: eigener fiskalischer Vorgang). NEBEN
  // der Verkaufs-Signatur gehalten — die Sale-Signatur bleibt für den Audit
  // erhalten. Gesetzt von signOrderTseCancel(Cloud) beim Übergang → ABORTED.
  cancellation: Type.Optional(
    Type.Object(
      {
        status: StringEnum(['canceled', 'failed', 'unavailable']),
        canceledAt: Type.String({ format: 'date-time' }),
        signatureCounter: Type.Optional(Type.Number({ minimum: 0 })),
        signatureValue: Type.Optional(Type.String({ maxLength: 4096 })),
        signatureAlgorithm: Type.Optional(Type.String({ maxLength: 80 })),
        logTime: Type.Optional(Type.String({ format: 'date-time' })),
        processType: Type.Optional(Type.String({ maxLength: 60 })),
        errorReason: Type.Optional(Type.String({ maxLength: 500 })),
      },
      { additionalProperties: false },
    ),
  ),
})
//#endregion

/**
 * Ein Umbuchungs-Eintrag: Diese Menge dieser Zeile ist in einen anderen Vorgang
 * gewandert (Split, DSFinV-K Tz. 3.1.2.2 „Splittbuchungen").
 *
 * 🚨 Der Split aendert die Quellzeile NICHT. Anforderung A5 des Rechtsgutachtens
 * zu panary/panary-core#345 verlangt woertlich, dass die Quellzeile bestehen
 * bleibt — kein `UPDATE` auf Menge, Preis, Steuersatz oder Zuordnung. `lineItems`
 * ist dafuer im `orderPatchResolver` still gesperrt, und diese Sperre bleibt.
 * Was der Vorgang noch traegt, ist deshalb eine ABLEITUNG aus `lineItems` minus
 * `splitOff` — `effectiveLineItems()` in `order-split.ts` ist ihre einzige
 * Fassung, und die Preis-Engine liest sie.
 *
 * Gleichzeitig verlangt A13 (§ 14c UStG), dass ueber denselben Umsatz keine zwei
 * nicht-stornierten Belege stehen: Die Quelle darf nach dem Split nicht mehr den
 * vollen Betrag tragen. Beides zusammen geht nur als Gegenbuchung, nicht als
 * Aenderung — das ist der Grund fuer dieses Feld.
 */
export const orderSplitOffSchema = Type.Object({
  _id: Type.String({ format: 'uuid' }),
  /** Vorgang, in den die Menge gewandert ist. */
  targetOrderId: Type.String({ format: 'uuid' }),
  /**
   * `lineItem._id` der QUELLZEILE — die Zeilenidentitaet, nicht die des
   * Artikels (ADR 0033). Die Zielbestellung traegt eine neue Zeile mit eigener
   * `_id`; die Artikelidentitaet reist ueber `externalId` mit.
   */
  lineItemRowId: Type.String({ format: 'uuid' }),
  /** Abgegebene Menge. Immer > 0 — eine Umbuchung ueber 0 Stueck ist kein Vorgang. */
  amount: Type.Number({ exclusiveMinimum: 0 }),
  /**
   * Brutto-Anteil in Cents, der mit dieser Menge gegangen ist (nach Rabatt),
   * festgehalten im Moment des Splits. Bewusst eine KOPIE und keine Ableitung:
   * Sie ist die Gegenprobe „Quelle + Ziel === Ursprung" und muss den Stand von
   * damals zeigen, nicht den von heute (GoBD Rz. 111).
   */
  grossCents: Type.Integer(),
  splitAt: Type.String({ format: 'date-time' }),
})
export type OrderSplitOff = Static<typeof orderSplitOffSchema>

//#region The main data model (schema)
export const orderSchema = Type.Object(
  {
    ...baseSchema,
    _id: Type.String({ format: 'uuid' }), // Override baseSchema ObjectId
    // externalId bewusst NICHT im Order-Schema: anders als bei Stamm-Daten
    // (products/ingredients/customers) gibt es keinen Use-Case fuer eine
    // externe Order-ID. Der `_id` (uuidv7) ist die einzige Order-Identitaet.
    // LineItem.externalId (genericLineItemSchema oben) bleibt — das ist die
    // Cross-Reference auf das verlinkte Produkt im Katalog.

    status: StringEnum(Object.values(OrderStatus)),
    businessDayId: Type.Optional(Type.String({ format: 'uuid' })), // Was ObjectId, now optional for Standalone mode
    // Zugeordnete Kassen-Session (cash-session). Serverseitig vom
    // restrictOrderToCashSession-Guard gestempelt (Cloud-Modus, pos-cashier).
    // `Null` toleriert — Edge serialisiert ungesetzte nullable SQLite-Spalten
    // als null (Standalone / orders-only), sonst „must be string" beim Sync-Push.
    cashSessionId: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
    orderChannel: StringEnum(Object.values(OrderChannel)),
    dailySequenceNumber: Type.Number({ minimum: 0 }),
    dineLocation: StringEnum(Object.values(DineLocation)),

    lineItems: Type.Array(orderLineItemSchema, { maxItems: 500 }),

    cancellation: Type.Optional(Type.Union([cancellationSchema, Type.Null()])),
    customerPaymentInfo: Type.Optional(Type.Union([customerPaymentInfoSchema, Type.Null()])),
    // Einzige Rabattquelle der Order (ADR 0030) — das frühere Legacy-Feld `discount`
    // ist entfernt. `Null` wird toleriert, weil der Edge ungesetzte nullable
    // SQLite-Spalten als `null` serialisiert (sonst „must be array" beim
    // Cloud-Sync-Push — gleiches Muster wie stockMovementIds).
    appliedDiscounts: Type.Optional(Type.Union([Type.Array(appliedDiscountSchema, { maxItems: 50 }), Type.Null()])),
    staffPaymentInfo: Type.Optional(Type.Union([staffPaymentInfoSchema, Type.Null()])),
    taxSnapshot: Type.Optional(Type.Union([taxSummarySchema, Type.Null()])),

    creationContext: Type.Optional(Type.Union([creationContextSchema, Type.Null()])),
    payment: Type.Optional(Type.Union([paymentSchema, Type.Null()])),

    isFinished: Type.Boolean(),
    // Wenn gesetzt, wurde diese Order aus einer Vorbestellung konvertiert
    preOrderId: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
    pager: Type.Optional(Type.Union([Type.Number({ minimum: 0 }), Type.Null()])),
    estimatedDuration: Type.Number({ minimum: 0 }),
    remainingTime: Type.Number({ minimum: 0 }),
    targetCompletionAt: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
    table: Type.Optional(Type.Union([Type.String({ maxLength: 50 }), Type.Null()])),

    // === Abrechnungskreis (DSFinV-K `ABRECHNUNGSKREIS`) ===
    // Die Klammer, ueber die ein Pruefer zusammengehoerende Vorgaenge eines
    // Tisches nachvollzieht — Bestellungen, Split-Belege, Umbuchungen, Stornos
    // tragen denselben Wert (DSFinV-K Tz. 2.7.1/3.1.2.2; in Oesterreich der
    // RKSV-Verrechnungskreis). Deshalb PFLICHT und nicht `Type.Optional`: ein
    // Vorgang ohne Abrechnungskreis ist nicht zuordenbar, und ein optionales
    // Feld waere genau der Zustand, den `table` heute schon hat.
    //
    // Nach dem Create unveraenderlich (`orderPatchResolver` strippt es still,
    // wie `dailySequenceNumber`). Gesetzt wird es serverseitig von
    // `assignSettlementScope()` — aus `table`, sonst synthetisch mit dem
    // Praefix `SYNTHETIC_SETTLEMENT_SCOPE_PREFIX`.
    //
    // `maxLength: 50` ist keine Hausnummer, sondern die Feldlaenge des
    // DSFinV-K-Feldes `ABRECHNUNGSKREIS` (Zeichen, 50). `table` traegt
    // dieselbe Grenze, der Tischwert passt also immer unveraendert hinein.
    settlementScope: Type.String({ minLength: 1, maxLength: 50 }),

    recordingDate: Type.String({ format: 'date-time' }),

    // === Verkaufsverbrauch-Buchung (Variante A) ===
    // Idempotenz-Marker fuer den order-stock-update-Hook in api-cloud.
    // Gesetzt beim ersten Status-Wechsel auf PRODUCED / COMPLETED / UNCLAIMED.
    // Doppel-Hook-Aufrufe sind dann No-Op.
    stockBookedAt: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
    // IDs der erzeugten inventory-movements (Typ SALES_OUT). Werden bei Storno
    // (Status → ABORTED) fuer Reverse-Lookup verwendet. `Null` toleriert,
    // konsistent zu `stockBookedAt`/`stockReversedAt` — Edge serialisiert
    // ungesetzte nullable SQLite-Spalten als `null` und der Cloud-Sync-Push
    // wuerde sonst mit `must be array` rejecten (Schema-Drift behoben).
    stockMovementIds: Type.Optional(Type.Union([Type.Array(Type.String({ format: 'uuid' })), Type.Null()])),
    // Gesetzt nach erfolgreichem Reversal (SALES_OUT_REVERSAL-Movements).
    // Verhindert Doppel-Reversal bei mehrfachem Status-Wechsel auf ABORTED.
    stockReversedAt: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
    // Bestands-Anomalie-Marker: gesetzt, wenn eine bereits gebuchte Order
    // (`stockBookedAt`) storniert wird, aber KEINE `stockMovementIds` zum
    // Reversen hat — der Bestand bleibt dann faelschlich abgezogen. Erlaubt
    // Operatoren, betroffene Orders dauerhaft aufzufinden/zu filtern (statt nur
    // eines fluechtigen Warn-Logs). Wird AUSSCHLIESSLICH serverseitig-intern
    // gesetzt (Cloud-Hook maybeReverseStockBooking, `provider: undefined`) und
    // ueber den Patch-Resolver vor externer Modifikation geschuetzt. `Null`
    // toleriert, konsistent zu den uebrigen stock*-Markern (Edge-Sync-Serial.).
    stockAnomalyDetectedAt: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),

    // TSE-Signatur-Snapshot (KassenSichV). Vom Edge-Hook gesetzt; `Null`
    // toleriert (Edge serialisiert ungesetzte nullable SQLite-Spalten als null).
    tse: Type.Optional(Type.Union([orderTseSchema, Type.Null()])),

    // === Offline-Erfassung (Connect-Tier) ===
    // Markiert eine offline angelegte Order. Der Order-create-Hook im Backend
    // überspringt für markierte Orders das (rückwirkende) TSE-Signieren
    // (KassenSichV: kein Nachsignieren); die finale `dailySequenceNumber` wird
    // serverseitig re-gestempelt. `Null` toleriert (Edge-Sync-Serialisierung).
    offlineCreated: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])),
    // Provisorische, offline lokal vergebene Belegnummer (für den gedruckten
    // Ausfall-Bon + Audit). Bleibt erhalten, auch wenn der Server `dailySequenceNumber`
    // re-stampt.
    provisionalSequenceNumber: Type.Optional(Type.Union([Type.Number({ minimum: 0 }), Type.Null()])),

    // === Split (panary/panary-core#349) ===
    // Append-only Gegenbuchungen. Siehe `orderSplitOffSchema` oben fuer das
    // Warum; `effectiveLineItems()` fuer die Ableitung. `Null` toleriert, weil
    // der Edge ungesetzte nullable SQLite-Spalten als `null` serialisiert und
    // der Cloud-Sync-Push den Record unveraendert weiterreicht (gleiches Muster
    // wie `stockMovementIds`).
    splitOff: Type.Optional(Type.Union([Type.Array(orderSplitOffSchema, { maxItems: 500 }), Type.Null()])),
    /**
     * Rundungsrest in Cents: Ursprungs-Brutto minus (Rest-Brutto + Σ Ziel-Brutto).
     *
     * 🚨 Anforderung A14 verlangt, dass diese Differenz STEHEN BLEIBT und nicht
     * auf eine Teilbestellung geschoben wird. Deshalb ein eigenes Feld statt
     * einer stillen Korrektur: Ein geglaetteter Cent ist im Nachhinein nicht
     * mehr von einem Rechenfehler zu unterscheiden. Der Wert darf negativ sein.
     * Im Regelfall ist er 0 — die Verteilungen laufen ueber
     * `distributeByLargestRemainder` und sind summen-exakt; er entsteht dort, wo
     * ein Prozentrabatt je Seite gerundet wird.
     */
    splitRoundingRemainderCents: Type.Optional(Type.Union([Type.Integer(), Type.Null()])),

    /**
     * Brutto des Vorgangs in Cents, gespeichert beim Schreiben (panary/panary-core#728).
     *
     * Immer `getOrderGrossCents(order)` des gespeicherten Stands — der Betrag, den
     * Bestellliste, Tagesabschluss und Dashboard zeigen. Er existiert, weil sich
     * dessen Prioritaetskette (Zahlung ausser Platzhalter → `taxSnapshot` →
     * Positionen) nicht als Datenbank-Bedingung ausdruecken laesst: Die
     * Betragssuche der Bestellliste filterte deshalb nur `taxSnapshot.brutto` und
     * fand Bestellungen nicht, deren Spalte einen anderen Betrag zeigte
     * (panary/panary-cloud#1092).
     *
     * 🚫 Nie von einem Client gesetzt: Der Edge-Orders-Service ueberschreibt den
     * Wert bei jedem create/patch NACH dem Resolver (`stampOrderGrossCents`).
     * Optional mit `Null`-Zweig, weil Bestandsbons das Feld nicht tragen und der
     * Edge ungesetzte SQLite-Spalten als `null` pusht.
     */
    grossCents: Type.Optional(Type.Union([Type.Integer(), Type.Null()])),
  },
  { $id: 'Order', additionalProperties: false },
)
export type Order = Static<typeof orderSchema>
export type OrderLineItem = Static<typeof orderLineItemSchema>
export type GenericOrderLineItem = Static<typeof genericLineItemSchema>
export type TaxInfo = Static<typeof taxSummerySchema>
export type CustomerPaymentInfo = Static<typeof customerPaymentInfoSchema>
export type StaffPaymentInfo = Static<typeof staffPaymentInfoSchema>
export type Cancellation = Static<typeof cancellationSchema>
export type Discount = Static<typeof discountSchema>
export type AppliedDiscount = Static<typeof appliedDiscountSchema>
export type CreationContext = Static<typeof creationContextSchema>
export type Payment = Static<typeof paymentSchema>
export type Transaction = Static<typeof transactionSchema>
export type OrderTse = Static<typeof orderTseSchema>
//#endregion

//#region Schema for creation (POST)
export const orderDataSchema = Type.Intersect(
  [
    Type.Object({ _id: Type.Optional(Type.String()) }),
    // `tenantId`/`locationId` optional: serverseitig von `multiTenancy()`
    // gestempelt. Als Pflichtfelder waere die 400-Meldung bei fehlgeschlagenem
    // Stempel irrefuehrend (ADR 0031 in panary-cloud).
    Type.Partial(Type.Pick(orderSchema, ['locationId', 'tenantId'])),
    // `settlementScope` ist in `orderSchema` Pflicht, im CREATE-Schema aber
    // bewusst optional — aus demselben Grund wie `tenantId`/`locationId` eine
    // Zeile darueber: Das Feld wird serverseitig gestempelt
    // (`assignSettlementScope()` im `before create`), ein Client sendet es nie.
    // Als Pflichtfeld waere die 400-Meldung „must have required property
    // 'settlementScope'" irrefuehrend und zeigte auf den Client statt auf den
    // Stempel-Pfad — genau die Fehlkonstruktion, die `assert-stamp-fields.ts`
    // im Boot meldet.
    //
    // Zweiter, schwerer wiegender Grund: Dieses Schema validiert auch den
    // Sync-Push Edge -> Cloud. Waere das Feld hier Pflicht, verwuerfe eine
    // bereits gebumpte Cloud jeden Push eines noch nicht aktualisierten Edge
    // mit `BadRequest` — und `classifyAcceptError` stuft das als TERMINAL ein:
    // Outbox `rejected`, kein Retry, kein `sync-conflicts`-Eintrag, kein Alarm.
    Type.Partial(Type.Pick(orderSchema, ['settlementScope'])),
    Type.Pick(orderSchema, [
      'createdAt',
      'updatedAt',
      'status',
      'businessDayId',
      'cashSessionId',
      'orderChannel',
      'dailySequenceNumber',
      'dineLocation',
      'lineItems',
      'cancellation',
      'customerPaymentInfo',
      'appliedDiscounts',
      'staffPaymentInfo',
      'taxSnapshot',
      'creationContext',
      'payment',
      'isFinished',
      'preOrderId',
      'pager',
      'estimatedDuration',
      'remainingTime',
      'table',
      'recordingDate',
      'targetCompletionAt',
      // Stock-Buchungs-Marker werden serverseitig vom Hook gesetzt — hier
      // bewusst erlaubt fuer Sync-Push (Edge sendet Order mit moeglicherweise
      // schon gesetztem Marker, Cloud-Hook prueft idempotent).
      'stockBookedAt',
      'stockMovementIds',
      'stockReversedAt',
      // TSE-Snapshot wird serverseitig vom Signier-Hook gesetzt; fuer Sync-Push
      // erlaubt (Edge sendet die bereits signierte Order an die Cloud).
      'tse',
      // Offline-Erfassungs-Marker (Connect-Tier) — vom POS bei Offline-Anlage
      // gesetzt; steuert den TSE-Skip im create-Hook + bewahrt die Ausfall-Belegnummer.
      'offlineCreated',
      'provisionalSequenceNumber',
      // Split-Felder: serverseitig von der `orders.split`-Methode gesetzt. Hier
      // erlaubt, weil dieses Schema auch den Sync-Push Edge→Cloud validiert —
      // der schickt den ganzen Record, und ein nicht gepicktes Feld fiele dort
      // als `additionalProperties` durch. Das ist TERMINAL (Outbox `rejected`,
      // kein Retry, kein Alarm), nicht bloss ein 400.
      'splitOff',
      'splitRoundingRemainderCents',
      // Gespeichertes Brutto (#728): serverseitig vom Edge gestempelt, im
      // Sync-Push aber Teil des Records — aus demselben TERMINAL-Grund hier.
      'grossCents',
    ]),
  ],
  {
    $id: 'OrderData',
    additionalProperties: false,
  },
)
export type OrderData = Static<typeof orderDataSchema>
//#endregion

//#region Scheme for updates (PATCH)
export const orderPatchSchema = Type.Partial(orderSchema, {
  $id: 'OrderPatch',
})
export type OrderPatch = Static<typeof orderPatchSchema>
//#endregion

//#region Schema for search queries (query)
export const orderQueryProperties = Type.Pick(orderSchema, [
  '_id',
  'businessDayId',
  'createdAt',
  'recordingDate',
  'orderChannel',
  'isFinished',
  'dailySequenceNumber',
  'pager',
  'status',
  'table',
  // Ohne diesen Eintrag liefert `find({ settlementScope })` 400 statt 200:
  // `orderQuerySchema` (unten) traegt `additionalProperties: false`, und was
  // hier nicht gepickt ist, existiert fuer den Query-Validator nicht.
  'settlementScope',
  'dineLocation',
  'updatedAt',
  'locationId',
  'tenantId',
  // Betragssuche der Bestellliste (panary/panary-cloud#1092) — Ganzzahl in Cents,
  // die Spanne (`$gte`/`$lte`) liefert `querySyntax` mit.
  'grossCents',
  // Flattened or specific properties could be added if needed
])
// Dot-Notation-Filter fuer verschachtelte Felder (Admin-Bestellliste: „nur
// Personalessen", „nur rabattierte", „Rabatt X", Suche nach dem Betrag).
//
// BEWUSST flach und explizit statt `staffPaymentInfo`/`appliedDiscounts` in
// `orderQueryProperties` zu picken: `querySyntax` ueber verschachtelte Objekt-
// bzw. Array-Typen treibt die Typtiefe hoch und laeuft in TS2589
// („type instantiation is excessively deep").
//
// Die Felder laufen DURCH `querySyntax` und stehen damit auch innerhalb von
// `$or`/`$and` zur Verfuegung. Sie nur nachtraeglich an dessen Ergebnis zu haengen
// (so bis 26.8.2) reichte nicht: der `$or`-Zweig wird aus den uebergebenen
// Properties gebaut und traegt `additionalProperties: false`. Die Betragssuche der
// Bestellliste sendet `{ $or: [{ 'taxSnapshot.brutto': … }] }` und lief deshalb in
// „BadRequest: validation failed", waehrend der Art-Filter funktionierte — der
// setzt seine Bedingung auf oberster Ebene.
const orderQueryPropertiesWithNested = Type.Object({
  ...orderQueryProperties.properties,
  'staffPaymentInfo.userId': Type.String(),
  'appliedDiscounts.discountId': Type.String(),
  // Betragssuche: der Aufrufer fragt eine schmale Spanne statt Gleichheit ab —
  // `taxSnapshot.brutto` ist ein Double, und ein exakter Vergleich auf einen aus
  // Nutzereingabe geparsten Wert (`'6,70'` → `6.7`) ist bei Fliesskomma
  // unzuverlaessig. Die Range-Operatoren (`$gte`/`$lte`) liefert `querySyntax` mit.
  'taxSnapshot.brutto': Type.Number(),
})

// `$exists` gehoert nicht zum Standard-Operatorsatz von `querySyntax`, wird fuer
// „ueberhaupt Personalessen" / „ueberhaupt rabattiert" aber gebraucht. Ueber den
// extensions-Parameter gilt es an jeder Stelle, an der die Property vorkommt —
// oberste Ebene wie `$or`.
const _orderQueryBase = querySyntax(orderQueryPropertiesWithNested, {
  'staffPaymentInfo.userId': { $exists: Type.Boolean() },
  'appliedDiscounts.discountId': { $exists: Type.Boolean() },
})
export const orderQuerySchema = Type.Object(_orderQueryBase.properties, { additionalProperties: false })
export type OrderQuery = Static<typeof orderQuerySchema>
//#endregion
