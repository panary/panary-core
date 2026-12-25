import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
  OnInit,
} from '@angular/core'
import { NgTemplateOutlet } from '@angular/common'
import { applyWhen, form, FormField, max, maxLength, min, pattern, required } from '@angular/forms/signals'
import { ActivatedRoute, Router, RouterLink } from '@angular/router'
import { TranslateModule } from '@ngx-translate/core'
import { ConnectionService } from '@panary/shared/data-access'
import { ApiService } from '../../core/api.service'
import { formatApiError } from '../../core/error-helper'
import { ConfirmDialogComponent } from '../../core/confirm-dialog'
import type { BootstrapFailure } from '@panary/cloud-connection/domain'
import { explainBootstrapFailure } from './bootstrap-failure-guidance'
import { explainConnectionLost } from './connection-lost-guidance'
import { SyncHistoryComponent } from './sync-history'
import { AdminIconComponent } from '../../shared/icon/icon'
import { BootstrapReportsComponent } from './bootstrap-reports'

type PairingStatus = 'disconnected' | 'pairing' | 'connected' | 'error'

type InitialDirection = 'bootstrap-edge-to-cloud' | 'pull-cloud-to-edge' | 'merge-by-external-id'

type BootstrapStatus = 'idle' | 'in-progress' | 'done' | 'failed'

type SyncMode = 'auto' | 'scheduled' | 'manual' | 'disabled'

interface SyncSchedule {
  times: string[]
  timezone: string
}

type WizardStep = 'input' | 'preflight-result' | 'user-selection' | 'progress'

// Tabs sind nur im Connected-State sichtbar — der Wizard belegt im
// Disconnected-/Pairing-/Error-State den ganzen Bildschirm. URL-Query-Param
// `?tab=history` aktiviert direkt den History-Tab (Deep-Linking).
type ConnectionTab = 'connection' | 'history' | 'reports'

interface EdgeUserOption {
  _id: string
  loginname: string
  firstName?: string
  lastName?: string
  email?: string
  role: string
  blocked: boolean
  blockedReason?: string
}

// Cloud blockiert diese Rollen serverseitig im Edge→Cloud-Push und der
// Edge-Bootstrap-Runner filtert sie zusaetzlich vor dem Push (Defense in
// Depth). Im UI deaktivieren wir die Auswahl, um dem Admin zu signalisieren,
// dass diese User ohnehin nicht synchronisiert werden — gleiche Liste wie
// `SYNC_PUSH_BLOCKED_USER_ROLES` in @panary/users/domain.
const isCloudManagedRole = (role: string): boolean => {
  // platform:*-Praefix faengt auch zukuenftige Subrollen mit ab.
  if (role.startsWith('platform:')) return true
  return role === 'tenant:owner'
}

interface MasterDataInventory {
  products: number
  productGroups: number
  users: number
  corporateCustomers: number
  customers: number
}

interface PreflightSnapshot {
  cloudTenantId: string
  cloudTenantName: string
  cloudLocationId?: string
  cloudInventory: MasterDataInventory
  edgeInventory: MasterDataInventory
  suggestedDirection: InitialDirection
  requiresTenantIdRestamp: boolean
}

interface CloudConnectionInfo {
  _id: string
  cloudUrl: string
  pairingStatus: PairingStatus
  connectedAt?: string
  lastSyncAt?: string
  syncEnabled: boolean
  errorMessage?: string
  /** Warum die Cloud die Verbindung getrennt hat (`edge-revoked`, `token-expired`, `unauthorized`); sonst leer. */
  tokenErrorReason?: string | null
  lastTokenErrorAt?: string | null
  edgeName?: string
  cloudEdgeId?: string
  initialDirection?: InitialDirection
  bootstrapStatus?: BootstrapStatus
  bootstrapError?: string
  bootstrapFailure?: BootstrapFailure | null
  preflightSnapshot?: PreflightSnapshot
  syncMode?: SyncMode
  syncIntervalSec?: number
  syncSchedule?: SyncSchedule
  lastClockSkewMs?: number
}

interface PreflightResult {
  cloudTenantId: string
  cloudTenantName: string
  cloudLocationId?: string
  cloudInventory: MasterDataInventory
  edgeInventory: MasterDataInventory
  suggestedDirection: InitialDirection
  requiresTenantIdRestamp: boolean
}

const DEFAULT_CLOUD_URL = 'https://api.panary.cloud'
const SYNC_MODE_OPTIONS: { value: SyncMode; label: string; description: string }[] = [
  { value: 'auto', label: 'Automatisch', description: 'Sync laeuft regelmaessig im Hintergrund' },
  { value: 'scheduled', label: 'Zeitplan', description: 'Sync zu festen Uhrzeiten (z. B. nach Feierabend)' },
  { value: 'manual', label: 'Nur manuell', description: 'Sync nur auf Knopfdruck' },
  { value: 'disabled', label: 'Deaktiviert', description: 'Kein Datenaustausch — Edge sammelt nur lokal' },
]

// Muss `syncScheduleSchema.times` in @panary/cloud-connection/domain entsprechen.
const SCHEDULE_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/
const DEFAULT_SCHEDULE_TIME = '22:00'
// Muss SYNC_INTERVAL_MIN_SEC/SYNC_INTERVAL_MAX_SEC in @panary/cloud-connection/domain entsprechen.
const SYNC_INTERVAL_MIN_SEC = 60
const SYNC_INTERVAL_MAX_SEC = 3600
const PAIRING_CODE_PATTERN = /^\d{6}$/

const LOCAL_TIMEZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin'
  } catch {
    return 'Europe/Berlin'
  }
})()

// `Intl.supportedValuesOf` ist ES2022. Defensiv, weil die Liste sonst leer waere
// und der Zeitplan-Modus erneut unkonfigurierbar — genau der Zustand, den
// dieser Bildschirm beheben soll.
const TIMEZONE_OPTIONS: string[] = (() => {
  const fallback = [LOCAL_TIMEZONE, 'Europe/Berlin', 'Europe/Vienna', 'Europe/Zurich', 'UTC']
  let values: string[] | undefined
  try {
    values = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone')
  } catch {
    values = undefined
  }
  const list = values?.length ? values : fallback
  return list.includes(LOCAL_TIMEZONE) ? list : [LOCAL_TIMEZONE, ...list]
})()

const directionLabel = (dir: InitialDirection): string => {
  switch (dir) {
    case 'bootstrap-edge-to-cloud':
      return 'Lokale Daten in die Cloud schieben'
    case 'pull-cloud-to-edge':
      return 'Cloud-Daten lokal uebernehmen (lokale Daten gehen verloren)'
    case 'merge-by-external-id':
      return 'Per externalId zusammenfuehren — Konflikte werden im Edge-Admin geprueft'
  }
}

