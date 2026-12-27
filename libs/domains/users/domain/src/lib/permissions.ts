// libs/domains/users/domain/src/lib/permissions.ts

// 1. Die Ressourcen (Worauf greifen wir zu?)
export const AppResource = {
  USERS: 'users',
  PRODUCTS: 'products',
  PRODUCT_GROUPS: 'product-groups',
  ORDERS: 'orders',
  /** Persistenter elektronischer Beleg (§146a AO). Edge-originated, immutable;
   *  erzeugt vom issue-receipt-Hook (orders → completed). READ für Tenant-Rollen
   *  + DEVICE_POS, UPDATE für OWNER/TECHNICIAN (Status/Retention). CREATE läuft
   *  intern (provider: undefined → authorize-Bypass). */
  RECEIPTS: 'receipts',
  /** Cloud-only: strukturierter Fiskal-Export der Belege (Phase 5, ADR §9).
   *  Custom-Method find → { filename, contentType, contentBase64 }. READ für
   *  OWNER/TECHNICIAN. DSFinV-K/EKaBS-Mapping = Folge-Schritt ([Steuerberater-Check]). */
  RECEIPTS_EXPORT: 'receipts-export',
  /** Cloud-only: E-Mail-Auslieferung eines Belegs (Phase 4, DSGVO-gated). Custom-
   *  Method create({ token, email, consent }). CREATE für Checkout-Rollen
   *  (DEVICE_POS + TENANT_STAFF/MANAGER/OWNER/TECHNICIAN). */
  RECEIPTS_EMAIL: 'receipts-email',
  DISCOUNTS: 'discounts',
  DISCOUNT_CODES: 'discount-codes',
  DISCOUNT_CODE_REDEMPTIONS: 'discount-code-redemptions',
  /** Edge-Proxy auf den Cloud-Rabattcode-Endpunkt: find = pruefen, create =
   *  einloesen. Am Edge gibt es KEINE Code-Tabelle — Codes bleiben Cloud-only
   *  (ein lokaler Zaehler erzeugte bei mehreren Kassen Doppel-Einloesungen). */
  DISCOUNT_CODE_REDEEM: 'discount-code-redeem',
  INVENTORY: 'inventory',
  LOCATIONS: 'locations',
  SYSTEM: 'system',
  CUSTOMERS: 'customers',
  ORDER_INTERACTIONS: 'order-interactions',
  ORDER_REFERENCES: 'order-references',
  WORKING_TIMES: 'working-times',
  PRE_ORDERS: 'pre-orders',
  PRINT_SERVER: 'print-server',
  /**
   * Cloud→Edge-Befehlswarteschlange für Drucker-Aktionen (z. B. Test-Druck).
   * Cloud erzeugt PENDING-Jobs, Edge pollt sie im Heartbeat-Worker, führt
   * lokal aus (Print-Server-Manager.testPrint) und meldet den Status zurück.
   */
  PRINTER_COMMANDS: 'printer-commands',
  APIKEYS: 'apikeys',
  CLOUD_CONNECTION: 'cloud-connection',
  OPENING_HOUR_EXCEPTIONS: 'opening-hour-exceptions',
  CLOUD_EDGES: 'cloud-edges',
  EDGE_PAIRING_CODES: 'edge-pairing-codes',
  SYNC_CONFLICTS: 'sync-conflicts',
  SYNC_OUTBOX: 'sync-outbox',
  SYNC_CURSOR: 'sync-cursor',
  SYNC_RUNS: 'sync-runs',
  /** Cloud-only: Cloud-getriggerter Sofort-Sync auf einem bestimmten Edge.
   *  Custom-Method-Service `create({ cloudEdgeId })` emittiert ein `force-sync`-
   *  Event ueber den bestehenden `edge-events`-Backbone an genau diesen Edge.
   *  CREATE fuer PLATFORM_OWNER (Support), TENANT_OWNER (Inhaber) und
   *  TENANT_TECHNICIAN (Admin-aequivalent). Rate-Limit pro Edge im Service. */
  SYNC_TRIGGERS: 'sync-triggers',
  BOOTSTRAP_REPORTS: 'bootstrap-reports',
  /** Edge-only: revisionssichere Fiskal-Zähler (Belegnummern-Ketten, §146a-AO-
   *  Vorstufe). Wird ausschließlich intern geschrieben (issue-receipt-Hook,
   *  provider: undefined → authorize-Bypass); extern read-only für
   *  OWNER/TECHNICIAN (Diagnose/Prüfung). Vor Stufe 3.2 nur über die
   *  SYSTEM-Wildcard des alten Edge-Hooks erreichbar. */
  FISCAL_COUNTERS: 'fiscal-counters',
  LOG_EXPORT: 'log-export',
  AUDIT_EVENTS: 'audit-events',
  AUDIT_EVENT_REDACTIONS: 'audit-event-redactions',

  // Cloud-spezifische Ressourcen (panary-cloud Backend)
  /** Cloud-only: Read-only Liste abgelehnter Edge→Cloud-Push-Ops (Sync-Reject-
   *  Audit, dedupliziert pro Record, kurze TTL). Service-Pfad = Collection
   *  `cloud-sync-reject`. READ für Support/Owner/Manager (Diagnose). */
  SYNC_REJECTS: 'cloud-sync-reject',
  TENANTS: 'tenants',
  CORPORATE_CUSTOMERS: 'corporate-customers',
  RECIPES: 'recipes',
  INGREDIENTS: 'ingredients',
  SUPPLIERS: 'suppliers',
  SUPPLIER_PRODUCTS: 'supplier-products',
  GLOBAL_SUPPLIERS: 'global-suppliers',
  GLOBAL_SUPPLIER_SUBMISSIONS: 'global-supplier-submissions',
  GTIN_LOOKUP_CACHE: 'gtin-lookup-cache',
  EXTERNAL_OFF_LOOKUP: 'external/off-lookup',
  INGREDIENTS_IMPORT: 'ingredients-import',
  /** Cloud-only: Export von Produktgruppen (JSON oder XLSX). Custom-Method-
   *  Service `find({ query: { format: 'json' | 'xlsx' } })` liefert
   *  `{ filename, contentType, contentBase64 }`. TENANT_OWNER/MANAGER/TECHNICIAN
   *  duerfen exportieren (MANAGE). */
  PRODUCT_GROUPS_EXPORT: 'product-groups-export',
  /** Cloud-only: Import von Produktgruppen via JSON. Preview via `find`
   *  (Dry-Run mit matchType pro Record), Execute via `create` (Upsert,
   *  externalId-Match → patch, sonst create). TENANT_OWNER/MANAGER/TECHNICIAN
   *  duerfen importieren (MANAGE). */
  PRODUCT_GROUPS_IMPORT: 'product-groups-import',
  /** Cloud-only: Export von Zutaten als JSON oder XLSX (Inkrement 2 des
   *  Katalog-Bulk-Operations-Flows). Strippt computed-Felder (`allergens`,
   *  `supplierProductCount`) zusaetzlich zu den server-verwalteten Feldern. */
  INGREDIENTS_EXPORT: 'ingredients-export',
  /** Cloud-only: Export von Rezepten — JSON oder XLSX. Mit Tiefe-Modus
   *  (`withDependencies=true`) werden alle referenzierten Zutaten transitiv
   *  mit-exportiert. Strippt currentVersion/history (Server-managed). */
  RECIPES_EXPORT: 'recipes-export',
  /** Cloud-only: Import von Rezepten via JSON. Preview + Execute analog
   *  product-groups-import. Wenn die Datei eine `ingredients[]`-Sektion
   *  enthaelt, werden diese Zutaten als Erstes upgesertet, damit die
   *  Recipe-Ingredient-Refs (via externalId) aufgeloest werden koennen. */
  RECIPES_IMPORT: 'recipes-import',
  /** Cloud-only: Export von Produkten — JSON oder XLSX. Mit Tiefe-Modus
   *  werden ProductGroups (via categoryIds), Recipes (via recipeId +
   *  recipeReferences) und transitiv referenzierte Ingredients mit-
   *  exportiert. Bundle-Sub-Produkte werden rekursiv mit Cycle-Detection
   *  aufgesammelt. */
  PRODUCTS_EXPORT: 'products-export',
  /** Cloud-only: Import von Produkten via JSON. 4-Phasen-Wizard: Upsert
   *  ProductGroups → Ingredients → Recipes → Products (mit 2-Pass fuer
   *  Bundle-Sub-Produkte: Pass 1 ohne optionGroups, Pass 2 mit
   *  aufgeloesten Sub-Product-Refs). Resolution via externalId-Anker. */
  PRODUCTS_IMPORT: 'products-import',
  /** Cloud-only: Export von Preislisten — JSON oder XLSX. Pricelist-
   *  Product-Refs (`productPrices[].productId`) werden um productExternalId-
   *  Companion-Felder ergaenzt, damit der Re-Import diese Refs aufloesen
   *  kann. Audit-Felder (appliedOn, updateStatus) werden mit-exportiert,
   *  aber serverseitige Felder (updatedAt, updatedBy) gestrippt. */
  PRICELISTS_EXPORT: 'pricelists-export',
  /** Cloud-only: Import von Preislisten via JSON. Standalone-Import
   *  (kein Tiefe-Modus) — referenzierte Produkte muessen bereits im Tenant
   *  existieren, sonst Conflict-Report. Match-Policy externalId → patch,
   *  sonst create. */
  PRICELISTS_IMPORT: 'pricelists-import',
  PRICELISTS: 'pricelists',
  INVENTORIES: 'inventories',
  INCOMING_GOODS: 'incoming-goods',
  /** Cloud-only: Standorttransfer (Warenausgang Quelle → Wareneingang Ziel). */
  OUTGOING_GOODS: 'outgoing-goods',
  /** Cloud-only: KI-gestuetzte Extraktion eines Wareneingangs aus einem Beleg-Foto. */
  INCOMING_GOODS_EXTRACT: 'incoming-goods-extract',
  /** Cloud-only: Read-only Audit-Log der KI-Wareneingang-Calls (Cost/Quality). */
  INCOMING_GOODS_EXTRACT_AUDIT: 'incoming-goods-extract-audit',
  /** Cloud-only: Tagesaggregat des Extract-Audits (Cost-Ledger). */
  INCOMING_GOODS_EXTRACT_AUDIT_DAILY: 'incoming-goods-extract-audit-daily',
  /** Cloud-only: KI-gestuetzte Extraktion von Produkten + Produktgruppen aus
   *  einem Speisekarten-Foto/-PDF (Review-first, kein Schreiben). Mirror zu
   *  INCOMING_GOODS_EXTRACT, matched gegen den bestehenden Katalog (Dedupe). */
  MENU_EXTRACT: 'menu-extract',
  /** Cloud-only: Bulk-Create von Produktgruppen + Produkten nach Review des
   *  Speisekarten-Scans. Custom-Method `apply(payload)` legt DRAFT-Datensaetze
   *  ueber die Feathers-Adapter-API an. */
  MENU_IMPORT: 'menu-import',
  /** Cloud-only: Read-only Audit-Log der KI-Speisekarten-Scan-Calls (Cost/Quality). */
  MENU_EXTRACT_AUDIT: 'menu-extract-audit',
  /** Cloud-only: Tenant-Eigensicht „X / Y KI-Scans diesen Monat" (Fair-Use-Quota).
   *  Read-only find → { period, used, limit, remaining, dayCostEur, dayCostCapEur }.
   *  READ fuer alle Tenant-Rollen (OWNER/TECHNICIAN/MANAGER/STAFF — Staff laedt
   *  Scans hoch und sieht den Kontingent-Stand) + PLATFORM_OWNER/ADMIN (Diagnose
   *  via Impersonation). Service scoped per multiTenancy auf den eigenen Tenant. */
  AI_USAGE_SUMMARY: 'ai-usage-summary',
  /** Cloud-only: Onboarding-Fortschritt eines Tenants (generisch, erweiterbar).
   *  Ein Dokument pro Tenant; persistiert explizite Zustaende (dismissed,
   *  skipped, explicitlyDone, currentStep), abgeleitete Schritte berechnet der
   *  Service serverseitig. READ+UPDATE fuer OWNER/TECHNICIAN/MANAGER, READ fuer STAFF. */
  ONBOARDING_STATE: 'onboarding-state',
  /** Cloud-only: Pro-Tenant Settings (Feature-Flags, Limits, KI-Konfiguration). */
  TENANT_SETTINGS: 'tenant-settings',
  WRITE_OFFS: 'write-offs',
  INVENTORY_MOVEMENTS: 'inventory-movements',
  STOCK_LEVELS: 'stock-levels',
  INVOICES: 'invoices',
  BUSINESS_DAYS: 'businessdays',
  /** Cloud-only: Tagesabschluss-Reports (Z-Bon-Äquivalent). Custom-Methods
   *  `startClosing`, `cancelClosing`, `reAggregate` zusätzlich zu CRUD.
   *  TENANT_OWNER/MANAGER: voller READ + UPDATE (Audit-Freigabe).
   *  TENANT_STAFF: READ-only auf eigene Filiale.
   *  Edge-Token: CREATE + UPDATE für sync-getriggerten Closing-Flow. */
  BUSINESS_DAY_REPORTS: 'business-day-reports',
  /** Cloud-only: Append-Only-Audit-Trail eines Tagesabschluss-Reports.
   *  READ für TENANT_OWNER/MANAGER (für Live-Progress-Subscription).
   *  CREATE nur intern (Pipeline-Steps), kein externer Write. */
  BUSINESS_DAY_REPORT_EVENTS: 'business-day-report-events',
  /** Cloud-only: Perioden-Abschluss des Bestands (Woche/Monat je Filiale, ADR 0093 in panary-cloud).
   *  Unveränderlich: nur `find`/`get`, kein externer Write — den Abschluss schreibt der Server.
   *  READ für TENANT_OWNER/TECHNICIAN/MANAGER, TENANT_STAFF hat keinen Zugriff. */
  STOCK_PERIOD_CLOSINGS: 'stock-period-closings',
  /** Cloud-only: Entprellungs-Marker der Überlängen-Eskalation (ADR 0046 in
   *  panary-cloud) — je offenem Geschäftstag ein Dokument mit Erst-/Letzt-
   *  Meldezeitpunkt und Eskalationsstufe.
   *  READ für TENANT_OWNER/MANAGER (Diagnose: „wurde überhaupt gemeldet?").
   *  Geschrieben wird ausschließlich intern vom Sweep — kein externer Write,
   *  auch nicht für den Owner: ein zurückgesetzter Marker wäre eine stumme
   *  Abschaltung der Eskalation. */
  BUSINESS_DAY_OVERDUE_NOTICES: 'business-day-overdue-notice',
  /** Cloud-only: Kassen-Sessions (Schubladen) für den Multi-Kassen-Tages-
   *  abschluss. Mehrere pro Geschäftstag, von versch. Benutzern eröffnet.
   *  TENANT_OWNER/MANAGER/TECHNICIAN: MANAGE. TENANT_STAFF: READ+CREATE+UPDATE
   *  (öffnen/zählen/schließen — Self-Scope für fremde Sessions später). */
  CASH_SESSIONS: 'cash-sessions',
  /** Cloud-only: Sammelabrechnung offener Personal- und Firmenkundenessen
   *  (append-only Belegdokument, Korrektur laeuft ueber eine Gegenbuchung).
   *  Methoden: find/get/create + Custom-Method `openItems` (READ).
   *  TENANT_OWNER/MANAGER/TECHNICIAN: READ+CREATE. TENANT_AUDITOR: nur READ (Z1-Prüfer).
   *  TENANT_STAFF: KEIN Eintrag —
   *  die Offen-Sicht zeigt die Verzehrhistorie aller Kollegen mit Namen und
   *  Betraegen (Mitbestimmung/Datenschutz, siehe panary-cloud
   *  docs/domains/personalessen-abrechnung-plan.md §4.7).
   *  Bewusst KEIN MANAGE: das deckt jede Aktion ab, auch ein spaeter
   *  nachgeruestetes `patch` — die Append-only-Zusage waere damit still weg. */
  MEAL_SETTLEMENTS: 'meal-settlements',
  USER_PREFERENCES: 'user-preferences',
  DEVICES: 'devices',
  /** Cloud-only: Live-Zählung der aktuell mit der Cloud verbundenen Geräte
   *  (Socket-Registry). Read-only `find` → { online, total, connectedDeviceIds }.
   *  READ für TENANT_OWNER + TENANT_TECHNICIAN (spiegelt die DEVICES-Leserechte). */
  DEVICE_CONNECTIONS: 'device-connections',
  /** Edge-only: Update-Status, den eine Kasse ihrem Edge meldet (core#1612). Nur `create`, nur mit Geräte-Anmeldung
   *  (API-Key); die Meldung ist Selbstauskunft und landet nur im Speicher des Edge und im Heartbeat. */
  DEVICE_UPDATE_STATUS: 'device-update-status',
  /** Cloud-only: Register der meldepflichtigen Aufzeichnungssysteme je
   *  Betriebsstätte für die Kassenmeldung nach § 146a Abs. 4 AO.
   *
   *  Bewusst NICHT `DEVICES`: dort stehen die von Panary verwalteten Geräte.
   *  Dieses Register führt die **Meldesicht** — inklusive Kassen anderer
   *  Hersteller, die Panary nie sieht. Die Meldung folgt der Bruttomethode
   *  (bei jeder Meldung alle eAS der Betriebsstätte), eine Liste nur der
   *  eigenen Geräte wäre systematisch unvollständig und damit objektiv
   *  unrichtig.
   *
   *  Inhalt sind Steuer- und Gerätestammdaten (Steuernummer, TSE-Seriennummer,
   *  BSI-Zertifizierungs-ID, Anschaffungsdaten). TENANT_OWNER/TECHNICIAN:
   *  MANAGE. TENANT_MANAGER: READ+CREATE+UPDATE (pflegt, löscht nicht —
   *  ein außer Betrieb genommenes Gerät wird abgemeldet, nicht entfernt).
   *  TENANT_STAFF: KEIN Eintrag — kein betrieblicher Anlass, und der Datensatz
   *  trägt die Steuernummer des Betriebs.
   *  Siehe panary-cloud docs/domains/kassenmeldung-146a.md. */
  FISCAL_DEVICES: 'fiscal-devices',
  SHIFTS: 'shifts',
  SHIFT_TEMPLATES: 'shift-templates',
  SHIFT_SWAP_REQUESTS: 'shift-swap-requests',
  OPEN_SHIFT_APPLICATIONS: 'open-shift-applications',
  LEAVE_REQUESTS: 'leave-requests',
  HOLIDAY_CALENDARS: 'holiday-calendars',
  /** Cloud-only: PDF-Reports der Personalzeit (Stats-Uebersicht + Lohnkonto). */
  WORKING_TIME_REPORTS: 'working-time-reports',
  ORGANIZATIONS: 'organizations',

  /** Cloud-only: Stornoanalyse & Mitarbeiter-Verhaltens-Auswertung. On-Demand-
   *  MongoDB-Aggregation ueber `order-interactions`. Custom-Method-Service
   *  unter `/fraud-analytics` mit View-Param (`overview`, `staff-ranking`,
   *  `staff-timeseries`, `order-drilldown`). Sichtbar fuer TENANT_OWNER und
   *  TENANT_MANAGER (READ). */
  FRAUD_ANALYTICS: 'fraud-analytics',

  /** Cloud-only: Konfigurierbare Schwellen fuer die Stornoanalyse. CRUD-Service
   *  unter `/fraud-alert-rules`. Owner darf MANAGE, Manager nur READ — Rules
   *  sind sensitive Konfig. Pro Filiale (`locationId`) ODER tenant-weit
   *  (`locationId: null`) gesetzt. */
  FRAUD_ALERT_RULES: 'fraud-alert-rules',

  /** Cloud-only: Append-only Alert-Records, erzeugt durch `evaluateFraudRules()`
   *  nach Sync-Push. Owner und Manager duerfen READ + UPDATE (Acknowledge);
   *  CREATE/DELETE bleibt internal. */
  FRAUD_ALERTS: 'fraud-alerts',

  /** Cloud-only: Plan-Katalog (Subscription-Plans). Globale Stammdaten — alle
   *  authentifizierten User lesen, Schreiben nur PLATFORM_*. */
  SUBSCRIPTION_PLANS: 'subscription-plans',
  /** Cloud-only: Append-Only-Audit-Log fuer Tenant-Stamm-Daten-Aenderungen
   *  (DSGVO/SOC2). CREATE nur intern; Read fuer TENANT_OWNER (eigener Tenant)
   *  + PLATFORM_* (alle). */
  TENANT_AUDIT_TRAIL: 'tenant-audit-trail',

  /** Cloud-only: DSGVO-Art-15-Auskunftsersuchen fuer Tenant-Geschaeftsdaten
   *  (OoS-Welle D Item 2). Owner-only — Sammler-Service ueber alle tenant-
   *  scoped Collections mit Platform-Actor-Redaction. */
  GDPR_TENANT_EXPORT: 'gdpr-tenant-export',
  /** Cloud-only: DSGVO-Art-15-Auskunftsersuchen fuer persoenliche Daten des
   *  aufrufenden Users. Jeder authentifizierte User. */
  GDPR_SELF_EXPORT: 'gdpr-self-export',
  /** Cloud-only: Custom-Method `tenants.transfer(toUserId)` fuer Tenant-Owner-
   *  Wechsel (Welle C Item 8). TENANT_OWNER (Self-Transfer) + PLATFORM_*. */
  TENANT_OWNER_TRANSFER: 'tenant-owner-transfer',
  /** Cloud-only: TTL-Cache fuer EU-VIES-VAT-Validation (Welle D Item 5).
   *  Tenant-User lesen, Platform-Admin schreibt (via Hook). */
  VAT_VALIDATION_CACHE: 'vat-validation-cache',
  /** Cloud-only: External-Service fuer VIES-Lookup (Welle D Item 5). Wird
   *  intern vom trigger-vies-validation-Hook aufgerufen. */
  EXTERNAL_VIES_LOOKUP: 'external/vies-lookup',

  /** Cloud-only: Tenant-Logo-Upload (OoS-Item-7). Multipart-Endpoint mit
   *  Validator + sharp-Resize-Pipeline. Schreibt `tenant.branding.logo` als
   *  BinData (max 200 KB WebP). CREATE/REMOVE nur TENANT_OWNER + PLATFORM_*;
   *  GET (find) fuer alle authentifizierten User des Tenants (Beleg-Druck-
   *  Vorbereitung) + Edge-Token (Offline-Belege). */
  TENANT_BRANDING_ASSET: 'tenant-branding-asset',

  /** Cloud-only: Storefront-Bild-Asset-Upload (D-07 / STORE-04). Generischer
   *  Multipart-Endpoint mit demselben Validierungs-Pattern wie
   *  tenant-branding-asset (Magic-Number-Check, sharp→WebP, SHA-256-Cache-
   *  Busting). Anders als das Single-Slot-Logo speichert dieser Service
   *  MEHRERE Assets pro Tenant/Section (Hero-Bild, Galerie, Logo-Variante)
   *  als eigene Collection. Storage-Backend (MongoDB BinData) wird in P2/P8
   *  auf Bunny umgestellt (E4) — der Service-Vertrag bleibt stabil.
   *  CREATE/DELETE: TENANT_OWNER + TENANT_MANAGER (Upload/Entfernen am
   *  oeffentlichen Auftritt). READ: zusaetzlich TENANT_STAFF — Staff darf
   *  Storefront-Bilder im Bild-Picker sehen, aber nicht hochladen/loeschen.
   *  Ohne STAFF-READ liefert der Bild-Picker-Anzeigepfad 403. */
  STOREFRONT_ASSET: 'storefront-asset',

  /** Cloud-only: Storefront-Seiten (eine Seite = geordnete Liste von
   *  Section-Instanzen; Shopify-„Seite"-Pendant). CREATE/UPDATE/DELETE:
   *  TENANT_OWNER + TENANT_MANAGER (Pflege des oeffentlichen Auftritts).
   *  READ: zusaetzlich TENANT_STAFF — Seiten ansehen, aber nicht bearbeiten —
   *  und PLATFORM_SUPPORT (panary-cloud#2244, nur lesend).
   *  Ohne STAFF-READ liefert die Seiten-Liste 403 fuer Staff. */
  STOREFRONT_PAGES: 'storefront-pages',

  /** Cloud-only: Storefront-Konfiguration (eine pro Location: Zugriff, SEO/
   *  Social, automatische Weiterleitung, Spamschutz, Crawler-Zugriff + aktives
   *  Theme; Shopify-„Konfigurationen"-Pendant). READ/UPDATE: TENANT_OWNER +
   *  TENANT_MANAGER. READ: zusaetzlich TENANT_STAFF und PLATFORM_SUPPORT
   *  (panary-cloud#2244, nur lesend). */
  STOREFRONT_CONFIG: 'storefront-config',

  /** Cloud-only, GLOBAL (nicht tenant-scoped): plattform-kuratierter Theme-
   *  Katalog (Theme-Familien + Color-Presets + Metadaten). Panary-Plattform
   *  verwaltet ihn zentral; Tenants LESEN ihn nur (Theme-Auswahl auf der
   *  Storefront-Landing). MANAGE: PLATFORM_OWNER/ADMIN. READ: alle Tenant-Rollen
   *  (OWNER/MANAGER/STAFF) — ohne READ liefert die Theme-Auswahl im Admin 403. */
  STOREFRONT_THEME_CATALOG: 'storefront-theme-catalog',

  /** Cloud-only: Publish-to-CDN-Endpunkt fuer den storefront-publish-Service
   *  (Phase 2). Erzeugt einen immutablen Snapshot und pusht ihn nach Bunny
   *  Storage. CREATE = manueller Publish-Button (UI kommt Phase 3) + Auto-
   *  Publish-Trigger. READ = Publish-Status-Abruf.
   *  TENANT_OWNER/MANAGER: CREATE + READ. TENANT_STAFF: kein Eintrag (→ 403).
   *  PLATFORM_ADMIN: CREATE + READ (Operator-Eingriff).
   *  PLATFORM_SUPPORT: READ (Status-Sicht fuer Tickets). */
  STOREFRONT_PUBLISH: 'storefront-publish',

  /** Cloud-only: Atomic-Brand-Publish (PUBW-03). POST /storefront-publish-brand —
   *  publiziert alle Seiten eines Brands als immutablen Snapshot nach Bunny.
   *  EIGENER AppResource (nicht STOREFRONT_PUBLISH): der globale
   *  secureByDefault→authorize() prueft den ROHEN Service-Pfad gegen die Matrix,
   *  BEVOR ein Service-Level-Pfad-Override greift — der Override ist daher
   *  wirkungslos. Gleiche Rollen wie STOREFRONT_PUBLISH (CREATE). */
  STOREFRONT_PUBLISH_BRAND: 'storefront-publish-brand',

  /** Cloud-only: Publish-Rollback (POST /storefront-publish-rollback) — setzt einen
   *  Brand auf einen frueheren Snapshot zurueck. Eigener AppResource aus demselben
   *  Grund wie STOREFRONT_PUBLISH_BRAND. */
  STOREFRONT_PUBLISH_ROLLBACK: 'storefront-publish-rollback',

  /** Cloud-only: Publish-Historie (GET /storefront-publish-meta) — Versionsverlauf im
   *  Storefront-Editor. Eigener AppResource aus demselben Grund wie
   *  STOREFRONT_PUBLISH_BRAND: authorize() prueft den rohen Service-Pfad; ohne Eintrag
   *  bekam jede Tenant-Rolle 403 und der Drawer blieb leer (panary/panary-core#437).
   *  Nur READ fuer die Rollen, die STOREFRONT_PUBLISH lesen: Meta-Records entstehen
   *  ausschliesslich intern im Publish-Service, extern wird nie geschrieben. */
  STOREFRONT_PUBLISH_META: 'storefront-publish-meta',

  /** Cloud-only: Domain-Status einer Marke (GET /domain-status?brandId=…) fuer die
   *  Seite Markenverwaltung → Eigene Domains. Eigener AppResource aus demselben Grund
   *  wie STOREFRONT_PUBLISH_BRAND: Der Service mappt intern auf BRANDS, der globale
   *  secureByDefault prueft aber vorher den rohen Pfad (panary/panary-cloud#1859).
   *  READ fuer genau die Rollen, die BRANDS lesen. */
  DOMAIN_STATUS: 'domain-status',

  /** Cloud-only: Domain-Verifikation (POST /domain-verify) einer eigenen Domain.
   *  Eigener AppResource aus demselben Grund wie DOMAIN_STATUS. CREATE fuer die
   *  Rollen, die BRANDS verwalten (MANAGE). */
  DOMAIN_VERIFY: 'domain-verify',

  /** Cloud-only: Preview-Token-Service fuer den Draft-Render der Storefront
   *  (Phase 4 PUBW-05, D-11..D-15). Custom-Method-Service
   *  `apps/api-cloud/src/services/storefront-preview-token/`. CREATE erzeugt
   *  einen HMAC-signierten Token (TTL 1h, server-only Secret
   *  STOREFRONT_PREVIEW_SECRET). Verifikation passiert serverseitig in der
   *  Astro-Route `/preview/[token]` (kein eigener AppResource-Eintrag).
   *  TENANT_OWNER + TENANT_MANAGER + PLATFORM_ADMIN: CREATE. TENANT_STAFF:
   *  kein Eintrag (Staff erzeugen keine Preview-Links). PLATFORM_SUPPORT:
   *  kein Eintrag (Read-only-Rolle). PLATFORM_OWNER hat strukturellen Bypass. */
  STOREFRONT_PREVIEW_TOKEN: 'storefront-preview-token',

  /** Cloud-only, GLOBAL (nicht tenant-scoped): plattform-kuratierte Preset-
   *  Bibliothek (PNRY-FEAT-THEME-002) — theme-uebergreifende Token-Sets
   *  (Farbpalette + Schriftpaarung + Bildwelt) mit Taxonomie (Betriebstyp,
   *  Kuechen-Tags). Analog STOREFRONT_THEME_CATALOG: MANAGE fuer
   *  PLATFORM_OWNER/ADMIN, READ fuer alle Tenant-Rollen (Preset-Picker im
   *  Wizard + auf der Storefront-Landing). */
  STOREFRONT_PRESET_LIBRARY: 'storefront-preset-library',

  /** Cloud-only: Auto-Scaffolding-Endpunkt des Storefront-Onboarding-Wizards
   *  (PNRY-FEAT-THEME-002). CREATE legt StorefrontConfig + alle betriebstyp-
   *  relevanten Seiten mit Content-Templates als Draft an (kein Auto-Publish).
   *  TENANT_OWNER/MANAGER: CREATE. STAFF: kein Eintrag (→ 403) — analog
   *  STOREFRONT_PUBLISH. */
  STOREFRONT_SCAFFOLD: 'storefront-scaffold',

  /** Cloud-only: Custom-Theme-Anfragen an das Panary-Team (PNRY-FEAT-THEME-002,
   *  „Individuell"-Flow). Nativ in der Plattform verarbeitet (keine E-Mail):
   *  Tenant erstellt + liest die eigenen Anfragen (multiTenancy-scoped);
   *  PLATFORM_OWNER/ADMIN verwalten sie (Status-Workflow), PLATFORM_SUPPORT
   *  liest fuer Ticket-Diagnose. */
  STOREFRONT_THEME_REQUESTS: 'storefront-theme-requests',

  /** Cloud-only: Tagesaggregate der Storefront-Aufrufe (panary-cloud#330, ADR 0060
   *  in cloud). Find-only; die Dokumente schreibt ausschliesslich der oeffentliche
   *  Zaehler. Jede Tenant-Rolle liest die Zahlen des eigenen Tenants (multiTenancy),
   *  PLATFORM_ADMIN/SUPPORT lesen fuer Diagnose. Bis cloud diesen Core-Stand pinnt,
   *  laeuft der Pfad dort ueber PUBLIC_AUTHENTICATED_PATHS (authorize.hook). */
  STOREFRONT_PAGE_VIEW_STATS: 'storefront-page-view-stats',

  // Plattform-Verwaltungs-Ressourcen (nur Cloud)
  PLATFORM_TENANTS: 'platform-tenants',
  /** Cloud-only: Anlage-Service fuer Plattform-Personal (platform:owner/admin/
   *  support) — legt account (E-Mail-Login) + Membership (tenantId null) in
   *  einem Schritt an. MANAGE: PLATFORM_OWNER. CREATE: PLATFORM_ADMIN —
   *  statisch erlaubt, zur Laufzeit aber zusaetzlich gated ueber
   *  platform-config `platformUsers.allowAdminCreate` (Default aus) und die
   *  No-Escalation-Regel im Service (Admin legt nie einen Owner an).
   *  PLATFORM_SUPPORT: kein Eintrag (→ 403). Bewusst NICHT in
   *  PLATFORM_MODE_PATHS der Cloud — das waere ein Matrix-Bypass fuer ALLE
   *  Plattform-Rollen inkl. Support. */
  PLATFORM_USERS: 'platform-users',
  /** Cloud-only: Subscription-Lifecycle gegen den BillingProvider (Mollie) —
   *  Custom-Method-Service (create/patch/remove = createSubscription/update/
   *  cancel). Plattform-only: MANAGE fuer PLATFORM_OWNER/ADMIN, READ fuer
   *  PLATFORM_SUPPORT. Tenant-Rollen haben KEINEN Eintrag (→ 403); Tenants sehen
   *  ihre Subscription read-only ueber den `tenants`-Service. */
  PLATFORM_SUBSCRIPTIONS: 'platform-subscriptions',
  /** Cloud-only: Abo-Rechnungs-Store (§14-UStG-konforme Subscription-Invoices,
   *  Panary → Tenant). Eigene Collection, NICHT die order-`invoices` (Bäckerei
   *  → Endkunde). Gapless Rechnungsnummer pro Jahr, ZUGFeRD-Render als Folge-
   *  schritt (Stub). MANAGE: PLATFORM_OWNER/ADMIN; READ: PLATFORM_SUPPORT +
   *  TENANT_OWNER (Tenant darf eigene Abo-Rechnungen lesen). Create i.d.R.
   *  intern (Mollie payment.paid → issueInvoiceForPaidSubscription). */
  PLATFORM_SUBSCRIPTION_INVOICES: 'platform-subscription-invoices',
  /** Cloud-only: Plattform-globale Promo-Codes/Rabatte fuer Subscriptions
   *  (app-seitig gerechnet — Mollie hat keine Coupon-Engine). Globale Stamm-
   *  daten ohne tenantId (analog subscription-plans). Rein platform-verwaltet:
   *  MANAGE fuer PLATFORM_OWNER/ADMIN, READ fuer PLATFORM_SUPPORT. Tenant-Rollen
   *  haben KEINEN Eintrag (→ 403); die Promo-Anwendung laeuft intern ueber
   *  platform-subscriptions, Tenants sehen eingeloeste Codes read-only ueber
   *  `tenant.subscription.appliedCoupons`. */
  PLATFORM_PROMO_CODES: 'platform-promo-codes',
  /** Cloud-only: Self-Service-Subscription-Aktionen des Tenant-OWNER
   *  (Plan-Wechsel zwischen Self-Service-Tiers, Bezahlmethode via PSP-Hosted-
   *  Checkout, Kuendigung zum Periodenende). Bewusst eigener Service-Pfad
   *  parallel zu `platform-subscriptions` — Trennung der Rollen: Plattform-
   *  Personal nutzt `platform-subscriptions`, Tenant-OWNER nutzt diesen Service.
   *  Erlaubte Methoden sind ausschliesslich die Self-Service-Custom-Methods
   *  (switchPlanSelfService/setupHostedCheckout/cancelSelfService) — Coupon,
   *  Limit-Override, Enterprise-Wechsel bleiben PLATFORM_*-only. */
  TENANT_SUBSCRIPTION_ACTIONS: 'tenant-subscription-actions',
  /** Cloud-only: Vier-Augen-Antraege fuer kritische Subscription-Operationen
   *  (Limit-Override, Enterprise-Plan-Zuweisung, Tenant-Archive). Maker
   *  (PLATFORM_ADMIN/OWNER) erstellt Request mit Pflicht-Reason; Approver
   *  (anderer PLATFORM_OWNER, !== Maker) approved oder rejected. Status-
   *  Machine PENDING_APPROVAL → APPROVED/REJECTED/EXPIRED/EXECUTED/FAILED.
   *  MANAGE: PLATFORM_OWNER (kann approven); READ + CREATE: PLATFORM_ADMIN
   *  (kann Request stellen, NICHT approven — Hook-seitige Pruefung im
   *  approve-Custom-Method); READ: PLATFORM_SUPPORT (sieht Inbox). */
  PLATFORM_SUBSCRIPTION_CHANGE_REQUESTS: 'platform-subscription-change-requests',
  PLATFORM_IMPERSONATION: 'platform-impersonation',
  PLATFORM_IMPERSONATION_EVENTS: 'platform-impersonation-events',
  PLATFORM_USER_PREFERENCES: 'platform-user-preferences',
  PLATFORM_SYSTEM_HEALTH: 'platform-system-health',
  /** Cloud-only: System-Metrik-Zeitreihen (CPU-Load/RAM/Event-Loop/Disk) fuer
   *  das Auslastungs-Chart der Plattform-Uebersicht. Quelle: AlertEngine-Tick
   *  persistiert alle 30 s ein Sample (platform-metrics-samples, TTL 8 d);
   *  dieser Service aggregiert auf 1h/24h/7d-Buckets. READ nur OWNER/ADMIN —
   *  PLATFORM_SUPPORT sieht in der UI weder Chart noch Sparklines. */
  PLATFORM_METRICS: 'platform-metrics',
  PLATFORM_BUSINESS_METRICS: 'platform-business-metrics',
  /** Cloud-only: Plattform-weite KI-Nutzungs-/Kosten-/Qualitaets-Metriken
   *  (cross-tenant Margen-/Abuse-Watchdog). Analog PLATFORM_BUSINESS_METRICS —
   *  Globalblick bleibt PLATFORM_OWNER/ADMIN (READ); PLATFORM_SUPPORT bekommt
   *  bewusst KEINEN Eintrag. Der Service hat zusaetzlich ein hartes platform:*-
   *  Gate im find(). */
  PLATFORM_AI_USAGE: 'platform-ai-usage',
  PLATFORM_TENANT_HEALTH: 'platform-tenant-health',
  PLATFORM_ALERTS: 'platform-alerts',
  PLATFORM_EVENT_STATS: 'platform-event-stats',
  PLATFORM_CONFIG: 'platform-config',
  PLATFORM_PUSH_SUBSCRIPTION: 'platform-push-subscription',
  PLATFORM_CLOUD_CONNECTIONS: 'platform-cloud-connections',
  TENANT_GRANTS: 'tenant-grants',
  /** Cloud-only: Globale Identitaets-Collection (E-Mail-Login, Passwort, MFA).
   *  Tenant-uebergreifend, ohne tenantId. Plattform-only — Tenant-Rollen haben
   *  KEINEN Matrix-Eintrag (→ 403), wodurch E-Mail-Enumeration ueber Tenants
   *  hinweg ausgeschlossen ist. Self-Daten erhalten Tenant-User ueber den
   *  Login-Response/Membership, nicht ueber diesen Service. */
  ACCOUNTS: 'accounts',
  /** Cloud-only: Einladung einer E-Mail-Identitaet (account) in den eigenen
   *  Tenant als Membership (Dienstleister-/Mitarbeiter-Onboarding). Tenant-
   *  gebunden — der Caller-tenantId bestimmt das Ziel. TENANT_OWNER/TECHNICIAN
   *  MANAGE, TENANT_MANAGER CREATE (nur Staff einladbar). */
  ACCOUNT_INVITATIONS: 'account-invitations',

  // Auth-Hilfsdienste (offen für authentifizierte User)
  PASSWORD_RESET: 'password-reset',
  EDGE_PAIRING: 'edge-pairing',
  AUTHENTICATION: 'authentication',

  // Passkey/WebAuthn (Self-Service: User verwaltet eigene Credentials)
  WEBAUTHN_CREDENTIALS: 'webauthn-credentials',
  WEBAUTHN_REGISTRATION: 'webauthn-registration',

  // Benachrichtigungen (Cloud-only — Tenant-User-In-App + E-Mail + Web-Push).
  // Owner-Modell: tenantId + userId. User sehen/patchen nur eigene Records
  // (userScoping-Hook). Erzeugung erfolgt intern (kein CREATE per Client).
  NOTIFICATIONS: 'notifications',
  NOTIFICATION_PREFERENCES: 'notification-preferences',
  PUSH_SUBSCRIPTIONS: 'push-subscriptions',

  // =======================================================
  // Phase 6 — Brand- und Reservierungs-Schicht (panary-cloud)
  // =======================================================
  /** Cloud-only: Brand-Aggregat (Marken-Layer ueber Tenant — Branding/Theme/
   *  Reservation-Settings). Eine Brand kann eine oder mehrere Locations
   *  zusammenfassen. CRUD: TENANT_OWNER + TENANT_MANAGER. READ: TENANT_STAFF
   *  (Anzeige im Admin) + PLATFORM_SUPPORT (Diagnose). PLATFORM_ADMIN: CRUD. */
  BRANDS: 'brands',
  /** Cloud-only: Reservierungen (Tische, Zeitfenster, Gaeste). CRUD:
   *  TENANT_OWNER + TENANT_MANAGER. TENANT_STAFF: READ + UPDATE (Status-
   *  Aenderungen wie ARRIVED/CANCELLED). PLATFORM_ADMIN: CRUD. PLATFORM_SUPPORT:
   *  READ. Public-Channels (Web-Component-Anlegen, Magic-Link-Manage) laufen
   *  ueber separate Services (`reservations-public`/`reservation-manage`) und
   *  werden via publicServices-Allowlist im authorize-Hook geoeffnet. */
  RESERVATIONS: 'reservations',
  /** Cloud-only: Stamm-Daten der reservierbaren Tische je Brand/Location
   *  (Kapazitaet, Bezeichnung, ggf. Bereich). CRUD: TENANT_OWNER +
   *  TENANT_MANAGER. READ: TENANT_STAFF (Anzeige im Tisch-Plan). PLATFORM_ADMIN:
   *  CRUD. */
  RESERVATION_TABLES: 'reservation-tables',
  /** Cloud-only: Buchbare Zeitfenster (Slot-Definitionen pro Brand/Location:
   *  Wochentag, Start-/Endzeit, Slot-Laenge, Kapazitaet). CRUD: TENANT_OWNER +
   *  TENANT_MANAGER. READ: TENANT_STAFF (Anzeige im Reservierungs-Planer).
   *  PLATFORM_ADMIN: CRUD. */
  RESERVABLE_SLOTS: 'reservable-slots',
  /** Cloud-only: Tischlink-/QR-Engine (Table-Ordering, PNRY-FEAT-TABLE-001).
   *  Pro Tisch ein opaker Capability-Token fuer den Eigendomain-QR. MANAGE:
   *  TENANT_OWNER + TENANT_MANAGER (Token rotieren/deaktivieren). READ:
   *  TENANT_STAFF. PLATFORM_ADMIN/SUPPORT: MANAGE (Support). Der oeffentliche
   *  Resolve laeuft ueber `table-link-public` (authorize-Allowlist, kein
   *  Matrix-Eintrag). */
  TABLE_LINKS: 'table-links',
  /** Cloud-only: Sticker-Layout-Katalog (Merch-Shop, PNRY-FEAT-TABLE-001 M2).
   *  Plattform-kuratiert (global). MANAGE: PLATFORM_OWNER/ADMIN (Katalog
   *  pflegen). READ: alle Tenant-Rollen + PLATFORM_SUPPORT (Layouts browsen). */
  MERCH_PRODUCTS: 'merch-products',
  /** Cloud-only: Merch-Bestellungen (PoD-Schicht, PNRY-FEAT-TABLE-001 M3). Vom
   *  POS-/Fiskal-Order-Strom getrennt. MANAGE: TENANT_OWNER/MANAGER (eigene
   *  Bestellungen) + PLATFORM_OWNER. READ: TENANT_STAFF + PLATFORM_ADMIN/SUPPORT. */
  SHOP_ORDERS: 'shop-orders',
  /** Cloud-only: Ankuendigungen der Startseite (panary/panary-cloud#1053), plattformweit
   *  ohne tenantId. Eigener AppResource, weil authorize() den rohen Service-Pfad prueft;
   *  ohne Eintrag bekaeme jede Tenant-Rolle 403 (panary/panary-core#601). MANAGE:
   *  PLATFORM_OWNER/ADMIN. READ: alle Tenant-Rollen + PLATFORM_SUPPORT, die Zielgruppe
   *  (Rolle, Recht, Flag, Tenant) filtert der Cloud-Service. Geraete: kein Eintrag. */
  ANNOUNCEMENTS: 'announcements',
  /** Cloud-only: plattformweite Umrechnungsfaktoren fuer Zutaten (Dichte, Stueckgewicht), ohne
   *  tenantId (panary/panary-cloud#2722, panary/panary-core#1712). MANAGE: PLATFORM_OWNER/ADMIN.
   *  READ: PLATFORM_SUPPORT + TENANT_OWNER/MANAGER/TECHNICIAN/STAFF. TENANT_AUDITOR und Geraete:
   *  kein Eintrag. */
  INGREDIENT_CONVERSION_FACTORS: 'ingredient-conversion-factors',
} as const

