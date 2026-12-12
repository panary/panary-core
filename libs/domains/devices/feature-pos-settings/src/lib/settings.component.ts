import { ChangeDetectionStrategy, Component, computed, effect, inject, OnInit, signal, untracked } from '@angular/core'
import { CommonModule } from '@angular/common'
import { HttpClient } from '@angular/common/http'
import { lastValueFrom, map } from 'rxjs'
import { ThemeServiceService, UiScaleService } from '@panary/shared/data-access-theme'
import { UiDensity, type UiDensityLevel } from '@panary/devices/domain'
import { POS_PIN_LENGTH } from '@panary/users/domain'
import { EMPTY_PIN_CHANGE, pinChangeError, pinChangeSchema, type PinChange } from './pin-change-form'
import { LocationService } from '@panary/locations/data-access'
import {
  ConnectionService,
  errorName,
  LanguageService,
  OFFLINE_OUTBOX,
  OFFLINE_REPLAY,
  ReturnAfterOrderService,
  withPosOperatorToken,
} from '@panary/shared/data-access'
import type { OfflineOutboxRejectedEntry } from '@panary/shared-common'
import { APP_CONFIG, DeviceConfigService } from '@panary/shared/data-access-config'
import { KioskService, LogService } from '@panary/shared/data-access-updater'
import { DeviceAssignmentService } from '@panary/devices/data-access'
import { form, FormField } from '@angular/forms/signals'
import { ActivatedRoute, Router } from '@angular/router'
import { toSignal } from '@angular/core/rxjs-interop'

import { NotificationService } from '@panary/shared/ui-notifications'
import { MatTooltipModule } from '@angular/material/tooltip'
import { TranslateModule, TranslateService } from '@ngx-translate/core'
import { UnpairDeviceDialogComponent } from './unpair-device-dialog/unpair-device-dialog.component'
import { type KioskAction, KioskPinDialogComponent } from './kiosk-pin-dialog/kiosk-pin-dialog.component'
import { UpdateStatusCardComponent } from './update-status-card.component'
import { edgeHealthUrl } from './edge-health-url'
import { IconComponent, type IconName, PageHeaderComponent } from '@panary/shared/ui-common'

/**
 * Serverseitiger Ausschnitt des eingeloggten Mitarbeiters. Wird per
 * `usersService.get(_id)` frisch geladen — bewusst NICHT aus dem localStorage:
 * `employeeNumber` ist das alleinige Credential fuer Time-Clock-Aktionen und
 * darf den Prozess nicht ueberdauern (siehe login.component.ts).
 */
interface PosProfileUser {
  _id: string
  firstName?: string
  lastName?: string
  staffRole?: string
  employeeNumber?: string
  role?: string
  hasPosPin?: boolean
}

/** localStorage-Basis (Name/Initialen) angereichert um den Server-Record. */
interface PosDisplayUser extends Partial<PosProfileUser> {
  initials?: string
}

interface EdgeServerInfo {
  status: string
  uptime: number
  version: string
  systemMode: string
  nodeVersion: string
  platform: string
  hostname: string
  memory: { rss: number; heapUsed: number; heapTotal: number }
  localIp: string
  port: number
  database: { type: string }
}

/** Abschnitte der Seite; `?section=` wählt einen (Seitenleiste dieser Seite). */
const SETTINGS_SECTIONS = ['general', 'users', 'design', 'printer', 'connection', 'info'] as const
type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

function isSettingsSection(value: string | null): value is SettingsSection {
  return (SETTINGS_SECTIONS as readonly (string | null)[]).includes(value)
}

