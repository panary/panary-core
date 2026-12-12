import { effect, inject, Injectable, untracked } from '@angular/core'
import { ConnectionService, describeErrorForLog } from '@panary/shared/data-access'
import { AppConfigService } from '@panary/shared/data-access-config'
import { UpdateService } from '@panary/shared/data-access-updater'
import { buildUpdateStatusReport } from './update-status-report'

/**
 * Meldet den Zustand der Update-Prüfung an den Edge (panary/panary-core#1612), der ihn im Heartbeat an die Cloud
 * weiterreicht. Gesendet wird bei jeder Anmeldung am Socket und nach jeder abgeschlossenen Prüfung.
 *
 * Reine Anzeige: Ein Fehlschlag wird einmal protokolliert und sonst übergangen. Kein Wiederholen und keine Outbox,
 * weil die nächste Prüfung (30 min) oder die nächste Anmeldung ohnehin den aktuellen Stand sendet.
 * Im Tier `cloud-direct` gibt es keinen Edge, der den Stand weiterreichen könnte.
 */
@Injectable({ providedIn: 'root' })
export class UpdateStatusReporter {
  readonly #connection = inject(ConnectionService)
  readonly #update = inject(UpdateService)
  readonly #config = inject(AppConfigService)

  constructor() {
    effect(() => {
      // Bewusst getrackt: Anmeldung, Abschluss einer Prüfung, Version erst nach dem Lesen aus Tauri bekannt.
      if (!this.#connection.isAuthenticated()) return
      this.#update.lastCheckAt()
      this.#update.installedVersion()
      untracked(() => void this.send())
    })
  }

  async send(): Promise<void> {
    if (this.#connection.tier() === 'cloud-direct') return
    // Vor der ersten Prüfung gibt es nichts zu melden: Ein „unsupported“ mit Zeitstempel „jetzt“ stünde sonst bis
    // zur Prüfung in der Cloud. `lastCheckAt` ändert sich mit dem Ergebnis, der Effekt sendet dann erneut.
    if (this.#update.lastResult() === null) return
    const report = buildUpdateStatusReport(
      {
        installedVersion: this.#update.installedVersion(),
        lastCheckAt: this.#update.lastCheckAt(),
        lastResult: this.#update.lastResult(),
        lastError: this.#update.lastError(),
        updateAvailable: this.#update.updateAvailable(),
      },
      this.#config.appVersion,
      new Date(),
    )
    try {
      await this.#connection.deviceUpdateStatusService.create(report)
    } catch (error) {
      console.warn('[update] Update-Status nicht gemeldet:', describeErrorForLog(error))
    }
  }
}
