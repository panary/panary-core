import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { TranslatePipe, TranslateService } from '@ngx-translate/core'
import { EurPipe, IconComponent } from '@panary/shared/ui-common'
import { map } from 'rxjs'

import { ALL_MODIFIERS_GROUP_ID, ingredientGridClass } from './product-customize'
import type { CustomizeModel, CustomizeScope } from './product-customize'

export interface CustomizeOptionEvent {
  groupId: string
  groupName: string
  productId: string
}

/**
 * Anpassen-Panel (#639) in der rechten Spalte des Bestelldialogs.
 *
 * Reine Anzeige: Jede Bedienung geht als Output an den Dialog, der die Zeile ändert
 * und ein neues Modell hereinreicht. Das Panel hält keinen eigenen Zustand — so bleibt
 * es mit dem Warenkorb deckungsgleich, auch wenn die Zeile von außen geändert wird.
 */
@Component({
  selector: 'lib-product-customize-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, EurPipe, TranslatePipe],
  template: `
    @let m = model();
    <section
      class="@container flex h-full min-h-0 flex-col"
      [attr.aria-label]="'ORDER_DIALOG.CUSTOMIZE_ARIA' | translate"
    >
      <!-- Kopf: was angepasst wird und was bisher geändert ist. Kompakt seit #795 — Umschalter neben
           dem Titel statt in eigener Zeile, Zusammenfassung einzeilig; auf niedrigen Kassen fraß der
           Kopf sonst ein Drittel der Spalte. -->
      <header class="flex shrink-0 items-start gap-4 px-4 pb-3">
        <div class="min-w-0">
          <div class="flex items-baseline gap-2">
            <span class="text-[0.625rem] font-semibold uppercase tracking-widest text-ink-faint">{{
              'ORDER_DIALOG.CUSTOMIZE' | translate
            }}</span>
            @if (m.amount > 1 && scopeLocked()) {
              <span
                class="rounded bg-line-soft px-1.5 py-0.5 text-[0.625rem] font-bold text-ink-muted dark:text-ink"
                data-testid="customize-scope-applied"
                >{{
                  'ORDER_DIALOG.CUSTOMIZE_APPLIES_TO' | translate: { count: scope() === 'one' ? 1 : m.amount }
                }}</span
              >
            }
          </div>
          <h2 class="truncate text-lg font-bold leading-tight text-ink">{{ m.name }}</h2>
          <p
            class="truncate text-sm text-ink-muted"
            data-testid="customize-summary"
            [attr.title]="summaryText() || null"
          >
            {{ summaryText() || ('ORDER_DIALOG.CUSTOMIZE_UNCHANGED' | translate) }}
          </p>
        </div>
        <!-- Umschalter (#699): Die Zeile hat mehrere Stück — gilt die Anpassung für eines (es wird
             abgespalten) oder für alle? Nach der ersten Änderung fest. -->
        @if (m.amount > 1 && !scopeLocked()) {
          <div
            class="inline-flex shrink-0 overflow-hidden rounded-xl border border-line"
            role="radiogroup"
            [attr.aria-label]="'ORDER_DIALOG.CUSTOMIZE_SCOPE_ARIA' | translate"
          >
            <button
              type="button"
              role="radio"
              data-testid="customize-scope-one"
              class="pnry-touch min-h-12 px-4 text-sm font-semibold transition-colors"
              [class]="
                scope() === 'one'
                  ? 'bg-teal-100 text-teal-800 dark:bg-teal-900/50 dark:text-teal-200'
                  : 'bg-surface-elevated text-ink-muted dark:text-ink'
              "
              [attr.aria-checked]="scope() === 'one'"
              (click)="scopeChanged.emit('one')"
            >
              {{ 'ORDER_DIALOG.CUSTOMIZE_SCOPE_ONE' | translate }}
            </button>
            <button
              type="button"
              role="radio"
              data-testid="customize-scope-all"
              class="pnry-touch min-h-12 border-l border-line px-4 text-sm font-semibold transition-colors"
              [class]="
                scope() === 'all'
                  ? 'bg-teal-100 text-teal-800 dark:bg-teal-900/50 dark:text-teal-200'
                  : 'bg-surface-elevated text-ink-muted dark:text-ink'
              "
              [attr.aria-checked]="scope() === 'all'"
              (click)="scopeChanged.emit('all')"
            >
              {{ 'ORDER_DIALOG.CUSTOMIZE_SCOPE_ALL' | translate: { count: m.amount } }}
            </button>
          </div>
        }
      </header>

      <div class="flex min-h-0 flex-1 flex-col px-4 pb-4">
        @if (m.ingredients.length > 0) {
          <!-- Höhe (core#1584): Mit Optionsgruppen darunter höchstens 60 % (drei Reihen auch mit zweizeiligen,
               abgewählten Tasten), sonst die ganze Spalte. „Alle Extras" blendet Gruppen ein — dann gilt die Grenze. -->
          <section
            class="mb-5 overflow-y-auto"
            [class]="m.groups.length > 0 ? 'max-h-[60%] shrink-0' : 'min-h-0'"
            aria-labelledby="customize-ingredients"
          >
            <div class="mb-2 flex items-baseline justify-between">
              <h3 id="customize-ingredients" class="text-xs font-bold uppercase tracking-wider text-ink">
                {{ 'ORDER_DIALOG.CUSTOMIZE_INGREDIENTS' | translate }}
              </h3>
              <span class="text-[0.6875rem] text-ink-faint">{{
                'ORDER_DIALOG.CUSTOMIZE_INGREDIENTS_HINT' | translate
              }}</span>
            </div>
            <!-- 2 bis 3 feste Spalten nach Zahl der Zutaten statt breitenabhängiger Auto-Spalten (core#1584): Die Spaltenzahl hing nur
                 an der Breite, auf 1920×1080 standen neun Tasten nebeneinander und die Namen waren abgeschnitten. -->
            <div class="grid max-w-[56rem] gap-2" [class]="ingredientGridClass(m.ingredients.length)">
              @for (ingredient of m.ingredients; track ingredient.externalId) {
                <button
                  type="button"
                  class="pnry-touch-primary flex items-center gap-2 rounded-xl border-2 px-3 py-2 text-left text-base font-semibold transition-all active:scale-95"
                  [attr.title]="ingredient.name"
                  [class]="
                    ingredient.removed
                      ? 'border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300'
                      : 'border-line bg-surface-elevated text-ink'
                  "
                  [attr.aria-pressed]="!ingredient.removed"
                  (click)="ingredientToggled.emit(ingredient.externalId)"
                >
                  <lib-icon
                    [name]="ingredient.removed ? 'prohibit' : 'check-circle'"
                    class="shrink-0 !text-[1.25rem]"
                    aria-hidden="true"
                  />
                  <span class="flex min-w-0 flex-col leading-tight">
                    <span [class.line-through]="ingredient.removed" class="line-clamp-2 break-words">{{
                      ingredient.name
                    }}</span>
                    @if (ingredient.removed) {
                      <span class="text-[0.6875rem] font-bold uppercase tracking-wide">
                        {{ 'ORDER_DIALOG.WITHOUT' | translate }}
                        @if (ingredient.priceAdjustment !== 0) {
                          · {{ ingredient.priceAdjustment | eur }}
                        }
                      </span>
                    }
                  </span>
                </button>
              }
            </div>
          </section>
        }

        <!-- Extras als gleichmäßiges Raster (core#909): je Gruppe eine Überschrift über die volle Breite, darunter
             Karten in gleich breiten Spalten. Alle Gruppen teilen dieselbe Spaltenbreite, also dieselbe Spaltenzahl;
             gescrollt wird senkrecht. Die Spalten-Liste aus #795 füllte die erste Spalte bis unten und setzte den
             Rest rechts daneben — das las sich als Liste neben einem Raster (MacBook-Test von pos-v26.10.25). -->
        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-testid="customize-extras">
          <!-- Leerzustand (#1085): Ein Produkt ohne abwählbare Zutat und ohne Extras bekam bis dahin ein
               altes Raster mit ABBRUCH statt dieses Sheets. -->
          @if (m.empty) {
            <div
              class="flex h-full min-h-32 flex-col items-center justify-center gap-2 px-6 text-center"
              data-testid="customize-empty"
            >
              <lib-icon name="sliders-horizontal" class="!text-[2rem] text-ink-faint" aria-hidden="true" />
              <p class="text-base font-semibold text-ink">
                {{
                  (m.showingAllModifiers ? 'ORDER_DIALOG.CUSTOMIZE_EMPTY_CATALOG' : 'ORDER_DIALOG.CUSTOMIZE_EMPTY')
                    | translate
                }}
              </p>
              @if (!m.showingAllModifiers) {
                <p class="max-w-sm text-sm text-ink-muted">
                  {{ 'ORDER_DIALOG.CUSTOMIZE_EMPTY_HINT' | translate }}
                </p>
              }
            </div>
          }
          <div class="flex flex-col gap-5">
            @for (group of m.groups; track group.id) {
              <section [attr.aria-labelledby]="'customize-group-' + group.id">
                <div class="mb-2 flex items-baseline justify-between gap-2">
                  <h3 [id]="'customize-group-' + group.id" class="text-xs font-bold uppercase tracking-wider text-ink">
                    {{
                      group.id === allModifiersGroupId ? ('ORDER_DIALOG.CUSTOMIZE_ALL_EXTRAS' | translate) : group.name
                    }}
                  </h3>
                  <span
                    class="rounded px-1.5 py-0.5 text-[0.6875rem] font-semibold"
                    [class]="
                      group.missing > 0
                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                        : 'text-ink-faint'
                    "
                  >
                    @if (group.missing > 0) {
                      {{ 'ORDER_DIALOG.CUSTOMIZE_REQUIRED_MISSING' | translate: { count: group.missing } }}
                    } @else if (group.maxSelections !== null) {
                      {{ group.selected }} / {{ group.maxSelections }}
                    } @else {
                      {{ 'ORDER_DIALOG.CUSTOMIZE_OPTIONAL' | translate }}
                    }
                  </span>
                </div>
                <!-- Karten statt einer Zeile über die ganze Spaltenbreite (#795): Auf breiten Kassen stand
                 −/+ sonst eine Handbreit vom Namen entfernt. -->
                <ul class="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-2">
                  @for (option of group.options; track option.productId) {
                    <li
                      class="flex min-h-14 items-center gap-2 rounded-xl border bg-surface-elevated py-1 pl-3 pr-1"
                      [class]="option.amount > 0 ? 'border-teal-300 dark:border-teal-700' : 'border-line'"
                    >
                      <span class="flex min-w-0 flex-1 flex-col leading-tight">
                        <span
                          class="truncate text-sm font-semibold text-ink"
                          [class.text-teal-700]="option.amount > 0"
                          >{{ option.name }}</span
                        >
                        @if (!option.isModifier) {
                          <span class="flex items-center gap-1 text-[0.6875rem] text-amber-700 dark:text-amber-400">
                            <lib-icon name="warning" class="!text-[0.875rem]" aria-hidden="true" />
                            {{ 'ORDER_DIALOG.CUSTOMIZE_NOT_EXTRA' | translate }}
                          </span>
                        } @else if (option.price > 0) {
                          <span class="text-xs text-ink-muted">+{{ option.price | eur }}</span>
                        }
                      </span>
                      <button
                        type="button"
                        class="pnry-touch flex h-12 w-12 items-center justify-center rounded-xl border border-line-strong text-ink-muted dark:text-ink transition-all active:scale-95 disabled:opacity-30"
                        [disabled]="option.amount === 0"
                        [attr.aria-label]="'ORDER_DIALOG.CUSTOMIZE_REMOVE_ARIA' | translate: { name: option.name }"
                        (click)="
                          optionDecreased.emit({
                            groupId: group.id,
                            groupName: group.name,
                            productId: option.productId,
                          })
                        "
                      >
                        <lib-icon name="minus" aria-hidden="true" />
                      </button>
                      <span
                        class="w-6 text-center text-base font-bold tabular-nums text-ink"
                        [attr.aria-label]="'ORDER_DIALOG.CUSTOMIZE_QUANTITY_ARIA' | translate: { name: option.name }"
                        >{{ option.amount }}</span
                      >
                      <button
                        type="button"
                        class="pnry-touch flex h-12 w-12 items-center justify-center rounded-xl border-2 border-teal-200 bg-teal-50 text-teal-700 transition-all active:scale-95 disabled:opacity-30 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-300"
                        [disabled]="group.full || !option.isModifier"
                        [attr.aria-label]="'ORDER_DIALOG.CUSTOMIZE_ADD_ARIA' | translate: { name: option.name }"
                        (click)="
                          optionIncreased.emit({
                            groupId: group.id,
                            groupName: group.name,
                            productId: option.productId,
                          })
                        "
                      >
                        <lib-icon name="plus" aria-hidden="true" />
                      </button>
                    </li>
                  }
                </ul>
              </section>
            }
          </div>
        </div>
      </div>

      <!-- Fußleiste: immer sichtbar, Abbrechen verwirft die Änderungen seit dem Öffnen -->
      <!-- Fußleiste: unter 42rem Panelbreite werden die Nebentasten quadratisch wie die mittlere
           Funktionsleiste (#795) — mit „Herauslösen" brachen vier breite Tasten sonst um. „Fertig"
           bleibt breit und füllt den Rest. Container-Query, weil die Panelbreite zählt, nicht die
           des Fensters. -->
      <footer class="flex shrink-0 items-stretch gap-2 border-t border-line px-4 pt-3">
        <button
          type="button"
          class="pnry-touch flex h-14 w-16 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-center text-[0.5625rem] font-bold uppercase leading-tight active:scale-95 @2xl:w-auto @2xl:tracking-wide @2xl:flex-row @2xl:gap-2 @2xl:px-4 @2xl:text-xs border-2 border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
          (click)="cancelled.emit()"
        >
          <lib-icon name="x" class="!text-[1.25rem]" aria-hidden="true" />
          {{ 'COMMON.CANCEL' | translate }}
        </button>
        <button
          type="button"
          data-testid="customize-all-modifiers"
          class="pnry-touch flex h-14 w-16 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-center text-[0.5625rem] font-bold uppercase leading-tight active:scale-95 @2xl:w-auto @2xl:tracking-wide @2xl:flex-row @2xl:gap-2 @2xl:px-4 @2xl:text-xs"
          [class]="
            m.showingAllModifiers
              ? 'border-2 border-teal-400 bg-teal-100 text-teal-800 dark:border-teal-700 dark:bg-teal-900/50 dark:text-teal-200'
              : 'border border-line text-ink-muted dark:text-ink'
          "
          [attr.aria-pressed]="m.showingAllModifiers"
          (click)="showAllModifiers.emit()"
        >
          <lib-icon name="squares-four" class="!text-[1.25rem]" aria-hidden="true" />
          <span class="@2xl:hidden">{{ 'ORDER_DIALOG.CUSTOMIZE_EXTRAS' | translate }}</span>
          <span class="hidden @2xl:inline">{{ 'ORDER_DIALOG.CUSTOMIZE_ALL_EXTRAS' | translate }}</span>
        </button>
        <!-- Nur an einer Position in einer Kombination (#795): löst so viele Stück, wie der
             Multiplikator zeigt — die Zahl steht deshalb auf der Taste. -->
        @if (releaseCount(); as count) {
          <button
            type="button"
            data-testid="customize-release"
            class="pnry-touch flex h-14 w-16 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-center text-[0.5625rem] font-bold uppercase leading-tight active:scale-95 @2xl:w-auto @2xl:tracking-wide @2xl:flex-row @2xl:gap-2 @2xl:px-4 @2xl:text-xs border-2 border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
            (click)="released.emit()"
          >
            <lib-icon name="arrows-split" class="!text-[1.25rem]" aria-hidden="true" />
            <!-- „1 herauslösen" passt nicht in 64 px — kompakt reicht „1 lösen" -->
            <span class="@2xl:hidden">{{ 'ORDER_DIALOG.CUSTOMIZE_RELEASE_SHORT' | translate: { count } }}</span>
            <span class="hidden @2xl:inline">{{ 'ORDER_DIALOG.CUSTOMIZE_RELEASE' | translate: { count } }}</span>
          </button>
        }
        <button
          type="button"
          class="pnry-touch ml-auto flex h-14 min-w-16 max-w-[14rem] flex-1 flex-col items-center justify-center gap-0.5 rounded-xl border-2 border-teal-400 bg-teal-100 px-1 text-center text-[0.625rem] font-bold uppercase leading-tight text-teal-800 @2xl:tracking-wide active:scale-95 disabled:border-line disabled:bg-line-soft disabled:text-ink-faint @2xl:min-w-[10rem] @2xl:max-w-none @2xl:flex-none @2xl:flex-row @2xl:gap-2 @2xl:px-5 @2xl:text-sm dark:border-teal-700 dark:bg-teal-900/50 dark:text-teal-200"
          [disabled]="!m.canFinish"
          (click)="finished.emit()"
        >
          <lib-icon name="check" class="!text-[1.25rem]" aria-hidden="true" />
          @if (missingTotal() > 0) {
            {{ 'ORDER_DIALOG.CUSTOMIZE_PICK_MISSING' | translate: { count: missingTotal() } }}
          } @else {
            {{ 'ORDER_DIALOG.CUSTOMIZE_DONE' | translate }}
          }
        </button>
      </footer>
    </section>
  `,
})
export class ProductCustomizePanelComponent {
  readonly model = input.required<CustomizeModel>()
  /** Gilt die Anpassung für ein Stück oder alle der Zeile (#699)? */
  readonly scope = input<CustomizeScope>('all')
  /** Nach der ersten Änderung fest — der Kopf zeigt dann nur noch, wofür sie gilt. */
  readonly scopeLocked = input(false)
  /** Wie viele Stück „Herauslösen" an einer Kombinations-Position nimmt, sonst `null` — dann keine Taste (#795). */
  readonly releaseCount = input<number | null>(null)

