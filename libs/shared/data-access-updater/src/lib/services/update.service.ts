import { computed, Injectable, signal } from '@angular/core'
import { deriveNetworkCause, parseEndpointDiagnosis, type UpdateNetworkCause } from './update-diagnosis'
import { classifyUpdaterError, type UpdateErrorKind, type UpdatePhase } from './update-error'

export interface UpdateInfo {
  version: string
  date?: string
  body?: string
}

export type UpdateCheckResult = 'up-to-date' | 'update-available' | 'error' | 'unsupported'

export interface UpdateErrorState {
  phase: UpdatePhase
  kind: UpdateErrorKind
  /** Rohmeldung des Updater-Plugins. */
  message: string
  /** Nur bei `network`: Ursache aus der Fehlerkette des Rust-Befehls, solange dieser antwortet. */
  cause?: UpdateNetworkCause
  /** Fehlerkette von außen nach innen, zusammen mit `cause`. */
  chain?: string[]
}

/** Wie lange ohne erfolgreiche Prüfung, bis ein Fehler den Punkt in der Navigation rechtfertigt. */
export const UPDATE_ERROR_ATTENTION_MS = 24 * 60 * 60 * 1000

/** `check()` hängt sonst bei einer toten Verbindung bis zum Neustart (tauri-plugin-updater: `timeout: None`). */
export const UPDATE_CHECK_TIMEOUT_MS = 30_000
/** Der Timeout von reqwest gilt für den ganzen Body, deshalb ist der Wert für ein Installer-Paket großzügig. */
export const UPDATE_DOWNLOAD_TIMEOUT_MS = 600_000

const LAST_SUCCESS_KEY = 'pos_update_last_success'

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

// `withGlobalTauri: true` (tauri.conf.json) stellt `window.__TAURI__.core.invoke` bereit. Eine Abhängigkeit auf
// `@tauri-apps/api` gibt es bewusst nicht: Ihre Version ist per Override an Cargo-`tauri` gekoppelt.
function tauriInvoke<T>(cmd: string): Promise<T> {
  const invoke = (window as unknown as { __TAURI__?: { core?: { invoke?: (c: string) => Promise<T> } } }).__TAURI__
    ?.core?.invoke
  if (!invoke) return Promise.reject(new Error('Tauri invoke nicht verfuegbar'))
  return invoke(cmd)
}

function readLastSuccess(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(LAST_SUCCESS_KEY)
  } catch {
    return null
  }
}

function writeLastSuccess(iso: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LAST_SUCCESS_KEY, iso)
  } catch {
    // Speicher gesperrt: der Zeitpunkt gilt dann nur bis zum Neustart.
  }
}

@Injectable({ providedIn: 'root' })
export class UpdateService {
  readonly updateAvailable = signal<UpdateInfo | null>(null)
  readonly hasUpdate = computed(() => this.updateAvailable() !== null)
  readonly isChecking = signal(false)
  readonly isDownloading = signal(false)
  readonly downloadProgress = signal(0)

  /** Version der laufenden App laut Tauri; `null` außerhalb von Tauri oder solange sie nicht gelesen ist. */
  readonly installedVersion = signal<string | null>(null)
  readonly lastCheckAt = signal<string | null>(null)
  /** Überlebt den Neustart, sonst läge der Punkt nach jedem Start auf einem Terminal, das gestern noch geprüft hat. */
  readonly lastSuccessfulCheckAt = signal<string | null>(readLastSuccess())
  /** `null`, solange noch nie geprüft wurde. */
  readonly lastResult = signal<UpdateCheckResult | null>(null)
  readonly lastError = signal<UpdateErrorState | null>(null)

  /**
   * Ob die Navigation einen Punkt zeigt: sofort bei einem gefundenen Update, bei einem Fehler erst, wenn die
   * letzte erfolgreiche Prüfung älter als 24 h ist oder fehlt. Ein kurzer Netzaussetzer bleibt so unsichtbar.
   */
  readonly needsAttention = computed(() => {
    if (this.hasUpdate()) return true
    if (this.lastResult() !== 'error') return false
    // `lastCheckAt` wird bei jeder Prüfung neu gesetzt, auch bei einem wiederholten Fehler. Ohne diese Abhängigkeit
    // bliebe das Ergebnis gecacht, die Uhr allein löst in einem computed nichts aus (Prüfung alle 30 min).
    this.lastCheckAt()
    const last = this.lastSuccessfulCheckAt()
    const lastMs = last ? Date.parse(last) : NaN
    return Number.isNaN(lastMs) || Date.now() - lastMs > UPDATE_ERROR_ATTENTION_MS
  })

  private checkInterval: ReturnType<typeof setInterval> | null = null

  startPeriodicCheck(intervalMs = 30 * 60 * 1000): void {
    if (!isTauri()) {
      this.lastResult.set('unsupported')
      return
    }
    void this.#loadInstalledVersion()

    // Erster Check nach 5 Sekunden
    setTimeout(() => void this.checkForUpdate(), 5000)

    this.checkInterval = setInterval(() => void this.checkForUpdate(), intervalMs)
  }

  stopPeriodicCheck(): void {
    if (this.checkInterval) {
      clearInterval(this.checkInterval)
      this.checkInterval = null
    }
  }

