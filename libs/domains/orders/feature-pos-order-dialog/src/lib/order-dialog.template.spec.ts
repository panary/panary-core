import { BindingType, parseTemplate, type TmplAstNode } from '@angular/compiler'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { GROUP_BURGER_WIDTH_REM, GROUP_GAP_REM } from './group-bar'

// Die Komponenten-Spec instanziiert den Dialog direkt und rendert das Template nicht —
// deshalb hier ein Blick auf die Quelle: Beilage und Getraenk eines Menues sind Objekte,
// ausgegeben werden darf nur ihr Name (#564: „Getraenk: [object Object]" in der Kombination).
const template = readFileSync(fileURLToPath(new URL('./order-dialog.component.html', import.meta.url)), 'utf8')

describe('OrderDialog-Template — Menue-Beilage und -Getraenk (#564)', () => {
  it('gibt Bestandteile nie als Objekt aus, nur den Namen der Zeile', () => {
    expect(template.match(/\{\{\s*row\.(part|component)\b/g)).toBeNull()
    expect(template.match(/\{\{\s*lineItem\.(menuSideDish|menuDrink)\b/g)).toBeNull()
  })

  it('zeigt in Einzel- und Kombinationszeile je Bestandteil den Namen oder „ohne“, mit Gruppenname als Überschrift (core#1570)', () => {
    expect(template.match(/@for \(row of groups\.rows; track row\.key\)/g)).toHaveLength(2)
    expect(template.match(/\{\{ row\.name \|\| \('ORDER_DIALOG\.STEP_SKIPPED' \| translate\) \}\}/g)).toHaveLength(2)
    expect(template).not.toContain("|| 'ohne'")
    expect(template.match(/row\.groupName \|\|/g)).toHaveLength(2)
  })
})

// core#1585: Der Rendertest deckt nur das Anpassen-Panel. Für Warenkorb und Funktionsleiste sichert diese Spec am
// Quelltext, dass dort keine festen deutschen Texte und keine festen aria-Labels mehr stehen (Kommentare ausgenommen).
describe('OrderDialog-Template — keine festen deutschen Texte (core#1585)', () => {
  // Per indexOf statt Regex: Ein einmaliges replace lässt aus „<!<!---->--“ wieder einen Kommentarbeginn entstehen
  // (CodeQL: Incomplete multi-character sanitization). Hier wird der Quelltext nur geprüft, nicht ausgegeben.
  const entferneKommentare = (html: string): string => {
    let rest = html
    for (let start = rest.indexOf('<!--'); start !== -1; start = rest.indexOf('<!--')) {
      const end = rest.indexOf('-->', start + 4)
      rest = end === -1 ? rest.slice(0, start) : rest.slice(0, start) + rest.slice(end + 3)
    }
    return rest
  }
  const ohneKommentare = entferneKommentare(template)

  it('setzt jedes aria-Label über eine Übersetzung', () => {
    expect(ohneKommentare.match(/\saria-label="/g)).toBeNull()
  })

  it('enthält die bisher festen Texte nicht mehr', () => {
    for (const text of [
      '>ohne<',
      'Firmenkundenbestellung von',
      'Personalessen von',
      '>Kombination<',
      '>Im Haus<',
      '>Außer Haus<',
      'Keine Firmenkunden',
      '>Reset<',
      'Seite {{',
    ]) {
      expect(ohneKommentare).not.toContain(text)
    }
    expect(ohneKommentare).not.toMatch(/>\s*(ohne|Kombination|Reset|Im Haus|Außer Haus)\s*</)
  })
})

// core#781: Der Aufpreis einer Menue-Komponente kommt aus menuSurcharge (Festpreis-Menue → 0, wie der Bon),
// in Einzel- UND Kombinationszeile. Die rohe Differenz price − generalPrice zeigte „+€6.50" unter dem
// Getraenk eines Festpreis-Menues; beim ersten Fix blieb sie in der Kombinationszeile stehen.
describe('OrderDialog-Template — Aufpreis der Menue-Komponenten (core#781)', () => {
  it('rechnet den Aufpreis nie im Template aus und kennt keinen General-Preis mehr (core#1453)', () => {
    expect(template.match(/\.price\s*-\s*general(SideDish|Drink)Price/g)).toBeNull()
    expect(template).not.toMatch(/general(SideDish|Drink)Price/)
  })

  it('liest den Aufschlag je Bestandteil aus der Zeile (menuSurcharge im Component), in Einzel- und Kombinationszeile', () => {
    expect(template.match(/@if \(row\.surcharge > 0\)/g)).toHaveLength(2)
    expect(template).not.toMatch(/menuSurcharge\(/)
  })
})

// Angular trennt den Namen einer [class.…]-Bindung am Punkt: [class.translate-y-[0.3125rem]]
// band nur „translate-y-[0" — eine Klasse ohne CSS, die Menue-Striche wurden nie zum „X" (#573).
// Das Überlauf-Menü mit den Strichen ist mit core#908 zurück; die Regel gilt für jede Bindung.
type BindingNode = TmplAstNode & {
  inputs?: { name: string; type: BindingType; value: { source?: string | null } }[]
  children?: BindingNode[]
  branches?: BindingNode[]
  cases?: BindingNode[]
}

function collectInputs(nodes: BindingNode[], out: NonNullable<BindingNode['inputs']> = []) {
  for (const node of nodes) {
    out.push(...(node.inputs ?? []))
    for (const key of ['children', 'branches', 'cases'] as const) collectInputs(node[key] ?? [], out)
  }
  return out
}

describe('OrderDialog-Template — Klassenbindungen (#573)', () => {
  const parsed = parseTemplate(template, 'order-dialog.component.html', {})
  const inputs = collectInputs(parsed.nodes as BindingNode[])

  it('parst fehlerfrei', () => {
    expect(parsed.errors ?? []).toEqual([])
  })

  it('bindet keinen am Punkt abgeschnittenen Klassennamen', () => {
    const truncated = inputs
      .filter(i => i.type === BindingType.Class)
      .map(i => i.name)
      .filter(name => (name.match(/\[/g) ?? []).length !== (name.match(/\]/g) ?? []).length)
    expect(truncated).toEqual([])
  })
})

// Der Umschalter „1 Stück | alle n" (#699) lebt im Panel; ohne die Bindung bliebe er stumm auf „alle".
describe('OrderDialog-Template — Umschalter im Anpassen-Panel (#699)', () => {
  it('reicht Umfang und Sperre hinein und nimmt die Wahl entgegen', () => {
    expect(template).toContain('[scope]="customizeScope()"')
    expect(template).toContain('[scopeLocked]="customizeScopeLocked()"')
    expect(template).toContain('(scopeChanged)="onCustomizeScopeChanged($event)"')
  })
})

// Spalte 2 ist mit core#829 entfallen. Ihre Mengen- und Löschtasten sitzen in der Steuerleiste unter der
// markierten Zeile — im Bestandsmaß, nie geschrumpft (ADR 0034, #757: gestauchte Tasten bei 800×600).
describe('Kasse-Template — Steuerleiste der Markierung (core#829)', () => {
  const start = template.indexOf('<ng-template #steuerleiste>')
  const leiste = template.slice(start, template.indexOf('</ng-template>', start))
  const tasten = [...leiste.matchAll(/<button[^>]*class="([^"]*)"/g)].map(m => m[1].split(/\s+/))

  it('hat −, +, Anpassen bzw. Kombi lösen und Löschen, alle im 3,5rem-Maß und nie geschrumpft', () => {
    expect(start).toBeGreaterThan(-1)
    // Anpassen und Kombi lösen stehen in @if/@else — gerendert wird je eine, im Template stehen beide.
    expect(tasten).toHaveLength(5)
    expect(tasten.filter(klassen => !klassen.includes('h-14') || !klassen.includes('shrink-0'))).toEqual([])
  })

  it('wirkt über die bestehenden Auswahl-Methoden, nicht über eigene Logik', () => {
    for (const aufruf of [
      'decreaseSelectedQuantity()',
      'increaseSelectedQuantity()',
      'customizeSelection()',
      'resolveSelectedCombination()',
      'deleteSelection()',
    ]) {
      expect(leiste).toContain(`(click)="${aufruf}"`)
    }
    expect(leiste).toContain('[disabled]="!canDecreaseSelection()"')
  })

  it('erscheint unter freier Zeile, Kombinationskopf und Position — als eigene Fläche außerhalb des Klickziels', () => {
    expect(template.match(/<ng-container \[ngTemplateOutlet\]="steuerleiste" \/>/g)).toHaveLength(3)
  })
})

// Die Ziffernleiste lief bei 1280 px über (#798): Die Schwelle misst die Leiste selbst (Container-Query) und
// muss die Summe der festen Breiten tragen — ohne Padding, denn eine Container-Query vergleicht die Inhaltsbreite.
describe('Kasse-Template — Ziffernleiste (#798, core#829)', () => {
  const start = template.indexOf('<!-- ═══════════════ ZIFFERNLEISTE ═══════════════ -->')
  const ende = template.indexOf('<!-- ═══ Ende Ziffernleiste ═══ -->')
  const leiste = template.slice(start, ende)
  // Die Zone ist der Anker des Popups, der Container sitzt eine Ebene tiefer (Containment fängt `fixed` ab).
  const zone = leiste.match(/<div class="(kasse__keys [^"]*)">/)?.[1].split(/\s+/) ?? []
  const leistenTag = leiste.match(/<div class="(@container[^"]*)">/)?.[1].split(/\s+/) ?? []
  const inline = leiste.slice(leiste.indexOf('<!-- Ziffern inline'), leiste.indexOf('<!-- Kompakt'))
  const inlineKlassen = inline.match(/<div class="([^"]*)">/)?.[1].split(/\s+/) ?? []
  const kompakt = leiste.slice(leiste.indexOf('<!-- Kompakt'))
  const kompaktKlassen = kompakt.match(/<div class="([^"]*)">/)?.[1].split(/\s+/) ?? []
  const schwelle = (klassen: string[], wert: string) =>
    klassen.map(k => k.match(new RegExp(`^@min-\\[([\\d.]+)rem\\]:${wert}$`))?.[1]).find(Boolean)

  it('ist selbst der Container und schaltet beide Ziffernblöcke an derselben Schwelle', () => {
    expect(start).toBeGreaterThan(-1)
    expect(leistenTag).toContain('@container')
    expect(inlineKlassen).toContain('hidden')
    expect(schwelle(inlineKlassen, 'flex')).toBeDefined()
    expect(schwelle(kompaktKlassen, 'hidden')).toEqual(schwelle(inlineKlassen, 'flex'))
    expect([...inlineKlassen, ...kompaktKlassen].filter(k => /^(sm|md|lg|xl|2xl):/.test(k))).toEqual([])
  })

  it('schaltet die Ziffern erst inline, wenn Multiplier, 0–9 und C nebeneinander passen', () => {
    const feld = Number(leiste.match(/<button[^>]*class="[^"]*\bw-\[([\d.]+)rem\]/)?.[1])
    const taste = Number(inline.match(/<button[^>]*class="[^"]*?(?<![-\w])w-(\d+)\b/)?.[1]) * 0.25
    // Die Tasten schrumpfen bis zu ihrer Mindestbreite (core#1126); die Schwelle trägt deren Summe.
    const mindestens = Number(inline.match(/<button[^>]*class="[^"]*\bmin-w-(\d+)\b/)?.[1]) * 0.25
    // Feld + zehn Ziffern + C, dazwischen elf Lücken à gap-1 = 0.25rem.
    const bedarf = feld + 11 * mindestens + 11 * 0.25
    expect(feld).toBeGreaterThan(0)
    expect(taste).toBe(3.5)
    expect(mindestens).toBe(3)
    expect(Number(schwelle(inlineKlassen, 'flex'))).toBeGreaterThanOrEqual(bedarf)
  })

  it('hält das Ziffern-Popup außerhalb des Containers, aber in der Zone verankert', () => {
    const zonenEnde = template.indexOf('<!-- Steuerleiste der markierten')
    const popup = template.indexOf('@if (showNumpadPopup)')
    expect(ende).toBeGreaterThan(start)
    expect(popup).toBeGreaterThan(ende)
    expect(popup).toBeLessThan(zonenEnde)
    expect(zone).toContain('relative')
    expect(zone).not.toContain('@container')
  })
})

