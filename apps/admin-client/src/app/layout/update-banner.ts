import { ChangeDetectionStrategy, Component, inject } from '@angular/core'
import { TranslateModule } from '@ngx-translate/core'
import { UpdateMonitorService } from '../core/update-monitor.service'
import { AdminIconComponent } from '../shared/icon/icon'

/**
 * Hinweis „Neue Version verfügbar" (core#1439): Der Edge meldet eine andere Version als die geladene Oberfläche.
 * Nicht blockierend, mit Neuladen und „Später". Sitzt unten mittig, der Cloud-Status-Banner oben. Den
 * Offline-Hinweis „Edge nicht erreichbar" trägt er bewusst nicht mit: anderer Zustand, anderer Text.
 *
 * Die Fläche ist deckend grün (`--accent-ink`, hell #157a4e, dunkel #2dd4a4) wie der Hinweis im cloud-Admin
 * (panary/panary-cloud#2509, hier core#1603), damit er neben Kacheln auffällt. Nicht `accent-soft` und keine
 * Transparenz: im Dark-Theme schiene der Inhalt durch. Die Schrift ist hell weiß (5,3:1), dunkel `on-action`
 * (#15181c auf Mint, etwa 9:1). „Neu laden“ ist ein heller Knopf mit grüner Schrift, `bg-action` wäre Mint auf Grün.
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
          class="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2 rounded-xl bg-accent-ink px-4 py-3
                 text-white shadow-xl dark:text-on-action"
          role="status"
          aria-live="polite"
          data-testid="update-banner"
        >
          <app-icon name="sparkle" class="text-xl shrink-0" />
          <p class="flex-1 min-w-0 basis-[calc(100%-2.5rem)] sm:basis-auto text-base font-semibold leading-snug">
            {{ 'UPDATE_BANNER.MESSAGE' | translate: { version: monitor.latestVersion() } }}
          </p>
          <button
            type="button"
            (click)="monitor.reload()"
            class="shrink-0 inline-flex items-center gap-2 rounded-lg bg-surface-panel px-3.5 py-1.5 text-sm
                   font-semibold text-accent-ink hover:bg-surface-elevated transition-colors"
          >
            <app-icon name="arrow-clockwise" class="text-base" />
            {{ 'UPDATE_BANNER.RELOAD' | translate }}
          </button>
          <button type="button" (click)="monitor.dismiss()" class="shrink-0 text-sm font-medium underline">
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
