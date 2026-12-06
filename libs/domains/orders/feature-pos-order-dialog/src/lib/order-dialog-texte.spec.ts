import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { posInstant } from './pos-i18n.testing'

// core#1598: Der Bestelldialog baut Tasten und Überschriften im TypeScript. Ein festes deutsches Literal dort zeigt auch bei
// Englisch und Türkisch deutschen Text. Der Quelltext-Test fängt jede Stelle, auch die, die ein Laufzeittest nicht erreicht.
const read = (file: string) => readFileSync(fileURLToPath(new URL(`./${file}`, import.meta.url)), 'utf8')

/** Quelltext ohne Kommentare, damit „ABBRUCH“ in einer Erklärung nicht als Taste zählt. */
const code = (file: string) =>
  read(file)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')

/** Zeilen, in denen eine Beschriftung als Zeichenketten-Literal mit Buchstaben gesetzt wird. */
function literalLabels(source: string): string[] {
  const patterns = [
    /_functionBlockLabel\s*=\s*['`"][^'`"]*\p{L}/u,
    /\bblockLabel:\s*['`"][^'`"]*\p{L}/u,
    /\bkindLabel:\s*['`"][^'`"]*\p{L}/u,
    /\bname:\s*['`"][^'`"]*\p{L}/u,
    /\bget\s+_\w+Name\(\)\s*\{\s*return\s+['`"][^'`"]*\p{L}/u,
    // Schritt 2: Hinweise der Infobox. Ein Aufruf mit Variable (`setInfoBoxText(group.name)`, Katalogname) oder mit
    // `this.#t(…)` ist in Ordnung, ein Literal mit Buchstaben nicht.
    /\bsetInfoBoxText\(\s*['`"][^'`"]*\p{L}/u,
    /\binfoText:\s*['`"][^'`"]*\p{L}/u,
    // Schritt 3: Meldungen der globalen Ebene, Undo-Beschriftung und Rückfragen.
    /#notifications\.\w+\(\s*['`"][^'`"]*\p{L}/u,
    /\blabel:\s*['`"][^'`"]*\p{L}/u,
    /\b(?:title|message|confirmText|cancelText):\s*['`"][^'`"]*\p{L}/u,
  ]
  // Getter wie `get _skipSauceName() { return … }` sind mehrzeilig: Zeilen werden vorher zusammengezogen.
  return source
    .replace(/\n\s*return\b/g, ' return')
    .replace(/setInfoBoxText\(\s*\n\s*/g, 'setInfoBoxText(')
    .split('\n')
    .filter(line => patterns.some(pattern => pattern.test(line)))
}

describe('Bestelldialog — keine festen Beschriftungen im Quelltext (core#1598)', () => {
  it('setzt Überschriften, Kachel-Art und Tastennamen nur über die Übersetzung', () => {
    expect(literalLabels(code('order-dialog.component.ts'))).toEqual([])
  })

  it('hält den Schrittkopf in closing-flow.ts frei von festen Texten', () => {
    expect(literalLabels(code('closing-flow.ts'))).toEqual([])
    expect(code('closing-flow.ts')).not.toMatch(/['"`](Pager|Tisch|Zeit)['"`]/)
  })

  it('liefert die Sperrgründe der Helfer als Schlüssel statt als Text', () => {
    // Die Komponente übersetzt `messageKey`; die reine Logik bleibt sprachfrei.
    const keys = (file: string) =>
      [...code(file).matchAll(/export const (?:LINE_DISCOUNT|PROMO_CODE)_BLOCKED_\w+\s*=\s*(.+)$/gm)].map(m => m[1])
    const all = [...keys('line-discount.ts'), ...keys('promo-code.ts')]
    expect(all).toHaveLength(6)
    for (const value of all) expect(value).toMatch(/^'INFO_[A-Z_]+'$/)
    expect(code('pos-button.model.ts')).not.toMatch(/ist kein Extra|Dieses Produkt/)
  })

  it('verwendet nur Schlüssel, die es in de, en und tr gibt (Tippfehler im Schlüssel zeigte den Schlüssel selbst)', () => {
    const used = new Set<string>()
    for (const file of [
      'order-dialog.component.ts',
      'closing-flow.ts',
      'line-discount.ts',
      'promo-code.ts',
      'pos-button.model.ts',
    ]) {
      for (const m of code(file).matchAll(/(?:#t|translate)\(\s*'([A-Z][A-Z0-9_]+)'/g)) used.add(m[1])
      for (const m of code(file).matchAll(/_BLOCKED_\w+\s*=\s*'([A-Z][A-Z0-9_]+)'/g)) used.add(m[1])
      for (const m of code(file).matchAll(/return\s+'(CODE_REASON_[A-Z_]+)'/g)) used.add(m[1])
    }
    expect(used.size).toBeGreaterThan(50)
    for (const lang of ['de', 'en', 'tr'] as const) {
      const missing = [...used].filter(key => posInstant(lang, `ORDER_DIALOG.${key}`) === `ORDER_DIALOG.${key}`)
      expect(missing).toEqual([])
    }
  })

  it('erkennt ein festes Literal (Gegenprobe des Wächters)', () => {
    expect(literalLabels("this._functionBlockLabel = 'Tisch auswählen'")).toHaveLength(1)
    expect(literalLabels("      name: 'KEIN TISCH',")).toHaveLength(1)
    expect(literalLabels("      name: this.#t('BUTTON_NO_TABLE'),")).toEqual([])
    expect(literalLabels('      name: table,')).toEqual([])
    expect(literalLabels("    this.setInfoBoxText('Was möchten Sie tun?')")).toHaveLength(1)
    expect(literalLabels('    this.setInfoBoxText(`Kombination ${n} ausgewählt`, "red")')).toHaveLength(1)
    expect(literalLabels("    this.setInfoBoxText(\n        'Kanal: Kasse',\n      )")).toHaveLength(1)
    expect(literalLabels("      infoText: 'Welche Soße möchten Sie hinzufügen?',")).toHaveLength(1)
    expect(literalLabels("    this.setInfoBoxText(this.#t('INFO_WHAT_TO_DO'))")).toEqual([])
    expect(literalLabels('    this.setInfoBoxText(group.name, group.color)')).toEqual([])
    expect(literalLabels("      infoText: this.#t('INFO_ADD_SAUCE'),")).toEqual([])
    expect(literalLabels("      this.#notifications.error('Konto gesperrt')")).toHaveLength(1)
    expect(literalLabels("        label: 'Rückgängig',")).toHaveLength(1)
    expect(literalLabels("            title: 'Bestellung verwerfen?',")).toHaveLength(1)
    expect(literalLabels("          cancelText: 'Abbrechen',")).toHaveLength(1)
    expect(literalLabels("      this.#notifications.error(this.#t('TENANT_SUSPENDED'))")).toEqual([])
    expect(literalLabels("        label: this.#t('UNDO_LABEL'),")).toEqual([])
    expect(literalLabels("          cancelText: this.translateService.instant('COMMON.CANCEL'),")).toEqual([])
  })
})
