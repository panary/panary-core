import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  inject,
  signal,
  OnInit,
  input,
  output,
  effect,
  untracked,
} from '@angular/core'
import { applyEach, form, FormField, FormRoot, maxLength, min, required, validate } from '@angular/forms/signals'
import { Router } from '@angular/router'
import { TranslateModule, TranslateService } from '@ngx-translate/core'
import { ApiService } from '../../core/api.service'
import { formatApiError, getApiErrorCode } from '../../core/error-helper'
import { CloudManagedBannerComponent } from '../../core/cloud-managed-banner'
import { CloudManagedService } from '../../core/cloud-managed.service'
import { objectHash } from '../../core/dirty-check'
import { ConfirmDialogComponent } from '../../core/confirm-dialog'
import { SearchableSelectComponent } from '../../shared/searchable-select'
import { checkMenuTax, menuOptionGroupKind, type MenuTaxFinding } from '@panary/products/domain'
import { uuidv7 } from 'uuidv7'

interface ProductGroup {
  _id: string
  externalId?: string | null
  name: string
  color: string
}

interface OptionGroupOption {
  productId: string
  // Kein Eingabefeld mehr, bleibt aber im Modell, damit ein gespeicherter Wert Laden und Speichern übersteht (core#1459).
  priceAdjustment: number
  isDefault: boolean
  /** Vom Formular nicht bearbeitet, aber durchgereicht, damit Speichern es nicht verliert (core#1461). */
  priceOverride?: number
}

interface OptionGroup {
  id: string
  name: string
  minSelections: number
  maxSelections: number
  freeQuantity: number
  options: OptionGroupOption[]
  /** Vom Formular nicht bearbeitet, aber durchgereicht: `HIGHEST` rechnet die Kasse nur mit dem teuersten Artikel. */
  pricingMode?: 'SUM' | 'HIGHEST'
  uiMode?: 'GRID' | 'LIST' | 'MODAL'
  /** Art der Gruppe (Beilage, Getränk, Extra); die Prüfung und die Kasse lesen sie. Noch kein Eingabefeld (core#1568). */
  kind?: 'side' | 'drink' | 'extra'
}

interface MinimalProduct {
  _id: string
  name: string
  acronym: string
  productType: string
  categoryIds: string[]
  // Für die Steuerprüfung (core#1456). Die Sätze stehen nicht hier: `taxInside`/`taxOutside` sind am Edge kein
  // `$select`-Feld, sie kommen je Option über `loadOptionRates` (core#1485).
  price?: number
}

/** Ein Befund der Steuerprüfung, mit den Namen aufbereitet, die der Hinweistext nennt. */
interface TaxHint {
  key: string
  finding: MenuTaxFinding
  group: string
  product: string
}

/**
 * Alles an `obj` außer den genannten Schlüsseln. Nur String-Schlüssel: Signal Forms hängt Listenelementen einen
 * Symbol-Schlüssel zur Identität an, der nicht in die Nutzlast gehört.
 */
function withoutKeys(obj: object, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([key]) => !keys.includes(key)))
}

const INPUT = `w-full bg-surface-input border border-line-soft rounded-lg p-3
               text-ink focus:border-ink
               focus:ring-1 focus:ring-ink outline-none`
const INPUT_SM = `w-full bg-surface-input border border-line-soft rounded-lg p-2.5
                  text-ink text-sm focus:border-ink
                  focus:ring-1 focus:ring-ink outline-none`
const LABEL = 'text-xs font-medium text-ink-muted uppercase tracking-wider'
const LABEL_SM = 'text-xs text-ink-faint uppercase tracking-wider'

