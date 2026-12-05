import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = readFileSync(fileURLToPath(new URL('./order-history.component.html', import.meta.url)), 'utf8')

describe('Historie-Template (core#975)', () => {
  it('enthält keine Lila-Klassen mehr', () => {
    expect(source.match(/\b[\w:-]*-purple-\d{2,3}\b/g) ?? []).toEqual([])
  })

  it('hat kein Klassen-Binding ohne Klassennamen', () => {
    expect(source.match(/\[class\.\]/g) ?? []).toEqual([])
  })

  it('liegt im Split-Layout mit 820-px-Liste', () => {
    expect(source).toContain('listMaxWidth="51.25rem"')
  })
})

describe('Historie-Kopf (core#975)', () => {
  it('nutzt den gemeinsamen Seitenkopf ohne eigenen Zurück-Pfeil', () => {
    expect(source).toContain('<lib-page-header')
    expect(source).not.toContain('goBack()')
  })
})

// core#1024: ID und Aktionen standen unter dem Bon und waren erst nach Scrollen erreichbar.
describe('Historie: ID und Aktionen im Detailkopf (core#1024)', () => {
  const kopf = source.slice(source.indexOf('data-testid="detail-head"'), source.indexOf('<!-- Detail Content -->'))

  it('Kopf und scrollender Inhalt sind im Template auffindbar, der Kopf steht davor', () => {
    expect(source.indexOf('data-testid="detail-head"')).toBeGreaterThan(-1)
    expect(source.indexOf('<!-- Detail Content -->')).toBeGreaterThan(source.indexOf('data-testid="detail-head"'))
  })

  it('der Kopf trägt ID, Drucken und Stornieren', () => {
    expect(kopf).toContain('data-testid="detail-id"')
    expect(kopf).toContain('selectedOrder()?._id')
    expect(kopf).toContain('(click)="printOrder()"')
    expect(kopf).toContain('(click)="cancelOrder()"')
  })

  it('der scrollende Inhalt enthält weder ID noch Aktionen', () => {
    const inhalt = source.slice(source.indexOf('<!-- Detail Content -->'))
    expect(inhalt).not.toContain('printOrder()')
    expect(inhalt).not.toContain('cancelOrder()')
    expect(inhalt).not.toContain('selectedOrder()?._id')
  })
})

// core#1054: „ID" klebte an der Nummer.
describe('Historie: ID mit Abstand (core#1054)', () => {
  it('die ID-Beschriftung hat Abstand zur Nummer', () => {
    expect(source).toContain('<span class="font-bold uppercase mr-1">ID</span>')
  })
})

// core#1235: Die Historie zeigt Menü-Bestandteile und Extras je Komponente — eine Vorlage für freie Positionen
// und Kombinationen, kein Durchlauf mehr über alle Modifier der Zeile.
describe('Historie-Template — Menü und Extras je Komponente (core#1235)', () => {
  it('läuft nirgends über `item.modifiers`, sondern nutzt die Zeilenvorlage in Einzel- und Kombinationszeile', () => {
    expect(source.match(/of item\.modifiers/g)).toBeNull()
    expect(source.match(/\[ngTemplateOutlet\]="historyLine"/g)).toHaveLength(2)
  })

  it('hängt Beilage und Getränk samt deren Extras unter die Position', () => {
    expect(source).toContain('@for (part of line.menuParts; track part.key)')
    expect(source).toContain('part.modifiers')
    expect(source).toContain('{{ part.name }}')
    expect(source).not.toContain('line.item.menuSideDish')
    expect(source).not.toContain('line.item.menuDrink')
  })

  it('setzt das „+“ nur vor echte Extras, „ohne“-Zeilen bekommen keines', () => {
    const extras = source.slice(source.indexOf('<ng-template #historyExtras'))
    const plus = extras.indexOf('data-testid="history-extra-plus"')
    expect(extras.slice(extras.indexOf('@for'), plus)).toContain("extra.kind === 'extra'")
    expect(extras.indexOf('@else')).toBeGreaterThan(plus)
  })

  it('zeigt an Beilage und Getränk nur den festgeschriebenen Aufschlag aus dem View-Model (core#1453)', () => {
    // Gelesen wird er in `history-line.ts` über menuComponentSurcharge; das Template rechnet nichts.
    expect(source).not.toContain('menuComponentSurcharge')
    expect(source).not.toContain('menuSideDish.price')
    expect(source).not.toContain('menuDrink.price')
    expect(source).toContain('part.surcharge')
    expect(source.match(/data-testid="menu-part-surcharge"/g)).toHaveLength(1)
  })

  it('zeigt den Betrag eines Extras ohne „+“, wie der Bon (core#1453, löst core#1126 ab)', () => {
    const extras = source.slice(source.indexOf('<ng-template #historyExtras'))
    expect(extras).toContain('{{ extra.price | eur }}')
    expect(extras).not.toContain("extra.kind === 'extra' ? '+' : ''")
  })
})

// core#1257: Das Bon-Detail zeigt die Menge erst ab 2, wie der gedruckte Bon.
describe('Historie: Menge erst ab 2 (core#1257)', () => {
  // Anker: der Positionsbetrag der Hauptzeile. Fehlt er, wäre der Ausschnitt fast die ganze Datei und der Test
  // prüfte nichts (indexOf liefert −1), deshalb muss er gefunden werden.
  const ende = source.indexOf('{{ line.lineTotal | eur }}')
  const zeile = source.slice(source.indexOf('<ng-template #historyLine'), ende)

  it('findet den Anker der Hauptzeile', () => {
    expect(ende).toBeGreaterThan(source.indexOf('<ng-template #historyLine'))
  })

  it('blendet die Menge 1 samt Zelle aus, damit der Name nicht um den Gap einrückt', () => {
    expect(zeile.replace(/\s+/g, ' ')).toMatch(
      /@if \(line\.item\.amount > 1\) \{ <span class="font-bold">\{\{ line\.item\.amount \}\}x<\/span> \} <span>\{\{ line\.item\.name \}\}<\/span>/,
    )
  })
})

// core#1589: Menge je Stück mit „je“ wie auf dem Bon; abgewählte Zutaten und Minus-Marker (else-Zweig) ohne Menge.
describe('Historie-Extras — Menge je Stück (core#1589)', () => {
  const extras = source.slice(source.indexOf('<ng-template #historyExtras'))

  it('schreibt „je“ vor die Menge, wenn sie je Stück gilt, und die Menge ab 2 sonst', () => {
    expect(extras).toContain('@if (extra.perUnit)')
    expect(extras).toContain("'COMMON.PER_UNIT' | translate")
    expect(extras).toContain('@else if (extra.amount > 1)')
  })

  it('zeigt die Menge nur im Extra-Zweig, nicht bei „ohne“', () => {
    const qty = extras.indexOf('data-testid="history-extra-qty"')
    expect(qty).toBeGreaterThan(extras.indexOf("extra.kind === 'extra'"))
    expect(qty).toBeLessThan(extras.indexOf('@else {'))
  })
})