@Component({
  selector: 'app-cloud-connection',
  standalone: true,
  imports: [
    FormField,
    NgTemplateOutlet,
    RouterLink,
    ConfirmDialogComponent,
    TranslateModule,
    SyncHistoryComponent,
    BootstrapReportsComponent,
    AdminIconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Escape schliesst das ⋯-Menue der Sync-Aktionen unabhaengig davon, wo der Fokus liegt
  // (Muster shared/language-picker.ts). Am Element gebunden griff es nur mit Fokus im Menue.
  host: { '(document:keydown.escape)': 'syncMenuOpen.set(false)' },
  template: `
    <!-- Lesebreite nur fuer den Verbindungs-Tab; die Tabellen-Tabs (Historie, Reports)
         brauchen die Seitenbreite, sonst wird die Status-Spalte abgeschnitten. -->
    <div
      class="p-6 space-y-4 h-full overflow-y-auto"
      [class.max-w-3xl]="activeTab() === 'connection'"
      [class.max-w-7xl]="activeTab() !== 'connection'"
    >
      <div>
        <h1 class="text-xl font-bold tracking-tight">{{ 'CLOUD.TITLE' | translate }}</h1>
        <p class="text-ink-muted text-sm mt-1.5 leading-relaxed">
          {{ 'CLOUD.DESCRIPTION' | translate }}
        </p>
      </div>

      @if (loading()) {
        <div class="flex items-center gap-3 py-12 justify-center">
          <span class="w-5 h-5 border-2 border-line-strong border-t-ink rounded-full animate-spin"></span>
          <span class="text-ink-faint text-sm">{{ 'CLOUD.LOADING_STATUS' | translate }}</span>
        </div>
      } @else {
        @switch (connectionState()) {
          <!-- DISCONNECTED — Wizard-Flow -->
          @case ('disconnected') {
            @switch (wizardStep()) {
              @case ('input') {
                <div class="space-y-5">
                  <!-- Grund der Trennung (core#1699): Die Cloud hat den Edge-Token abgelehnt, der Edge steht seitdem auf
                       "getrennt". Ohne diesen Kasten sähe die Seite aus wie bei einem Edge, der nie gekoppelt war. -->
                  @if (connectionLost(); as lost) {
                    <div
                      class="bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900/50 rounded-xl p-4 space-y-1.5"
                      data-testid="connection-lost"
                      role="alert"
                    >
                      <div class="flex items-center gap-3">
                        <div class="w-3 h-3 rounded-full bg-red-500"></div>
                        <span class="text-sm text-red-700 dark:text-red-400 font-medium">{{ lost.headline }}</span>
                      </div>
                      <div class="pl-6 space-y-1">
                        <p class="text-sm text-ink">{{ lost.detail }}</p>
                        <p class="text-xs text-ink-muted">{{ lost.steps }}</p>
                        <p class="text-[11px] font-mono text-ink-faint">
                          @if (lost.detectedAtLabel) {
                            Festgestellt: {{ lost.detectedAtLabel }} ·
                          }
                          Code: {{ lost.code }}
                        </p>
                      </div>
                    </div>
                  }
                  <div class="space-y-1.5">
                    <label for="pairingCode" class="text-xs font-medium text-ink-muted uppercase tracking-wider">
                      {{ 'CLOUD.PAIRING_CODE' | translate }}
                    </label>
                    <input
                      id="pairingCode"
                      [formField]="pairingForm.pairingCode"
                      type="text"
                      inputmode="numeric"
                      placeholder="000000"
                      class="w-full bg-surface-input border border-line-soft rounded-xl p-4
                             font-mono text-2xl text-center tracking-[0.5em]"
                    />
                  </div>
                  <div class="grid grid-cols-2 gap-3">
                    <div class="space-y-1">
                      <label for="cloudUrl" class="text-xs font-medium text-ink-muted uppercase tracking-wider">
                        {{ 'CLOUD.CLOUD_URL' | translate }}
                      </label>
                      <input
                        id="cloudUrl"
                        [formField]="pairingForm.cloudUrl"
                        type="url"
                        class="w-full bg-surface-input border border-line-soft rounded-lg p-3
                               font-mono text-xs"
                      />
                    </div>
                    <div class="space-y-1">
                      <label for="edgeName" class="text-xs font-medium text-ink-muted uppercase tracking-wider">
                        {{ 'CLOUD.EDGE_NAME' | translate }}
                      </label>
                      <input
                        id="edgeName"
                        [formField]="pairingForm.edgeName"
                        type="text"
                        placeholder="Hauptstandort"
                        class="w-full bg-surface-input border border-line-soft rounded-lg p-3 text-sm"
                      />
                    </div>
                  </div>

                  @if (errors().length > 0) {
                    <div
                      class="bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/50 rounded-lg p-4 space-y-1"
                    >
                      @for (err of errors(); track err) {
                        <p class="text-red-500 dark:text-red-400 text-sm">✕ {{ err }}</p>
                      }
                    </div>
                  }

                  <div class="flex items-center gap-3">
                    <button
                      (click)="onRunPreflight()"
                      [disabled]="preflighting() || pairingForm().invalid()"
                      class="bg-ink text-surface-panel font-bold px-6 py-3 rounded-xl text-sm"
                    >
                      @if (preflighting()) {
                        <span class="inline-flex items-center gap-2">
                          <span
                            class="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"
                          ></span>
                          Pruefe Cloud …
                        </span>
                      } @else {
                        Mit Cloud verbinden
                      }
                    </button>
                  </div>
                </div>
              }

              @case ('preflight-result') {
                @if (preflightResult(); as pf) {
                  <div class="space-y-5">
                    <div
                      class="bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-900/50 rounded-xl p-4"
                    >
                      <p class="text-sm text-blue-700 dark:text-blue-300">
                        @if (pf.cloudTenantName) {
                          Cloud-Tenant: <span class="font-medium">{{ pf.cloudTenantName }}</span>
                        } @else {
                          Cloud-Tenant: <span class="font-mono text-xs">{{ pf.cloudTenantId || '—' }}</span>
                        }
                      </p>
                      @if (pf.cloudTenantName && pf.cloudTenantId) {
                        <p class="text-xs text-blue-600/80 dark:text-blue-400/70 font-mono mt-1">
                          {{ pf.cloudTenantId }}
                        </p>
                      }
                      @if (pf.requiresTenantIdRestamp) {
                        <p class="text-xs text-amber-700 dark:text-amber-400 mt-2">
                          ⚠ Hinweis: Lokale tenantId weicht ab — beim Bootstrap wird ein DB-Backup angelegt und alle
                          lokalen Records auf die Cloud-tenantId umgestempelt.
                        </p>
                      }
                    </div>

                    @if (pf.edgeInventory && pf.cloudInventory) {
                      <div class="grid grid-cols-2 gap-3">
                        <div class="bg-surface-input border border-line-soft rounded-xl p-4">
                          <p class="text-xs uppercase tracking-wider text-ink-muted mb-2">Edge (lokal)</p>
                          <table class="w-full text-sm">
                            <tbody>
                              <tr>
                                <td class="text-ink-muted">Produkte</td>
                                <td class="text-right font-mono">{{ pf.edgeInventory.products }}</td>
                              </tr>
                              <tr>
                                <td class="text-ink-muted">Produktgruppen</td>
                                <td class="text-right font-mono">{{ pf.edgeInventory.productGroups }}</td>
                              </tr>
                              <tr>
                                <td class="text-ink-muted">Personal</td>
                                <td class="text-right font-mono">{{ pf.edgeInventory.users }}</td>
                              </tr>
                              <tr>
                                <td class="text-ink-muted">Firmenkunden</td>
                                <td class="text-right font-mono">{{ pf.edgeInventory.corporateCustomers }}</td>
                              </tr>
                              <tr>
                                <td class="text-ink-muted">Kunden</td>
                                <td class="text-right font-mono">{{ pf.edgeInventory.customers }}</td>
                              </tr>
                            </tbody>
                          </table>
                        </div>
                        <div class="bg-surface-input border border-line-soft rounded-xl p-4">
                          <p class="text-xs uppercase tracking-wider text-ink-muted mb-2">Cloud</p>
                          <table class="w-full text-sm">
                            <tbody>
                              <tr>
                                <td class="text-ink-muted">Produkte</td>
                                <td class="text-right font-mono">{{ pf.cloudInventory.products }}</td>
                              </tr>
                              <tr>
                                <td class="text-ink-muted">Produktgruppen</td>
                                <td class="text-right font-mono">{{ pf.cloudInventory.productGroups }}</td>
                              </tr>
                              <tr>
                                <td class="text-ink-muted">Personal</td>
                                <td class="text-right font-mono">{{ pf.cloudInventory.users }}</td>
                              </tr>
                              <tr>
                                <td class="text-ink-muted">Firmenkunden</td>
                                <td class="text-right font-mono">{{ pf.cloudInventory.corporateCustomers }}</td>
                              </tr>
                              <tr>
                                <td class="text-ink-muted">Kunden</td>
                                <td class="text-right font-mono">{{ pf.cloudInventory.customers }}</td>
                              </tr>
                            </tbody>
                          </table>
                        </div>
                      </div>
                    } @else {
                      <div class="bg-amber-50 dark:bg-amber-950/20 border border-amber-200 rounded-xl p-4">
                        <p class="text-sm text-amber-800 dark:text-amber-300">
                          ⚠ Inventardaten konnten nicht geladen werden. Die Cloud antwortet, aber liefert keinen
                          Bestandsvergleich — Bootstrap ist trotzdem moeglich. Empfohlene Sync-Richtung:
                          <span class="font-medium">{{ pf.suggestedDirection }}</span>.
                        </p>
                      </div>
                    }

                    <div class="space-y-2">
                      <p class="text-xs font-medium text-ink-muted uppercase tracking-wider">Initiale Sync-Richtung</p>
                      @for (opt of directionOptions(); track opt.value) {
                        <label
                          class="flex items-start gap-3 p-3 border border-line-soft rounded-lg
                                       hover:bg-surface-elevated dark:hover:bg-surface-bg/30"
                          [class.cursor-pointer]="!opt.disabled"
                          [class.cursor-not-allowed]="opt.disabled"
                          [class.opacity-50]="opt.disabled"
                          [class.ring-2]="selectedDirection() === opt.value"
                          [class.ring-ink]="selectedDirection() === opt.value"
                        >
                          <input
                            type="radio"
                            name="direction"
                            [value]="opt.value"
                            [checked]="selectedDirection() === opt.value"
                            [disabled]="opt.disabled"
                            (change)="selectedDirection.set(opt.value)"
                            class="mt-1"
                          />
                          <div>
                            <p class="text-sm font-medium">{{ opt.label }}</p>
                            <p class="text-xs text-ink-muted">{{ opt.description }}</p>
                            @if (opt.disabledReason) {
                              <p class="text-xs text-amber-700 dark:text-amber-400 mt-1">⚠ {{ opt.disabledReason }}</p>
                            }
                            @if (pf.suggestedDirection === opt.value && !opt.disabled) {
                              <span class="inline-block mt-1 text-[10px] uppercase font-bold text-emerald-600"
                                >Empfehlung</span
                              >
                            }
                          </div>
                        </label>
                      }
                    </div>

                    @if (selectedDirection() === 'pull-cloud-to-edge') {
                      <label
                        class="flex items-start gap-2 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 rounded-lg p-3 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          [checked]="confirmDataLoss()"
                          (change)="confirmDataLoss.set(!confirmDataLoss())"
                          class="mt-1"
                        />
                        <span class="text-sm text-amber-800 dark:text-amber-300">
                          Ich verstehe, dass alle lokalen Stammdaten durch Cloud-Daten ersetzt werden.
                        </span>
                      </label>
                      <p class="text-xs text-ink-muted -mt-2 ml-1">
                        Vor dem Pull wird automatisch ein vollstaendiges DB-Backup unter
                        <code class="text-[11px]">data/panary.sqlite.pre-pairing-&lt;timestamp&gt;.bak</code> angelegt.
                      </p>
                    }

                    @if (selectedDirection() === 'merge-by-external-id') {
                      <p class="text-xs text-ink-muted ml-1">
                        Vor dem Merge wird automatisch ein vollstaendiges DB-Backup unter
                        <code class="text-[11px]">data/panary.sqlite.pre-pairing-&lt;timestamp&gt;.bak</code> angelegt.
                      </p>
                    }

                    @if (errors().length > 0) {
                      <div class="bg-red-50 border border-red-200 rounded-lg p-3">
                        @for (err of errors(); track err) {
                          <p class="text-red-500 text-sm">✕ {{ err }}</p>
                        }
                      </div>
                    }

                    <div class="flex items-center gap-3">
                      <button
                        (click)="onStartBootstrap()"
                        [disabled]="bootstrapping() || !canStart()"
                        class="bg-ink text-surface-panel font-bold px-6 py-3 rounded-xl text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        @if (bootstrapping()) {
                          <span class="inline-flex items-center gap-2">
                            <span
                              class="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"
                            ></span>
                            <span>Starte Bootstrap …</span>
                          </span>
                        } @else {
                          <span>Bootstrap starten</span>
                        }
                      </button>
                      <button (click)="onAbortWizard()" class="text-ink-muted text-sm hover:text-ink">Abbrechen</button>
                    </div>
                  </div>
                }
              }

              @case ('user-selection') {
                <div class="space-y-5">
                  <div>
                    <p class="text-xs font-medium text-ink-muted uppercase tracking-wider">User-Auswahl</p>
                    <h2 class="text-base font-semibold mt-1">
                      Welche lokalen User sollen in die Cloud uebernommen werden?
                    </h2>
                    <p class="text-xs text-ink-muted mt-1.5 leading-relaxed">
                      Default: alle Personal- und Geraete-User vorausgewaehlt. Owner- und Plattform-Rollen werden
                      grundsaetzlich nicht synchronisiert (Cloud verwaltet sie selbst).
                    </p>
                  </div>

                  @if (loadingUsers()) {
                    <div class="flex items-center gap-3 py-8 justify-center">
                      <span class="w-5 h-5 border-2 border-line-strong border-t-ink rounded-full animate-spin"></span>
                      <span class="text-ink-faint text-sm">Lade lokale User …</span>
                    </div>
                  } @else {
                    @if (selectableUsers().length > 0) {
                      <div class="flex items-center gap-2 text-xs">
                        <button (click)="selectAllUsers()" class="text-ink hover:underline">Alle auswaehlen</button>
                        <span class="text-line-strong">·</span>
                        <button (click)="deselectAllUsers()" class="text-ink hover:underline">Keine auswaehlen</button>
                        <span class="ml-auto text-ink-muted">
                          {{ selectedUserIds().size }} von {{ selectableUsers().length }} ausgewaehlt
                        </span>
                      </div>

                      <div
                        class="bg-surface-panel dark:bg-surface-bg/50 border border-line-soft
                                  rounded-xl divide-y divide-line-soft overflow-hidden"
                      >
                        @for (user of selectableUsers(); track user._id) {
                          <label
                            class="flex items-center gap-3 px-4 py-3 cursor-pointer
                                         hover:bg-surface-elevated dark:hover:bg-surface-bg/30"
                          >
                            <input
                              type="checkbox"
                              [checked]="isUserSelected(user._id)"
                              (change)="toggleUser(user._id)"
                              class="w-4 h-4"
                            />
                            <div class="flex-1 min-w-0">
                              <div class="flex items-baseline gap-2 flex-wrap">
                                <span class="text-sm font-medium truncate">{{ user.loginname }}</span>
                                @if (user.firstName || user.lastName) {
                                  <span class="text-xs text-ink-muted truncate">
                                    {{ user.firstName }} {{ user.lastName }}
                                  </span>
                                }
                              </div>
                              <div class="flex items-center gap-2 mt-0.5">
                                <span class="text-[10px] uppercase tracking-wider font-mono text-ink-muted">
                                  {{ user.role }}
                                </span>
                                @if (user.email) {
                                  <span class="text-xs text-ink-faint truncate">· {{ user.email }}</span>
                                }
                              </div>
                            </div>
                          </label>
                        }
                      </div>
                    } @else {
                      <div class="bg-amber-50 dark:bg-amber-950/20 border border-amber-200 rounded-xl p-4">
                        <p class="text-sm text-amber-800 dark:text-amber-300">
                          Keine synchronisierbaren User vorhanden. Bootstrap startet ohne User-Push — Cloud-Stammdaten
                          bleiben unveraendert.
                        </p>
                      </div>
                    }

                    @if (blockedUsers().length > 0) {
                      <details
                        class="bg-surface-elevated dark:bg-surface-bg/30 border border-line-soft
                                       rounded-xl"
                      >
                        <summary class="px-4 py-3 cursor-pointer text-xs font-medium text-ink-muted hover:text-ink">
                          {{ blockedUsers().length }} User werden nicht synchronisiert (Cloud-verwaltete Rollen)
                        </summary>
                        <div class="px-4 pb-3 pt-1">
                          <ul class="text-xs text-ink-muted space-y-1">
                            @for (user of blockedUsers(); track user._id) {
                              <li class="flex items-center gap-2">
                                <span class="font-mono text-[10px] uppercase tracking-wider">{{ user.role }}</span>
                                <span class="truncate">— {{ user.loginname }}</span>
                              </li>
                            }
                          </ul>
                          <p class="text-xs text-ink-faint mt-2 leading-relaxed">
                            Cloud verwaltet Owner- und Plattform-Identitaeten ueber das eigene Admin-Dashboard.
                            Edge-Backup-Accounts wuerden in der Cloud Login-Konflikte verursachen.
                          </p>
                        </div>
                      </details>
                    }
                  }

                  @if (errors().length > 0) {
                    <div class="bg-red-50 border border-red-200 rounded-lg p-3">
                      @for (err of errors(); track err) {
                        <p class="text-red-500 text-sm">✕ {{ err }}</p>
                      }
                    </div>
                  }

                  <div class="flex items-center gap-3">
                    <button
                      (click)="confirmUserSelection()"
                      [disabled]="bootstrapping() || loadingUsers()"
                      class="bg-ink text-surface-panel font-bold px-6 py-3 rounded-xl
                             text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      @if (bootstrapping()) {
                        <span class="inline-flex items-center gap-2">
                          <span
                            class="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"
                          ></span>
                          <span>Starte Bootstrap …</span>
                        </span>
                      } @else {
                        <span>Bootstrap mit Auswahl starten</span>
                      }
                    </button>
                    <button
                      (click)="backToPreflight()"
                      [disabled]="bootstrapping()"
                      class="text-ink-muted text-sm hover:text-ink disabled:opacity-50"
                    >
                      Zurueck
                    </button>
                    <button
                      (click)="onAbortWizard()"
                      [disabled]="bootstrapping()"
                      class="text-ink-muted text-sm hover:text-ink disabled:opacity-50"
                    >
                      Abbrechen
                    </button>
                  </div>
                </div>
              }

              @case ('progress') {
                <div class="space-y-4">
                  <div
                    class="flex items-center gap-3 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 rounded-xl p-4"
                  >
                    <span class="w-5 h-5 border-2 border-blue-300 border-t-blue-600 rounded-full animate-spin"></span>
                    <div>
                      <p class="text-sm text-blue-700 font-medium">Bootstrap laeuft …</p>
                      <p class="text-xs text-blue-600/70">{{ progressMessage() }}</p>
                    </div>
                  </div>
                </div>
              }
            }
          }

          <!-- CONNECTED -->
          @case ('connected') {
            <div class="space-y-5">
              <!-- Fehleranzeige im Connected-State. Fehlte bisher komplett:
                   das errors-Signal wurde ausschliesslich in den Wizard-Zweigen
                   gerendert, obwohl auch onSaveSyncMode/onDisconnect/onReset
                   hier Fehler setzen — abgelehnte Patches blieben dadurch
                   unsichtbar. Besonders fuer die Zeitplan-Guards noetig, die
                   eine Aktion bewusst verweigern und das begruenden muessen. -->
              @if (errors().length > 0) {
                <div class="bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900 rounded-xl p-3">
                  <ul class="text-sm text-red-700 dark:text-red-400 space-y-0.5">
                    @for (err of errors(); track err) {
                      <li>{{ err }}</li>
                    }
                  </ul>
                </div>
              }
              <!-- Tab-Bar — trennt Verbindungs-Settings von der Sync-Historie.
                   Nur im Connected-State sichtbar; Wizard-/Pairing-/Error-States
                   zeigen weiterhin keine Tabs. -->
              <div role="tablist" aria-label="Cloud-Kopplung-Bereiche" class="flex border-b border-line-soft">
                <button
                  role="tab"
                  type="button"
                  [attr.aria-selected]="activeTab() === 'connection'"
                  (click)="selectTab('connection')"
                  [class.border-ink]="activeTab() === 'connection'"
                  [class.text-ink]="activeTab() === 'connection'"
                  [class.text-ink-muted]="activeTab() !== 'connection'"
                  class="px-4 py-2.5 -mb-px border-b-2 border-transparent text-sm font-medium
                               hover:text-ink transition"
                >
                  Verbindung
                </button>
                <button
                  role="tab"
                  type="button"
                  [attr.aria-selected]="activeTab() === 'history'"
                  (click)="selectTab('history')"
                  [class.border-ink]="activeTab() === 'history'"
                  [class.text-ink]="activeTab() === 'history'"
                  [class.text-ink-muted]="activeTab() !== 'history'"
                  class="px-4 py-2.5 -mb-px border-b-2 border-transparent text-sm font-medium
                               hover:text-ink transition"
                >
                  Sync-Historie
                </button>
                <button
                  role="tab"
                  type="button"
                  [attr.aria-selected]="activeTab() === 'reports'"
                  (click)="selectTab('reports')"
                  [class.border-ink]="activeTab() === 'reports'"
                  [class.text-ink]="activeTab() === 'reports'"
                  [class.text-ink-muted]="activeTab() !== 'reports'"
                  class="px-4 py-2.5 -mb-px border-b-2 border-transparent text-sm font-medium
                               hover:text-ink transition"
                >
                  Bootstrap-Reports
                </button>
              </div>

              @if (activeTab() === 'connection') {
                <!-- Anleitung zur Ursache (core#1687): je Code der Cloud ein Text mit den konkreten Werten. -->
                <ng-template #guidanceBody>
                  @for (item of bootstrapGuidance().items; track $index) {
                    <div class="pl-6 space-y-1" data-testid="bootstrap-guidance-item">
                      <p class="text-sm text-ink">{{ item.title }}</p>
                      <p class="text-xs text-ink-muted">{{ item.steps }}</p>
                      @if (item.code) {
                        <p class="text-[11px] font-mono text-ink-faint">Code: {{ item.code }}</p>
                      }
                    </div>
                  }
                  @if (bootstrapGuidance().hiddenCount > 0) {
                    <p class="pl-6 text-xs text-ink-muted">
                      … und {{ bootstrapGuidance().hiddenCount }} weitere Datensätze. Sie erscheinen nach dem nächsten
                      Versuch.
                    </p>
                  }
                  @if (bootstrapGuidance().rawText; as raw) {
                    <p class="pl-6 text-xs font-mono text-red-600 dark:text-red-400">{{ raw }}</p>
                    @if (bootstrapGuidance().action !== 'wait') {
                      <p class="pl-6 text-xs text-ink-muted">
                        Reicht das nicht aus, exportieren Sie die Support-Logs und melden Sie sich beim Support.
                      </p>
                    }
                  }
                  @if (bootstrapGuidance().action === 'wait') {
                    <p class="pl-6 text-xs text-ink-muted">
                      Der Edge versucht es selbst noch einmal{{
                        nextRetryLabel() ? ' (nächster Versuch ' + nextRetryLabel() + ')' : ''
                      }}. Sie müssen nichts tun.
                    </p>
                  }
                </ng-template>
                @if (connectionInfo()?.bootstrapStatus === 'failed') {
                  <div
                    class="bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900/50 rounded-xl p-4 space-y-3"
                    data-testid="bootstrap-failed"
                  >
                    <div class="flex items-center gap-3">
                      <div class="w-3 h-3 rounded-full bg-red-500"></div>
                      <span class="text-sm text-red-700 dark:text-red-400 font-medium">
                        Bootstrap fehlgeschlagen: {{ bootstrapGuidance().headline }}
                      </span>
                    </div>
                    <ng-container [ngTemplateOutlet]="guidanceBody" />
                    <div class="pl-6 flex flex-wrap items-center gap-3">
                      @if (bootstrapGuidance().action !== 'repair') {
                        <button
                          (click)="onRetryBootstrap()"
                          [disabled]="retryingBootstrap()"
                          class="bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-sm font-medium px-4 py-2 rounded-lg"
                          data-testid="bootstrap-retry"
                        >
                          {{ retryingBootstrap() ? 'Wird gestartet …' : 'Erneut versuchen' }}
                        </button>
                      }
                      <button
                        (click)="onForceReset()"
                        [class]="
                          bootstrapGuidance().action === 'repair'
                            ? 'bg-red-600 hover:bg-red-700 text-white text-sm font-medium px-4 py-2 rounded-lg'
                            : 'text-sm text-red-700 dark:text-red-400 underline'
                        "
                      >
                        Verbindung zurücksetzen und neu koppeln
                      </button>
                    </div>
                  </div>
                } @else if (
                  connectionInfo()?.bootstrapStatus === 'in-progress' && connectionInfo()?.bootstrapFailure?.nextRetryAt
                ) {
                  <div
                    class="bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 rounded-xl p-4 space-y-3"
                    data-testid="bootstrap-waiting"
                  >
                    <div class="flex items-center gap-3">
                      <span
                        class="w-4 h-4 border-2 border-amber-300 border-t-amber-600 rounded-full animate-spin"
                      ></span>
                      <span class="text-sm text-amber-800 dark:text-amber-300 font-medium">
                        Bootstrap wartet: {{ bootstrapGuidance().headline }}
                      </span>
                    </div>
                    <ng-container [ngTemplateOutlet]="guidanceBody" />
                    <div class="pl-6 flex flex-wrap items-center gap-3">
                      <button
                        (click)="onRetryBootstrap()"
                        [disabled]="retryingBootstrap()"
                        class="bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-sm font-medium px-4 py-2 rounded-lg"
                      >
                        Jetzt versuchen
                      </button>
                      <button (click)="onForceReset()" class="text-sm text-amber-800 dark:text-amber-300 underline">
                        Verbindung zurücksetzen
                      </button>
                    </div>
                  </div>
                } @else {
                  <!-- Live-Status: persistente Kopplung besteht (gepairt), aber Dot/Label/
                     Subline spiegeln die AKTUELLE Cloud-Erreichbarkeit (wie der
                     Dashboard-Banner) statt dauerhaft "verbunden" zu zeigen. -->
                  <div [class]="liveBoxClass()">
                    <div [class]="liveDotClass()"></div>
                    <div class="flex flex-col">
                      <span [class]="liveTextClass()">
                        {{ liveStatusLabel() }}
                        @if (connectionInfo()?.bootstrapStatus === 'in-progress') {
                          <span class="text-xs text-amber-700 ml-1">— Bootstrap laeuft</span>
                        }
                      </span>
                      <span class="text-xs text-ink-muted">{{ liveStatusSubline() }}</span>
                    </div>
                  </div>
                }

                <div
                  class="bg-surface-panel dark:bg-surface-bg/50 border border-line-soft rounded-xl divide-y divide-line-soft"
                >
                  <div class="flex items-center justify-between px-4 py-3">
                    <span class="text-xs uppercase tracking-wider text-ink-muted">Cloud-URL</span>
                    <span class="text-sm font-mono">{{ connectionInfo()?.cloudUrl }}</span>
                  </div>
                  <div class="flex items-center justify-between px-4 py-3">
                    <span class="text-xs uppercase tracking-wider text-ink-muted">Edge-Name</span>
                    <span class="text-sm">{{ connectionInfo()?.edgeName || '—' }}</span>
                  </div>
                  <div class="flex items-center justify-between px-4 py-3">
                    <span class="text-xs uppercase tracking-wider text-ink-muted">Verbunden seit</span>
                    <span class="text-sm">{{
                      formatDate($safeNavigationMigration(connectionInfo()?.connectedAt))
                    }}</span>
                  </div>
                  <!-- „Datenabgleich", nicht „Sync": das Feld traegt seit ADR 0017
                     ausschliesslich echte Datenuebertragungen. Die blosse
                     Erreichbarkeit steht in der Live-Status-Box darueber
                     („letzter Kontakt …") — beides gleich zu benennen war genau
                     der Widerspruch, den Betreiber hier gelesen haben. -->
                  <div class="flex items-center justify-between px-4 py-3">
                    <span class="text-xs uppercase tracking-wider text-ink-muted">Letzter Datenabgleich</span>
                    <span class="text-sm">
                      {{
                        connectionInfo()?.lastSyncAt
                          ? formatDate($safeNavigationMigration(connectionInfo()?.lastSyncAt))
                          : 'Noch nicht abgeglichen'
                      }}
                    </span>
                  </div>
                  <div class="flex items-center justify-between px-4 py-3">
                    <span class="text-xs uppercase tracking-wider text-ink-muted">Naechster geplanter Abgleich</span>
                    <span class="text-sm">{{ nextExpectedSyncLabel() }}</span>
                  </div>
                  @if ($safeNavigationMigration(connectionInfo()?.lastClockSkewMs) !== undefined) {
                    <div class="flex items-center justify-between px-4 py-3">
                      <span class="text-xs uppercase tracking-wider text-ink-muted">Clock-Skew</span>
                      <span
                        class="text-sm font-mono"
                        [class.text-amber-600]="abs(connectionInfo()?.lastClockSkewMs ?? 0) > 30000"
                        [class.dark:text-amber-400]="abs(connectionInfo()?.lastClockSkewMs ?? 0) > 30000"
                        [class.text-red-600]="abs(connectionInfo()?.lastClockSkewMs ?? 0) > 300000"
                        [class.dark:text-red-400]="abs(connectionInfo()?.lastClockSkewMs ?? 0) > 300000"
                      >
                        {{ formatSkew($safeNavigationMigration(connectionInfo()?.lastClockSkewMs)) }}
                      </span>
                    </div>
                  }
                </div>

                <!-- Sync-Mode-Settings -->
                <div class="bg-surface-panel dark:bg-surface-bg/50 border border-line-soft rounded-xl p-4 space-y-3">
                  <p class="text-xs uppercase tracking-wider text-ink-muted">Sync-Verhalten</p>
                  <select
                    [formField]="syncForm.syncMode"
                    (change)="onSyncModeChange()"
                    class="w-full bg-surface-input border border-line-soft rounded-lg p-2 text-sm"
                  >
                    @for (opt of syncModeOptions; track opt.value) {
                      <option [value]="opt.value">{{ opt.label }} — {{ opt.description }}</option>
                    }
                  </select>
                  @if (syncSettings().syncMode === 'auto') {
                    <div class="flex items-center gap-4">
                      <label for="syncIntervalSec" class="text-xs text-ink-muted">Intervall</label>
                      <input
                        id="syncIntervalSec"
                        type="number"
                        [formField]="syncForm.syncIntervalSec"
                        (blur)="onSaveSyncMode()"
                        class="w-28 bg-surface-input border border-line-soft rounded-lg p-2 text-sm"
                      />
                      <span class="text-xs text-ink-muted">Sekunden</span>
                    </div>
                  }
                  @if (syncSettings().syncMode === 'scheduled') {
                    <div class="space-y-3">
                      <div class="space-y-2">
                        @for (time of syncForm.syncScheduleTimes; track time) {
                          <div class="flex items-center gap-2">
                            <input
                              type="time"
                              [formField]="time"
                              (change)="onSaveSyncMode()"
                              class="w-32 bg-surface-input border border-line-soft rounded-lg p-2 text-sm"
                            />
                            <button
                              type="button"
                              (click)="removeScheduleTime($index)"
                              aria-label="Uhrzeit entfernen"
                              class="text-ink-faint hover:text-red-600 dark:hover:text-red-400 text-sm px-2 py-1"
                            >
                              ✕
                            </button>
                          </div>
                        } @empty {
                          <p class="text-xs text-amber-700 dark:text-amber-400">
                            Keine Uhrzeit hinterlegt — bis dahin synchronisiert der Edge wie im Modus „Automatisch".
                          </p>
                        }
                      </div>
                      <button
                        type="button"
                        (click)="addScheduleTime()"
                        class="text-xs font-medium text-ink/80 hover:text-ink border border-line-soft rounded-lg px-3 py-1.5"
                      >
                        + Uhrzeit
                      </button>
                      <div class="flex items-center gap-4">
                        <label for="syncScheduleTimezone" class="text-xs text-ink-muted">Zeitzone</label>
                        <select
                          id="syncScheduleTimezone"
                          [formField]="syncForm.syncScheduleTimezone"
                          (change)="onSaveSyncMode()"
                          class="flex-1 bg-surface-input border border-line-soft rounded-lg p-2 text-sm"
                        >
                          @for (tz of timezoneOptions; track tz) {
                            <option [value]="tz">{{ tz }}</option>
                          }
                        </select>
                      </div>
                    </div>
                  }
                  @if (syncSettings().syncMode === 'scheduled' || syncSettings().syncMode === 'disabled') {
                    <p class="text-xs text-ink-muted">
                      Die Cloud-Verbindung wird unabhängig davon regelmäßig gehalten — sonst würde die Kopplung nach 24
                      Stunden ablaufen und ein erneutes Koppeln nötig machen.
                    </p>
                  }
                  <!--
                    Eine Aktionszeile: „Jetzt synchronisieren" ist die Hauptaktion. Der
                    Reparaturweg „Benutzer neu laden" (#666) ist selten und greift tiefer,
                    deshalb steht er im ⋯-Menü daneben statt gleichrangig darunter (#673).
                    Menü-Muster wie shared/language-picker.ts: Backdrop-Button + absolut
                    positionierte Liste, kein zusätzliches UI-Paket.
                  -->
                  <div class="space-y-2">
                    <div class="relative flex flex-wrap items-center gap-2">
                      <button
                        (click)="onSyncNow()"
                        [disabled]="syncing() || reloadingUsers()"
                        class="bg-ink text-surface-panel px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap disabled:opacity-60"
                      >
                        @if (syncing()) {
                          Synchronisiere …
                        } @else if (reloadingUsers()) {
                          Lade Benutzer …
                        } @else {
                          Jetzt synchronisieren
                        }
                      </button>
                      <button
                        type="button"
                        (click)="syncMenuOpen.set(!syncMenuOpen())"
                        [disabled]="syncing() || reloadingUsers()"
                        [attr.aria-expanded]="syncMenuOpen()"
                        aria-controls="sync-more-actions"
                        aria-label="Weitere Sync-Aktionen"
                        title="Weitere Sync-Aktionen"
                        class="h-9 w-9 shrink-0 flex items-center justify-center rounded-lg border border-line text-ink-muted dark:text-ink hover:bg-surface-elevated disabled:opacity-50"
                      >
                        <app-icon name="dots-three" class="text-[20px]" />
                      </button>

                      @if (syncMenuOpen()) {
                        <button
                          type="button"
                          (click)="syncMenuOpen.set(false)"
                          tabindex="-1"
                          aria-label="Menü schließen"
                          class="fixed inset-0 z-40 cursor-default"
                        ></button>
                        <!--
                          Disclosure statt role="menu": Ein Menü-Role verspricht Pfeiltasten und
                          Fokusverwaltung. Bei einem einzigen Eintrag reicht ein normaler Knopf.
                        -->
                        <div
                          id="sync-more-actions"
                          class="absolute top-full left-0 mt-2 z-50 w-72 max-w-full bg-surface-input border border-line-soft rounded-xl shadow-2xl py-1"
                        >
                          <button
                            type="button"
                            (click)="onReloadUsers()"
                            class="w-full text-left px-3 py-2 hover:bg-surface-elevated"
                          >
                            <span class="block text-sm font-medium text-ink">Benutzer neu laden</span>
                            <span class="block text-xs text-ink-muted mt-0.5">
                              Holt alle Benutzer dieses Standorts vollständig aus der Online-Datenbank — auch solche,
                              die hier fehlen.
                            </span>
                          </button>
                        </div>
                      }
                    </div>

                    @if (lastSyncResult(); as r) {
                      <p class="text-xs text-ink-muted">
                        Synchronisiert: ↑ {{ r.pushed }} gesendet, ↓ {{ r.pulled }} empfangen, {{ r.durationMs }} ms
                      </p>
                    }
                    @if (lastReloadUsersResult(); as r) {
                      @if (r.lastError) {
                        <p class="text-xs text-amber-700 dark:text-amber-300">
                          Benutzer noch nicht geladen ({{ r.lastError }}). Der nächste Abgleich holt es nach.
                        </p>
                      } @else {
                        <p class="text-xs text-ink-muted">Benutzer neu geladen: ↓ {{ r.pulled }} empfangen</p>
                      }
                    }
                  </div>
                </div>

                @if (openConflictsCount() > 0) {
                  <a
                    routerLink="/cloud/conflicts"
                    class="block bg-amber-50 dark:bg-amber-950/20 border border-amber-200 rounded-xl p-4 hover:bg-amber-100 transition"
                  >
                    <p class="text-sm font-medium text-amber-800">
                      {{ openConflictsCount() }} offene Sync-Konflikte erfordern eine Entscheidung.
                    </p>
                    <p class="text-xs text-amber-700 mt-1">Klicken zum Auflösen → Konflikt-Review öffnen</p>
                  </a>
                }

                <!-- Diagnose-Sektion: alle DB-Felder einsehbar, hilft beim Debug
                   ohne SQLite-Tool. Plus prominente Hard-Delete-Action.
                   Bewusst VOR der Sync-Historie platziert — Operatoren sehen
                   den DB-State zuerst, bevor sie die Historie durchsuchen. -->
                <details class="bg-surface-elevated dark:bg-surface-bg/30 border border-line-soft rounded-xl">
                  <summary class="px-4 py-3 cursor-pointer text-xs font-medium text-ink/80 hover:text-ink">
                    Diagnose &amp; Erweiterte Aktionen
                  </summary>
                  <div class="px-4 pb-4 pt-3 space-y-4 border-t border-line-soft">
                    <div class="grid grid-cols-2 gap-x-6 gap-y-1.5 text-xs font-mono">
                      <div><span class="text-ink-muted">_id:</span> {{ connectionInfo()?._id ?? '—' }}</div>
                      <div>
                        <span class="text-ink-muted">cloudEdgeId:</span>
                        {{ connectionInfo()?.cloudEdgeId ?? '—' }}
                      </div>
                      <div>
                        <span class="text-ink-muted">pairingStatus:</span>
                        {{ connectionInfo()?.pairingStatus ?? '—' }}
                      </div>
                      <div>
                        <span class="text-ink-muted">bootstrapStatus:</span>
                        {{ connectionInfo()?.bootstrapStatus ?? '—' }}
                      </div>
                      <div>
                        <span class="text-ink-muted">syncMode:</span>
                        {{ connectionInfo()?.syncMode ?? '—' }}
                      </div>
                      <div>
                        <span class="text-ink-muted">syncIntervalSec:</span>
                        {{ connectionInfo()?.syncIntervalSec ?? '—' }}
                      </div>
                      <div class="col-span-2">
                        <span class="text-ink-muted">syncSchedule:</span>
                        {{ syncScheduleDiagnostics() }}
                      </div>
                      <div class="col-span-2">
                        <span class="text-ink-muted">cloudUrl:</span>
                        {{ connectionInfo()?.cloudUrl ?? '—' }}
                      </div>
                      @if (connectionInfo()?.bootstrapError) {
                        <div class="col-span-2 text-red-600 dark:text-red-400">
                          <span class="text-ink-muted">bootstrapError:</span>
                          {{ connectionInfo()?.bootstrapError }}
                        </div>
                      }
                      @if (connectionInfo()?.errorMessage) {
                        <div class="col-span-2 text-red-600 dark:text-red-400">
                          <span class="text-ink-muted">errorMessage:</span>
                          {{ connectionInfo()?.errorMessage }}
                        </div>
                      }
                    </div>
                    <div class="pt-3 border-t border-line-soft">
                      <button
                        (click)="confirmingHardDelete.set(true)"
                        class="bg-red-600 hover:bg-red-700 text-white text-xs font-medium px-3 py-1.5 rounded-md"
                      >
                        Verbindung hart loeschen (lokal)
                      </button>
                      <p class="text-xs text-ink-muted mt-1.5">
                        Entfernt den lokalen DB-Eintrag bedingungslos — Cloud-Side wird best-effort benachrichtigt.
                        Verwende dies nur bei verwaisten Halbzustaenden.
                      </p>
                    </div>
                  </div>
                </details>

                <button (click)="confirmingDisconnect.set(true)" class="text-red-500 text-sm hover:text-red-700">
                  Verbindung trennen
                </button>
              }

              @if (activeTab() === 'history') {
                <!-- Sync-Historie: chronologische Liste aller fachlich relevanten
                     Sync-Vorgaenge (siehe sync-runs-Tabelle). Stille Heartbeats
                     und leere Pulls werden nicht aufgelistet. Komponente wird
                     bei Tab-Wechsel un-/gemounted — frischer Reload, kein
                     Hintergrund-Polling auf nicht-sichtbarem Tab. -->
                <app-sync-history />
              }

              @if (activeTab() === 'reports') {
                <!-- Bootstrap-Reports: Diagnose-Persistenz pro Pairing-Vorgang.
                     Pre/Post-State, Restamp-Detail, Konsistenz-Check, Sync-Run-
                     Korrelation. Hilft bei Drift-Analyse ohne SQLite-Forensik. -->
                <app-bootstrap-reports />
              }
            </div>

            @if (confirmingDisconnect()) {
              <app-confirm-dialog
                [title]="'Verbindung trennen'"
                [message]="'Edge-Server wird vom Cloud-Account abgekoppelt. Lokale Daten bleiben erhalten.'"
                [confirmLabel]="'Trennen'"
                [dismissLabel]="'Abbrechen'"
                (confirmed)="onDisconnect()"
                (dismissed)="confirmingDisconnect.set(false)"
                (cancelled)="confirmingDisconnect.set(false)"
              />
            }

            @if (confirmingHardDelete()) {
              <app-confirm-dialog
                [title]="'Verbindung hart loeschen?'"
                [message]="'Lokaler Verbindungs-Eintrag wird unwiderruflich entfernt. Cloud-Side wird per DELETE-Call benachrichtigt — bei Cloud-Unreachable bleibt der Cloud-Doc verwaist und muss im Cloud-Admin-Dashboard manuell entfernt werden.'"
                [confirmLabel]="'Hart loeschen'"
                [dismissLabel]="'Abbrechen'"
                (confirmed)="onHardDelete()"
                (dismissed)="confirmingHardDelete.set(false)"
                (cancelled)="confirmingHardDelete.set(false)"
              />
            }
          }

          @case ('pairing') {
            <div class="space-y-4">
              <div
                class="flex items-center gap-3 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 rounded-xl p-4"
              >
                <span class="w-5 h-5 border-2 border-amber-300 border-t-amber-600 rounded-full animate-spin"></span>
                <div class="flex-1">
                  <p class="text-sm text-amber-800">Pairing laeuft …</p>
                  @if (connectionInfo()?.errorMessage) {
                    <p class="text-xs text-red-600 mt-1">{{ connectionInfo()?.errorMessage }}</p>
                  }
                </div>
              </div>
              <div class="flex gap-3">
                <button (click)="onReset()" class="bg-shell text-white px-4 py-2 rounded-lg text-sm">
                  Zuruecksetzen
                </button>
                <p class="text-xs text-ink-muted self-center">
                  Setzt die Verbindung zurueck und beginnt das Pairing neu.
                </p>
              </div>
            </div>
          }

          @case ('error') {
            <div class="space-y-5">
              <div class="flex items-center gap-3 bg-red-50 border border-red-200 rounded-xl p-4">
                <div class="w-3 h-3 rounded-full bg-red-400"></div>
                <div>
                  <span class="text-sm text-red-700 font-medium block">Verbindungsfehler</span>
                  @if (connectionInfo()?.errorMessage) {
                    <span class="text-xs text-red-500">{{ connectionInfo()?.errorMessage }}</span>
                  }
                </div>
              </div>
              <div class="flex gap-3">
                <button (click)="onReset()" class="bg-shell text-white px-4 py-2 rounded-lg text-sm">
                  Zuruecksetzen
                </button>
              </div>
            </div>
          }
        }
      }
    </div>
  `,
})
export class CloudConnectionComponent implements OnInit {
  private api = inject(ApiService)
  private destroyRef = inject(DestroyRef)
  private cdr = inject(ChangeDetectorRef)
  private route = inject(ActivatedRoute)
  private router = inject(Router)
  // Live-Cloud-Erreichbarkeit aus dem geteilten ConnectionService (/health-Poll,
  // 60s + 60s-Tick). `connectionState`/`pairingStatus` unten = persistente Kopplung
  // (gepairt → bleibt 'connected'); diese Signals = LIVE-Status (wie der Dashboard-Banner).
  #conn = inject(ConnectionService)

  constructor() {
    this.destroyRef.onDestroy(() => (this.pollingBootstrapId = null))
    // Trennt die Cloud die Kopplung serverseitig (Token widerrufen/abgelaufen),
    // den Seiten-State EINMALIG neu laden → aus 'connected' wird der Re-Pairing-
    // Wizard, statt veraltet "Mit Cloud verbunden" zu zeigen. Read getrackt,
    // loadConnection-Body via untracked() (angular.md §2.1).
    effect(() => {
      const needsRePairing = this.#conn.cloudNeedsRePairing()
      if (needsRePairing && this.connectionState() === 'connected') {
        untracked(() => void this.loadConnection())
      }
    })
  }

  /**
   * Live-Erreichbarkeit der Cloud im gepairten Zustand (im Gegensatz zum
   * persistenten `pairingStatus`). Reihenfolge nach Schwere.
   */
  protected readonly liveStatus = computed<'online' | 'offline-mode' | 'unreachable'>(() => {
    if (this.#conn.offlineModeActive()) return 'offline-mode'
    if (this.#conn.cloudUnreachable()) return 'unreachable'
    return 'online'
  })

  /**
   * Wann faehrt der Edge den naechsten automatischen Abgleich? Kommt fertig
   * gerechnet aus `/health` (utils/sync-expectation.ts) — Zeitplan-Slots und
   * IANA-Zonen im Client erneut auszuwerten waere eine zweite Quelle der
   * Wahrheit, die zwangslaeufig vom Worker abdriftet.
   *
   * Kein Termin (`manual`/`disabled`) ist eine Aussage, keine Luecke: sie
   * erklaert, warum „Letzter Datenabgleich" alt sein darf.
   */
  protected nextExpectedSyncLabel(): string {
    const next = this.#conn.nextExpectedSyncAt()
    if (next) return this.formatDate(next)
    return this.#conn.syncMode() === 'manual'
      ? 'Kein automatischer Abgleich — nur manuell'
      : 'Kein automatischer Abgleich'
  }

  protected liveStatusLabel(): string {
    switch (this.liveStatus()) {
      case 'unreachable':
        return 'Cloud momentan nicht erreichbar'
      case 'offline-mode':
        return 'Offline-Modus aktiv'
      default:
        return 'Mit Cloud verbunden'
    }
  }

  protected liveStatusSubline(): string {
    const ageMin = this.#conn.lastCloudContactAgeMin()
    switch (this.liveStatus()) {
      case 'offline-mode':
        return `Edge generiert Geschäftstage lokal — noch ${this.#conn.offlineModeRemainingMin()} Min.`
      case 'unreachable':
        return ageMin === null
          ? 'Letzter Cloud-Kontakt unbekannt — neue Bestellungen werden blockiert.'
          : `Letzter Cloud-Kontakt vor ${ageMin} Min. — neue Bestellungen werden blockiert.`
      default:
        return ageMin === null || ageMin <= 0
          ? 'Online — letzter Kontakt gerade eben.'
          : `Online — letzter Kontakt vor ${ageMin} Min.`
    }
  }

  protected liveBoxClass(): string {
    const base = 'flex items-center gap-3 border rounded-xl p-4'
    switch (this.liveStatus()) {
      case 'unreachable':
        return `${base} bg-red-50 dark:bg-red-950/20 border-red-200 dark:border-red-900/50`
      case 'offline-mode':
        return `${base} bg-amber-50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900/50`
      default:
        return `${base} bg-green-50 dark:bg-green-950/20 border-green-200 dark:border-green-900/50`
    }
  }

  protected liveDotClass(): string {
    const base = 'w-3 h-3 rounded-full shrink-0'
    switch (this.liveStatus()) {
      case 'unreachable':
        return `${base} bg-red-500`
      case 'offline-mode':
        return `${base} bg-amber-500`
      default:
        return `${base} bg-green-400 animate-pulse`
    }
  }

  protected liveTextClass(): string {
    switch (this.liveStatus()) {
      case 'unreachable':
        return 'text-sm font-medium text-red-700 dark:text-red-400'
      case 'offline-mode':
        return 'text-sm font-medium text-amber-700 dark:text-amber-400'
      default:
        return 'text-sm font-medium text-green-700 dark:text-green-400'
    }
  }

  // Tab-Auswahl im Connected-View. URL-Query-Param `?tab=history` haelt den
  // Wert ueber Reloads hinweg; Default ohne Param ist 'connection'.
  activeTab = signal<ConnectionTab>('connection')

  loading = signal(true)
  connectionState = signal<PairingStatus>('disconnected')
  connectionInfo = signal<CloudConnectionInfo | null>(null)
  retryingBootstrap = signal(false)
  /** Anleitung zur Ursache; ohne strukturierte Ursache (ältere Verbindungen) der Rohtext. */
  bootstrapGuidance = computed(() =>
    explainBootstrapFailure(this.connectionInfo()?.bootstrapFailure, this.connectionInfo()?.bootstrapError),
  )
  /**
   * Hinweis auf der Kopplungsseite, wenn die Cloud die Verbindung getrennt hat (core#1699). Nur im Zustand
   * `disconnected` und nur mit gespeichertem Grund: Ein nie gekoppelter Edge hat keinen Datensatz, eine vom Anwender
   * getrennte Verbindung keinen Grund, beide zeigen weiter nur das Formular. Nach der Neukopplung leert der Edge den
   * Grund, und der Zustand ist `connected`.
   */
  connectionLost = computed(() => {
    if (this.connectionState() !== 'disconnected') return null
    const info = this.connectionInfo()
    return explainConnectionLost(info?.tokenErrorReason, info?.lastTokenErrorAt)
  })
  /** Uhrzeit des nächsten automatischen Versuchs, z. B. „16:45“. */
  nextRetryLabel = computed(() => {
    const at = this.connectionInfo()?.bootstrapFailure?.nextRetryAt
    const date = at ? new Date(at) : null
    return date && !Number.isNaN(date.getTime())
      ? date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
      : ''
  })
  preflighting = signal(false)
  bootstrapping = signal(false)
  syncing = signal(false)
  reloadingUsers = signal(false)
  syncMenuOpen = signal(false)
  lastReloadUsersResult = signal<{ pulled: number; lastError?: string } | null>(null)
  errors = signal<string[]>([])
  confirmingDisconnect = signal(false)
  confirmingHardDelete = signal(false)

  wizardStep = signal<WizardStep>('input')
  preflightResult = signal<PreflightResult | null>(null)
  selectedDirection = signal<InitialDirection | null>(null)
  confirmDataLoss = signal(false)
  progressMessage = signal('Bootstrap-Phase initialisieren …')
  lastSyncResult = signal<{ pushed: number; pulled: number; durationMs: number } | null>(null)
  openConflictsCount = signal(0)

  // User-Auswahl-Schritt — nur fuer `bootstrap-edge-to-cloud` relevant.
  edgeUsers = signal<EdgeUserOption[]>([])
  selectedUserIds = signal<Set<string>>(new Set())
  loadingUsers = signal(false)
  selectableUsers = computed(() => this.edgeUsers().filter(u => !u.blocked))
  blockedUsers = computed(() => this.edgeUsers().filter(u => u.blocked))

  readonly pairing = signal({ cloudUrl: DEFAULT_CLOUD_URL, pairingCode: '', edgeName: '' })
  readonly pairingForm = form(this.pairing, p => {
    required(p.cloudUrl)
    required(p.pairingCode)
    pattern(p.pairingCode, PAIRING_CODE_PATTERN)
    maxLength(p.pairingCode, 6)
    required(p.edgeName)
  })

  readonly syncSettings = signal<{
    syncMode: SyncMode
    syncIntervalSec: number | null
    syncScheduleTimes: string[]
    syncScheduleTimezone: string
  }>({ syncMode: 'auto', syncIntervalSec: 300, syncScheduleTimes: [], syncScheduleTimezone: LOCAL_TIMEZONE })
  readonly syncForm = form(this.syncSettings, s => {
    // Das Intervall ist nur im Modus „Automatisch" sichtbar; ausgeblendet darf es keinen Save sperren.
    applyWhen(
      s,
      ({ valueOf }) => valueOf(s.syncMode) === 'auto',
      auto => {
        required(auto.syncIntervalSec)
        min(auto.syncIntervalSec, SYNC_INTERVAL_MIN_SEC)
        max(auto.syncIntervalSec, SYNC_INTERVAL_MAX_SEC)
      },
    )
  })

  // Variante (c): bootstrap-edge-to-cloud wird im UI deaktiviert, wenn die
  // Cloud bereits Stammdaten enthaelt (Cloud ist Quelle der Wahrheit). Cloud-
  // Backend lehnt diesen Modus zusaetzlich autoritativ ab — UI ist nur UX.
  directionOptions = computed(() => {
    const pf = this.preflightResult()
    const cloudHasData = pf ? Object.values(pf.cloudInventory).some(c => c > 0) : false
    return (['bootstrap-edge-to-cloud', 'pull-cloud-to-edge', 'merge-by-external-id'] as InitialDirection[]).map(
      value => ({
        value,
        label: directionLabel(value),
        description:
          value === 'bootstrap-edge-to-cloud'
            ? 'Geeignet wenn Cloud noch leer ist'
            : value === 'pull-cloud-to-edge'
              ? 'Geeignet wenn Cloud bereits gepflegt ist'
              : 'Geeignet wenn beide Seiten gepflegt sind und externalIds gesetzt sind',
        disabled: value === 'bootstrap-edge-to-cloud' && cloudHasData,
        disabledReason:
          value === 'bootstrap-edge-to-cloud' && cloudHasData
            ? 'Cloud enthaelt bereits Stammdaten — Modus gesperrt.'
            : null,
      }),
    )
  })

  readonly syncModeOptions = SYNC_MODE_OPTIONS
  readonly timezoneOptions = TIMEZONE_OPTIONS

  syncScheduleDiagnostics(): string {
    const schedule = this.connectionInfo()?.syncSchedule
    if (!schedule?.times?.length) return '—'
    return `${schedule.times.join(', ')} (${schedule.timezone})`
  }

  canStart = computed(() => {
    const dir = this.selectedDirection()
    if (!dir) return false
    const opt = this.directionOptions().find(o => o.value === dir)
    if (opt?.disabled) return false
    if (dir === 'pull-cloud-to-edge' && !this.confirmDataLoss()) return false
    return true
  })

  abs(n: number | undefined): number {
    return n === undefined ? 0 : Math.abs(n)
  }

  formatDate(iso?: string): string {
    if (!iso) return '—'
    try {
      return new Date(iso).toLocaleString('de-DE', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    } catch {
      return iso
    }
  }

  formatSkew(ms: number | undefined): string {
    if (ms === undefined) return '—'
    if (Math.abs(ms) < 1000) return `${ms} ms`
    return `${(ms / 1000).toFixed(1)} s`
  }

  async ngOnInit() {
    // Initiale Tab-Auswahl aus URL — 'history' und 'reports' werden akzeptiert,
    // alle anderen Werte fallen still auf den Default ('connection') zurueck.
    // Damit bleibt der Direktaufruf von /cloud unveraendert wie bisher.
    const urlTab = this.route.snapshot.queryParamMap.get('tab')
    if (urlTab === 'history' || urlTab === 'reports') {
      this.activeTab.set(urlTab)
    }
    await this.loadConnection()
    await this.loadConflictsCount()
  }

  selectTab(tab: ConnectionTab) {
    this.activeTab.set(tab)
    // `replaceUrl: true` vermeidet Eintraege im Browser-Back-Stack — der User
    // soll mit "Zurueck" zur vorherigen Seite kommen, nicht durch die Tabs
    // springen. `tab: null` entfernt den Param sauber, wenn auf Default
    // ('connection') gewechselt wird.
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { tab: tab === 'connection' ? null : tab },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    })
  }

  private async loadConnection() {
    try {
      const result = await this.api.find<CloudConnectionInfo>('cloud-connection', { $limit: 1 })
      if (result.data.length > 0) {
        const conn = result.data[0]
        this.connectionInfo.set(conn)
        this.connectionState.set(conn.pairingStatus)
        this.pairing.update(v => ({
          ...v,
          cloudUrl: conn.cloudUrl || DEFAULT_CLOUD_URL,
          edgeName: conn.edgeName || '',
        }))
        this.applySyncSettingsFrom(conn)
        if (conn.bootstrapStatus === 'in-progress') {
          this.wizardStep.set('progress')
          void this.pollBootstrapProgress(conn._id)
        } else if (this.wizardStep() === 'progress') {
          // Safety-Net: wizardStep haengt von einem frueheren Bootstrap-Lauf
          // noch auf 'progress', obwohl gar kein Bootstrap mehr laeuft. Beim
          // Wechsel von 'connected' zurueck zu 'disconnected' (z.B. nach Sync-
          // 401) wuerde sonst der "Bootstrap laeuft"-Dialog wieder erscheinen.
          this.wizardStep.set('input')
        }
      }
    } catch {
      // kein Datensatz vorhanden
    }
    if (!this.pairing().edgeName) {
      await this.loadDefaultEdgeName()
    }
    this.loading.set(false)
    this.cdr.markForCheck()
  }

  private async loadConflictsCount() {
    try {
      const result = await this.api.find<unknown>('sync-conflicts', { $limit: 0, status: 'open' } as any)
      this.openConflictsCount.set((result as any)?.total ?? 0)
    } catch {
      this.openConflictsCount.set(0)
    }
  }

  async onRunPreflight() {
    if (this.pairingForm().invalid()) return
    this.preflighting.set(true)
    this.errors.set([])
    try {
      const result = await this.api.customMethod<PreflightResult>('cloud-connection', 'preflight', {
        cloudUrl: this.pairing().cloudUrl,
        pairingCode: this.pairing().pairingCode,
        edgeName: this.pairing().edgeName,
      })
      this.preflightResult.set(result)
      // Empfohlene Direction setzen — aber NICHT, falls sie durch Variante (c)
      // gesperrt waere (Cloud hat Daten, Edge will bootstrap-edge-to-cloud).
      // In dem Fall User aktiv waehlen lassen statt eine deaktivierte Option
      // vorzuselektieren.
      const suggested = this.directionOptions().find(o => o.value === result.suggestedDirection)
      this.selectedDirection.set(suggested && !suggested.disabled ? result.suggestedDirection : null)
      this.wizardStep.set('preflight-result')
    } catch (e: any) {
      this.errors.set(formatApiError(e).split('\n'))
    }
    this.preflighting.set(false)
    this.cdr.markForCheck()
  }

  async onStartBootstrap() {
    const pf = this.preflightResult()
    const dir = this.selectedDirection()
    if (!pf || !dir) return
    if (dir === 'pull-cloud-to-edge' && !this.confirmDataLoss()) {
      this.errors.set(['Bitte den Hinweis bestaetigen.'])
      return
    }
    // Bei `bootstrap-edge-to-cloud` zwischenschalten: User-Auswahl, damit der
    // Admin gezielt einzelne lokale User aus dem Cloud-Push ausschliessen kann.
    if (dir === 'bootstrap-edge-to-cloud') {
      await this.openUserSelection()
      return
    }
    await this.runBootstrapRequest(undefined)
  }

  private async openUserSelection() {
    this.errors.set([])
    this.loadingUsers.set(true)
    this.wizardStep.set('user-selection')
    try {
      // $limit grosszuegig bemessen — typische Edge-Setups haben < 50 User.
      // Grosse Datasets (Franchises mit hunderten Personalakten) bleiben
      // ausserhalb des Use-Cases — der Wizard ist fuer den Initial-Bootstrap
      // eines einzelnen Standorts gedacht.
      const result = await this.api.find<{
        _id: string
        loginname: string
        firstName?: string
        lastName?: string
        email?: string
        role: string
      }>('users', { $limit: 500, $sort: { loginname: 1 } })
      const users: EdgeUserOption[] = (result.data ?? []).map(u => {
        const blocked = isCloudManagedRole(u.role)
        return {
          _id: u._id,
          loginname: u.loginname,
          firstName: u.firstName,
          lastName: u.lastName,
          email: u.email,
          role: u.role,
          blocked,
          blockedReason: blocked ? 'Cloud verwaltet diese Rolle selbst.' : undefined,
        }
      })
      this.edgeUsers.set(users)
      // Default: alle nicht-blockierten User vorausgewaehlt.
      this.selectedUserIds.set(new Set(users.filter(u => !u.blocked).map(u => u._id)))
    } catch (e: unknown) {
      this.errors.set(formatApiError(e).split('\n'))
      this.edgeUsers.set([])
      this.selectedUserIds.set(new Set())
    }
    this.loadingUsers.set(false)
    this.cdr.markForCheck()
  }

  toggleUser(id: string) {
    const next = new Set(this.selectedUserIds())
    if (next.has(id)) next.delete(id)
    else next.add(id)
    this.selectedUserIds.set(next)
  }

  isUserSelected(id: string): boolean {
    return this.selectedUserIds().has(id)
  }

  selectAllUsers() {
    this.selectedUserIds.set(new Set(this.selectableUsers().map(u => u._id)))
  }

  deselectAllUsers() {
    this.selectedUserIds.set(new Set())
  }

  backToPreflight() {
    this.wizardStep.set('preflight-result')
    this.errors.set([])
  }

  async confirmUserSelection() {
    // Selektion ist immer eine Teilmenge der nicht-blockierten User.
    const selectableIds = new Set(this.selectableUsers().map(u => u._id))
    const allSelectableSelected =
      selectableIds.size > 0 &&
      [...selectableIds].every(id => this.selectedUserIds().has(id)) &&
      this.selectedUserIds().size === selectableIds.size
    // Wenn der Admin die Default-Auswahl unveraendert bestaetigt → keine
    // Allowlist senden, damit der Server den Default-Pfad faehrt (alle
    // erlaubten Rollen). Allowlist nur senden, wenn der Admin aktiv abweicht.
    const allowlist = allSelectableSelected
      ? undefined
      : [...this.selectedUserIds()].filter(id => selectableIds.has(id))
    await this.runBootstrapRequest(allowlist)
  }

  private async runBootstrapRequest(allowlist: string[] | undefined) {
    const dir = this.selectedDirection()
    if (!dir) return
    this.bootstrapping.set(true)
    this.errors.set([])
    try {
      const cloudInventory = this.preflightResult()?.cloudInventory
      const updated = await this.api.customMethod<CloudConnectionInfo>('cloud-connection', 'startBootstrap', {
        cloudUrl: this.pairing().cloudUrl,
        pairingCode: this.pairing().pairingCode,
        edgeName: this.pairing().edgeName,
        initialDirection: dir,
        confirmDataLoss: this.confirmDataLoss(),
        ...(allowlist ? { bootstrapUserAllowlist: allowlist } : {}),
        ...(cloudInventory ? { cloudInventory } : {}),
      })
      this.connectionInfo.set(updated)
      this.connectionState.set(updated.pairingStatus)
      this.wizardStep.set('progress')
      void this.pollBootstrapProgress(updated._id)
    } catch (e: unknown) {
      this.errors.set(formatApiError(e).split('\n'))
      // Bei Fehler im User-Selection-Pfad zurueck zum Auswahl-Screen, damit
      // der Admin die Selektion korrigieren oder abbrechen kann.
      if (this.wizardStep() === 'user-selection') {
        // bleibt auf user-selection
      }
    }
    this.bootstrapping.set(false)
    this.cdr.markForCheck()
  }

  /**
   * ID der Verbindung, deren Bootstrap gerade beobachtet wird. Ein einziger Poll-Lauf je Verbindung:
   * `loadConnection` startet bei jedem Aufruf einen, auch nach „Erneut versuchen“. Eine andere ID (neues Pairing
   * nach dem Zurücksetzen) löst den alten Lauf ab, `onReset` und das Zerstören der Komponente beenden ihn.
   */
  private pollingBootstrapId: string | null = null

  private async pollBootstrapProgress(id: string) {
    if (this.pollingBootstrapId === id) return
    this.pollingBootstrapId = id
    try {
      await this.pollBootstrapUntilSettled(id)
    } finally {
      if (this.pollingBootstrapId === id) this.pollingBootstrapId = null
    }
  }

  private async pollBootstrapUntilSettled(id: string) {
    // Zeitgrenze statt Zählergrenze: Die automatischen Versuche des Edge laufen bis zu drei Stunden.
    const deadline = Date.now() + 3 * 60 * 60 * 1000
    while (Date.now() < deadline && this.pollingBootstrapId === id) {
      try {
        const conn = await this.api.get<CloudConnectionInfo>('cloud-connection', id)
        // Während der Abfrage zurückgesetzt oder abgelöst: das Ergebnis gehört nicht mehr zur Ansicht.
        if (this.pollingBootstrapId !== id) return
        this.connectionInfo.set(conn)
        if (conn.bootstrapStatus === 'done') {
          this.connectionState.set('connected')
          // wizardStep zurueck auf 'input', damit ein spaeterer Disconnect
          // (z.B. durch Sync-401) nicht den haengen-gebliebenen 'progress'-
          // Step weiter rendert ("Bootstrap laeuft"-Dialog ohne Bootstrap).
          this.wizardStep.set('input')
          this.cdr.markForCheck()
          return
        }
        if (conn.bootstrapStatus === 'failed') {
          // Die Verbindung bleibt gekoppelt: Die Ansicht „Verbunden“ trägt die Anleitung zur Ursache und
          // „Erneut versuchen“. Die frühere Ansicht „Verbindungsfehler“ bot nur das Zurücksetzen an.
          this.connectionState.set('connected')
          this.errors.set([])
          this.wizardStep.set('input')
          this.cdr.markForCheck()
          return
        }
        this.progressMessage.set(
          conn.bootstrapFailure?.nextRetryAt
            ? 'Die Cloud antwortet gerade nicht. Der Edge versucht es selbst noch einmal.'
            : `Status: ${conn.bootstrapStatus} — Direction: ${conn.initialDirection}`,
        )
      } catch {
        // ignore
      }
      // Wartet der Edge auf einen automatischen Versuch, ändert sich der Zustand nur alle paar Minuten.
      await new Promise(r => setTimeout(r, this.connectionInfo()?.bootstrapFailure?.nextRetryAt ? 10_000 : 2000))
    }
  }

  /**
   * „Erneut versuchen“ nach einem fehlgeschlagenen Bootstrap, ohne neuen Pairing-Code (core#1687). Bei einem
   * wartenden Bootstrap holt der Aufruf den nächsten automatischen Versuch vor.
   */
  async onRetryBootstrap() {
    const conn = this.connectionInfo()
    if (!conn || this.retryingBootstrap()) return
    this.retryingBootstrap.set(true)
    this.errors.set([])
    try {
      await this.api.customMethod('cloud-connection', 'retryBootstrap', { cloudConnectionId: conn._id })
      await this.loadConnection()
    } catch (e: any) {
      this.errors.set(formatApiError(e).split('\n'))
    }
    this.retryingBootstrap.set(false)
    this.cdr.markForCheck()
  }

  onAbortWizard() {
    this.wizardStep.set('input')
    this.preflightResult.set(null)
    this.selectedDirection.set(null)
    this.confirmDataLoss.set(false)
    this.edgeUsers.set([])
    this.selectedUserIds.set(new Set())
    this.errors.set([])
  }

  /** Uebernimmt den persistierten Sync-Stand in die Formularfelder. */
  private applySyncSettingsFrom(conn: CloudConnectionInfo) {
    this.syncSettings.set({
      syncMode: conn.syncMode ?? 'auto',
      syncIntervalSec: conn.syncIntervalSec ?? 300,
      syncScheduleTimes: [...(conn.syncSchedule?.times ?? [])],
      syncScheduleTimezone: conn.syncSchedule?.timezone || LOCAL_TIMEZONE,
    })
  }

  /** Gueltige, entdoppelte und chronologisch sortierte Uhrzeiten. */
  private normalizedScheduleTimes(): string[] {
    const seen = new Set<string>()
    return this.syncSettings()
      .syncScheduleTimes.map(time => (time ?? '').trim())
      .filter(time => SCHEDULE_TIME_PATTERN.test(time) && !seen.has(time) && seen.add(time))
      .sort()
  }

  onSyncModeChange() {
    // Vorbelegung statt Fehlermeldung beim Umschalten: „Zeitplan" ohne Uhrzeiten
    // war genau der Zustand, der den Modus funktionsunfaehig machte. Er soll gar
    // nicht erst entstehen koennen.
    if (this.syncSettings().syncMode === 'scheduled' && this.normalizedScheduleTimes().length === 0) {
      this.syncSettings.update(v => ({ ...v, syncScheduleTimes: [DEFAULT_SCHEDULE_TIME] }))
    }
    void this.onSaveSyncMode()
  }

  addScheduleTime() {
    this.syncSettings.update(v => ({ ...v, syncScheduleTimes: [...v.syncScheduleTimes, DEFAULT_SCHEDULE_TIME] }))
    this.cdr.markForCheck()
  }

  removeScheduleTime(index: number) {
    if (this.syncSettings().syncMode === 'scheduled' && this.syncSettings().syncScheduleTimes.length <= 1) {
      this.errors.set(['Im Modus „Zeitplan" muss mindestens eine Uhrzeit hinterlegt sein.'])
      this.cdr.markForCheck()
      return
    }
    this.syncSettings.update(v => ({ ...v, syncScheduleTimes: v.syncScheduleTimes.filter((_, i) => i !== index) }))
    void this.onSaveSyncMode()
  }

  async onSaveSyncMode() {
    const conn = this.connectionInfo()
    if (!conn) return
    if (this.syncForm.syncIntervalSec().invalid()) {
      this.errors.set([
        `Das Intervall muss zwischen ${SYNC_INTERVAL_MIN_SEC} und ${SYNC_INTERVAL_MAX_SEC} Sekunden liegen.`,
      ])
      this.cdr.markForCheck()
      return
    }
    const times = this.normalizedScheduleTimes()
    if (this.syncSettings().syncMode === 'scheduled' && times.length === 0) {
      this.errors.set(['Im Modus „Zeitplan" muss mindestens eine gueltige Uhrzeit hinterlegt sein.'])
      this.cdr.markForCheck()
      return
    }
    const { syncMode, syncIntervalSec } = this.syncSettings()
    // Ein leeres Intervall (nur ausserhalb von „Automatisch" erlaubt) bleibt draussen: `null` verletzt das Schema.
    const patch: Record<string, unknown> = { syncMode, ...(syncIntervalSec != null ? { syncIntervalSec } : {}) }
    // Nur mitschicken, wenn etwas Gueltiges vorliegt — ein leeres times-Array
    // verletzt `minItems: 1` im Schema und wuerde den ganzen Patch kippen.
    if (times.length > 0) {
      patch['syncSchedule'] = { times, timezone: this.syncSettings().syncScheduleTimezone || LOCAL_TIMEZONE }
    }
    try {
      this.errors.set([])
      await this.api.patch('cloud-connection', conn._id, patch as any)
      // Reload: ohne ihn zeigt der Diagnose-Bereich weiter den alten Stand, und
      // eine serverseitige Normalisierung bliebe unsichtbar.
      await this.loadConnection()
    } catch (e: any) {
      this.errors.set(formatApiError(e).split('\n'))
      // Rollback auf den zuletzt persistierten Stand — sonst bliebe die UI auf
      // Werten stehen, die der Server abgelehnt hat.
      this.applySyncSettingsFrom(conn)
      this.cdr.markForCheck()
    }
  }

  async onSyncNow() {
    const conn = this.connectionInfo()
    if (!conn) return
    this.syncing.set(true)
    try {
      const result = await this.api.customMethod<{ pushed: number; pulled: number; durationMs: number }>(
        'cloud-connection',
        'syncNow',
        { cloudConnectionId: conn._id },
      )
      this.lastSyncResult.set(result)
      await this.loadConnection()
    } catch (e: any) {
      this.errors.set(formatApiError(e).split('\n'))
    }
    this.syncing.set(false)
    this.cdr.markForCheck()
  }

  /**
   * Reparaturweg „Benutzer neu laden" (#666): setzt am Edge den Pull-Cursor der
   * Benutzer zurueck und stoesst einen Sync an. Die Rueckfrage nennt die
   * Nebenwirkung des Sichtbarkeits-Abgleichs, denn der archiviert Benutzer, die
   * die Online-Datenbank diesem Standort nicht mehr zuordnet.
   */
  async onReloadUsers() {
    this.syncMenuOpen.set(false)
    const conn = this.connectionInfo()
    if (!conn) return
    // Kein Versprechen, wartende Benutzer-Aenderungen vorher zu senden: Der Edge lehnt in
    // dem Fall ab (#666), und die Meldung nennt den Weg ueber den Sync-Status (#673).
    if (
      !confirm(
        'Benutzer neu aus der Online-Datenbank laden?\n\nAlle Benutzer dieses Standorts werden vollständig neu geholt, auch solche, die hier fehlen. Benutzer, die die Online-Datenbank diesem Standort nicht mehr zuordnet, werden hier archiviert.\n\nWarten hier noch Benutzer-Änderungen auf das Hochladen, wird nicht neu geladen.',
      )
    )
      return
    this.reloadingUsers.set(true)
    // Ein Ergebnis von vorhin daneben stehen zu lassen, laesst einen Fehler wie Erfolg aussehen.
    this.lastReloadUsersResult.set(null)
    try {
      const result = await this.api.customMethod<{ pulled: number; lastError?: string }>(
        'cloud-connection',
        'reloadUsers',
        { cloudConnectionId: conn._id },
      )
      this.lastReloadUsersResult.set(result)
      await this.loadConnection()
    } catch (e: any) {
      this.errors.set(formatApiError(e).split('\n'))
    }
    this.reloadingUsers.set(false)
    this.cdr.markForCheck()
  }

  async onDisconnect() {
    this.confirmingDisconnect.set(false)
    const conn = this.connectionInfo()
    if (!conn) return
    try {
      await this.api.remove('cloud-connection', conn._id)
      this.connectionInfo.set(null)
      this.connectionState.set('disconnected')
      this.wizardStep.set('input')
      this.pairing.update(v => ({ ...v, pairingCode: '' }))
    } catch (e: any) {
      this.errors.set(formatApiError(e).split('\n'))
    }
    this.cdr.markForCheck()
  }

  async onReset() {
    this.pollingBootstrapId = null
    const conn = this.connectionInfo()
    if (conn) {
      await this.api.remove('cloud-connection', conn._id).catch(() => undefined)
    }
    this.connectionInfo.set(null)
    this.connectionState.set('disconnected')
    this.wizardStep.set('input')
    this.pairing.set({ cloudUrl: DEFAULT_CLOUD_URL, pairingCode: '', edgeName: '' })
    this.errors.set([])
    // Edge-Name wieder aus der lokalen `locations`-Tabelle als Default befuellen,
    // damit der Wizard nach Reset nicht mit leerem Feld startet.
    await this.loadDefaultEdgeName()
    this.cdr.markForCheck()
  }

  /** Default-Wert fuer das Edge-Name-Feld aus der lokalen `locations`-Tabelle.
   *  Wird beim initialen Load und nach jedem Reset aufgerufen — sonst muesste
   *  der User den Standortnamen jedes Mal manuell wieder eintippen. */
  private async loadDefaultEdgeName() {
    try {
      const locResult = await this.api.find<{ name: string }>('locations', { $limit: 1 })
      if (locResult.data.length > 0 && locResult.data[0].name) {
        this.pairing.update(v => ({ ...v, edgeName: locResult.data[0].name }))
      }
    } catch {
      // Keine Locations verfuegbar — Wizard bleibt mit leerem Feld
    }
  }

  // Identisch zu onReset, aber als gut sichtbarer Recovery-Pfad bei
  // bootstrapStatus === 'failed' im Connected-View. Trennt die Verbindung
  // hart (DELETE auf cloud-connection inkl. Cloud-Side-Notification ueber
  // notifyCloudOnDisconnect-Hook) und setzt den Wizard zurueck.
  async onForceReset() {
    await this.onReset()
  }

  // Hard-Delete aus dem Diagnose-Drawer im Connected-View. Funktional identisch
  // zu onReset (entfernt SQLite-Eintrag, notifyCloudOnDisconnect-Hook macht
  // Best-Effort-DELETE auf Cloud-Side); separater Confirm-Dialog mit klarer
  // Halbzustand-Warnung. Bei Cloud-Unreachable bleibt der Cloud-Doc verwaist —
  // der User kann ihn dann im Cloud-Admin-Dashboard manuell entfernen.
  async onHardDelete() {
    this.confirmingHardDelete.set(false)
    await this.onReset()
  }
}
