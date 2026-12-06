import { ChangeDetectionStrategy, Component, inject } from '@angular/core'
import { TranslateModule } from '@ngx-translate/core'
import { UpdateMonitorService } from '../core/update-monitor.service'
import { AdminIconComponent } from '../shared/icon/icon'

/**
 * Hinweis „Neue Version verfügbar" (core#1439): Der Edge meldet eine andere Version als die geladene Oberfläche.
 * Nicht blockierend, mit Neuladen und „Später". Sitzt unten mittig, der Cloud-Status-Banner oben. Den
 * Offline-Hinweis „Edge nicht erreichbar" trägt er bewusst nicht mit: anderer Zustand, anderer Text.
 *
 * Die Fläche ist weiß (`surface-panel`) mit 2-px-Rand in `accent-ink`, Schrift `ink`, wie der Hinweis im
 * cloud-Admin (panary/panary-cloud#2510, hier core#1609; vorher deckend grün, core#1603). Grün tragen nur Rand und
 * Symbol. „Neu laden“ ist ein dunkler Knopf (`bg-ink`, Schrift `surface-panel`). Alle Farben sind Theme-Variablen,
 * im Dark-Theme wird daraus eine dunkle Fläche mit Mint-Rand und hellem Knopf, ohne `dark:`-Klassen. Hover per
 * Deckkraft statt `/NN`-Modifier auf Token-Farben (die backt Tailwind statisch ein, cloud#1436).
 * Unter `sm` steht der Text oben, die Knöpfe darunter; die feste Breite verhindert, dass die Pille an `left-1/2`
 * auf die halbe Fensterbreite schrumpft.
 */
@Component({
  selector: 'app-update-banner',
  standalone: true,
  imports: [TranslateModule, AdminIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (monitor.visible()) {
      <div class="fixed bottom-4 left-1/2 -translate-x-1/2 z-[1000] w-[92vw] sm:w-max max-w-[min(92vw,40rem)]">
        <div
          class="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2 rounded-xl border-2 border-accent-ink
                 bg-surface-panel px-4 py-3 text-ink shadow-xl"
          role="status"
          aria-live="polite"
          data-testid="update-banner"
        >
          <app-icon name="sparkle" class="text-xl shrink-0 text-accent-ink" />
          <p class="flex-1 min-w-0 basis-[calc(100%-2.5rem)] sm:basis-auto text-base font-semibold leading-snug">
            {{ 'UPDATE_BANNER.MESSAGE' | translate: { version: monitor.latestVersion() } }}
          </p>
          <button
            type="button"
            (click)="monitor.reload()"
            class="shrink-0 inline-flex items-center gap-2 rounded-lg bg-ink px-3.5 py-1.5 text-sm
                   font-semibold text-surface-panel hover:opacity-90 transition-opacity"
          >
            <app-icon name="arrow-clockwise" class="text-base" />
            {{ 'UPDATE_BANNER.RELOAD' | translate }}
          </button>
          <button
            type="button"
            (click)="monitor.dismiss()"
            class="shrink-0 text-sm font-medium text-ink-muted underline hover:text-ink transition-colors"
          >
            {{ 'UPDATE_BANNER.LATER' | translate }}
          </button>
        </div>
      </div>
    }
  `,
})
export class UpdateBannerComponent {
  protected readonly monitor = inject(UpdateMonitorService)

  constructor() {
    this.monitor.start()
  }
}
