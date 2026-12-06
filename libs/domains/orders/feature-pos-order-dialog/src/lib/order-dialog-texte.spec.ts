import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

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
  ]
  // Getter wie `get _skipSauceName() { return … }` sind mehrzeilig: Zeilen werden vorher zusammengezogen.
  return source
    .replace(/\n\s*return\b/g, ' return')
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

  it('erkennt ein festes Literal (Gegenprobe des Wächters)', () => {
    expect(literalLabels("this._functionBlockLabel = 'Tisch auswählen'")).toHaveLength(1)
    expect(literalLabels("      name: 'KEIN TISCH',")).toHaveLength(1)
    expect(literalLabels("      name: this.#t('BUTTON_NO_TABLE'),")).toEqual([])
    expect(literalLabels('      name: table,')).toEqual([])
  })
})