@Component({
  selector: 'app-product-form',
  standalone: true,
  imports: [
    FormField,
    FormRoot,
    ConfirmDialogComponent,
    TranslateModule,
    SearchableSelectComponent,
    CloudManagedBannerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div [class]="panelMode() ? 'p-5 space-y-5' : 'p-8 max-w-4xl space-y-6'">
      <div class="flex items-center justify-between">
        <h1 class="text-2xl font-bold tracking-tight">
          {{ (isNew() ? 'PRODUCTS.NEW_PRODUCT' : 'PRODUCTS.EDIT_PRODUCT') | translate }}
        </h1>
        @if (!isNew() && !readOnly()) {
          <button
            type="button"
            (click)="showDeleteConfirm.set(true)"
            class="text-ink-faint dark:text-line-strong hover:text-red-500 dark:hover:text-red-400 transition p-2
                   rounded-lg hover:bg-red-50 dark:hover:bg-red-950/30"
          >
            <svg
              class="w-5 h-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              <line x1="10" y1="11" x2="10" y2="17" />
              <line x1="14" y1="11" x2="14" y2="17" />
            </svg>
          </button>
        }
      </div>

      @if (showDeleteConfirm()) {
        <app-confirm-dialog
          [title]="'PRODUCTS.DELETE_PRODUCT' | translate"
          [message]="'PRODUCTS.DELETE_CONFIRM' | translate"
          [confirmLabel]="'COMMON.DELETE' | translate"
          [dismissLabel]="'COMMON.CANCEL' | translate"
          (confirmed)="onDelete()"
          (dismissed)="showDeleteConfirm.set(false)"
          (cancelled)="showDeleteConfirm.set(false)"
        >
        </app-confirm-dialog>
      }

      @if (readOnly()) {
        <app-cloud-managed-banner sublineKey="CLOUD_MANAGED.SUBLINE_PRODUCTS" />
      }

      <form [formRoot]="productForm" (submit)="onSave()" class="space-y-5">
        <fieldset [disabled]="readOnly()" class="min-w-0 m-0 p-0 border-0 space-y-5" [class.opacity-60]="readOnly()">
          <!-- Status-Pille -->
          <div class="relative flex bg-surface-bg rounded-2xl p-1.5 border border-line-soft">
            <div
              class="absolute top-1.5 bottom-1.5 rounded-xl shadow-lg transition-all duration-300 ease-out"
              [class]="statusPillBg()"
              [style.left]="'calc(' + statusIndex * (100 / 3) + '% + 6px)'"
              [style.width]="'calc(' + 100 / 3 + '% - 4px)'"
            ></div>
            @for (s of statuses; track s.value) {
              <button
                type="button"
                (click)="productForm.status().value.set(s.value)"
                [class]="
                  product().status === s.value
                    ? 'text-ink font-semibold'
                    : 'text-ink-faint hover:text-ink-muted dark:hover:text-ink'
                "
                class="relative z-10 flex-1 py-2 text-center text-sm rounded-xl transition-colors duration-200"
              >
                {{ s.label | translate }}
              </button>
            }
          </div>

          @if (!isNew()) {
            <div
              class="bg-surface-elevated dark:bg-surface-bg/50 border border-line-soft rounded-lg p-4
                      grid grid-cols-2 gap-x-6 gap-y-2 text-xs"
            >
              <div>
                <span class="text-ink-faint">ID</span>
                <p class="text-ink-muted dark:text-ink font-mono mt-0.5 select-all">{{ entityId() }}</p>
              </div>
              <div>
                <span class="text-ink-faint">External ID</span>
                <p class="text-ink-muted dark:text-ink font-mono mt-0.5 select-all">{{ externalId() || '—' }}</p>
              </div>
            </div>
          }

          <!-- Name + Kürzel -->
          <div class="grid grid-cols-3 gap-4">
            <div class="col-span-2 space-y-1">
              <label for="productName" class="${LABEL}">
                <!-- Emoji-Hinweis -->
                <span class="relative inline-block mr-1 group">
                  <svg
                    class="w-3.5 h-3.5 inline-block text-line-strong cursor-help
                            hover:text-ink-muted transition -mt-0.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <circle cx="12" cy="12" r="10"></circle>
                    <path d="M12 16v-4"></path>
                    <path d="M12 8h.01"></path>
                  </svg>
                  <span
                    class="absolute top-1/2 left-full -translate-y-1/2 ml-2 px-3 py-2 rounded-lg
                             bg-ink text-surface-panel text-[10px] leading-relaxed
                             whitespace-nowrap opacity-0 pointer-events-none
                             group-hover:opacity-100 transition-opacity shadow-lg z-30"
                  >
                    Emoji links eingeben:<br />
                    <strong>Mac:</strong> Ctrl + Cmd + Leertaste<br />
                    <strong>Win:</strong> Win + . (Punkt)<br />
                    Oder: Emoji kopieren &amp; einfügen
                    <span
                      class="absolute top-1/2 right-full -translate-y-1/2 -mr-px
                               border-4 border-transparent border-r-ink"
                    ></span>
                  </span>
                </span>
                {{ 'COMMON.NAME' | translate }} *
              </label>
              <div class="flex items-center ${INPUT} !p-0 overflow-hidden">
                <input
                  id="productIcon"
                  [formField]="productForm.icon"
                  type="text"
                  placeholder="🍽"
                  class="w-11 h-full shrink-0 text-center text-lg bg-transparent outline-none border-r
                       border-line-soft p-3"
                />
                <input
                  id="productName"
                  [formField]="productForm.name"
                  type="text"
                  class="flex-1 bg-transparent outline-none p-3"
                />
              </div>
            </div>
            <div class="space-y-1">
              <label for="productAcronym" class="${LABEL}">{{ 'PRODUCTS.ACRONYM' | translate }} *</label>
              <input id="productAcronym" [formField]="productForm.acronym" type="text" class="${INPUT} font-mono" />
            </div>
          </div>

          <!-- Typ-Pille (gleitend) -->
          <div class="relative flex bg-surface-bg rounded-2xl p-1.5 border border-line-soft">
            <!-- Gleitende Pille -->
            <div
              class="absolute top-1.5 bottom-1.5 rounded-xl bg-surface-elevated shadow-lg transition-all duration-300 ease-out"
              [style.left]="'calc(' + typeIndex * (100 / 3) + '% + 6px)'"
              [style.width]="'calc(' + 100 / 3 + '% - 4px)'"
            ></div>
            @for (t of productTypes; track t.value) {
              <button
                type="button"
                (click)="productForm.productType().value.set(t.value)"
                [class]="
                  product().productType === t.value
                    ? 'text-ink font-semibold'
                    : 'text-ink-faint hover:text-ink-muted dark:hover:text-ink'
                "
                class="relative z-10 flex-1 py-2.5 text-center text-sm rounded-xl transition-colors duration-200"
              >
                {{ t.label | translate }}
              </button>
            }
          </div>

          <!-- Preis + Steuern -->
          <div class="grid grid-cols-3 gap-4">
            <div class="space-y-1">
              <label for="productPrice" class="${LABEL}">{{ 'PRODUCTS.PRICE' | translate }} (&euro;) *</label>
              <input
                id="productPrice"
                [formField]="productForm.price"
                type="number"
                step="0.01"
                class="${INPUT} font-mono"
              />
            </div>
            <div class="space-y-1">
              <label for="productTaxInside" class="${LABEL}">{{ 'PRODUCTS.TAX_INSIDE' | translate }}</label>
              <input
                id="productTaxInside"
                [formField]="productForm.taxInside"
                type="number"
                step="0.1"
                class="${INPUT} font-mono"
              />
            </div>
            <div class="space-y-1">
              <label for="productTaxOutside" class="${LABEL}">{{ 'PRODUCTS.TAX_OUTSIDE' | translate }}</label>
              <input
                id="productTaxOutside"
                [formField]="productForm.taxOutside"
                type="number"
                step="0.1"
                class="${INPUT} font-mono"
              />
            </div>
          </div>

          <!-- Bundle-Preisgestaltung (nur bei BUNDLE) -->
          @if (product().productType === 'BUNDLE') {
            <div class="space-y-1">
              <label for="productBundlePricingMode" class="${LABEL}">{{ 'PRODUCTS.BUNDLE_PRICING' | translate }}</label>
              <select id="productBundlePricingMode" [formField]="productForm.bundlePricingMode" class="${INPUT}">
                <option value="ROLLUP">{{ 'PRODUCTS.BUNDLE_ROLLUP' | translate }}</option>
                <option value="FIXED_PROPORTIONAL">{{ 'PRODUCTS.BUNDLE_FIXED' | translate }}</option>
              </select>
            </div>
          }

          <!-- Produktgruppen -->
          @if (productGroups().length > 0) {
            <div class="space-y-2">
              <span class="${LABEL}">{{ 'PRODUCT_GROUPS.TITLE' | translate }}</span>
              <div
                class="bg-surface-elevated dark:bg-surface-bg/50 border border-line-soft rounded-lg p-4
                        grid grid-cols-2 gap-2"
              >
                @for (group of productGroups(); track group._id) {
                  <label
                    class="flex items-center gap-2 cursor-pointer hover:text-ink
                              transition text-ink-muted dark:text-ink text-sm"
                  >
                    <input
                      type="checkbox"
                      [value]="group.externalId ?? group._id"
                      [checked]="isGroupSelected(group)"
                      (change)="toggleCategory(group, $event)"
                      class="w-4 h-4 accent-ink"
                    />
                    <span
                      class="inline-block w-3 h-3 rounded-full shrink-0 border border-line-strong"
                      [style.background-color]="group.color"
                    ></span>
                    {{ group.name }}
                  </label>
                }
              </div>
            </div>
          }

          <!-- OptionGroups Editor -->
          <div class="space-y-3">
            <div class="flex items-center justify-between">
              <span class="${LABEL}">{{ 'PRODUCTS.OPTION_GROUPS' | translate }} ({{ optionGroups().length }})</span>
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  (click)="showCopyFromPicker.set(true)"
                  class="text-xs text-ink-muted hover:text-ink
                       border border-line-soft hover:border-line-strong
                       px-3 py-1.5 rounded-lg transition"
                >
                  Von Produkt übernehmen
                </button>
                <button
                  type="button"
                  (click)="addGroup()"
                  class="text-xs text-ink-muted hover:text-ink
                       border border-line-soft hover:border-line-strong
                       px-3 py-1.5 rounded-lg transition"
                >
                  + {{ 'PRODUCTS.GROUP' | translate }}
                </button>
              </div>
            </div>

            @if (optionRatesFailed() && !catalogLoadFailed()) {
              <p
                data-testid="option-rates-failed"
                class="rounded-xl border border-red-200 bg-red-50 dark:border-red-900/50 dark:bg-red-950/20
                       p-3 text-xs text-red-800 dark:text-red-300"
              >
                {{ 'PRODUCTS.OPTION_RATES_FAILED' | translate }}
              </p>
            }
            @if (catalogLoadFailed()) {
              <p
                data-testid="catalog-load-failed"
                class="rounded-xl border border-red-200 bg-red-50 dark:border-red-900/50 dark:bg-red-950/20
                       p-3 text-xs text-red-800 dark:text-red-300"
              >
                {{ 'PRODUCTS.CATALOG_LOAD_FAILED' | translate }}
              </p>
            }

            @if (taxHints().length > 0) {
              <div
                data-testid="tax-hints"
                class="rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-900/50 dark:bg-amber-950/20
                       p-3 space-y-2"
              >
                <p class="text-xs font-medium text-amber-800 dark:text-amber-300">
                  {{ 'PRODUCTS.TAX_HINTS_TITLE' | translate }}
                </p>
                <ul class="space-y-1.5">
                  @for (hint of taxHints(); track hint.key) {
                    <li
                      [attr.data-testid]="'tax-hint-' + hint.finding.code"
                      [attr.data-severity]="hint.finding.severity"
                      class="text-xs text-ink"
                    >
                      <span class="font-medium">{{
                        'PRODUCTS.TAX_SEVERITY.' + hint.finding.severity | translate
                      }}</span>:
                      {{
                        'PRODUCTS.TAX_FINDING.' + hint.finding.code
                          | translate: { group: hint.group, product: hint.product, rate: hint.finding.rate }
                      }}
                      <span class="text-ink-muted">{{
                        'PRODUCTS.TAX_RECOMMENDATION.' + hint.finding.recommendation | translate
                      }}</span>
                    </li>
                  }
                </ul>
              </div>
            }

            @for (groupField of optionGroupsForm; track groupField; let gi = $index) {
              @let group = groupField().value();
              <div class="border border-line-soft rounded-xl overflow-hidden">
                <!-- Group Header -->
                <div
                  class="flex items-center gap-3 px-4 py-3 bg-line/70 dark:bg-surface-elevated/80 cursor-pointer"
                  role="button"
                  tabindex="0"
                  (click)="toggleCollapse(group.id)"
                  (keydown.enter)="toggleCollapse(group.id)"
                >
                  <span class="text-ink-faint text-xs w-4">{{ isCollapsed(group.id) ? '▶' : '▼' }}</span>
                  <span
                    [attr.data-testid]="'opt-group-title-' + gi"
                    class="flex-1 text-sm font-medium text-ink truncate"
                    [class.text-red-500]="groupField.name().invalid()"
                  >
                    {{ group.name || ('PRODUCTS.UNNAMED_GROUP' | translate) }}
                  </span>
                  <span class="text-xs text-ink-faint dark:text-line-strong"
                    >{{ group.options.length }} Option(en)</span
                  >
                  <button
                    type="button"
                    (click)="removeGroup(group.id); $event.stopPropagation()"
                    class="text-ink-faint dark:text-line-strong hover:text-red-400 text-xs px-2 transition"
                  >
                    &#x2715;
                  </button>
                </div>

                @if (!isCollapsed(group.id)) {
                  <div class="p-4 space-y-4 bg-surface-elevated dark:bg-surface-bg/20">
                    <!-- Gruppenname -->
                    <div class="space-y-1">
                      <label [attr.for]="'optGroupName-' + gi" class="${LABEL_SM}"
                        >{{ 'PRODUCTS.GROUP_NAME' | translate }} *</label
                      >
                      <input
                        [id]="'optGroupName-' + gi"
                        [formField]="groupField.name"
                        type="text"
                        placeholder="z.B. Saucen & Dips"
                        class="${INPUT_SM}"
                      />
                      @if (groupField.name().invalid()) {
                        <p
                          [attr.data-testid]="'opt-group-name-error-' + gi"
                          class="text-red-500 dark:text-red-400 text-xs"
                        >
                          {{ 'PRODUCTS.GROUP_NAME_REQUIRED' | translate }}
                        </p>
                      }
                    </div>

                    <!-- Min / Max / Gratis -->
                    <div
                      class="grid gap-3"
                      [class.grid-cols-3]="!isSlotGroup(group)"
                      [class.grid-cols-2]="isSlotGroup(group)"
                    >
                      <div class="space-y-1">
                        <label [attr.for]="'optGroupMin-' + gi" class="${LABEL_SM}">{{
                          'PRODUCTS.MIN_SELECTION' | translate
                        }}</label>
                        <input
                          [id]="'optGroupMin-' + gi"
                          [formField]="groupField.minSelections"
                          type="number"
                          class="${INPUT_SM} font-mono"
                        />
                      </div>
                      <div class="space-y-1">
                        <label [attr.for]="'optGroupMax-' + gi" class="${LABEL_SM}">{{
                          'PRODUCTS.MAX_SELECTION' | translate
                        }}</label>
                        <input
                          [id]="'optGroupMax-' + gi"
                          [formField]="groupField.maxSelections"
                          type="number"
                          class="${INPUT_SM} font-mono"
                        />
                      </div>
                      @if (!isSlotGroup(group)) {
                        <div class="space-y-1">
                          <label [attr.for]="'optGroupFree-' + gi" class="${LABEL_SM}">{{
                            'PRODUCTS.FREE_QUANTITY' | translate
                          }}</label>
                          <input
                            [id]="'optGroupFree-' + gi"
                            [formField]="groupField.freeQuantity"
                            type="number"
                            class="${INPUT_SM} font-mono"
                          />
                        </div>
                      }
                    </div>
                    @if (isSlotGroup(group)) {
                      <p [attr.data-testid]="'opt-group-slot-hint-' + gi" class="text-xs text-ink-faint">
                        {{ 'PRODUCTS.SLOT_GROUP_FIELDS_HIDDEN' | translate }}
                      </p>
                    }

                    <!-- Optionen -->
                    <div class="space-y-2">
                      <div class="flex items-center justify-between">
                        <span class="${LABEL_SM}">{{ 'PRODUCTS.OPTIONS' | translate }}</span>
                        <div class="flex items-center gap-1">
                          <!-- Gruppe hinzufügen -->
                          <button
                            type="button"
                            (click)="openCategoryPicker($event, group.id)"
                            class="text-xs text-ink-faint hover:text-ink
                                 transition px-2 py-1 border border-line-soft
                                 hover:border-line-strong rounded-lg"
                          >
                            + Gruppe
                          </button>
                          <!-- Alle löschen -->
                          @if (group.options.length > 0) {
                            <button
                              type="button"
                              (click)="clearOptions(group)"
                              class="text-xs text-red-400/70 hover:text-red-500
                                   transition px-2 py-1 border border-line-soft
                                   hover:border-red-300 dark:hover:border-red-800 rounded-lg"
                            >
                              Alle löschen
                            </button>
                          }
                          <!-- + Option -->
                          <button
                            type="button"
                            (click)="addOption(group)"
                            class="text-xs text-ink-faint hover:text-ink
                                 transition px-2 py-1 border border-line-soft
                                 hover:border-line-strong rounded-lg"
                          >
                            + Option
                          </button>
                        </div>
                      </div>

                      @if (group.options.length === 0) {
                        <p class="text-line-strong text-xs text-center py-3">
                          {{ 'PRODUCTS.NO_OPTIONS' | translate }}
                        </p>
                      }

                      @for (optField of groupField.options; track optField; let oi = $index) {
                        <div
                          class="flex items-center gap-2 bg-surface-panel dark:bg-surface-bg/50 border border-line-soft
                                  rounded-lg p-2"
                        >
                          <!-- Produkt auswählen -->
                          <app-searchable-select
                            class="flex-1 min-w-0"
                            [items]="productSelectItems()"
                            [formField]="optField.productId"
                            placeholder="Produkt suchen..."
                          />
                          <!-- Standard -->
                          @if (!isSlotGroup(group)) {
                            <label class="flex items-center gap-1 text-xs text-ink-faint shrink-0 cursor-pointer">
                              <input [formField]="optField.isDefault" type="checkbox" class="w-3 h-3 accent-ink" />
                              Std.
                            </label>
                          }
                          <!-- Entfernen -->
                          <button
                            type="button"
                            (click)="removeOption(group, oi)"
                            class="text-ink-faint dark:text-line-strong hover:text-red-400 text-xs shrink-0 transition px-1"
                          >
                            &#x2715;
                          </button>
                        </div>
                      }
                    </div>
                  </div>
                }
              </div>
            } @empty {
              <p
                class="text-line-strong text-xs text-center py-6 border border-dashed
                      border-line-soft rounded-xl"
              >
                {{ 'PRODUCTS.NO_OPTION_GROUPS' | translate }}
              </p>
            }
          </div>
        </fieldset>

        <!-- Fehler -->
        @if (error()) {
          <p class="text-red-500 dark:text-red-400 text-sm">{{ error() }}</p>
        }

        <!-- Aktionen -->
        <div class="flex gap-3 pt-4">
          <button
            type="submit"
            [disabled]="
              saving() || savedSuccess() || readOnly() || productForm().invalid() || optionGroupsForm().invalid()
            "
            [class]="
              'save-btn ' + (savedSuccess() ? 'save-btn--success' : saving() ? 'save-btn--saving' : 'save-btn--default')
            "
            [class.opacity-50]="productForm().invalid() && !saving() && !savedSuccess()"
            [class.cursor-not-allowed]="productForm().invalid()"
          >
            <span class="save-btn__content">
              @if (savedSuccess()) {
                <svg class="save-checkmark" viewBox="0 0 24 24">
                  <path d="M4 12l6 6L20 6" />
                </svg>
                {{ 'COMMON.SAVED' | translate }}
              } @else if (saving()) {
                <span class="save-spinner"></span>
              } @else {
                {{ 'COMMON.SAVE' | translate }}
              }
            </span>
          </button>
          <button
            type="button"
            (click)="panelMode() ? closed.emit() : router.navigate(['/products'])"
            class="bg-surface-bg border border-line-soft text-ink-muted dark:text-ink
                   px-6 py-3 rounded-xl text-sm hover:bg-line transition"
          >
            {{ 'COMMON.CANCEL' | translate }}
          </button>
        </div>
      </form>
    </div>

    <!-- Kategorie-Picker (fixed, überlagert alles) -->
    @if (activeCategoryPicker()) {
      <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
      <div class="fixed inset-0 z-50" (click)="activeCategoryPicker.set(null)">
        <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
        <div
          class="fixed min-w-48 max-h-64 overflow-y-auto bg-surface-input
                    border border-line-soft rounded-lg shadow-2xl py-1"
          [style.top.px]="pickerPos().top"
          [style.left.px]="pickerPos().left"
          (click)="$event.stopPropagation()"
        >
          @for (pg of productGroups(); track pg._id) {
            <button
              type="button"
              (click)="addProductsByCategory(pickerGroup()!, pg)"
              class="w-full text-left px-3 py-1.5 text-sm text-ink
                     hover:bg-surface-elevated transition flex items-center gap-2"
            >
              <span class="inline-block w-2.5 h-2.5 rounded-full shrink-0" [style.background-color]="pg.color"></span>
              {{ pg.name }}
            </button>
          } @empty {
            <p class="px-3 py-2 text-xs text-line-strong">Keine Gruppen</p>
          }
        </div>
      </div>
    }

    <!-- Produkt-Picker für Options-Gruppen-Übernahme -->
    @if (showCopyFromPicker()) {
      <app-searchable-select
        [items]="productSelectItems()"
        [(value)]="copyFromValue"
        [autoOpen]="true"
        (selected)="copyGroupsFromProduct($event)"
        (closed)="showCopyFromPicker.set(false)"
        placeholder="Quellprodukt suchen..."
      />
    }
  `,
})
export class ProductFormComponent implements OnInit {
  private api = inject(ApiService)
  router = inject(Router)
  private cdr = inject(ChangeDetectorRef)
  private t = inject(TranslateService)
  private cloudManaged = inject(CloudManagedService)

  id = input<string>()
  panelMode = input(false)
  saved = output<string | void>()
  closed = output<void>()

  isNew = signal(true)
  saving = signal(false)
  savedSuccess = signal(false)
  error = signal<string | null>(null)
  showDeleteConfirm = signal(false)
  /** Gepairter Edge: Produkte pflegt die Cloud, der Edge lehnt Writes mit CLOUD_MANAGED ab (#607). */
  protected readOnly = this.cloudManaged.readOnly
  productGroups = signal<ProductGroup[]>([])
  entityId = signal<string>('')
  externalId = signal<string | null>(null)

  // OptionGroups + Produktkatalog
  optionGroups = signal<OptionGroup[]>([])
  allProducts = signal<MinimalProduct[]>([])
  /** Steuersätze der einen Filiale (`taxSettings`); leer, solange sie nicht geladen ist, dann entfällt Regel 5. */
  private locationTaxRates = signal<number[]>([])
  /** Die Produktliste ließ sich nicht laden; Optionen bleiben unbenannt, die Steuer-Hinweise entfallen. */
  catalogLoadFailed = signal(false)
  /** Steuersätze der Optionsprodukte, je Produkt-ID (core#1485). */
  private optionRates = signal<Map<string, { taxInside?: number; taxOutside?: number }>>(new Map())
  /** IDs, deren Abfrage beendet ist, ob mit oder ohne Treffer. */
  private optionRatesSettled = signal<Set<string>>(new Set())
  private optionRatesInFlight = new Set<string>()
  optionRatesFailed = signal(false)
  private optionProductIds = computed(() => [
    ...new Set(this.optionGroups().flatMap(g => g.options.map(o => o.productId).filter(Boolean))),
  ])
  /** Felder, die das Formular nicht bearbeitet, die die Steuerprüfung aber braucht (Regeln 1, 3 und 4). */
  private loadedMainPrice = signal<number | undefined>(undefined)
  productSelectItems = computed(() => this.allProducts().map(p => ({ id: p._id, label: p.name, sublabel: p.acronym })))
  /**
   * Steuer-Hinweise wie im Cloud-Katalog (core#1456): dieselbe Prüfung `checkMenuTax` über den Formularstand.
   * Sie blockiert nie das Speichern. Verschachtelte Untergruppen der Optionsprodukte sieht sie hier nicht, weil
   * der Katalog ohne deren `optionGroups` geladen wird.
   */
  private taxFindings = computed<MenuTaxFinding[]>(() => {
    const groups = this.optionGroups()
    if (groups.length === 0 || this.catalogLoadFailed() || this.optionRatesFailed()) return []
    // Solange die Sätze der Optionen unterwegs sind, wäre jede Option „unauflösbar“.
    const settled = this.optionRatesSettled()
    if (this.optionProductIds().some(id => !settled.has(id))) return []
    const p = this.product()
    const catalog = new Map(this.allProducts().map(item => [item._id, item]))
    return checkMenuTax({
      menu: {
        _id: this.entityId() || 'new',
        price: p.price ?? 0,
        taxInside: p.taxInside ?? undefined,
        taxOutside: p.taxOutside ?? undefined,
        ...(p.productType === 'BUNDLE'
          ? { bundlePricingMode: p.bundlePricingMode, mainPrice: this.loadedMainPrice() }
          : {}),
        optionGroups: groups.map(g => ({
          id: g.id,
          name: g.name,
          minSelections: Number(g.minSelections) || 0,
          maxSelections: Number(g.maxSelections) || 1,
          freeQuantity: Number(g.freeQuantity) || 0,
          ...(g.pricingMode ? { pricingMode: g.pricingMode } : {}),
          ...(g.kind ? { kind: g.kind } : {}),
          options: g.options.filter(o => o.productId).map(o => ({ productId: o.productId })),
        })),
      },
      resolveOption: id => {
        const item = catalog.get(id)
        const rates = this.optionRates().get(id)
        return item
          ? { _id: item._id, price: item.price ?? 0, taxInside: rates?.taxInside, taxOutside: rates?.taxOutside }
          : undefined
      },
      locationTaxRates: this.locationTaxRates(),
    })
  })
  taxHints = computed<TaxHint[]>(() => {
    const groupNames = new Map(this.optionGroups().map(g => [g.id, g.name]))
    const productNames = new Map(this.allProducts().map(item => [item._id, item.name]))
    return this.taxFindings().map(finding => ({
      key: [finding.code, finding.groupId, finding.productId, finding.rate].join('|'),
      finding,
      group: (finding.groupId && groupNames.get(finding.groupId)) || '',
      product: productNames.get(finding.productId) || this.product().name || '',
    }))
  })
  collapsedGroups = signal<Set<string>>(new Set())
  activeCategoryPicker = signal<string | null>(null)
  pickerPos = signal<{ top: number; left: number }>({ top: 0, left: 0 })
  pickerGroup = signal<OptionGroup | null>(null)
  showCopyFromPicker = signal(false)
  copyFromValue = signal('')

  productTypes = [
    { value: 'PRODUCT', label: 'PRODUCTS.TYPE_PRODUCT' },
    { value: 'MODIFIER', label: 'PRODUCTS.TYPE_MODIFIER' },
    { value: 'BUNDLE', label: 'PRODUCTS.TYPE_BUNDLE' },
  ]

  get typeIndex(): number {
    return this.productTypes.findIndex(t => t.value === this.product().productType)
  }

  statuses = [
    { value: 'DRAFT', label: 'COMMON.STATUS_DRAFT' },
    { value: 'ACTIVE', label: 'COMMON.STATUS_ACTIVE' },
    { value: 'ARCHIVED', label: 'COMMON.STATUS_ARCHIVED' },
  ]

  get statusIndex(): number {
    return this.statuses.findIndex(s => s.value === this.product().status)
  }

  statusPillBg(): string {
    switch (this.product().status) {
      case 'ACTIVE':
        return 'bg-green-600/60 dark:bg-green-800/60'
      case 'DRAFT':
        return 'bg-yellow-500/40 dark:bg-yellow-800/40'
      case 'ARCHIVED':
        return 'bg-line'
      default:
        return 'bg-line'
    }
  }
  private originalHash = ''

  /** Ob das Formular ungespeicherte Änderungen hat */
  isDirty(): boolean {
    // Gesperrt gibt es nichts zu speichern — sonst böte der Dirty-Dialog ein Speichern an, das scheitert.
    if (this.readOnly()) return false
    if (this.isNew()) return !!this.product().name
    return objectHash({ ...this.product(), og: this.optionGroups() }) !== this.originalHash
  }

  readonly product = signal({
    name: '',
    icon: '',
    acronym: '',
    price: 0 as number | null,
    taxInside: 19 as number | null,
    taxOutside: 7 as number | null,
    productType: 'PRODUCT',
    status: 'DRAFT',
    bundlePricingMode: 'ROLLUP' as 'ROLLUP' | 'FIXED_PROPORTIONAL',
    categoryIds: [] as string[],
  })
  readonly productForm = form(this.product, p => {
    required(p.name)
    required(p.acronym)
    maxLength(p.acronym, 10)
    maxLength(p.icon, 4)
    required(p.price)
    min(p.price, 0)
    required(p.taxInside)
    required(p.taxOutside)
  })
  // Der Name ist Pflicht (core#1320): Vorher fiel eine unbenannte Gruppe beim Speichern still weg, samt Optionen.
  // `validate` statt `required`, weil auch ein Name nur aus Leerzeichen leer ist.
  readonly optionGroupsForm = form(this.optionGroups, groups =>
    applyEach(groups, g => {
      validate(g.name, ({ value }) => (value().trim() ? undefined : { kind: 'required' }))
      min(g.minSelections, 0)
      min(g.maxSelections, 1)
      // Bei Beilage und Getränk ist „Gratis“ ausgeblendet (core#1607): Ein unsichtbarer, ungültiger Wert darf das
      // Speichern nicht sperren, ohne dass jemand sieht, warum. Der gespeicherte Wert geht unverändert zurück.
      min(g.freeQuantity, 0, { when: ({ valueOf }) => menuOptionGroupKind(valueOf(g)) === 'extra' })
    }),
  )

  constructor() {
    // Reagiert auf ID-Änderungen (Prev/Next im Panel). id() bewusst getrackt;
    // loadProduct() setzt vor dem ersten await mehrere Signals — ohne
    // untracked() landen diese Writes im Tracking-Scope (angular.md §2.1).
    effect(() => {
      const prodId = this.id()
      untracked(() => void this.loadProduct(prodId))
    })
    // Eine neu gewählte Option bringt ihren Satz erst mit der Abfrage; die ID-Liste ist getrackt, der Ladeaufruf nicht (§2.1).
    effect(() => {
      const ids = this.optionProductIds()
      untracked(() => void this.loadOptionRates(ids))
    })
  }

  async ngOnInit() {
    void this.cloudManaged.refresh()
    // Stammdaten einmalig laden
    // Getrennt laden: scheitert die eine Abfrage, bleibt die andere Liste nutzbar (core#1485).
    await Promise.all([this.loadProductGroups(), this.loadCatalog()])
    await this.loadLocationTaxRates()
  }

  private async loadProductGroups() {
    try {
      const groupResult = await this.api.find<ProductGroup>('product-groups', { $limit: 250 })
      this.productGroups.set(groupResult.data)
    } catch (e) {
      console.error('Fehler beim Laden der Produktgruppen:', e)
    }
  }

  /**
   * Holt die Steuersätze der Optionsprodukte ohne `$select`: `taxInside`/`taxOutside` gehören nicht zu
   * `productQueryProperties`, der Edge lehnte die ganze Listenabfrage mit 400 ab (core#1485). Je ID nur einmal.
   */
  private async loadOptionRates(ids: string[]) {
    const missing = ids.filter(id => !this.optionRatesSettled().has(id) && !this.optionRatesInFlight.has(id))
    const CHUNK = 50
    for (let i = 0; i < missing.length; i += CHUNK) {
      const chunk = missing.slice(i, i + CHUNK)
      chunk.forEach(id => this.optionRatesInFlight.add(id))
      try {
        const result = await this.api.find<{ _id: string; taxInside?: number; taxOutside?: number }>('products', {
          _id: { $in: chunk },
          $limit: chunk.length,
        })
        this.optionRates.update(rates => {
          const next = new Map(rates)
          for (const item of result.data) next.set(item._id, { taxInside: item.taxInside, taxOutside: item.taxOutside })
          return next
        })
      } catch (e) {
        this.optionRatesFailed.set(true)
        console.error('Fehler beim Laden der Steuersätze der Optionen:', e)
      } finally {
        chunk.forEach(id => this.optionRatesInFlight.delete(id))
        this.optionRatesSettled.update(settled => new Set([...settled, ...chunk]))
      }
    }
  }

  private async loadCatalog() {
    try {
      this.allProducts.set(await this.loadAllProducts())
      this.catalogLoadFailed.set(false)
    } catch (e) {
      // Ohne Katalog lässt sich weder eine Option benennen noch ein Steuersatz prüfen: Das Formular sagt es,
      // statt jede Option als „nicht auflösbar“ zu melden.
      this.catalogLoadFailed.set(true)
      console.error('Fehler beim Laden der Produktliste:', e)
    }
  }

  /** Der Edge kennt genau eine Filiale. Ohne sie bleibt die Liste leer, und Regel 5 entfällt statt zu raten. */
  private async loadLocationTaxRates() {
    try {
      const result = await this.api.find<any>('locations', { $limit: 1 })
      const taxSettings = result.data[0]?.settings?.taxSettings
      if (!taxSettings || typeof taxSettings !== 'object') return
      const rates = Object.values<any>(taxSettings)
        .map(entry => entry?.taxRate)
        .filter((rate): rate is number => typeof rate === 'number')
      this.locationTaxRates.set([...new Set(rates)])
    } catch (e) {
      console.error('Fehler beim Laden der Steuersätze der Filiale:', e)
    }
  }

  /** Lädt alle Produkte seitenweise mit $select für minimalen Payload */
  private async loadAllProducts(): Promise<MinimalProduct[]> {
    const PAGE_SIZE = 250
    const selectFields = ['_id', 'name', 'acronym', 'productType', 'categoryIds', 'price']

    // Erste Seite laden, um total zu erfahren
    const first = await this.api.find<MinimalProduct>('products', {
      $limit: PAGE_SIZE,
      $skip: 0,
      $sort: { name: 1 },
      $select: selectFields,
    })

    const all: MinimalProduct[] = [...first.data]

    // Restliche Seiten parallel laden
    if (first.total > PAGE_SIZE) {
      const pages = Math.ceil(first.total / PAGE_SIZE)
      const remaining = await Promise.all(
        Array.from({ length: pages - 1 }, (_, i) =>
          this.api.find<MinimalProduct>('products', {
            $limit: PAGE_SIZE,
            $skip: (i + 1) * PAGE_SIZE,
            $sort: { name: 1 },
            $select: selectFields,
          }),
        ),
      )
      for (const page of remaining) {
        all.push(...page.data)
      }
    }

    return all
  }

  private async loadProduct(prodId: string | undefined) {
    // Form-Controls zurücksetzen (verhindert kurzes Aufblitzen von Validierungsfehlern)
    this.error.set(null)
    this.productForm().reset({
      name: '',
      icon: '',
      acronym: '',
      price: 0,
      taxInside: 19,
      taxOutside: 7,
      productType: 'PRODUCT',
      status: 'DRAFT',
      bundlePricingMode: 'ROLLUP',
      categoryIds: [],
    })
    this.optionGroups.set([])
    this.loadedMainPrice.set(undefined)
    this.entityId.set('')
    this.externalId.set(null)
    this.collapsedGroups.set(new Set())

    if (!prodId || prodId === 'new') {
      this.isNew.set(true)
      return
    }

    this.isNew.set(false)
    try {
      const p = await this.api.get<any>('products', prodId)
      this.entityId.set(p._id || '')
      this.externalId.set(p.externalId || null)
      this.product.set({
        name: p.name || '',
        icon: p.icon || '',
        acronym: p.acronym || '',
        price: p.price || 0,
        taxInside: p.taxInside ?? 19,
        taxOutside: p.taxOutside ?? 7,
        productType: p.productType || 'PRODUCT',
        status: p.status || 'ACTIVE',
        bundlePricingMode: p.bundlePricingMode || 'ROLLUP',
        categoryIds: Array.isArray(p.categoryIds) ? p.categoryIds : [],
      })
      this.loadedMainPrice.set(typeof p.mainPrice === 'number' ? p.mainPrice : undefined)
      if (Array.isArray(p.optionGroups)) {
        this.optionGroups.set(
          // Was das Formular nicht kennt (pricingMode, uiMode, priceOverride, künftige Felder), bleibt am Objekt und
          // wird beim Speichern wieder mitgeschickt: `optionGroups` ersetzt die Edge-API als Ganzes (core#1461).
          p.optionGroups.map((g: any) => ({
            ...g,
            id: g.id || uuidv7(),
            name: g.name || '',
            minSelections: g.minSelections ?? 0,
            maxSelections: g.maxSelections ?? 1,
            freeQuantity: g.freeQuantity ?? 0,
            options: Array.isArray(g.options)
              ? g.options.map((o: any) => ({
                  ...o,
                  productId: o.productId || '',
                  priceAdjustment: o.priceAdjustment ?? 0,
                  isDefault: o.isDefault ?? false,
                }))
              : [],
          })),
        )
      }
      this.originalHash = objectHash({ ...this.product(), og: this.optionGroups() })
    } catch {
      this.error.set(this.t.instant('PRODUCTS.NOT_FOUND'))
    }
    this.cdr.markForCheck()
  }

  // --- Kategorien ---

  // categoryIds kann historisch die Gruppen-_id ODER die externalId enthalten
  // (Zielkonvention: externalId, categoryIds-Migration 2026-07) — Lesen tolerant,
  // Schreiben immer externalId-bevorzugt.
  private groupKeys(group: { _id: string; externalId?: string | null }): string[] {
    return [group.externalId, group._id].filter(Boolean) as string[]
  }

  isGroupSelected(group: { _id: string; externalId?: string | null }): boolean {
    const keys = this.groupKeys(group)
    return this.product().categoryIds.some(cid => keys.includes(cid))
  }

  toggleCategory(group: { _id: string; externalId?: string | null }, event: Event) {
    const checked = (event.target as HTMLInputElement).checked
    const keys = this.groupKeys(group)
    const rest = this.product().categoryIds.filter(cid => !keys.includes(cid))
    this.productForm.categoryIds().value.set(checked ? [...rest, group.externalId ?? group._id] : rest)
  }

  // --- OptionGroup Mutationen ---

  addGroup() {
    this.optionGroups.update(gs => [
      ...gs,
      {
        id: uuidv7(),
        name: '',
        minSelections: 0,
        maxSelections: 1,
        freeQuantity: 0,
        options: [],
      },
    ])
  }

  removeGroup(groupId: string) {
    this.optionGroups.update(gs => gs.filter(g => g.id !== groupId))
  }

  /** Ersetzt die Optionen einer Gruppe unveraenderlich — das Modell gehoert jetzt `optionGroupsForm`. */
  private updateOptions(groupId: string, change: (options: OptionGroupOption[]) => OptionGroupOption[]) {
    this.optionGroups.update(gs => gs.map(g => (g.id === groupId ? { ...g, options: change(g.options) } : g)))
  }

  addOption(group: OptionGroup) {
    this.updateOptions(group.id, options => [...options, { productId: '', priceAdjustment: 0, isDefault: false }])
  }

  removeOption(group: OptionGroup, index: number) {
    this.updateOptions(group.id, options => options.filter((_, i) => i !== index))
  }

  clearOptions(group: OptionGroup) {
    this.updateOptions(group.id, () => [])
  }

  addProductsByCategory(group: OptionGroup, category: { _id: string; externalId?: string | null }) {
    const existing = new Set(group.options.map(o => o.productId))
    const keys = this.groupKeys(category)
    const newOptions = this.allProducts()
      .filter(p => p.categoryIds.some(cid => keys.includes(cid)) && !existing.has(p._id))
      .map(p => ({ productId: p._id, priceAdjustment: 0, isDefault: false }))
    this.updateOptions(group.id, options => [...options, ...newOptions])
    this.activeCategoryPicker.set(null)
  }

  openCategoryPicker(event: MouseEvent, groupId: string) {
    event.stopPropagation()
    const btn = event.target as HTMLElement
    const rect = btn.getBoundingClientRect()
    const dropdownH = Math.min(this.productGroups().length * 32 + 8, 264) // max-h-64 = 256 + py

    // Passt das Dropdown unter den Button? Sonst darüber anzeigen.
    const spaceBelow = window.innerHeight - rect.bottom
    const top = spaceBelow >= dropdownH ? rect.bottom + 4 : rect.top - dropdownH - 4

    // Links vom Button ausrichten, damit es nicht rechts abgeschnitten wird
    const left = Math.min(rect.left, window.innerWidth - 200)

    this.pickerPos.set({ top, left })
    this.pickerGroup.set(this.optionGroups().find(g => g.id === groupId) ?? null)
    this.activeCategoryPicker.set(groupId)
  }

  async copyGroupsFromProduct(sourceId: string) {
    try {
      const source = await this.api.get<any>('products', sourceId)
      if (!Array.isArray(source.optionGroups) || source.optionGroups.length === 0) {
        return
      }
      // Der Aufpreis der Quelle wandert nicht mit: Das Feld ist nicht mehr sichtbar, die Kasse liest es nicht (core#1459).
      // Preis- und Anzeigemodus gehören zur Gruppe und reisen mit, sonst rechnet die Kopie anders als die Quelle (core#1461).
      const copied: OptionGroup[] = source.optionGroups.map((g: any) => ({
        id: uuidv7(),
        name: g.name || '',
        minSelections: g.minSelections ?? 0,
        maxSelections: g.maxSelections ?? 1,
        freeQuantity: g.freeQuantity ?? 0,
        ...(g.pricingMode ? { pricingMode: g.pricingMode } : {}),
        ...(g.uiMode ? { uiMode: g.uiMode } : {}),
        ...(g.kind ? { kind: g.kind } : {}),
        options: Array.isArray(g.options)
          ? g.options.map((o: any) => ({
              productId: o.productId || '',
              priceAdjustment: 0,
              isDefault: o.isDefault ?? false,
            }))
          : [],
      }))
      this.optionGroups.update(existing => [...existing, ...copied])
    } catch (e) {
      console.error('Fehler beim Kopieren der Options-Gruppen:', e)
    }
    this.showCopyFromPicker.set(false)
    this.copyFromValue.set('')
    this.cdr.markForCheck()
  }

  toggleCollapse(groupId: string) {
    this.collapsedGroups.update(s => {
      const next = new Set(s)
      if (next.has(groupId)) {
        next.delete(groupId)
      } else {
        next.add(groupId)
      }
      return next
    })
  }

  isCollapsed(groupId: string): boolean {
    return this.collapsedGroups().has(groupId)
  }

  /**
   * Beilage und Getränk bucht die Kasse als Komponente zum vollen Preis. „Gratis“ und „Standard“ wertet sie nur im
   * Zweig `extra` aus bzw. nirgends, deshalb sind sie dort ausgeblendet (core#1607). Gespeicherte Werte bleiben im
   * Modell und werden unverändert zurückgeschrieben. Die Art folgt dem Namen, sobald er sich ändert.
   */
  isSlotGroup(group: OptionGroup): boolean {
    return menuOptionGroupKind(group) !== 'extra'
  }

  /** Speichern und danach eine Callback-Aktion ausführen (für dirty-check Dialog) */
  async saveAndContinue(): Promise<boolean> {
    await this.onSave()
    return !this.error()
  }

  /** Änderungen verwerfen (Hash zurücksetzen) */
  discardChanges(): void {
    this.originalHash = objectHash({ ...this.product(), og: this.optionGroups() })
  }

  // --- Speichern ---

  async onSave() {
    if (this.readOnly()) {
      this.error.set(this.t.instant('CLOUD_MANAGED.SAVE_BLOCKED'))
      return
    }
    if (this.productForm.name().invalid() || this.productForm.acronym().invalid()) {
      this.error.set(this.t.instant('PRODUCTS.NAME_ACRONYM_REQUIRED'))
      return
    }
    // Nicht still abbrechen: `saveAndContinue` liest `error()`, sonst navigierte der Dirty-Dialog ohne Speichern weiter.
    if (this.productForm().invalid() || this.optionGroupsForm().invalid()) {
      this.error.set(this.t.instant('PRODUCTS.FORM_INVALID'))
      return
    }
    this.saving.set(true)
    this.error.set(null)

    try {
      const data: any = { ...this.product() }

      // Leeres Icon nicht senden
      if (!data.icon) delete data.icon

      // bundlePricingMode nur bei BUNDLE senden
      if (data.productType !== 'BUNDLE') delete data.bundlePricingMode

      // OptionGroups serialisieren
      const groups = this.optionGroups()
      // Die Schlüssel des Formulars werden aus der Grundlage entfernt und dann wie bisher gesetzt, sonst überlebte ein
      // abgehaktes „Standard“ oder ein auf 0 gesetzter Aufpreis über den geladenen Wert.
      data.optionGroups = groups.map(g => {
        const { id, name, minSelections, maxSelections, freeQuantity, options } = g
        return {
          ...withoutKeys(g, ['id', 'name', 'minSelections', 'maxSelections', 'freeQuantity', 'options']),
          id,
          name,
          minSelections: Number(minSelections) || 0,
          maxSelections: Number(maxSelections) || 1,
          freeQuantity: Number(freeQuantity) || 0,
          options: options
            .filter(o => o.productId)
            .map(o => {
              const { productId, priceAdjustment, isDefault } = o
              return {
                ...withoutKeys(o, ['productId', 'priceAdjustment', 'isDefault']),
                productId,
                ...(Number(priceAdjustment) ? { priceAdjustment: Number(priceAdjustment) } : {}),
                ...(isDefault ? { isDefault: true } : {}),
              }
            }),
        }
      })

      let createdId: string | undefined
      if (this.isNew()) {
        const created = await this.api.create<any>('products', data)
        createdId = created?._id
        // Neues Produkt sofort in die lokale Liste aufnehmen (für Option-Picker)
        this.allProducts.update(list => [
          ...list,
          {
            _id: created._id,
            name: created.name,
            acronym: created.acronym,
            productType: created.productType || 'PRODUCT',
            categoryIds: Array.isArray(created.categoryIds) ? created.categoryIds : [],
            price: created.price,
          },
        ])
      } else {
        await this.api.patch('products', this.id()!, data)
        // Bestehenden Eintrag in der lokalen Liste aktualisieren
        this.allProducts.update(list =>
          list.map(p =>
            p._id === this.id()
              ? {
                  ...p,
                  name: this.product().name,
                  acronym: this.product().acronym,
                  productType: this.product().productType,
                  categoryIds: this.product().categoryIds,
                  price: this.product().price ?? undefined,
                }
              : p,
          ),
        )
      }
      this.originalHash = objectHash({ ...this.product(), og: this.optionGroups() })
      this.savedSuccess.set(true)
      this.cdr.markForCheck()
      // Die Liste öffnet das neue Produkt; sonst stünde das Formular weiter auf „Neu“ mit den alten Werten.
      if (this.panelMode()) this.saved.emit(createdId)
      setTimeout(() => {
        this.savedSuccess.set(false)
        this.cdr.markForCheck()
        if (!this.panelMode()) this.router.navigate(['/products'])
      }, 2000)
    } catch (e: any) {
      this.error.set(formatApiError(e))
      if (getApiErrorCode(e) === 'CLOUD_MANAGED') void this.cloudManaged.refresh()
    }
    this.saving.set(false)
  }

  async onDelete() {
    this.showDeleteConfirm.set(false)
    try {
      await this.api.remove('products', this.id()!)
      this.saved.emit()
      this.closed.emit()
      if (!this.panelMode()) this.router.navigate(['/products'])
    } catch (e: any) {
      this.error.set(formatApiError(e))
      if (getApiErrorCode(e) === 'CLOUD_MANAGED') void this.cloudManaged.refresh()
    }
  }
}
