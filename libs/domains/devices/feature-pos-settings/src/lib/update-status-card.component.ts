import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core'
import { DatePipe } from '@angular/common'
import { TranslateModule } from '@ngx-translate/core'
import { APP_CONFIG } from '@panary/shared/data-access-config'
import { UpdateService, type UpdateErrorKind, type UpdateNetworkCause } from '@panary/shared/data-access-updater'
import { IconComponent } from '@panary/shared/ui-common'
import { UPDATE_CHECK_ALLOWED_ROLES } from '@panary/users/domain'

const ERROR_KEYS: Record<UpdateErrorKind, string> = {
  network: 'SETTINGS.UPDATES_ERROR_NETWORK',
  'release-not-found': 'SETTINGS.UPDATES_ERROR_RELEASE_NOT_FOUND',
  platform: 'SETTINGS.UPDATES_ERROR_PLATFORM',
  signature: 'SETTINGS.UPDATES_ERROR_SIGNATURE',
  install: 'SETTINGS.UPDATES_ERROR_INSTALL',
  unknown: 'SETTINGS.UPDATES_ERROR_UNKNOWN',
}

const CAUSE_KEYS: Record<UpdateNetworkCause, string> = {
  dns: 'SETTINGS.UPDATES_CAUSE_DNS',
  tls: 'SETTINGS.UPDATES_CAUSE_TLS',
  'connect-refused': 'SETTINGS.UPDATES_CAUSE_CONNECT_REFUSED',
  timeout: 'SETTINGS.UPDATES_CAUSE_TIMEOUT',
  proxy: 'SETTINGS.UPDATES_CAUSE_PROXY',
  'http-status': 'SETTINGS.UPDATES_CAUSE_HTTP_STATUS',
  unknown: 'SETTINGS.UPDATES_CAUSE_UNKNOWN',
}

/**
 * Karte „Updates“ im Abschnitt „Info“ der POS-Einstellungen (panary/panary-core#1611).
 *
 * Den Status sieht jeder. „Jetzt nach Updates suchen“ und „Installieren“ gibt es nur für
 * `UPDATE_CHECK_ALLOWED_ROLES`; die Rolle kommt vom Aufrufer (`profileUser().role`, frisch vom Edge), denn
 * `pos_current_user` trägt bewusst keine Rolle (core#608). Ohne Rolle, etwa solange das Profil nicht geladen ist,
 * bleiben die Knöpfe weg und der Status sichtbar. Die Sperre schützt vor versehentlichem Bedienen: Das Update ist
 * signiert, und auf dem Login-Bildschirm darf ohnehin jeder installieren.
 */