export type AppResource = (typeof AppResource)[keyof typeof AppResource]

// 2. Die Aktionen (Was tun wir?)
export const AppAction = {
  READ: 'read', // Ansehen (find, get)
  CREATE: 'create', // Anlegen
  UPDATE: 'update', // Bearbeiten (patch, update)
  DELETE: 'delete', // Löschen
  MANAGE: 'manage', // Alles (Admin)
} as const

export type AppAction = (typeof AppAction)[keyof typeof AppAction]

// 3. Granulare Fähigkeiten (Business Features)
// Das sind die Strings, die im 'permissions'-Array in der DB landen können
export const AppAbility = {
  // =======================================================
  // Kasse (POS) PERMISSIONS
  // =======================================================
  CAN_DISCOUNT: 'can_discount',
  CAN_REFUND: 'can_refund',
  CAN_OPEN_DRAWER: 'can_open_drawer',
  CAN_VOID_ORDER: 'can_void_order', // Storno
  // Erlaubt `users.changePin` ohne `users:UPDATE`. Analog CAN_CLOCK_IN: das
  // POS-Geraet authentifiziert sich per API-Key als Geraet, nicht als
  // Mitarbeiter — die Bindung an die Person leistet der currentPin-Beweis
  // innerhalb der Methode, nicht diese Ability.
  CAN_CHANGE_POS_PIN: 'can_change_pos_pin',
  // Erlaubt `users.setPosHandedness` ohne `users:UPDATE` (panary/panary-core#833).
  // Die Ability autorisiert nur das Geraet; wessen Bedienhand sich aendert,
  // bestimmt allein das Bediener-Token aus `verifyPin` (ADR 0053).
  CAN_SET_POS_HANDEDNESS: 'can_set_pos_handedness',

  // =======================================================
  // Zeiterfassung PERMISSIONS
  // =======================================================
  CAN_CLOCK_IN: 'can_clock_in', // Einstempeln/Ausstempeln (für Kellner)
  CAN_MANAGE_TIME: 'can_manage_time', // Zeiten korrigieren (für Manager)

  // =======================================================
  // Reporting PERMISSIONS
  // =======================================================
  CAN_SEE_REPORTS: 'can_see_reports',

  // =======================================================
  // Sicherheit / Daten PERMISSIONS
  // =======================================================
  CAN_SEE_POS_PIN: 'can_see_pos_pin', // Darf Login-PINs prüfen (falls lokal nötig)
  CAN_READ_SENSITIVE_USER_DATA: 'can_read_sensitive_user_data', // E-Mail, Adresse, Gehalt
} as const

export type AppAbility = (typeof AppAbility)[keyof typeof AppAbility]