// core#829: Zonen-Grid mit Spiegelung je Mitarbeiter, Gruppenleiste ohne Wischen, Kacheln ohne Silbentrennung.
// core#908: ohne Kopfzeile, Gruppenleiste einzeilig mit Burger.
describe('Kasse-Template — Layout B1 (core#829)', () => {
  const scss = readFileSync(fileURLToPath(new URL('./order-dialog.component.scss', import.meta.url)), 'utf8')
  // Nur die Zeilen hinter `grid-template-areas:` — der Selektor `[data-hand='right']` trägt selbst Anführungszeichen.
  const areas = (block: string) =>
    [...block.slice(block.indexOf('grid-template-areas:')).matchAll(/'([a-z ]+)'/g)].map(m => m[1].split(/\s+/))

  it('bindet die Seite des Warenkorbs an die Händigkeit des Mitarbeiters', () => {
    expect(template).toContain('[attr.data-hand]="handedness()"')
  })

  it('spiegelt nur Zonen: Warenkorb ↔ Raster und Primärtaste ↔ Ziffernleiste, die Gruppen bleiben', () => {
    const links = scss.slice(scss.indexOf('.kasse {'), scss.indexOf("&[data-hand='right']"))
    const rechts = scss.slice(scss.indexOf("&[data-hand='right']"), scss.indexOf('.kasse__groups {'))
    const gespiegelt = areas(links).map(zeile => [...zeile].reverse())

    expect(areas(links)).toEqual([
      ['groups', 'groups'],
      ['cart', 'grid'],
      ['primary', 'keys'],
    ])
    expect(areas(rechts)).toEqual(gespiegelt)
  })

  it('legt jede Zone auf ihre grid-area', () => {
    for (const zone of ['groups', 'cart', 'grid', 'primary', 'keys']) {
      expect(template).toContain(`kasse__${zone}`)
      expect(scss).toMatch(new RegExp(`\\.kasse__${zone} \\{\\s*grid-area: ${zone};`))
    }
  })

  it('hat keine Kopfzeile mehr — Meldungen laufen über den Hinweis (core#908)', () => {
    expect(template).not.toContain('kasse__head')
    expect(template).not.toContain('infoBox')
    expect(scss).not.toContain("'head")
    expect(template).toContain('@if (notice(); as hint)')
  })

  // core#1019: Die Gruppentaste hat wieder eine feste Breite und trennt deshalb lange Ein-Wort-Namen wie vor dem
  // Redesign. Kacheln bleiben ohne Silbentrennung — dort las sich „FLAMMKU-CHEN" schlecht (core#853).
  it('trennt Namen auf Kacheln nicht mitten im Wort, nur in der Gruppentaste (core#853, core#1019)', () => {
    const chip = template.slice(template.indexOf('<ng-template #groupChip'), template.indexOf('</ng-template>'))
    const ohneChip = template.replace(chip, '')
    expect(ohneChip).not.toMatch(/hyphens/)
    expect(ohneChip).not.toMatch(/lang="de"/)
    expect(chip.match(/hyphens/g)).toHaveLength(1)
    // Ohne `lang` trennt der Browser nicht: Das Dokument ist `lang="en"` (apps/pos-client/src/index.html).
    expect(chip).toContain('lang="de"')
  })

  it('hat keine Spalte 2 mehr', () => {
    expect(template).not.toContain('SPALTE 2')
    expect(template).not.toContain('Abwählen')
  })
})