  /**
   * Prüft einmal auf ein Update. Liefert das Ergebnis, oder `null`, wenn gerade schon geprüft oder installiert
   * wird: Der laufende Vorgang schreibt den Zustand, ein zweiter dürfte ihn nicht überholen.
   */
  async checkForUpdate(): Promise<UpdateCheckResult | null> {
    if (!isTauri()) {
      this.lastResult.set('unsupported')
      return 'unsupported'
    }
    if (this.isChecking() || this.isDownloading()) return null

    this.isChecking.set(true)
    void this.#loadInstalledVersion()

    try {
      const { check } = await import('@tauri-apps/plugin-updater')
      const update = await check({ timeout: UPDATE_CHECK_TIMEOUT_MS })

      if (update) {
        this.updateAvailable.set({
          version: update.version,
          date: update.date,
          body: update.body ?? undefined,
        })
        return this.#recordSuccess('update-available')
      }
      this.updateAvailable.set(null)
      return this.#recordSuccess('up-to-date')
    } catch (error) {
      return this.#recordError('check', error)
    } finally {
      this.isChecking.set(false)
    }
  }

  async downloadAndInstall(): Promise<void> {
    if (!isTauri() || this.isDownloading()) return

    this.isDownloading.set(true)
    this.downloadProgress.set(0)

    try {
      const { check } = await import('@tauri-apps/plugin-updater')
      const update = await check({ timeout: UPDATE_CHECK_TIMEOUT_MS })

      if (!update) {
        // Das Update ist seit der letzten Prüfung verschwunden (Release zurückgezogen): sichtbar machen.
        this.updateAvailable.set(null)
        this.#recordSuccess('up-to-date')
        this.isDownloading.set(false)
        return
      }

      let totalLength = 0
      let downloaded = 0

      await update.downloadAndInstall(
        event => {
          switch (event.event) {
            case 'Started':
              totalLength = event.data.contentLength ?? 0
              break
            case 'Progress':
              downloaded += event.data.chunkLength
              if (totalLength > 0) {
                this.downloadProgress.set(Math.round((downloaded / totalLength) * 100))
              }
              break
            case 'Finished':
              this.downloadProgress.set(100)
              break
          }
        },
        { timeout: UPDATE_DOWNLOAD_TIMEOUT_MS },
      )

      // Neustart auslösen
      const { relaunch } = await import('@tauri-apps/plugin-process')
      await relaunch()
    } catch (error) {
      this.#recordError('install', error)
      this.isDownloading.set(false)
      this.downloadProgress.set(0)
    }
  }

  #recordSuccess(result: 'up-to-date' | 'update-available'): UpdateCheckResult {
    const now = new Date().toISOString()
    this.lastCheckAt.set(now)
    this.lastSuccessfulCheckAt.set(now)
    writeLastSuccess(now)
    this.lastResult.set(result)
    this.lastError.set(null)
    const version = this.updateAvailable()?.version
    console.info(`[update] Prüfung abgeschlossen: ${result}${version ? ` (${version})` : ''}`)
    return result
  }

  #recordError(phase: UpdatePhase, error: unknown): UpdateCheckResult {
    const { kind, message } = classifyUpdaterError(error, phase)
    this.lastCheckAt.set(new Date().toISOString())
    this.lastResult.set('error')
    const state: UpdateErrorState = { phase, kind, message }
    this.lastError.set(state)
    // Nur Phase, Klasse und Plugin-Meldung (Endpoint-URL, kein Geheimnis), nie das Fehlerobjekt selbst.
    console.error(`[update] ${phase === 'check' ? 'Prüfung' : 'Installation'} fehlgeschlagen (${kind}): ${message}`)
    // Die Ursache kommt nachträglich: Der Befehl schickt einen eigenen Request (bis 30 s) und soll weder den
    // Knopf noch das Ergebnis der Prüfung aufhalten.
    if (kind === 'network') void this.#diagnoseNetwork(state)
    return 'error'
  }

  /**
   * `tauri-plugin-updater` nennt bei Transportfehlern nur „error sending request“. Der Rust-Befehl wiederholt den GET
   * und liefert die Fehlerkette (DNS, TLS, Proxy, Zeitüberschreitung). Scheitert er selbst, bleibt es bei „Netzwerk“.
   */
  async #diagnoseNetwork(state: UpdateErrorState): Promise<void> {
    try {
      const diagnosis = parseEndpointDiagnosis(await tauriInvoke<unknown>('diagnose_update_endpoint'))
      // Ein neuerer Fehler oder Erfolg hat den Zustand schon ersetzt: nichts Veraltetes darüberschreiben.
      if (!diagnosis || this.lastError() !== state) return
      // Der Endpoint antwortet jetzt: Der Fehler war flüchtig, eine „Ursache“ gäbe es nicht. Anzeige bleibt „Netzwerk“.
      if (diagnosis.ok) {
        console.info('[update] Endpoint beim Nachprüfen erreichbar, der Netzwerkfehler war vermutlich vorübergehend')
        return
      }
      const cause = deriveNetworkCause(diagnosis)
      this.lastError.set({ ...state, cause, chain: diagnosis.chain })
      console.error(
        `[update] Netzwerkursache: ${cause}${diagnosis.chain.length ? ` (${diagnosis.chain.join(' > ')})` : ''}`,
      )
    } catch (error) {
      console.warn(
        `[update] Netzwerkursache nicht ermittelbar: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  async #loadInstalledVersion(): Promise<void> {
    if (this.installedVersion()) return
    try {
      this.installedVersion.set(await tauriInvoke<string>('plugin:app|version'))
    } catch (error) {
      console.warn(`[update] App-Version nicht lesbar: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