@Component({
  selector: 'lib-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [
    IconComponent,
    PageHeaderComponent,
    CommonModule,
    FormField,
    MatTooltipModule,
    TranslateModule,
    UnpairDeviceDialogComponent,
    KioskPinDialogComponent,
    UpdateStatusCardComponent,
  ],
  templateUrl: './settings.component.html',
})
export class SettingsComponent implements OnInit {
  themeService = inject(ThemeServiceService)
  /**
   * Nur zur Anzeige: Die Zuweisung ist die Zugriffsentscheidung und liegt
   * deshalb NIE im Geraete-Self-Service (ADR 0023). Am Terminal soll aber
   * nachvollziehbar sein, warum der Login-Screen so aussieht wie er aussieht.
   */
  protected readonly deviceAssignment = inject(DeviceAssignmentService)
  uiScaleService = inject(UiScaleService)
  languageService = inject(LanguageService)
  protected readonly returnAfterOrder = inject(ReturnAfterOrderService)
  locationService = inject(LocationService)
  connectionService = inject(ConnectionService)
  deviceConfigService = inject(DeviceConfigService)
  router = inject(Router)
  translateService = inject(TranslateService)
  #http = inject(HttpClient)
  appConfig = inject(APP_CONFIG)
  // Connect-Tier: nur in der POS-App belegt (admin liefert keinen Provider → null).
  #outbox = inject(OFFLINE_OUTBOX, { optional: true })
  #replay = inject(OFFLINE_REPLAY, { optional: true })
  #notifications = inject(NotificationService)
  #logService = inject(LogService)

  readonly #route = inject(ActivatedRoute)