  readonly ingredientToggled = output<string>()
  readonly optionIncreased = output<CustomizeOptionEvent>()
  readonly optionDecreased = output<CustomizeOptionEvent>()
  readonly finished = output<void>()
  readonly cancelled = output<void>()
  readonly showAllModifiers = output<void>()
  readonly scopeChanged = output<CustomizeScope>()
  readonly released = output<void>()

  readonly ingredientGridClass = ingredientGridClass
  readonly allModifiersGroupId = ALL_MODIFIERS_GROUP_ID

  readonly #translate = inject(TranslateService)
  /** Hängt `summaryText` an die Sprache: Ein Wechsel (Einstellungen) soll die Zusammenfassung mitnehmen. */
  readonly #lang = toSignal(this.#translate.onLangChange.pipe(map(event => event.lang)), {
    initialValue: this.#translate.getCurrentLang(),
  })

  /** Wie viele Pflichtauswahlen insgesamt noch fehlen. */
  readonly missingTotal = computed(() => this.model().groups.reduce((sum, group) => sum + group.missing, 0))

  /**
   * Zusammenfassung als Text in der Sprache des Geräts. Das Modell liefert nur Teile (core#1585); der Text entsteht
   * hier, weil er auch das `title`-Attribut speist und deshalb eine Zeichenkette sein muss.
   */
  readonly summaryText = computed(() => {
    this.#lang()
    return this.model()
      .summary.map(part =>
        part.kind === 'removed'
          ? this.#translate.instant('ORDER_DIALOG.CUSTOMIZE_SUMMARY_WITHOUT', { name: part.name })
          : part.amount > 1
            ? this.#translate.instant('ORDER_DIALOG.CUSTOMIZE_SUMMARY_EXTRA', { count: part.amount, name: part.name })
            : part.name,
      )
      .join(' · ')
  })
}