// core#908: Befunde aus dem MacBook-Test von pos-v26.10.25.
describe('Kasse-Template — Feinschliff (core#908)', () => {
  const scss = readFileSync(fileURLToPath(new URL('./order-dialog.component.scss', import.meta.url)), 'utf8')
  const klassen = (marker: string) =>
    template
      .slice(template.lastIndexOf('<', template.indexOf(marker)), template.indexOf('>', template.indexOf(marker)))
      .match(/class="([^"]*)"/)?.[1]
      .split(/\s+/) ?? []

  it('baut die Gruppenleiste einzeilig, mit demselben Abstand und derselben Burger-Breite wie group-bar.ts', () => {
    const leiste = template.match(/class="kasse__groups ([^"]*)"/)?.[1].split(/\s+/) ?? []
    expect(leiste).toContain('flex')
    expect(leiste).not.toContain('flex-wrap')
    expect(leiste.filter(k => k.startsWith('grid'))).toEqual([])
    // gap-N ist N × 0,25rem, w-N ebenso — beide stecken in der Rechnung.
    const gap = leiste.map(k => k.match(/^gap-(\d+(?:\.\d+)?)$/)?.[1]).find(Boolean)
    expect(Number(gap) * 0.25).toBe(GROUP_GAP_REM)
    const burger = klassen('[matMenuTriggerFor]="moreGroups"')
      .map(k => k.match(/^w-(\d+)$/)?.[1])
      .find(Boolean)
    expect(Number(burger) * 0.25).toBe(GROUP_BURGER_WIDTH_REM)
  })

  // core#1046: Mit fester Breite kürzte „ALKOHOLFREIE GETRÄNKE" und trennte „DES-SERTS", obwohl die halbe Leiste frei
  // war. Gezählt wird weiter mit dem Grundmaß, sichtbar wachsen die Tasten in den Rest — die Messzeile nicht.
  it('gibt jeder Gruppe dasselbe Grundmaß, lässt sie in den freien Platz wachsen und bricht lange Namen um', () => {
    const chip = klassen('(click)="createProductButtons(productGroup)"\n      [disabled]')
    expect(chip).toEqual(
      expect.arrayContaining(['basis-[var(--pnry-group-chip)]', 'grow', 'shrink-0', 'max-w-[8.5rem]']),
    )
    // `min-w-0`: Sonst hebt ein langes Wort die Min-Content-Breite über das Grundmaß, und die Zählung stimmt nicht.
    expect(chip.filter(k => /^(min-w|w)-/.test(k))).toEqual(['min-w-0'])
    const messzeile = template.match(/#productGroupMeasure\s+class="([^"]*)"/)?.[1].split(/\s+/) ?? []
    expect(messzeile).toContain('*:grow-0')
    expect(chip).not.toContain('whitespace-nowrap')
    const name = template.slice(template.indexOf('<ng-template #groupChip'), template.indexOf('</ng-template>'))
    expect(name).toContain('line-clamp-2')
    expect(name).not.toContain('truncate')
    expect(scss).toMatch(/\.kasse \{[^}]*--pnry-group-chip: 5\.25rem;/)
  })

  it('misst Leiste und Messzeile mit derselben Gruppen-Vorlage', () => {
    expect(template.match(/\[ngTemplateOutlet\]="groupChip"/g)).toHaveLength(2)
    expect(template).toContain('#productGroupMeasure')
    expect(template).not.toContain("'3px solid ' + productGroup.color")
  })

  // core#1068: Farbe als Kante oben statt Punkt im Text, die gewählte Gruppe hervorgehoben.
  it('setzt die Gruppenfarbe als Kante oben, der Punkt bleibt nur im Burger-Menü', () => {
    const vorlage = template.slice(template.indexOf('<ng-template #groupChip'), template.indexOf('</ng-template>'))
    expect(vorlage.indexOf('<ng-template #groupChip')).toBe(0)
    expect(vorlage).toContain('[style.--group-color]="productGroup.color"')
    expect(vorlage).toContain('class="kasse__group-edge"')
    expect(vorlage).not.toContain('rounded-full')
    expect(vorlage).not.toContain('[style.background-color]')
    expect(template.match(/\[style\.background-color\]="productGroup\.color"/g)).toHaveLength(1)
  })

  it('hebt die gewählte Gruppe über aria-current hervor, nicht über aria-pressed (§9.1: nur für Toggles)', () => {
    expect(klassen('(click)="createProductButtons(productGroup)"\n      [disabled]')).toContain('kasse__group')
    const vorlage = template.slice(template.indexOf('<ng-template #groupChip'), template.indexOf('</ng-template>'))
    expect(vorlage).toContain(`[attr.aria-current]="activeProductGroupId() === productGroup._id ? 'true' : null"`)
    expect(vorlage).not.toContain('aria-pressed')
    const scss = readFileSync(fileURLToPath(new URL('./order-dialog.component.scss', import.meta.url)), 'utf8')
    expect(scss).toMatch(/\.kasse__group-edge \{[^}]*height: 0\.25rem;[^}]*background: var\(--group-color/)
    const aktiv = scss.slice(scss.indexOf(".kasse__group[aria-current='true'] {"))
    expect(aktiv).toMatch(
      /^\.kasse__group\[aria-current='true'\] \{\s*background-color: color-mix\(in srgb, var\(--group-color\) 16%/,
    )
    expect(aktiv).toMatch(/border-color: color-mix\(in srgb, var\(--group-color\) 55%/)
    expect(aktiv).toMatch(/\.kasse__group-edge \{\s*height: 0\.375rem;/)
  })

  it('führt Kombination in der Leiste unter dem Warenkorb, Positionsrabatt und Code unter „Optionen" (core#965)', () => {
    const optionen = template.slice(
      template.indexOf('<mat-menu #optionen'),
      template.indexOf('</mat-menu>', template.indexOf('<mat-menu #optionen')),
    )
    const leiste = template.slice(
      template.indexOf('<div class="kasse__primary'),
      template.indexOf('<mat-menu #optionen'),
    )
    expect(leiste).toContain('(click)="setCombiSubButtons()"')
    expect(leiste).toContain('(click)="openDiscountPicker()"')
    expect(leiste).not.toContain('openLineDiscountPicker()')
    expect(optionen).toContain('(click)="openLineDiscountPicker()"')
    expect(optionen).toContain('[disabled]="!canApplyLineDiscount()"')
    expect(optionen).toContain('(click)="openPromoCodeDialog()"')
    expect(optionen).not.toContain('setCombiSubButtons()')
    expect(template.match(/\(click\)="setCombiSubButtons\(\)"/g)).toHaveLength(1)
  })

  it('macht Primärtaste und Ziffern gleich hoch', () => {
    expect(klassen('(click)="setTaxRateSubbuttons()"')).toContain('h-14')
    expect(klassen('(click)="applyProductSearch()"')).toContain('h-14')
  })

  // core#928: `h-14` stand da, aber `pnry-touch-primary` setzt global `min-height: 4rem` und schlug es — die
  // Taste blieb 64 px. Geprüft wird deshalb jede Mindesthöhe, die eine globale Klasse der Taste mitbringt.
  it('lässt keine globale Mindesthöhe über die 3,5rem der Ziffern wachsen (core#928)', () => {
    const styles = readFileSync(
      fileURLToPath(new URL('../../../../../../apps/pos-client/src/styles.scss', import.meta.url)),
      'utf8',
    )
    const mindesthoehe = (klasse: string) =>
      Number(styles.match(new RegExp(`\\.${klasse}\\s*\\{[^}]*min-height:\\s*max\\(([\\d.]+)rem`))?.[1] ?? 0)
    expect(mindesthoehe('pnry-touch-primary')).toBeGreaterThan(3.5)
    for (const marker of ['(click)="setTaxRateSubbuttons()"', '(click)="applyProductSearch()"']) {
      const zuHoch = klassen(marker).filter(k => mindesthoehe(k) > 3.5)
      expect(zuHoch, marker).toEqual([])
    }
  })

  it('legt die Ziffern an den Rand gegenüber dem Warenkorb und spiegelt das mit der Händigkeit', () => {
    expect(template).toContain('class="kasse__keys-row ')
    const links = scss.slice(scss.indexOf('.kasse__keys-row {'))
    expect(links.slice(0, links.indexOf('}'))).toContain('justify-content: flex-end')
    const rechts = scss.slice(scss.indexOf(".kasse[data-hand='right'] {"))
    const rechtsZeile = rechts.slice(rechts.indexOf('.kasse__keys-row {'))
    expect(rechtsZeile.slice(0, rechtsZeile.indexOf('}'))).toContain('justify-content: flex-start')
  })

  it('stellt das Ziffern-Popup je Seite über die Ziffern-Taste', () => {
    expect(template).toContain('class="kasse__numpad-popup ')
    expect(template).not.toMatch(/kasse__numpad-popup[^"]*left-\[/)
    const block = (css: string, selektor: string) => {
      const ab = css.slice(css.indexOf(selektor))
      return ab.slice(0, ab.indexOf('}'))
    }
    expect(block(scss, '.kasse__numpad-popup {')).toContain('right: 0')
    const rechts = scss.slice(scss.indexOf(".kasse[data-hand='right'] {"))
    expect(block(rechts, '.kasse__numpad-popup {')).toContain('left: 7.625rem')
  })
})

// core#1126: Die Ziffernleiste stand bei 1280 px (Zone gemessen 48,5rem) als Popup, weil die Schwelle die Summe fester
// Breiten war (53,25rem). Die Ziffern sind jetzt flexibel; die Schwelle folgt aus den Mindestbreiten im Template.
describe('Kasse-Template — Ziffernleiste flexibel (core#1126)', () => {
  const scss = readFileSync(fileURLToPath(new URL('./order-dialog.component.scss', import.meta.url)), 'utf8')
  const keys = template.slice(template.indexOf('<div class="kasse__keys '), template.indexOf('Ende Ziffernleiste'))
  const inline = keys.slice(keys.indexOf('<!-- Ziffern inline'), keys.indexOf('Kompakt (schmale Leiste)'))
  const feld = Number(keys.match(/class="h-14 w-\[([\d.]+)rem\] shrink-0/)?.[1])
  const schwellen = [...keys.matchAll(/@min-\[([\d.]+)rem\]/g)].map(m => Number(m[1]))

  it('Inline und Kompakt schalten an derselben Schwelle', () => {
    expect(schwellen).toHaveLength(2)
    expect(new Set(schwellen).size).toBe(1)
  })

  it('die Mindestsumme liegt unter der Zone bei 1280 px', () => {
    expect(feld).toBe(8)
    expect(keys).toContain('kasse__keys-row flex flex-row gap-1 ')
    expect(inline).toContain('flex gap-1 min-w-0"')
    // 0–9 und C: je 3,5rem breit, bis 3rem schrumpfbar
    expect(inline.match(/pnry-touch h-14 w-14 min-w-12 shrink /g)).toHaveLength(2)
    const mindestsumme = feld + 11 * 3 + 11 * 0.25
    expect(schwellen[0]).toBeGreaterThanOrEqual(mindestsumme)
    expect(schwellen[0]).toBeLessThan(48.5)
  })

  it('das Popup steht rechts bedient über der Ziffern-Taste der Kompaktansicht', () => {
    const rechts = scss.slice(scss.indexOf(".kasse[data-hand='right'] {"))
    const links = Number(rechts.match(/\.kasse__numpad-popup \{\s*right: auto;\s*left: ([\d.]+)rem/)?.[1])
    // Feld + Lücke + C + Lücke + halbe Taste − halbe Popup-Breite (12,25rem)
    expect(links).toBe(feld + 0.25 + 3.5 + 0.25 + 1.75 - 12.25 / 2)
  })
})

// Anpassen als Sheet (core#830): Das Panel liegt über der Rasterzone, sperrt Primärtaste, Ziffern und Gruppenleiste
// und schließt nur über Fertig/Abbrechen. Das Template wird hier nur gelesen — die Komponenten-Spec rendert es nicht.
describe('Kasse-Template — Anpassen-Sheet (core#830)', () => {
  const sheetStart = template.indexOf('kasse__scrim kasse-scrim-enter')
  const sheet = template.slice(sheetStart, template.indexOf('} @else {', sheetStart))
  /** Alle Start-Tags `<button …>`, in denen der Marker steht — ein Marker kann mehrfach vorkommen (breite/schmale Leiste). */
  const startTags = (marker: string): string[] => {
    const tags: string[] = []
    for (let at = template.indexOf(marker); at !== -1; at = template.indexOf(marker, at + 1)) {
      const from = template.lastIndexOf('<button', at)
      let to = template.indexOf('>', at)
      // Ein `>` innerhalb eines Attributwerts (ungerade Zahl `"` davor) beendet das Tag nicht.
      while ((template.slice(from, to).match(/"/g) ?? []).length % 2 === 1) to = template.indexOf('>', to + 1)
      tags.push(template.slice(from, to + 1))
    }
    return tags
  }

  it('legt Scrim und Sheet vor das Panel, mit Einblend-Klassen', () => {
    expect(sheetStart).toBeGreaterThan(-1)
    expect(sheet).toContain('kasse__scrim kasse-scrim-enter')
    expect(sheet).toContain('kasse__sheet kasse-sheet-enter')
    // Eingeblendet wird per CSS-Klasse; `animate.enter` und `@Component.animations` schlossen sich bis core#908 aus (NG2027).
    expect(template).not.toMatch(/animate\.(enter|leave)\s*=/)
    expect(sheet).toContain('<lib-product-customize-panel')
  })

  it('lässt den Scrim-Tipp ins Leere laufen, damit nichts versehentlich verworfen wird', () => {
    const scrim = template.slice(sheetStart, template.indexOf('</div>', sheetStart))
    expect(scrim).not.toContain('(click)')
  })

  // „Übersicht" im Kopf ist mit der Rail entfallen (core#832); die Rail sperrt über `KasseDraftRegistry.sheetOpen`.
  it('sperrt Primärtaste, Ziffern, Feld und Gruppenleiste über sheetOpen()', () => {
    for (const marker of [
      '(click)="setTaxRateSubbuttons()"',
      '(click)="applyProductSearch()"',
      '(click)="numpadAction(number)"',
      '(click)="numpadAction(0)"',
      '(click)="numpadReset()"',
      '(click)="showNumpadPopup = !showNumpadPopup"',
      '(click)="createProductButtons(productGroup)"',
      '[matMenuTriggerFor]="moreGroups"',
    ]) {
      const tags = startTags(marker)
      expect(tags.length, marker).toBeGreaterThan(0)
      // Jedes Vorkommen, nicht nur eines: `numpadReset()` steht in der breiten und der schmalen Leiste.
      expect(
        tags.filter(tag => !tag.includes('[disabled]="sheetOpen()"')),
        marker,
      ).toEqual([])
    }
    // Der Warenkorb bleibt bedienbar: die Zeilenwahl hat keine Sperre, egal an welcher Stelle im Tag.
    const zeilen = startTags('(click)="selectCombinationByIndex(i, j)"')
    expect(zeilen.length).toBeGreaterThan(0)
    expect(zeilen.filter(tag => tag.includes('sheetOpen'))).toEqual([])
  })

  it('markiert die angepasste Zeile im Warenkorb — freie Zeile UND Kombinationszeile (#879)', () => {
    // Zwei Zeilenvorlagen: die freie Zeile (`lineItems`, Normalfall) und die Zeile in einer Kombination.
    // Die erste Fassung trug die Markierung nur in der Kombination, die freie Zeile blieb stumm.
    expect(template.match(/\[class\.kasse-line-customizing\]="isCustomizeLine\(lineItem\)"/g)).toHaveLength(2)
    expect(template.match(/'ORDER_DIALOG\.LINE_CUSTOMIZING' \| translate/g)).toHaveLength(2)
    // Der Hinweis hängt in beiden Vorlagen an `isCustomizeLine` — ohne diese Bedingung stünde er an jeder Zeile.
    expect(template.match(/@if \(isCustomizeLine\(lineItem\)\) \{/g)).toHaveLength(2)
  })
})

// core#909: Das Sheet liegt über Raster UND Ziffernleiste (Konzept 2.3), ohne Scrim-Streifen darüber und ohne
// eckige Unterkante mitten im Bildschirm. Die Extras stehen in einem gleichmäßigen Raster statt in Spalten.
describe('Kasse-Template — Sheet über Raster und Ziffernleiste (core#909)', () => {
  const scss = readFileSync(fileURLToPath(new URL('./order-dialog.component.scss', import.meta.url)), 'utf8')
  const panel = readFileSync(fileURLToPath(new URL('./product-customize-panel.component.ts', import.meta.url)), 'utf8')
  const block = (selektor: string) => {
    const ab = scss.slice(scss.indexOf(selektor))
    return ab.slice(0, ab.indexOf('}'))
  }

  it('hängt beide Sheets in einen eigenen Host außerhalb der Rasterzone', () => {
    const raster = template.indexOf('<div class="kasse__grid ')
    const host = template.indexOf('<div class="kasse__sheet-host">')
    expect(host).toBeGreaterThan(raster)
    const hostBlock = template.slice(host, template.indexOf('PRIMÄRTASTE', host))
    expect(hostBlock).toContain('@if (payment(); as pending)')
    expect(hostBlock).toContain('@if (customizeModel(); as model)')
    expect(template.slice(raster, host)).not.toContain('kasse__sheet')
    expect(template.slice(raster, host)).toContain('@if (!customizeModel())')
  })

  it('spannt den Host über Raster- und Ziffernzone derselben Spalte und füllt ihn bis unten, oben mit Abstand', () => {
    expect(block('.kasse__sheet-host {')).toContain('grid-area: grid-start / grid-start / keys-end / grid-end')
    // Seit core#1066 mit 1,25rem Abstand oben: Der Scrim steht als Streifen darüber statt als Zwickel an den Ecken.
    expect(block('.kasse__sheet {')).toMatch(/inset: 1\.25rem 0 0;/)
    expect(block('.kasse__sheet {')).toContain('border-radius: 1rem 1rem 0 0')
    expect(block('.kasse__sheet {')).toContain('border-bottom-width: 0')
  })

  it('ordnet die Extras als Raster gleich breiter Spalten, nicht als Spalten-Liste', () => {
    expect(panel).toContain('grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]')
    expect(panel).not.toMatch(/columns-\[|column-fill/)
  })
})

// Bezahlansicht „nur Bar" (core#831): Das Template verdrahtet die Primärtaste und die Ansicht; die Logik prüft
// order-dialog.component.spec.ts. Hier nur, dass die Bindungen stehen.
describe('Kasse-Template — Bezahlansicht (core#831)', () => {
  const start = template.indexOf('@if (payment(); as pending)')
  const ansicht = template.slice(start, template.indexOf('<!-- Anpassen-Sheet', start))

  it('beschriftet die Primärtaste im Kassenbetrieb mit „Bezahlen"', () => {
    expect(template).toContain("(paysAtCounter() ? 'ORDER_DIALOG.PAY' : 'ORDER_DIALOG.ORDER') | translate")
  })

  it('zeigt die Ansicht als Sheet und reicht Summe, Sperre und beide Ausgänge durch', () => {
    expect(start).toBeGreaterThan(-1)
    expect(ansicht).toContain('kasse__sheet')
    expect(ansicht).toContain('[total]="pending.total"')
    expect(ansicht).toContain('[busy]="paying()"')
    expect(ansicht).toContain('(collect)="onCollect()"')
    expect(ansicht).toContain('(keepOpen)="onKeepOpen()"')
  })

  it('hat keinen Weg am Sheet vorbei: der Scrim reagiert nicht auf Tipps', () => {
    const scrim = ansicht.slice(0, ansicht.indexOf('</div>'))
    expect(scrim).not.toContain('(click)')
  })
})

describe('Bezahlansicht-Template — Karte und Gutschein (core#831)', () => {
  const view = readFileSync(fileURLToPath(new URL('./cash-payment.component.html', import.meta.url)), 'utf8')

  it('zeigt Karte und Gutschein, aber nicht antippbar und mit „bald"', () => {
    const block = view.slice(
      view.indexOf("@for (method of ['PAYMENT_CARD'"),
      view.indexOf('</button>', view.indexOf('PAYMENT_SOON')),
    )
    expect(block).toContain('disabled')
    expect(block).toContain("'ORDER_DIALOG.PAYMENT_SOON' | translate")
    expect(block).not.toContain('(click)')
  })

  it('sperrt „Bar kassieren", bis der Betrag gedeckt ist, und während des Abschlusses', () => {
    expect(view).toContain('[disabled]="busy() || !canCollect()"')
  })
})

// core#1021: Die Steuerleiste einer unteren Zeile lag halb unter dem Listenrand. Gerendert wird hier nichts (Node),
// deshalb prüft die Spec die Verdrahtung an der Quelle; was der Helfer tut, prüft cart-scroll.spec.ts.
describe('Kasse — markierte Zeile in den Sichtbereich (core#1021)', () => {
  const component = readFileSync(fileURLToPath(new URL('./order-dialog.component.ts', import.meta.url)), 'utf8')
  const leiste = template.slice(template.indexOf('<ng-template #steuerleiste>'))
  // Der öffnende Tag der Leiste selbst — Kommentare davor zählen nicht.
  const tag = leiste.match(/<div\s[^>]*role="toolbar"/)?.[0] ?? ''

  it('markiert die eine Steuerleiste, die alle Zeilenarten teilen', () => {
    expect(template.match(/#selectionToolbar\b/g)).toHaveLength(1)
    expect(tag).toMatch(/\s#selectionToolbar\s/)
    expect(template.match(/\[ngTemplateOutlet\]="steuerleiste"/g)).toHaveLength(3)
  })

  it('scrollt nach jedem neuen Rendern der Leiste, mit ihrem Außenabstand', () => {
    expect(component).toContain("viewChild<ElementRef<HTMLElement>>('selectionToolbar')")
    // core#1047: Ein `effect()` lief erst im nächsten Uhr-Takt — gescrollt wird nach dem Rendern.
    expect(component).toContain('afterRenderEffect(() => revealCartSelection(this.selectionToolbar()?.nativeElement))')
    expect(component).not.toMatch(/[^r]effect\(\(\) => revealCartSelection/)
    expect(tag.match(/class="([^"]*)"/)?.[1].split(/\s+/)).toContain('scroll-mb-2')
  })
})

// core#1020: Auf der Sunmi passten nur 3×4 Produkte. Kachel und Funktionstaste schrumpfen auf rund 0,6 der Fläche,
// bleiben aber gemeinsam ein Maß (code-style.md §9.1) und ein Touch-Ziel ≥ 48 px.
describe('Kasse — Kachelmaß (core#1020)', () => {
  const scss = readFileSync(fileURLToPath(new URL('./order-dialog.component.scss', import.meta.url)), 'utf8')
  const kasse = scss.slice(scss.indexOf('.kasse {'), scss.indexOf("&[data-hand='right']"))
  const rem = (token: string) => Number(kasse.match(new RegExp(`--${token}: (\\d+(?:\\.\\d+)?)rem;`))?.[1])

  it('verkleinert die Kachel gegenüber 12,5 × 6,5rem auf etwa 0,6 der Fläche', () => {
    const anteil = (rem('pnry-tile-min') * rem('pnry-tile-h')) / (12.5 * 6.5)
    expect(anteil).toBeGreaterThanOrEqual(0.55)
    expect(anteil).toBeLessThanOrEqual(0.65)
  })

  it('hält Breite und Höhe über 48 px bei Dichte 1', () => {
    expect(rem('pnry-tile-min') * 16).toBeGreaterThanOrEqual(48)
    expect(rem('pnry-tile-h') * 16).toBeGreaterThanOrEqual(48)
  })

  it('gibt Produktkachel und Funktionstaste dieselbe Höhe aus dem Token, ohne festes Maß daneben', () => {
    expect(template.match(/h-\[var\(--pnry-tile-h\)\]/g)).toHaveLength(2)
    expect(template).toContain('w-[var(--pnry-tile-min)] h-[var(--pnry-tile-h)]')
    expect(template).toContain('minmax(var(--pnry-tile-min),1fr)')
    expect(template).not.toMatch(/h-\[6\.5rem\]/)
  })
})

// Warenkorb-Fuß in einer Reihe (core#1067, Designstudie #1062 Variante A): Summenzeile und Aktionsleiste unter der Liste
// kosteten 121 px — bei 1366 × 768 sah man 9 statt 12 Positionen. Die Summe steht nur noch auf der Primärtaste.
describe('Kasse-Template — Warenkorb-Fuß in einer Reihe (core#1067)', () => {
  const scss = readFileSync(fileURLToPath(new URL('./order-dialog.component.scss', import.meta.url)), 'utf8')
  const karte = template.slice(
    template.indexOf('<!-- ═══════════════ WARENKORB'),
    template.indexOf('<!-- ═══════════════ RASTER'),
  )
  const start = template.indexOf('<div class="kasse__primary')
  const reihe = template.slice(start, template.indexOf('<!-- ═══════════════ ZIFFERNLEISTE'))

  it('zeigt die Summe nicht mehr im Warenkorb, die Anzahl steht im Kopf', () => {
    expect(karte).not.toContain("'COMMON.TOTAL' | translate")
    // Einziger Betrag im Warenkorb ist der durchgestrichene „ohne Rabatt" (Test unten).
    expect(karte.match(/calculateSumPrice\(\)/g)).toHaveLength(1)
    expect(karte).not.toContain('discountedTotal()')
    expect(karte).toContain('data-testid="cart-count"')
    expect(karte).toContain("{{ articleCount() }} {{ 'COMMON.ITEMS' | translate }}")
  })

  it('zeigt die Rabattzeilen nur bei aktivem Rabatt, mit dem Betrag ohne Rabatt durchgestrichen', () => {
    expect(karte).toContain('@if (selectedManualDiscount() || appliedCodeDiscount() || hasDiscountPreview())')
    const ohne = karte.slice(karte.indexOf('data-testid="cart-undiscounted"'))
    expect(karte.indexOf('data-testid="cart-undiscounted"')).toBeGreaterThan(-1)
    expect(ohne).toMatch(/line-through[^>]*>\{\{ calculateSumPrice\(\) \| eur \}\}/)
  })

  it('stellt Rabatt, Kombination und Optionen vor die Primärtaste, je 4,5rem breit', () => {
    const pay = reihe.indexOf('kasse__pay')
    const marker = [
      '(click)="openDiscountPicker()"',
      '(click)="setCombiSubButtons()"',
      '[matMenuTriggerFor]="optionen"',
    ]
    const stellen = marker.map(m => reihe.indexOf(m))
    expect(stellen.every(i => i > -1 && i < pay)).toBe(true)
    expect(stellen).toEqual([...stellen].sort((a, b) => a - b))
    for (const m of marker)
      expect(klassenIn(reihe, m)).toEqual(expect.arrayContaining(['w-[4.5rem]', 'shrink-0', 'h-14']))
  })

  it('trägt auf der Primärtaste nur den gültigen Betrag', () => {
    const betrag = reihe.slice(
      reihe.lastIndexOf('<', reihe.indexOf('data-testid="pay-total"')),
      reihe.indexOf('</span>', reihe.indexOf('data-testid="pay-total"')),
    )
    expect(betrag).toContain('(hasDiscountPreview() ? discountedTotal() : calculateSumPrice()) | eur')
    expect(betrag).not.toContain('line-through')
    expect(betrag).toContain('truncate')
    expect(template.match(/discountedTotal\(\)/g)).toHaveLength(1)
  })

  it('spiegelt nur die Primärtaste zum Raster hin', () => {
    expect(scss).toMatch(/\.kasse\[data-hand='right'\] \.kasse__pay \{\s*order: -1;/)
  })
})

function klassenIn(text: string, marker: string): string[] {
  const at = text.indexOf(marker)
  return (
    text
      .slice(text.lastIndexOf('<', at), text.indexOf('>', at))
      .match(/class="([^"]*)"/)?.[1]
      .split(/\s+/) ?? []
  )
}

// core#1068: Liegt die gewählte Gruppe hinter dem Burger, zeigt der Burger ihre Kante und das Menü einen Haken.
describe('Kasse-Template — gewählte Gruppe hinter dem Burger (core#1068)', () => {
  it('färbt den Burger mit der gewählten Gruppe und markiert ihren Menüeintrag', () => {
    const start = template.indexOf('[matMenuTriggerFor]="moreGroups"')
    const burger = template.slice(template.lastIndexOf('<button', start), template.indexOf('</button>', start))
    expect(burger).toContain('kasse__group ')
    expect(burger).toContain('[style.--group-color]="activeOverflowGroup()?.color ?? null"')
    expect(burger).toContain(`[attr.aria-current]="activeOverflowGroup() ? 'true' : null"`)
    expect(burger).toMatch(/@if \(activeOverflowGroup\(\)\) \{\s*<span class="kasse__group-edge"/)
    const menue = template.slice(template.indexOf('<mat-menu #moreGroups'), template.indexOf('</mat-menu>', start))
    expect(menue).toMatch(/@if \(activeProductGroupId\(\) === productGroup\._id\) \{\s*<lib-icon name="check"/)
  })
})

// core#1069: Schrittkopf statt 10-px-Beschriftung, Ansichtswechsel mit Bewegung, „Bewegung reduzieren" blendet nur ein.
describe('Kasse-Template — Schrittkopf und Ansichtswechsel (core#1069)', () => {
  const scss = readFileSync(fileURLToPath(new URL('./order-dialog.component.scss', import.meta.url)), 'utf8')
  const rasterStart = template.indexOf('class="kasse__grid')
  const raster = template.slice(rasterStart, template.indexOf('<!-- Hinweis statt Infozeile', rasterStart))

  it('findet das Raster im Template', () => {
    expect(rasterStart).toBeGreaterThan(-1)
    expect(raster.length).toBeGreaterThan(0)
  })

  it('baut den Rasterinhalt je Ansichtsschlüssel neu auf und lässt ihn hereingleiten', () => {
    expect(raster).toMatch(/@for \(view of \[viewKey\]; track view\) \{\s*<div class="kasse__view kasse-view-enter/)
  })

  it('lässt das Anpassen-Sheet nur den Inhalt nehmen, nicht den Rahmen der Ansicht', () => {
    const rahmen = raster.indexOf('<div class="kasse__view')
    const sheet = raster.indexOf('@if (!customizeModel())')
    expect(rahmen).toBeGreaterThan(-1)
    expect(sheet).toBeGreaterThan(rahmen)
    expect(scss).toMatch(/\.kasse__view \{\s*overflow-x: clip;/)
  })

  it('zeigt den Titel groß im Schrittkopf, die Schritte nur bei mehr als einem', () => {
    const kopf = raster.slice(raster.indexOf('data-testid="step-head"'))
    expect(raster.indexOf('data-testid="step-head"')).toBeGreaterThan(-1)
    expect(kopf).toContain('@if (closingStepViews.length > 1)')
    expect(kopf).toMatch(/class="kasse-step-title[^"]*text-xl[^"]*"/)
    expect(kopf).toContain(`[attr.aria-current]="step.state === 'current' ? 'step' : null"`)
    expect(raster).not.toContain('text-[0.625rem] tracking-widest uppercase font-semibold text-ink-faint')
  })

  it('beschriftet Kacheln mit ihrer Art über dem Namen', () => {
    expect(raster).toMatch(
      /@if \(productButton\.kindLabel\) \{[\s\S]*?productButton\.kindLabel[\s\S]*?productButton\.name/,
    )
  })

  it('gleitet von der Rasterseite herein und leuchtet den Titel auf', () => {
    expect(scss).toMatch(/\.kasse \{\s*--kasse-view-from: 2rem;/)
    expect(scss).toMatch(/\.kasse\[data-hand='right'\] \{\s*--kasse-view-from: -2rem;/)
    expect(scss).toMatch(/\.kasse-view-enter \{\s*animation: kasse-view-in 220ms/)
    expect(scss).toMatch(/\.kasse-step-title \{[^}]*animation: kasse-title-flash 900ms/)
  })

  it('blendet bei „Bewegung reduzieren" nur ein und lässt das Aufleuchten weg', () => {
    const reduziert = scss.slice(scss.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduziert).toMatch(/\.kasse-view-enter \{\s*animation: kasse-fade-in 120ms/)
    expect(reduziert).toMatch(/\.kasse-step-title \{\s*animation: none;/)
  })
})

// core#1066: Das Modifier-Sheet ist erkennbar ein Menü über dem Raster — Abstand oben, Griffleiste, Schatten nach oben,
// fährt von unten herein; „Bewegung reduzieren" blendet nur ein.
describe('Kasse-Template — Modifier-Sheet als Ebene (core#1066)', () => {
  const scss = readFileSync(fileURLToPath(new URL('./order-dialog.component.scss', import.meta.url)), 'utf8')
  const sheet = scss.slice(scss.indexOf('.kasse__sheet {'), scss.indexOf('.kasse-sheet-enter {'))

  it('findet den Sheet-Block', () => {
    expect(scss.indexOf('.kasse__sheet {')).toBeGreaterThan(-1)
    expect(sheet.length).toBeGreaterThan(0)
  })

  it('trägt Griffleiste und Schatten nach oben', () => {
    expect(sheet).toMatch(/&::before \{[^}]*width: 2\.5rem;[^}]*height: 0\.25rem;/)
    expect(sheet).toMatch(/box-shadow: 0 -0\.5rem 1rem -0\.5rem/)
    // Die Komponenten-SCSS überschreibt `box-shadow` — eine Tailwind-Schattenklasse am Sheet wäre wirkungslos.
    expect(template).not.toContain('kasse-sheet-enter bg-surface-panel border border-line shadow-card')
  })

  it('fährt von unten herein und blendet bei „Bewegung reduzieren" nur ein', () => {
    expect(scss).toMatch(/@keyframes kasse-sheet-in \{\s*from \{\s*transform: translateY\(100%\);/)
    const reduziert = scss.slice(scss.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduziert).toMatch(/\.kasse-sheet-enter[\s\S]*?animation: kasse-fade-in 120ms/)
  })
})

describe('Anpassen-Sheet — eine Ansicht für jedes Produkt (#1085)', () => {
  const panel = readFileSync(fileURLToPath(new URL('./product-customize-panel.component.ts', import.meta.url)), 'utf8')
  const dialog = readFileSync(fileURLToPath(new URL('./order-dialog.component.ts', import.meta.url)), 'utf8')

  it('zeigt ohne Zutaten und Extras einen Leerzustand im Sheet', () => {
    const empty = panel.slice(panel.indexOf('@if (m.empty)'))
    expect(panel).toContain('@if (m.empty)')
    expect(empty.slice(0, empty.indexOf('</div>'))).toContain('data-testid="customize-empty"')
  })

  it('schaltet „Alle Extras" im Sheet um, statt in ein Raster zu wechseln', () => {
    expect(panel).toContain('[attr.aria-pressed]="m.showingAllModifiers"')
    expect(dialog).not.toContain("'Extras auswählen'")
    expect(dialog).not.toContain("'Alle Modifier anzeigen'")
  })

  // core#1585: Die Texte stehen seit der Übersetzung in den Sprachdateien. Der Wächter aus #1565 prüft dort die
  // **Werte**; im Panel selbst steht nur noch der Schlüssel.
  it('beschriftet Taste und Leertext einheitlich mit „Extras“ (#1565) in allen Sprachen', () => {
    const i18n = (lang: string) =>
      JSON.parse(
        readFileSync(
          fileURLToPath(new URL(`../../../../../../apps/pos-client/src/assets/i18n/${lang}.json`, import.meta.url)),
          'utf8',
        ),
      ).ORDER_DIALOG as Record<string, string>
    const de = i18n('de')
    expect(de['CUSTOMIZE_ALL_EXTRAS']).toBe('Alle Extras')
    expect(de['CUSTOMIZE_EXTRAS']).toBe('Extras')
    expect(de['CUSTOMIZE_EMPTY_CATALOG']).toBe('Im Katalog gibt es keine Extras')
    expect(de['CUSTOMIZE_EMPTY_HINT']).toContain('unter „Alle Extras“')
    expect(de['CUSTOMIZE_NOT_EXTRA']).toContain('im Admin den Produkttyp auf „Extra“ stellen')
    for (const lang of ['de', 'en', 'tr']) {
      const texts = Object.entries(i18n(lang))
        .filter(([key]) => key.startsWith('CUSTOMIZE_'))
        .map(([, value]) => value)
      for (const text of texts) expect(text).not.toMatch(/modifier/i)
    }
    for (const key of ['CUSTOMIZE_ALL_EXTRAS', 'CUSTOMIZE_EXTRAS', 'CUSTOMIZE_EMPTY_CATALOG', 'CUSTOMIZE_EMPTY_HINT']) {
      expect(panel).toContain(`ORDER_DIALOG.${key}`)
    }
  })
})

// core#1116: Mitscrollen und Hervorhebung beim Hinzufügen. Gerendert wird hier nichts (Node), deshalb prüft die Spec
// Verdrahtung und Stylesheet an der Quelle; was die Helfer tun, prüft cart-scroll.spec.ts.
describe('Kasse — Hinzufügen zeigt die Zeile (core#1116)', () => {
  const component = readFileSync(fileURLToPath(new URL('./order-dialog.component.ts', import.meta.url)), 'utf8')
  const scss = readFileSync(fileURLToPath(new URL('./order-dialog.component.scss', import.meta.url)), 'utf8')
  /** Öffnende Tags der klickbaren Zeilen: Einzelzeile und Position einer Kombination. */
  const lineTags = template.match(
    /<div\s[^>]*\(click\)="(?:toggleProductSelection\(i\)|selectCombinationByIndex\(i, j\))"/g,
  )
  /** Rumpf jeder `@keyframes`, deren Name mit `prefix` beginnt; die SCSS erzeugt je zwei per `@each`. */
  const keyframes = (prefix: string) =>
    [...scss.matchAll(new RegExp(`@keyframes ${prefix}[\\w#{}$-]*\\s*\\{([\\s\\S]*?)\\n  \\}`, 'g'))].map(m => m[1])
  const reduced = scss.slice(scss.indexOf('@media (prefers-reduced-motion: reduce)'))

  it('markiert beide Zeilenarten mit ihrer ID und der Hervorhebung', () => {
    expect(lineTags).toHaveLength(2)
    for (const tag of lineTags ?? []) {
      expect(tag).toContain('[attr.data-cart-line]="lineItem._id"')
      expect(tag).toContain('[class]="cartPingClass(lineItem)"')
    }
    expect(template.match(/class="kasse-qty /g)).toHaveLength(2)
  })

  it('scrollt nach dem Rendern über denselben Helfer, die Steuerleiste behält das letzte Wort', () => {
    expect(template.match(/#cartList\b/g)).toHaveLength(1)
    expect(template).toMatch(/<div\s+#cartList\s+class="[^"]*overflow-y-auto/)
    const line = component.search(/afterRenderEffect\(\(\) =>\s*revealCartLine\(/)
    const toolbar = component.search(/afterRenderEffect\(\(\) =>\s*revealCartSelection\(/)
    expect(line).toBeGreaterThan(-1)
    expect(line).toBeLessThan(toolbar)
    expect(component).toContain('watchCartUserScroll(')
  })

  it('bewegt nur transform und opacity', () => {
    const bodies = [...keyframes('kasse-line-in'), ...keyframes('kasse-line-glow'), ...keyframes('kasse-qty-pop')]
    expect(bodies).toHaveLength(3)
    const properties = new Set(bodies.flatMap(body => [...body.matchAll(/([a-z-]+)\s*:/g)].map(m => m[1])))
    expect([...properties].sort()).toEqual(['opacity', 'transform'])
  })

  it('leuchtet in Mint aus den Tokens, hell wie dunkel', () => {
    const ping = scss.slice(scss.indexOf('core#1116'))
    const glow = ping.slice(ping.indexOf('&::before {'))
    expect(glow.slice(0, glow.indexOf('}'))).toContain('background-color: var(--accent-soft);')
  })

  it('lässt den Hinweis-Impuls einer Zeile im Anpassen neben dem Einfahren laufen', () => {
    expect(scss).toMatch(
      /\.kasse-line-new-#\{\$n\}\.kasse-line-customizing\s*\{\s*animation:\s*kasse-line-in-#\{\$n\}[^;]*,\s*kasse-line-pulse /,
    )
  })

  // core#1121: `scrollIntoView` misst die neue Zeile, während sie noch 8px höher steht (Einfahren), und ohne
  // Außenabstand und Listenrand. Sie blieb nach dem Einfahren 8px unter dem Rand.
  it('scrollt mit Außenabstand und, solange die Zeile einfährt, um deren Versatz weiter', () => {
    const margin = (selector: string) =>
      scss.match(new RegExp(`${selector}[^{]*\\{[^}]*?scroll-margin-bottom: ([^;]+);`))?.[1]
    expect(margin('\\.kasse-line-more-0,\\s*\\.kasse-line-more-1')).toBe('0.75rem')
    expect(margin('\\.kasse-line-new-0,\\s*\\.kasse-line-new-1')).toBe('calc(0.75rem + 8px)')
    expect(keyframes('kasse-line-in')[0]).toContain('translateY(-8px)')
    expect(reduced).toMatch(/\.kasse-line-new-#\{\$n\}\s*\{\s*scroll-margin-bottom: 0\.75rem;/)
  })

  it('lässt bei „Bewegung reduzieren" nur das Aufleuchten', () => {
    expect(reduced).toMatch(
      /\.kasse-line-new-#\{\$n\},\s*\.kasse-line-new-#\{\$n\}\.kasse-line-customizing\s*\{\s*animation: none;/,
    )
    expect(reduced).toMatch(/\.kasse-line-more-#\{\$n\} \.kasse-qty\s*\{\s*animation: none;/)
    expect(reduced).not.toMatch(/::before\s*\{\s*animation: none/)
  })
})

// core#959: Mit Maus zeigten Produktkacheln und Funktionstasten keinen Hover. Er kommt aus `pnry-hover` (styles.scss),
// nur unter `(hover: hover) and (pointer: fine)` — ein Tailwind-`hover:` gilt auch für grobe Zeiger und färbte die
// Funktionstasten im Dunkelmodus hell ein.
describe('Kasse — Maus-Hover nur mit feinem Zeiger (core#959)', () => {
  const component = readFileSync(fileURLToPath(new URL('./order-dialog.component.ts', import.meta.url)), 'utf8')
  const styles = readFileSync(
    fileURLToPath(new URL('../../../../../../apps/pos-client/src/styles.scss', import.meta.url)),
    'utf8',
  )
  const tileClasses = [...template.matchAll(/class="([^"]*h-\[var\(--pnry-tile-h\)\][^"]*)"/g)].map(m =>
    m[1].split(/\s+/),
  )

  it('gibt Produktkachel und Funktionstaste die Klasse pnry-hover', () => {
    expect(tileClasses).toHaveLength(2)
    expect(tileClasses.map(classes => classes.includes('pnry-hover'))).toEqual([true, true])
  })

  it('setzt in der Farbmatrix der Funktionstasten kein hover:', () => {
    const matrix = component.slice(component.indexOf('functionButtonClasses(button: PosButton)'))
    const body = matrix.slice(0, matrix.indexOf('\n  }\n'))
    expect(body).toContain("case 'cancel':")
    expect(body.match(/hover:/g)).toBeNull()
  })

  it('tönt nur unter (hover: hover) and (pointer: fine)', () => {
    const start = styles.indexOf('@media (hover: hover) and (pointer: fine) {')
    const block = styles.slice(start, styles.indexOf('\n}\n', start))
    expect(start).toBeGreaterThan(0)
    expect(block).toContain('.pnry-hover:hover:not(:disabled)')
    // core#1156: ohne eigenes @supports erzeugt Tailwind einen Rückfall mit voller Textfarbe
    expect(block).toContain('@supports (color: color-mix(in oklab, red, red))')
    expect(styles.indexOf('.pnry-hover')).toBe(styles.indexOf('.pnry-hover:hover'))
    expect(styles.match(/\.pnry-hover:hover/g)).toHaveLength(1)
  })
})

// core#1218: Die Extras eines Menüs stehen im Warenkorb bei der Komponente, zu der sie gehören (wie in „Offen"),
// in Einzel- UND Kombinationszeile. Eine Schleife über alle `lineItem.modifiers` brächte den losen Block zurück.
describe('OrderDialog-Template — Extras je Menü-Komponente (core#1218)', () => {
  it('läuft nirgends über alle Modifier einer Zeile, sondern über die Gruppen', () => {
    expect(template.match(/of lineItem\.modifiers/g)).toBeNull()
    expect(template.match(/@let groups = modifierGroups\(lineItem\)/g)).toHaveLength(2)
    expect(template.match(/@for \(extra of groups\.main; track extra\._id\)/g)).toHaveLength(2)
  })

  it('hängt die Extras von Beilage und Getränk in Einzel- und Kombinationszeile unter die Komponente', () => {
    expect(template.match(/modifiers: row\.modifiers/g)).toHaveLength(2)
  })
})

// core#1234: Positive Extras tragen im Warenkorb ein „+" vor dem Namen; nur beim Einzelartikel stehen die
// Hauptartikel-Extras eingerückt (beim Menü liegt die Einrückung bei Beilage und Getränk, core#1218).
describe('OrderDialog-Template — „+" und Einrückung der Extras (core#1234)', () => {
  const block = (name: string) => {
    const start = template.indexOf(`<ng-template #${name} `)
    return template.slice(start, template.indexOf('</ng-template>', start))
  }

  it('setzt das „+" nur vor positive Extras, nicht vor „ohne"-Zeilen', () => {
    for (const [name, testid] of [
      ['cartModifier', 'cart-modifier-plus'],
      ['comboModifier', 'combo-modifier-plus'],
    ]) {
      const body = block(name)
      const plus = body.indexOf(`data-testid="${testid}"`)
      expect(plus).toBeGreaterThan(0)
      expect(body.slice(Math.max(0, plus - 120), plus)).toMatch(/extra\.amount > 0/)
    }
    expect(block('cartModifier')).toContain('!isRemovedIngredient(extra) && extra.amount > 0')
  })

  it('rückt die Hauptartikel-Extras der Einzelposition nur beim Einzelartikel ein', () => {
    expect(template).toContain('{ line: lineItem, extra: extra, indent: !lineItem.isMenu }')
  })
})

// core#1171: Die Komponenten-Spec prüft die Entscheidung (`businessDayHint`) und den Dialog-Aufruf, aber ohne
// Template. Hier die Verdrahtung: Live-Region außerhalb des @if, Knopf nur im Zweig „open-here" und auf
// `openBusinessDayFromHint()`, beide Texte je Variante.
describe('Kasse-Template — Hinweis auf fehlenden Geschäftstag (core#1171)', () => {
  const start = template.indexOf('data-testid="business-day-hint"')
  const block = template.slice(start, template.indexOf('@for (view of [viewKey]', start))

  it('steht als Live-Region über dem Raster, das Banner darin hängt an businessDayHint()', () => {
    expect(start).toBeGreaterThan(template.indexOf('class="kasse__grid'))
    const region = template.slice(template.lastIndexOf('<div', start), start + 40)
    expect(region).toContain('role="status"')
    expect(region).not.toContain('@if')
    expect(block).toContain('@if (businessDayHint(); as hint)')
  })

  it('zeigt je Variante den eigenen Text', () => {
    expect(block).toContain("'ORDER_DIALOG.BUSINESS_DAY_HINT_OPEN_HERE'")
    expect(block).toContain("'ORDER_DIALOG.BUSINESS_DAY_HINT_ADMIN'")
  })

  it('hat den Knopf „Tag eröffnen" nur im Zweig open-here, verdrahtet auf openBusinessDayFromHint()', () => {
    const branch = block.slice(block.indexOf("@if (hint === 'open-here')"))
    expect(block.indexOf("@if (hint === 'open-here')")).toBeGreaterThan(-1)
    expect(block.indexOf('<button')).toBeGreaterThan(block.indexOf("@if (hint === 'open-here')"))
    expect(branch).toContain('(click)="openBusinessDayFromHint()"')
    expect(branch).toContain("'ORDER_DIALOG.BUSINESS_DAY_HINT_ACTION'")
  })
})

describe('Anpassen-Panel — Zutaten-Raster (core#1584)', () => {
  const panel = readFileSync(fileURLToPath(new URL('./product-customize-panel.component.ts', import.meta.url)), 'utf8')
  const ingredients = panel.slice(
    panel.indexOf('class="mb-5 overflow-y-auto"'),
    panel.indexOf('data-testid="customize-extras"'),
  )

  it('nimmt die Spaltenklassen aus der Zählregel, nicht aus auto-fill', () => {
    expect(ingredients).toContain('[class]="ingredientGridClass(m.ingredients.length)"')
    expect(ingredients).toContain('max-w-[56rem]')
    expect(ingredients).not.toContain('auto-fill')
  })

  it('zeigt den vollen Namen: kein truncate, zwei Zeilen, title als Rückfall', () => {
    expect(ingredients).not.toContain('truncate')
    expect(ingredients).toContain('line-clamp-2 break-words')
    expect(ingredients).toContain('[attr.title]="ingredient.name"')
  })

  it('nutzt die große Touch-Höhe statt einer überstimmten min-h-Klasse', () => {
    expect(ingredients).toContain('pnry-touch-primary')
    expect(ingredients).not.toMatch(/class="pnry-touch /)
    expect(ingredients).not.toContain('min-h-14')
  })

  it('begrenzt die Höhe nur, wenn Optionsgruppen darunter stehen', () => {
    expect(ingredients).toContain(`m.groups.length > 0 ? 'max-h-[60%] shrink-0' : 'min-h-0'`)
    expect(ingredients).not.toContain('max-h-[40%]')
  })
})

// core#1583: Ein durchgestrichener Preis im Warenkorb heißt „Rabatt“. Der Grundpreis ohne Extras stand durchgestrichen
// vor dem Zeilenbetrag und las sich so, obwohl Extras den Preis erhöhen. Wie der Betrag entsteht, erklären die
// Extras-Zeilen darunter. Die Namen abgewählter Zutaten bleiben durchgestrichen, deshalb nur der enge Ausschnitt.
describe('OrderDialog-Template — Zeilenbetrag ohne Durchstrich (core#1583)', () => {
  it('kennt den Grundpreis ohne Extras im Template nicht mehr', () => {
    expect(template).not.toContain('calculateArticlePriceWithoutExtras')
  })

  it('zeigt den Zeilenbetrag in kompakter und freier Zeile ohne line-through', () => {
    const marker = 'calculateArticlePrice(lineItem) | eur'
    const stellen: number[] = []
    for (let i = template.indexOf(marker); i > -1; i = template.indexOf(marker, i + 1)) stellen.push(i)
    expect(stellen).toHaveLength(2)
    for (const i of stellen) {
      // Der Durchstrich stand als Geschwister-Span direkt vor dem Betrag, nicht im selben Tag.
      expect(template.slice(i - 250, i + marker.length)).not.toContain('line-through')
    }
  })
})

// core#1589: Extras bei mehreren Stück zeigen die Menge je Stück mit „je“ (wie der Bon), nicht die Gesamtzahl. Die
// Regel steckt in `modifierQuantity`; das Template rechnet nichts.
describe('OrderDialog-Template — Menge der Extras je Stück (core#1589)', () => {
  const block = (name: string) => {
    const start = template.indexOf(`<ng-template #${name} `)
    return template.slice(start, template.indexOf('</ng-template>', start))
  }

  it.each([
    ['cartModifier', 'qty'],
    ['comboModifier', 'comboQty'],
  ])('%s schreibt „je“ vor die Menge je Stück aus modifierQty', (name, ref) => {
    const body = block(name)
    expect(body).toContain(`@let ${ref} = modifierQty(line, extra)`)
    expect(body).toMatch(
      new RegExp(`@if \\(${ref}\\.perUnit\\) \\{[^}]*'COMMON\\.PER_UNIT' \\| translate \\}\\} \\{\\{ ${ref}\\.amount`),
    )
  })

  it('rechnet die Gesamtzahl nicht mehr im Template', () => {
    expect(template).not.toContain('modifierDisplayAmount')
  })

  it('der Warenkorb zeigt „je“ nur für Extras, nicht für abgewählte Zutaten und „ohne“-Marker', () => {
    const body = block('cartModifier')
    const qty = body.indexOf('modifierQty(line, extra)')
    expect(qty).toBeGreaterThan(body.indexOf('@else if (extra.amount < 0)'))
  })
})
