import { ChangeDetectionStrategy, Component, inject } from '@angular/core'
import { TranslateModule } from '@ngx-translate/core'
import { UpdateMonitorService } from '../core/update-monitor.service'
import { AdminIconComponent } from '../shared/icon/icon'

/**
 * Hinweis „Neue Version verfügbar" (core#1439): Der Edge meldet eine andere Version als die geladene Oberfläche.
 * Nicht blockierend, mit Neuladen und „Später". Sitzt unten mittig, der Cloud-Status-Banner oben. Den
 * Offline-Hinweis „Edge nicht erreichbar" trägt er bewusst nicht mit: anderer Zustand, anderer Text.
 *
 * Weiße Pille mit grünem Rand und schwarzem Knopf, pixelgleich mit dem Hinweis im cloud-Admin
 * (panary/panary-cloud#2510, hier core#1609; vorher deckend grün, core#1603). Bewusst die Tailwind-Standardpalette
 * statt Theme-Tokens und ohne `dark:`: Gleiche Token-Namen liefern in core und cloud nicht dieselben Werte (cloud
 * weicht im Dark vom Paket ab, cloud#1436), die Standardpalette ist in beiden Repos unverändert. Die Pille bleibt
 * deshalb auch im Dark-Theme weiß, wie der weiße Toast im cloud-NotificationCenter. Kontrast: gray-900 auf Weiß
 * etwa 17:1, gray-700 etwa 10:1. Rand 1 px in green-200 und Text in normaler Stärke wie der Toast (core#1615, vorher
 * 2 px green-600 und fett): Vom hellen Grund hebt die Pille vor allem `shadow-xl` ab, nicht der Rand.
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
          class="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2 rounded-xl border border-green-200
                 bg-white px-4 py-2 text-gray-900 shadow-xl"
          role="status"
          aria-live="polite"
          data-testid="update-banner"
        >
          <app-icon name="sparkle" class="text-xl shrink-0 text-green-700" />
          <p class="flex-1 min-w-0 basis-[calc(100%-2.5rem)] sm:basis-auto text-base font-normal leading-snug">
            {{ 'UPDATE_BANNER.MESSAGE' | translate: { version: monitor.latestVersion() } }}
          </p>
          <button
            type="button"
            (click)="monitor.reload()"
            class="shrink-0 inline-flex items-center gap-2 rounded-lg bg-gray-900 px-3.5 py-1.5 text-sm
                   font-semibold text-white hover:bg-gray-800 transition-colors"
          >
            <app-icon name="arrow-clockwise" class="text-base" />
            {{ 'UPDATE_BANNER.RELOAD' | translate }}
          </button>
          <button
            type="button"
            (click)="monitor.dismiss()"
            class="shrink-0 text-sm font-medium text-gray-700 underline"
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
