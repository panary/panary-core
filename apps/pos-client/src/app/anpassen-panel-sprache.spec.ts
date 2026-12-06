import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { TranslateService, provideTranslateService } from '@ngx-translate/core'
import { describe, expect, it } from 'vitest'

import { ALL_MODIFIERS_GROUP_ID, ProductCustomizePanelComponent } from '@panary/orders/feature-pos-order-dialog'
import type { CustomizeModel, CustomizeScope } from '@panary/orders/feature-pos-order-dialog'
import de from '../assets/i18n/de.json'
import en from '../assets/i18n/en.json'
import tr from '../assets/i18n/tr.json'

// core#1585: Das Panel zeigte feste deutsche Texte, auch wenn die Kasse auf Englisch oder Türkisch stand.
// Gerendert wird mit den echten Sprachdateien, synchron bereitgestellt (kein HTTP-Loader). Der Test liegt im
// pos-client, weil nur dessen Builder Signal-Inputs für TestBed kompiliert; der Vitest der Lib läuft im Node-JIT.
const LANGUAGES = { de, en, tr }

/** Heute deutsche Texte des Panels (ohne „optional“: das Wort ist auf Englisch dasselbe). „ohne“ nur als ganzes Wort: „Kohlenhydrate ohne…“ wäre sonst ein Fehlalarm. */
const GERMAN = [
  /Anpassen/i,
  /gilt für/i,
  /Zutaten/i,
  /Antippen/i,
  /Abbrechen/i,
  /Alle Extras/i,
  /\bohne\b/i,
  /Wie bestellt/i,
  /herauslösen/i,
  /\blösen\b/i,
  /Pflicht/i,
  /Noch \d+ wählen/i,
  /Fertig/i,
  /1 Stück/i,
  /\balle \d/i,
  /entfernen/i,
  /hinzufügen/i,
  /Menge/i,
  /Weitere Extras/i,
]

const model = (over: Partial<CustomizeModel> = {}): CustomizeModel => ({
  name: 'Schnitzel',
  amount: 2,
  ingredients: [
    { externalId: 'egg', name: 'Eier', priceAdjustment: -0.3, removed: true },
    { externalId: 'lemon', name: 'Zitrone', priceAdjustment: 0, removed: false },
  ],
  groups: [
    {
      id: 'sauces',
      name: 'Saucen',
      minSelections: 1,
      maxSelections: 2,
      selected: 0,
      missing: 1,
      full: false,
      options: [{ productId: 'sauce', name: 'Extra Soße', price: 0.5, amount: 0, isModifier: true }],
    },
    {
      id: ALL_MODIFIERS_GROUP_ID,
      name: 'Alle Extras',
      minSelections: 0,
      maxSelections: null,
      selected: 1,
      missing: 0,
      full: false,
      options: [{ productId: 'bacon', name: 'Bacon', price: 1, amount: 1, isModifier: false }],
    },
  ],
  summary: [
    { kind: 'removed', name: 'Eier', amount: 1 },
    { kind: 'extra', name: 'Bacon', amount: 2 },
  ],
  canFinish: false,
  showingAllModifiers: true,
  empty: false,
  ...over,
})