  /**
   * Gewählter Abschnitt — einzige Quelle ist `?section=` (core#832). Das „Mehr"-Menü der Rail springt
   * so hinein, und die Seitenleiste schreibt dorthin: Ein lokaler Zustand daneben liefe auseinander,
   * und ein erneuter Sprung auf dieselbe URL bliebe ohne Wirkung.
   */
  readonly activeSection = toSignal(
    this.#route.queryParamMap.pipe(
      map(params => {
        const section = params.get('section')
        return isSettingsSection(section) ? section : 'general'
      }),
    ),
    { initialValue: 'general' as SettingsSection },
  )

  selectSection(section: SettingsSection): void {
    void this.router.navigate([], { relativeTo: this.#route, queryParams: { section }, replaceUrl: true })
  }
  menuOpen = signal(false)

  // Unpair-Dialog (Verbindungs-Sektion → Danger-Zone)
  showUnpairDialog = signal(false)
  protected readonly kiosk = inject(KioskService)
  /** Offener Kiosk-PIN-Dialog; `null` = keiner. */
  protected readonly kioskAction = signal<KioskAction | null>(null)
  protected readonly kioskStatusKey = computed(() => {
    const status = this.kiosk.status()
    if (!status) return 'SETTINGS.KIOSK_DESC'
    if (!status.releaseBuild) return 'SETTINGS.KIOSK_STATUS_DEBUG'
    if (!status.enabled) return 'SETTINGS.KIOSK_STATUS_DISABLED'
    if (!status.paired) return 'SETTINGS.KIOSK_STATUS_UNPAIRED'
    if (status.windowMode) return 'SETTINGS.KIOSK_STATUS_WINDOW_MODE'
    return 'SETTINGS.KIOSK_STATUS_ACTIVE'
  })

  // Diagnose & Logs (Tauri und Android-Wrapper) — In-App-Ansicht + Export der nativen Logdatei
  /** `null` ohne Logdatei (Browser/Dev/admin); entscheidet auch zwischen „Ordner öffnen" und „Teilen". */
  protected readonly logExportMode = this.#logService.exportMode()
  showLogs = signal(false)
  logsLoading = signal(false)
  logContent = signal('')

  // Edge Server Info
  edgeInfo = signal<EdgeServerInfo | null>(null)

  // User State
  currentUser = signal<any>(null)
  readonly pinChange = signal<PinChange>({ ...EMPTY_PIN_CHANGE })
  readonly pinForm = form(this.pinChange, p => pinChangeSchema(p, POS_PIN_LENGTH))
  pinError = signal<string | null>(null)
  isSaving = signal(false)
  saveMessage = signal<string | null>(null)

  // Serverseitiges Profil (Personalnummer etc.). Der localStorage-Eintrag traegt
  // nur Name/Initialen — alles Weitere kommt frisch vom Edge.
  readonly profileUser = signal<PosProfileUser | null>(null)
  readonly profileLoading = signal(false)
  readonly profileError = signal(false)

  /** localStorage-Basis + Server-Anreicherung. Offline bleibt die Karte nutzbar. */
  readonly displayUser = computed<PosDisplayUser | null>(() => {
    const base = this.currentUser() as PosDisplayUser | null
    const fresh = this.profileUser()
    if (!base && !fresh) return null
    return { ...(base ?? {}), ...(fresh ?? {}) }
  })

  // Theme options
  themeOptions: Array<{ value: string; label: string; icon: IconName }> = [
    { value: 'system', label: 'SETTINGS.THEME_SYSTEM', icon: 'circle-half' },
    { value: 'light', label: 'SETTINGS.THEME_LIGHT', icon: 'sun' },
    { value: 'dark', label: 'SETTINGS.THEME_DARK', icon: 'moon' },
  ]

  // Fluide UI-Skalierung (PNRY-FEAT-POS-UI-SCALE-001) — analog themeOptions
  densityOptions: Array<{ value: UiDensityLevel; label: string; icon: IconName }> = [
    { value: UiDensity.COMPACT, label: 'SETTINGS.UI_SCALE_DENSITY_COMPACT', icon: 'list-dashes' },
    { value: UiDensity.DEFAULT, label: 'SETTINGS.UI_SCALE_DENSITY_DEFAULT', icon: 'rows' },
    { value: UiDensity.COMFORTABLE, label: 'SETTINGS.UI_SCALE_DENSITY_COMFORTABLE', icon: 'square-split-vertical' },
    { value: UiDensity.LARGE, label: 'SETTINGS.UI_SCALE_DENSITY_LARGE', icon: 'magnifying-glass-plus' },
  ]

  // Offline-Outbox (Connect-Tier): Zähler reaktiv aus dem Store-Signal, Detailliste async.
  readonly hasOutbox = this.#outbox !== null
  readonly outboxPending = computed(() => this.#outbox?.pendingCount() ?? 0)
  readonly outboxRejected = computed(() => this.#outbox?.rejectedCount() ?? 0)
  readonly rejectedEntries = signal<readonly OfflineOutboxRejectedEntry[]>([])
  readonly isRetrying = signal(false)

  // Connection-Section: Device-Konfiguration + Tier-Modell
  readonly deviceConfig = computed(() => this.deviceConfigService.getConfig())
  readonly tier = this.connectionService.tier
  readonly showsCloudSyncStatus = this.connectionService.showsCloudSyncStatus
  readonly syncStaleness = this.connectionService.syncStaleness
  readonly tierLabelKey = computed<string>(() => {
    switch (this.tier()) {
      case 'cloud-direct':
        return 'SETTINGS.BACKEND_TIER_CLOUD_DIRECT'
      case 'standalone':
        return 'SETTINGS.BACKEND_TIER_STANDALONE'
      case 'edge-with-cloud':
        return 'SETTINGS.BACKEND_TIER_EDGE_WITH_CLOUD'
      default:
        return 'SETTINGS.BACKEND_TIER_UNKNOWN'
    }
  })

  constructor() {
    this.loadCurrentUser()
    // Detailliste der abgelehnten Einträge an den reaktiven Zähler koppeln (angular.md §2.1).
    effect(() => {
      this.outboxRejected()
      untracked(() => void this.#loadRejected())
    })

    // Profil nachladen, sobald die Verbindung steht (angular.md §2.1: async-Body
    // in untracked(), sonst Effect-Loop über die Signals in #loadProfile).
    effect(() => {
      const status = this.connectionService.connectionState().status
      untracked(() => {
        if (status === 'authenticated') void this.#loadProfile()
      })
    })
  }

  /**
   * Laedt den eingeloggten Mitarbeiter frisch vom Edge. Die Personalnummer liegt
   * bewusst nicht im localStorage (Time-Clock-Credential). Der Edge liefert sie
   * Geraeten nur mit dem Bediener-Token des eingeloggten Mitarbeiters aus (panary/panary-core#1202).
   */
  async #loadProfile(): Promise<void> {
    const userId = (this.currentUser() as { _id?: string } | null)?._id
    if (!userId) return

    this.profileLoading.set(true)
    this.profileError.set(false)
    try {
      const user = (await this.connectionService.usersService.get(userId, withPosOperatorToken())) as PosProfileUser
      this.profileUser.set(user)
    } catch {
      // Offline oder Edge nicht erreichbar — die Karte bleibt mit den
      // localStorage-Werten bedienbar, nur die Personalnummer fehlt.
      this.profileError.set(true)
    } finally {
      this.profileLoading.set(false)
    }
  }

  async #loadRejected(): Promise<void> {
    if (!this.#outbox) return
    this.rejectedEntries.set(await this.#outbox.rejected())
  }

  /**
   * Operator-Retry: alle abgelehnten Einträge zurück auf pending setzen und sofort einen
   * Replay anstoßen (sonst greift der periodische Poll). Einträge mit fehlerhaftem Payload
   * werden dabei erneut abgelehnt — Hinweis im Toast.
   */
  async retryRejected(): Promise<void> {
    if (!this.#outbox || this.isRetrying()) return
    this.isRetrying.set(true)
    try {
      const count = await this.#outbox.requeueRejected()
      await this.#replay?.replayNow()
      await this.#loadRejected()
      this.#notifications.success(this.translateService.instant('SETTINGS.OUTBOX_RETRY_DONE', { count }))
    } finally {
      this.isRetrying.set(false)
    }
  }

  /**
   * „Jetzt synchronisieren": Backoff aller pending-Einträge zurücksetzen + sofort
   * replayen — für Einträge, die nach Fehlversuchen im Backoff stecken und sonst erst
   * nach Stunden erneut versucht würden.
   */
  async syncNow(): Promise<void> {
    if (!this.#outbox || this.isRetrying()) return
    this.isRetrying.set(true)
    try {
      const count = await this.#outbox.resetPendingBackoff()
      await this.#replay?.replayNow()
      this.#notifications.success(this.translateService.instant('SETTINGS.OUTBOX_SYNC_NOW_DONE', { count }))
    } finally {
      this.isRetrying.set(false)
    }
  }

  /**
   * Operator-Verwerfen: abgelehnte Einträge endgültig aus der Outbox löschen — für
   * unwiederbringliche Bad-Payload-Einträge, die nie syncen (z. B. das alte createdBy:'').
   */
  async discardRejected(): Promise<void> {
    if (!this.#outbox || this.isRetrying()) return
    if (!confirm(this.translateService.instant('SETTINGS.OUTBOX_DISCARD_CONFIRM'))) return
    this.isRetrying.set(true)
    try {
      const count = await this.#outbox.clearRejected()
      await this.#loadRejected()
      this.#notifications.success(this.translateService.instant('SETTINGS.OUTBOX_DISCARD_DONE', { count }))
    } finally {
      this.isRetrying.set(false)
    }
  }

  async ngOnInit() {
    // Zustand der Shell für die Kiosk-Karte; ausserhalb von Tauri ein No-Op.
    void this.kiosk.refresh().catch(() => undefined)
    try {
      // Adresse des gekoppelten Edge, nicht fest localhost:3030 (panary/panary-core#1649).
      const url = edgeHealthUrl(this.deviceConfigService.getConfig()?.serverUrl, this.appConfig.apiUrl)
      if (!url) return
      const info = await lastValueFrom(this.#http.get<EdgeServerInfo>(url))
      this.edgeInfo.set(info)
    } catch {
      /* Server nicht erreichbar */
    }
  }

  formatUptime(seconds: number): string {
    const d = Math.floor(seconds / 86400)
    const h = Math.floor((seconds % 86400) / 3600)
    const m = Math.floor((seconds % 3600) / 60)
    const parts: string[] = []
    if (d > 0) parts.push(`${d}d`)
    if (h > 0) parts.push(`${h}h`)
    parts.push(`${m}m`)
    return parts.join(' ')
  }

  formatBytes(bytes: number): string {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  }

  loadCurrentUser() {
    try {
      const stored = localStorage.getItem('pos_current_user')
      if (stored) {
        this.currentUser.set(JSON.parse(stored))
      }
    } catch (e) {
      // Nur der Name: Die SyntaxError-Meldung zitiert ein Stück des gespeicherten Users.
      console.error('[Settings] pos_current_user in localStorage nicht lesbar:', errorName(e))
    }
  }

  async updatePin() {
    this.pinError.set(null)
    this.saveMessage.set(null)

    const invalid = pinChangeError(this.pinForm)
    if (invalid) {
      this.pinError.set(this.translateService.instant(invalid, { length: POS_PIN_LENGTH }))
      return
    }
    const { currentPin, newPin } = this.pinChange()

    const user = this.currentUser()
    if (!user || !user._id) return

    this.isSaving.set(true)

    try {
      // changePin statt patch: der POS-Client authentifiziert sich als Geraet
      // und darf `users` nicht patchen (403). Die Custom-Method weist den
      // Mitarbeiter ueber den aktuellen PIN aus.
      await (
        this.connectionService.usersService as unknown as {
          changePin: (d: { userId: string; currentPin: string; newPin: string }) => Promise<unknown>
        }
      ).changePin({ userId: user._id, currentPin, newPin })

      this.saveMessage.set(this.translateService.instant('SETTINGS.PIN_CHANGED'))
      this.pinForm().reset({ ...EMPTY_PIN_CHANGE })
    } catch (error: any) {
      const code = error?.code
      if (code === 401) {
        this.pinError.set(this.translateService.instant('SETTINGS.PIN_WRONG_CURRENT'))
      } else if (code === 429) {
        this.pinError.set(this.translateService.instant('SETTINGS.PIN_TOO_MANY_ATTEMPTS'))
      } else if (code === 400 && error?.message) {
        this.pinError.set(error.message)
      } else {
        this.pinError.set(this.translateService.instant('COMMON.SAVE_ERROR'))
      }
    } finally {
      this.isSaving.set(false)
    }
  }

  setTheme(val: any) {
    if (val && typeof val === 'string') {
      this.themeService.setTheme(val)
    }
  }

  setUiDensity(level: UiDensityLevel) {
    // Wirkt sofort (Live-Vorschau) — der Service aendert nur --pnry-density, kein Reload noetig.
    this.uiScaleService.setDensity(level)
  }

  /** Nur im gepackten Tauri-Client verfügbar (Browser/Dev/admin → ausgeblendet). */
  protected isDesktop(): boolean {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  }

  protected async toggleLogs(): Promise<void> {
    const next = !this.showLogs()
    this.showLogs.set(next)
    if (next) await this.refreshLogs()
  }

  protected async refreshLogs(): Promise<void> {
    this.logsLoading.set(true)
    try {
      const content = await this.#logService.readLogs()
      this.logContent.set(content.trim() || this.translateService.instant('SETTINGS.LOGS_EMPTY'))
    } finally {
      this.logsLoading.set(false)
    }
  }

  /** Öffnet den Log-Ordner (Tauri) bzw. das Teilen-Menü (Android), damit die Datei versendbar ist. */
  protected async exportLogs(): Promise<void> {
    try {
      await this.#logService.exportLogs()
    } catch {
      const key = this.logExportMode === 'share' ? 'SETTINGS.LOGS_SHARE_ERROR' : 'SETTINGS.LOGS_EXPORT_ERROR'
      this.#notifications.error(this.translateService.instant(key))
    }
  }

  protected async copyLogs(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.logContent())
      this.#notifications.success(this.translateService.instant('SETTINGS.LOGS_COPIED'))
    } catch {
      /* Clipboard nicht verfügbar — still ignorieren */
    }
  }
}