@Component({
  selector: 'lib-update-status-card',
  imports: [DatePipe, IconComponent, TranslateModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="bg-surface-elevated rounded-2xl border border-line p-6" data-testid="update-status-card">
      <h3 class="font-bold text-ink flex items-center gap-2 mb-4">
        <lib-icon name="arrows-clockwise" class="text-[1.25rem] text-ink-faint" />
        {{ 'SETTINGS.UPDATES_TITLE' | translate }}
      </h3>
      <div class="space-y-3">
        <div class="flex justify-between items-center py-2 border-b border-line-soft">
          <span class="text-sm text-ink-muted">{{ 'SETTINGS.UPDATES_INSTALLED' | translate }}</span>
          <span class="text-sm font-semibold text-ink font-mono" data-testid="update-installed">{{
            installedVersion()
          }}</span>
        </div>
        <div class="flex justify-between items-center py-2 border-b border-line-soft">
          <span class="text-sm text-ink-muted">{{ 'SETTINGS.UPDATES_LAST_CHECK' | translate }}</span>
          <span class="text-sm font-semibold text-ink text-right" data-testid="update-last-check">
            @if (updates.lastCheckAt(); as at) {
              {{ ago().key | translate: ago().params }} · {{ at | date: 'short' }}
            } @else {
              {{ 'SETTINGS.UPDATES_NEVER' | translate }}
            }
          </span>
        </div>
        <div
          class="flex justify-between items-center py-2"
          [class.border-b]="detail()"
          [class.border-line-soft]="detail()"
        >
          <span class="text-sm text-ink-muted">{{ 'SETTINGS.UPDATES_RESULT' | translate }}</span>
          <span
            class="text-sm font-semibold text-right"
            [class.text-ink]="result() !== 'error' && result() !== 'update-available'"
            [class.text-danger-ink]="result() === 'error'"
            [class.text-accent-ink]="result() === 'update-available'"
            data-testid="update-result"
          >
            @switch (result()) {
              @case ('up-to-date') {
                {{ 'SETTINGS.UPDATES_RESULT_UP_TO_DATE' | translate }}
              }
              @case ('update-available') {
                {{ 'SETTINGS.UPDATES_RESULT_AVAILABLE' | translate: { version: availableVersion() } }}
              }
              @case ('error') {
                @if (causeKey(); as cause) {
                  {{
                    'SETTINGS.UPDATES_RESULT_ERROR_CAUSE'
                      | translate: { kind: errorKindKey() | translate, cause: cause | translate }
                  }}
                } @else {
                  {{ 'SETTINGS.UPDATES_RESULT_ERROR' | translate: { kind: errorKindKey() | translate } }}
                }
              }
              @case ('unsupported') {
                {{ 'SETTINGS.UPDATES_RESULT_UNSUPPORTED' | translate }}
              }
              @default {
                {{ 'SETTINGS.UPDATES_NEVER' | translate }}
              }
            }
          </span>
        </div>
        @if (detail(); as lines) {
          <div class="text-xs text-ink-muted font-mono break-words space-y-1" data-testid="update-error-raw">
            @for (line of lines; track $index) {
              <p>{{ line }}</p>
            }
          </div>
        }
      </div>

      @if (canManage()) {
        <div class="mt-4 flex flex-wrap gap-3" data-testid="update-actions">
          <button
            type="button"
            class="min-h-12 px-5 rounded-xl border border-line bg-surface text-ink font-semibold disabled:opacity-60"
            [disabled]="updates.isChecking() || updates.isDownloading() || result() === 'unsupported'"
            (click)="checkNow()"
          >
            {{ (updates.isChecking() ? 'SETTINGS.UPDATES_CHECKING' : 'SETTINGS.UPDATES_CHECK_NOW') | translate }}
          </button>
          @if (updates.hasUpdate()) {
            <button
              type="button"
              class="min-h-12 px-5 rounded-xl bg-action text-on-action font-semibold disabled:opacity-60"
              [disabled]="updates.isDownloading()"
              (click)="install()"
            >
              @if (updates.isDownloading()) {
                {{ 'SETTINGS.UPDATES_INSTALLING' | translate: { progress: updates.downloadProgress() } }}
              } @else {
                {{ 'SETTINGS.UPDATES_INSTALL' | translate }}
              }
            </button>
          }
        </div>
      }
    </div>
  `,
})
export class UpdateStatusCardComponent {
  /** Systemrolle des angemeldeten Mitarbeiters laut Edge; `null`/`undefined`, solange sie nicht bekannt ist. */
  readonly role = input<string | null | undefined>(null)

  protected readonly updates = inject(UpdateService)
  readonly #appConfig = inject(APP_CONFIG)

  /** Nur bekannte Rollen aus dem Kreis; ohne geladenes Profil gibt es keine Knöpfe. */
  readonly canManage = computed(() => {
    const role = this.role()
    return !!role && UPDATE_CHECK_ALLOWED_ROLES.has(role)
  })

  /** Die Tauri-Version ist maßgeblich (mit ihr vergleicht der Updater), die Build-Konfiguration nur der Rückfall. */
  readonly installedVersion = computed(() => this.updates.installedVersion() ?? this.#appConfig.appVersion)
  readonly result = this.updates.lastResult
  readonly availableVersion = computed(() => this.updates.updateAvailable()?.version ?? '')
  readonly errorKindKey = computed(() => ERROR_KEYS[this.updates.lastError()?.kind ?? 'unknown'])
  /** Ursache eines Netzwerkfehlers laut Rust-Befehl; fehlt, solange er nicht geantwortet hat oder scheitert. */
  readonly causeKey = computed(() => {
    const cause = this.updates.lastError()?.cause
    return cause ? CAUSE_KEYS[cause] : null
  })
  /** Rohmeldung des Updaters, danach die Fehlerkette (von außen nach innen); nur bei einem Fehler. */
  readonly detail = computed(() => {
    const error = this.result() === 'error' ? this.updates.lastError() : null
    return error ? [error.message, ...(error.chain ?? []).slice(1)] : null
  })
  readonly ago = computed(() => agoOf(this.updates.lastCheckAt()))

  checkNow(): void {
    if (!this.canManage()) return
    void this.updates.checkForUpdate()
  }

  install(): void {
    if (!this.canManage()) return
    void this.updates.downloadAndInstall()
  }
}

/** Übersetzungsschlüssel und Zähler für „vor n Minuten“; nie negativ, „gerade eben“ bei einem unlesbaren Wert. */
export function agoOf(iso: string | null): { key: string; params: { count: number } } {
  const ms = iso ? Date.now() - Date.parse(iso) : NaN
  const minutes = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 60_000)) : 0
  if (minutes < 1) return { key: 'SETTINGS.UPDATES_AGO_NOW', params: { count: 0 } }
  if (minutes < 60) return { key: 'SETTINGS.UPDATES_AGO_MINUTES', params: { count: minutes } }
  if (minutes < 60 * 24) return { key: 'SETTINGS.UPDATES_AGO_HOURS', params: { count: Math.floor(minutes / 60) } }
  return { key: 'SETTINGS.UPDATES_AGO_DAYS', params: { count: Math.floor(minutes / (60 * 24)) } }
}