// Das Panel hat ein Pflicht-Input. Der Host rendert es erst, wenn das Modell gesetzt ist: Zonenlos läuft die erste
// Change Detection schon beim Anlegen.
@Component({
  selector: 'app-test-host',
  imports: [ProductCustomizePanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@if (model) {
    <lib-product-customize-panel
      [model]="model"
      [scope]="scope"
      [scopeLocked]="scopeLocked"
      [releaseCount]="releaseCount"
    />
  }`,
})
class HostComponent {
  model: CustomizeModel | null = null
  scope: CustomizeScope = 'all'
  scopeLocked = false
  releaseCount: number | null = null
}

async function render(
  lang: 'de' | 'en' | 'tr',
  m: CustomizeModel,
  inputs: Partial<Pick<HostComponent, 'scope' | 'scopeLocked' | 'releaseCount'>> = {},
) {
  TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection(), provideTranslateService()] })
  const translate = TestBed.inject(TranslateService)
  for (const [code, file] of Object.entries(LANGUAGES)) translate.setTranslation(code, file)
  translate.use(lang)
  const fixture = TestBed.createComponent(HostComponent)
  Object.assign(fixture.componentInstance, { model: m, ...inputs })
  fixture.changeDetectorRef.markForCheck()
  await fixture.whenStable()
  const root = fixture.nativeElement as HTMLElement
  // Sichtbarer Text plus alle aria-Labels und Titel: Auch dort darf kein deutscher Rest stehen.
  const attrs = [...root.querySelectorAll('[aria-label],[title]')].flatMap(el => [
    el.getAttribute('aria-label') ?? '',
    el.getAttribute('title') ?? '',
  ])
  return { text: [root.textContent ?? '', ...attrs].join('\n'), root, fixture, translate }
}

describe('Anpassen-Panel — Sprache des Geräts (core#1585)', () => {
  it('zeigt auf Englisch keinen deutschen Text (Kopf, Zutaten, Extras, Fußleiste, aria)', async () => {
    const { text } = await render('en', model(), { scopeLocked: true, scope: 'all', releaseCount: 2 })
    expect(text).toContain('Customize')
    expect(text).toContain('applies to 2×')
    expect(text).toContain('Ingredients')
    expect(text).toContain('All extras')
    expect(text).toContain('Cancel')
    expect(text).toContain('Required · 1 more')
    expect(text).toContain('Choose 1 more')
    expect(text).toContain('without Eier · 2× Bacon')
    expect(text).toContain('Release 2')
    for (const german of GERMAN) expect(text).not.toMatch(german)
  })

  it('zeigt auf Türkisch keinen deutschen Text', async () => {
    const { text } = await render('tr', model(), { scopeLocked: true, releaseCount: 1 })
    for (const german of GERMAN) expect(text).not.toMatch(german)
    expect(text).toContain('Malzemeler')
  })

  it('zeigt Leerzustand, Umschalter und Hinweis auf Englisch ohne deutschen Rest', async () => {
    const empty = await render(
      'en',
      model({ ingredients: [], groups: [], summary: [], empty: true, showingAllModifiers: false }),
    )
    expect(empty.text).toContain('No extras set up')
    expect(empty.text).toContain('As ordered, nothing changed')
    for (const german of GERMAN) expect(empty.text).not.toMatch(german)
    TestBed.resetTestingModule()

    const switcher = await render('en', model({ canFinish: true, groups: [] }), { scopeLocked: false })
    expect(switcher.text).toContain('1 piece')
    expect(switcher.text).toContain('all 2')
    expect(switcher.text).toContain('Done')
    for (const german of GERMAN) expect(switcher.text).not.toMatch(german)
  })

  it('zieht die Zusammenfassung beim Sprachwechsel nach dem Rendern mit', async () => {
    const { root, fixture, translate } = await render('de', model(), { scopeLocked: true })
    const summary = () => root.querySelector('[data-testid="customize-summary"]')?.textContent?.trim()
    expect(summary()).toBe('ohne Eier · 2× Bacon')

    translate.use('en')
    await fixture.whenStable()

    expect(summary()).toBe('without Eier · 2× Bacon')
  })

  it('lässt auf Deutsch den Wortlaut wie vor der Änderung', async () => {
    const { text } = await render('de', model(), { scopeLocked: true, scope: 'all', releaseCount: 2 })
    for (const wort of [
      'Anpassen',
      'gilt für 2×',
      'Zutaten',
      'Antippen zum Abwählen',
      'ohne',
      'Alle Extras',
      'Abbrechen',
      'Pflicht · noch 1',
      'Noch 1 wählen',
      'ohne Eier · 2× Bacon',
      '2 herauslösen',
      'kein Extra: im Admin den Produkttyp auf „Extra“ stellen',
      'Extra Soße entfernen',
      'Menge Extra Soße',
      'Extra Soße hinzufügen',
    ]) {
      expect(text).toContain(wort)
    }
  })
})
