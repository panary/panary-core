import { describe, expect, it } from 'vitest'

import type { PaperWidth } from './escpos.adapter'
import { centerOffsetDots, decodeEscPosLines } from '../../test/escpos-layout'
import { receiptVariantForRole, renderOrderReceipt, type OrderReceiptOptions } from './order-receipt.renderer'

// Die Encoder-Ausgabe ist ESC/POS-Binärstrom — der Zellentext liegt darin als
// Klartext. Fuer die Assertions reicht dekodieren + Steuerzeichen verwerfen.
const renderToText = (
  order: Record<string, unknown>,
  location: Record<string, unknown>,
  options: OrderReceiptOptions = {},
): string => {
  const bytes = renderOrderReceipt(order, location, options)
  // eslint-disable-next-line no-control-regex
  return new TextDecoder('latin1').decode(bytes).replace(/[\x00-\x1f]/g, ' ')
}

// Kein General-Preis mehr in der Filiale: Der Bon druckt den an der Zeile festgeschriebenen `surcharge` (#1452).
const location = {
  settings: {},
}

const buildMenuOrder = (amount: number, overrides: Record<string, unknown> = {}) => ({
  dailySequenceNumber: 42,
  dineLocation: 'dine-in',
  recordingDate: '2026-07-06T10:00:00.000Z',
  lineItems: [
    {
      _id: 'li-1',
      name: 'Schnitzel-Menue',
      topic: 'Menues',
      amount,
      price: 12.9,
      taxInside: 19,
      taxOutside: 7,
      isMenu: true,
      menuSideDish: {
        name: 'Suesskartoffel-Pommes',
        price: 1.5,
        amount: 1,
        surcharge: 0.5,
        taxInside: 19,
        taxOutside: 7,
      },
      menuDrink: { name: 'Hauslimo', price: 3.5, amount: 1, taxInside: 19, taxOutside: 7 },
      ...overrides,
    },
  ],
})

describe('order-receipt.renderer — Menü-Sub-Zeilen', () => {
  it('weist den Beilagen-Aufpreis bei Menge 1 einmalig aus', () => {
    const text = renderToText(buildMenuOrder(1), location)
    // Aufschlag = gespeicherter `surcharge` 0,50
    expect(text).toContain('+ Suesskartoffel-Pommes')
    expect(text).toContain('0,50 EUR')
  })

  it('skaliert den Beilagen-Aufpreis mit der Menü-Menge (×amount)', () => {
    const text = renderToText(buildMenuOrder(2), location)
    // 2 Menüs × 0,50 Aufpreis = 1,00 — derselbe Betrag, den lineItemGrossCents
    // in die Zeilensumme einrechnet.
    expect(text).toContain('1,00 EUR')
    expect(text).not.toContain('0,50 EUR')
  })

  it('weist für ein Getränk ohne gespeicherten Aufschlag keinen Betrag aus', () => {
    const text = renderToText(buildMenuOrder(2), location)
    expect(text).toContain('+ Hauslimo')
    expect(text).not.toContain('3,50 EUR')
  })

  it('druckt den gespeicherten Aufschlag, nicht die Differenz zu einem Filial-Preis (#1452)', () => {
    // Filiale mit General-Preis 1,00 würde früher 1,50 − 1,00 = 0,50 liefern; jetzt zählt allein das Feld.
    const mitGeneralPreis = {
      settings: { genericProductSettings: { generalSideDishPrice: 1, generalDrinkPrice: 3.5 } },
    }
    const order = buildMenuOrder(1, {
      menuSideDish: {
        name: 'Suesskartoffel-Pommes',
        price: 1.5,
        amount: 1,
        surcharge: 0.7,
        taxInside: 19,
        taxOutside: 7,
      },
    })
    const text = renderToText(order, mitGeneralPreis)
    expect(text).toContain('0,70 EUR')
    expect(text).not.toContain('0,50 EUR')
  })

  it('druckt ohne Feld keinen Aufschlag, auch wenn der Komponentenpreis über dem alten General-Preis liegt', () => {
    const mitGeneralPreis = {
      settings: { genericProductSettings: { generalSideDishPrice: 1, generalDrinkPrice: 3.5 } },
    }
    const order = buildMenuOrder(1, {
      menuSideDish: { name: 'Suesskartoffel-Pommes', price: 1.5, amount: 1, taxInside: 19, taxOutside: 7 },
    })
    const text = renderToText(order, mitGeneralPreis)
    expect(text).toContain('+ Suesskartoffel-Pommes')
    expect(text).not.toContain('0,50 EUR')
    expect(text).not.toContain('1,50 EUR')
  })

  it('druckt den Aufschlag auch am Getränk', () => {
    const order = buildMenuOrder(1, {
      menuDrink: { name: 'Hauslimo', price: 5, amount: 1, surcharge: 1.5, taxInside: 19, taxOutside: 7 },
    })
    const text = renderToText(order, location)
    expect(text).toContain('+ Hauslimo')
    expect(text).toContain('1,50 EUR')
  })

  it('weist bei FIXED_PROPORTIONAL keine Komponenten-Aufpreise aus', () => {
    const text = renderToText(buildMenuOrder(2, { bundlePricingMode: 'FIXED_PROPORTIONAL' }), location)
    expect(text).toContain('+ Suesskartoffel-Pommes')
    expect(text).not.toContain('0,50 EUR')
    expect(text).not.toContain('1,00 EUR')
  })

  it('skaliert zusätzlich mit der Komponenten-Menge (component.amount × line.amount)', () => {
    const order = buildMenuOrder(2, {
      menuSideDish: {
        name: 'Suesskartoffel-Pommes',
        price: 1.5,
        amount: 2,
        surcharge: 0.5,
        taxInside: 19,
        taxOutside: 7,
      },
    })
    const text = renderToText(order, location)
    // 2 Komponenten × 2 Menüs × 0,50 = 2,00
    expect(text).toContain('2,00 EUR')
  })
})

// Die Order aus der Live-Verifikation #182: 2× Nuggets (7 %) + 1× Apfelschorle (19 %)
// = 11,90 € Positionen, 20 % Nachlass = 2,38 €, Gesamt 9,52 €.
const LINE_NUGGETS = '00000000-0000-0000-0000-0000000000a1'

const buildDiscountOrder = (appliedDiscounts: Record<string, unknown>[]) => ({
  dailySequenceNumber: 43,
  dineLocation: 'dine-in',
  recordingDate: '2026-08-14T10:00:00.000Z',
  lineItems: [
    { _id: LINE_NUGGETS, name: 'Nuggets', topic: 'Speisen', amount: 2, price: 3.5, taxInside: 7, taxOutside: 7 },
    {
      _id: '00000000-0000-0000-0000-0000000000a2',
      name: 'Apfelschorle',
      topic: 'Getraenke',
      amount: 1,
      price: 4.9,
      taxInside: 19,
      taxOutside: 19,
    },
  ],
  appliedDiscounts,
})

// `computedAmountCents: 0` ist Absicht: Die Beträge füllt `computeOrderTax` als
// Seiteneffekt. Käme der Nachlass-Block VOR dem Summen-Lauf, stünde hier weiter 0 —
// die Zeile fiele als „wirkungslos" heraus und der Test wäre rot. Genau die
// Reihenfolge-Falle aus #235.
const makeApplied = (partial: Record<string, unknown>) => ({
  _id: '00000000-0000-0000-0000-0000000000d1',
  name: 'Rabatt',
  method: 'manual',
  target: 'order',
  valueType: 'percent',
  valuePercent: 0,
  valueCents: 0,
  computedAmountCents: 0,
  appliedAt: '2026-08-14T10:00:00.000Z',
  ...partial,
})

describe('order-receipt.renderer — Nachlass', () => {
  it('weist einen Order-Rabatt zwischen Positionen und Gesamt aus', () => {
    const order = buildDiscountOrder([makeApplied({ name: '20 % Rabatt', valuePercent: 20 })])
    const text = renderToText(order, location)

    // Positionen unrabattiert, Nachlass negativ, Gesamt rabattiert — 11,90 − 2,38 = 9,52
    expect(text).toContain('7,00 EUR')
    expect(text).toContain('4,90 EUR')
    expect(text).toContain('Nachlass: 20 % Rabatt')
    expect(text).toContain('-2,38 EUR')
    expect(text).toContain('9,52 EUR')
    expect(text.indexOf('Nachlass: 20 % Rabatt')).toBeLessThan(text.indexOf('Gesamt'))
  })

  it('nennt den Rabattnamen beim Personalessen', () => {
    const order = buildDiscountOrder([makeApplied({ name: 'Personalessen', valuePercent: 100, isStaffMeal: true })])
    const text = renderToText(order, location)

    expect(text).toContain('Nachlass: Personalessen')
    expect(text).toContain('-11,90 EUR')
    expect(text).toContain('0,00 EUR')
  })

  it('weist Positions- und Order-Rabatt als je eigene Zeile aus', () => {
    const order = buildDiscountOrder([
      makeApplied({
        _id: '00000000-0000-0000-0000-0000000000d2',
        name: 'Kulanz Nuggets',
        target: 'line',
        lineItemId: LINE_NUGGETS,
        valueType: 'amount',
        valueCents: 100,
      }),
      makeApplied({ name: '10 % Stammgast', valuePercent: 10 }),
    ])
    const text = renderToText(order, location)

    // LINE zuerst: 11,90 − 1,00 = 10,90; danach ORDER 10 % = 1,09 → Gesamt 9,81
    expect(text).toContain('Nachlass: Kulanz Nuggets')
    expect(text).toContain('-1,00 EUR')
    expect(text).toContain('Nachlass: 10 % Stammgast')
    expect(text).toContain('-1,09 EUR')
    expect(text).toContain('9,81 EUR')
  })

  it('unterdrückt wirkungslose Rabatte (0 ct)', () => {
    const order = buildDiscountOrder([makeApplied({ name: 'Leerer Rabatt', valuePercent: 0 })])
    const text = renderToText(order, location)

    expect(text).not.toContain('Nachlass')
    expect(text).toContain('11,90 EUR')
  })

  it('faellt bei leerem Rabattnamen auf „Nachlass" zurück', () => {
    const order = buildDiscountOrder([makeApplied({ name: '   ', valuePercent: 20 })])
    const text = renderToText(order, location)

    expect(text).toContain('Nachlass: Nachlass')
    expect(text).toContain('-2,38 EUR')
  })

  it('druckt ohne Rabatt keine Nachlasszeile', () => {
    const text = renderToText(buildDiscountOrder([]), location)

    expect(text).not.toContain('Nachlass')
    expect(text).toContain('11,90 EUR')
  })
})

// #274: Der Bon druckte die Uhrzeit in der Zeitzone des Node-Prozesses. Im
// Container (kein `TZ`) ist das UTC — im Sommer zwei Stunden zu frueh. Alle
// Erwartungswerte hier sind deshalb bewusst an Zonen geknuepft, die weder mit der
// Entwicklungs- (Europe/Berlin) noch mit der CI-Zone (UTC) zusammenfallen: faellt
// die Formatierung auf die Prozesszeit zurueck, wird die Spec rot.
describe('order-receipt.renderer — Zeitzone der Filiale (#274)', () => {
  const zeitOrder = (overrides: Record<string, unknown> = {}) => ({
    ...buildMenuOrder(1),
    recordingDate: '2026-07-06T10:00:00.000Z',
    ...overrides,
  })

  const locationInZone = (timezone: string) => ({
    settings: { ...location.settings, generalSettings: { timezone } },
  })

  it('druckt die Uhrzeit in der Zone der Filiale', () => {
    expect(renderToText(zeitOrder(), locationInZone('America/New_York'))).toContain('Bestellzeit: 06:00 Uhr')
    expect(renderToText(zeitOrder(), locationInZone('UTC'))).toContain('Bestellzeit: 10:00 Uhr')
    expect(renderToText(zeitOrder(), locationInZone('Europe/Berlin'))).toContain('Bestellzeit: 12:00 Uhr')
  })

  it('nutzt ohne gepflegte Zone den Geschaeftstag-Default (Europe/Berlin)', () => {
    // `location` traegt keine `generalSettings` — derselbe Fallback wie Rotation,
    // Slots und Vorbestellungen, keine zweite Konstante.
    expect(renderToText(zeitOrder(), location)).toContain('Bestellzeit: 12:00 Uhr')
  })

  it('rechnet das Bon-Datum ueber die Tagesgrenze in Filialzeit', () => {
    const spaet = zeitOrder({ recordingDate: '2026-07-06T23:30:00.000Z' })
    expect(renderToText(spaet, locationInZone('Europe/Berlin'))).toContain('Datum: 7.7.2026')
    expect(renderToText(spaet, locationInZone('UTC'))).toContain('Datum: 6.7.2026')
  })

  it('druckt auch die Storno-Zeile in Filialzeit', () => {
    const storniert = zeitOrder({
      cancellation: { reason: 'Falsch gebucht', canceledAt: '2026-07-06T10:00:00.000Z' },
    })
    expect(renderToText(storniert, locationInZone('America/New_York'))).toContain('Storniert am: 6.7.2026, 06:00:00')
  })
})

// #342: Der Kopfbereich war bis hierher komplett ungetestet — weder Filialkopf
// noch Badge noch Zentrierung hatten eine Assertion. Genau deshalb ist der
// Zentrierungsfehler aus der Kundenmeldung nie aufgefallen.
describe('order-receipt.renderer — Kopfbereich (#342)', () => {
  const locationMitKopf = {
    name: 'Koetters Fritte',
    address: { street: 'Dahler Strasse 35', postalCode: '58091', city: 'Hagen' },
    phone: '02331 1234567',
    settings: { ...location.settings, generalSettings: { timezone: 'Europe/Berlin' } },
  }

  const kopfOrder = (overrides: Record<string, unknown> = {}) => ({
    dailySequenceNumber: 1458,
    dineLocation: 'take-out',
    recordingDate: '2026-09-20T10:00:00.000Z',
    estimatedDuration: 15,
    lineItems: [
      { _id: 'li-k1', name: 'Nuggets', topic: 'Speisen', amount: 1, price: 3.5, taxInside: 7, taxOutside: 7 },
    ],
    ...overrides,
  })

  const kopfZeilen = (
    order: Record<string, unknown>,
    loc: Record<string, unknown>,
    paperWidth: PaperWidth = '80mm',
    variant: 'kitchen' | 'full' = 'kitchen',
  ) => decodeEscPosLines(renderOrderReceipt(order, loc, { paperWidth, variant }), 10)

  describe('Filialkopf entfaellt auf dem Kuechenbon (#347)', () => {
    it('druckt weder Name noch Strasse noch PLZ/Ort noch Telefonnummer', () => {
      const text = renderToText(kopfOrder(), locationMitKopf, { variant: 'kitchen' })

      expect(text).not.toContain('Koetters Fritte')
      expect(text).not.toContain('Dahler Strasse')
      expect(text).not.toContain('58091')
      expect(text).not.toContain('Hagen')
      expect(text).not.toContain('Tel.')
    })

    // Bis #1257 begann der Kuechenbon direkt mit „Bestellnummer". Jetzt steht
    // davor die Systemzeile — klein, mittig — und „Bestellnummer" bleibt mittig.
    it.each([
      ['80mm', 48],
      ['58mm', 32],
    ] as const)(
      'beginnt auf %s mit „Panary-Bestellsystem" in Font B, mittig ueber der Bestellnummer',
      (paperWidth, columns) => {
        const zeilen = kopfZeilen(kopfOrder(), locationMitKopf, paperWidth)
        const texte = zeilen.slice(0, 4).map(z => z.text.trim())

        // Genau eine Leerzeile Vorlauf: Sie flusht die `initialize()`-Bytes und traegt
        // den Wechsel auf Font B. Die Leerzeile vor „Bestellnummer" traegt den Rueckwechsel.
        expect(texte).toEqual(['', 'Panary-Bestellsystem', '', 'Bestellnummer'])
        const system = zeilen[1]
        const nummer = zeilen[3]
        expect(system.charDots, 'Systemzeile nicht in Font B').toBe(9)
        expect(Math.abs(centerOffsetDots(system, columns))).toBeLessThanOrEqual(system.charDots)
        expect(nummer.charDots, 'Bestellnummer nicht zurueck in Font A').toBe(12)
        expect(Math.abs(centerOffsetDots(nummer, columns))).toBeLessThanOrEqual(nummer.charDots)
      },
    )
  })

  describe('Bestellart-Badge (#1257)', () => {
    // GS B 1 schaltet die Invertierung ein — weiss auf schwarz.
    const invertAn = (bytes: Uint8Array) =>
      bytes.findIndex((b, i) => b === 0x1d && bytes[i + 1] === 0x42 && bytes[i + 2] === 1)

    it.each(['kitchen', 'full'] as const)('druckt AUSSEN auf dem %s-Bon ohne Invertierung', variant => {
      const bytes = renderOrderReceipt(kopfOrder(), locationMitKopf, { variant })

      expect(invertAn(bytes)).toBe(-1)
    })

    it.each([
      ['STORNIERT', { cancellation: { reason: 'Test' } }],
      ['Personalessen', { staffPaymentInfo: { userName: 'Mia' } }],
      ['Firmenkunde', { customerPaymentInfo: { customerName: 'Acme' } }],
    ] as const)('invertiert %s weiterhin', (_, extra) => {
      const bytes = renderOrderReceipt(kopfOrder(extra), locationMitKopf)

      expect(invertAn(bytes)).toBeGreaterThan(-1)
    })
  })

  describe('Abholzeit unter dem Badge', () => {
    it('druckt bei Fertigungszeit die Uhrzeit in Filialzeit, mit Praefix', () => {
      // 12:00 Ortszeit (10:00 UTC) + 15 min
      expect(renderToText(kopfOrder(), locationMitKopf)).toContain('Abholung 12:15')
    })

    it('rechnet die Abholzeit in der Zone der Filiale, nicht der des Prozesses', () => {
      const inZone = (timezone: string) => ({
        ...locationMitKopf,
        settings: { ...location.settings, generalSettings: { timezone } },
      })

      expect(renderToText(kopfOrder(), inZone('America/New_York'))).toContain('Abholung 06:15')
      expect(renderToText(kopfOrder(), inZone('UTC'))).toContain('Abholung 10:15')
    })

    // Die Zeile ist die groesste nach der Bestellnummer; ihre Breite richtet sich
    // danach, was noch in EINE Zeile passt. Bei dreifacher Breite braeche
    // `Abholung 12:15` auf 58 mm in zwei Zeilen um — dann stuende „Abholung" ueber
    // „12:15" und saehe aus wie ein Versehen.
    it.each([
      ['80mm', 48],
      ['58mm', 32],
    ] as const)('legt die Abholzeit auf %s in genau eine Zeile', (paperWidth, columns) => {
      const zeilen = kopfZeilen(kopfOrder(), locationMitKopf, paperWidth)
      const treffer = zeilen.filter(z => z.text.includes('Abholung') || z.text.includes('12:15'))

      expect(treffer).toHaveLength(1)
      expect(treffer[0].text.trim()).toBe('Abholung 12:15')
      expect(Math.abs(centerOffsetDots(treffer[0], columns))).toBeLessThanOrEqual(treffer[0].charDots)
    })

    it('druckt die Abholzeit groesser als das Badge darueber', () => {
      const zeilen = kopfZeilen(kopfOrder(), locationMitKopf)
      const badge = zeilen.find(z => z.text.includes('AUSSEN'))
      const abholzeit = zeilen.find(z => z.text.includes('Abholung'))

      // charDots ist die Zellenbreite — bei gleicher Breite entscheidet die Hoehe,
      // die der Decoder nicht misst. Auf 80 mm ist die Abholzeit dreifach breit,
      // das Badge doppelt, der Vergleich traegt also.
      expect(abholzeit!.charDots).toBeGreaterThan(badge!.charDots)
    })

    it('druckt SOFORT bei Fertigungszeit 0 — und keine Uhrzeit an dessen Stelle', () => {
      const zeilen = kopfZeilen(kopfOrder({ estimatedDuration: 0 }), locationMitKopf)
      const badge = zeilen.findIndex(z => z.text.includes('AUSSEN'))

      expect(badge).toBeGreaterThan(-1)
      // Die Zeile unter dem Badge traegt SOFORT und nichts Uhrzeitfoermiges. Die
      // Bestellzeit im Metablock bleibt davon unberuehrt — sie ist ein anderes
      // Datum und steht weiter unten.
      // Ohne Fertigungszeit gibt es nichts zu praefixieren — „Abholung SOFORT"
      // waere eine Zeitangabe, die keine ist.
      expect(zeilen[badge + 1].text.trim()).toBe('SOFORT')
      expect(zeilen[badge + 1].text).not.toMatch(/\d{1,2}:\d{2}/)
      expect(renderToText(kopfOrder({ estimatedDuration: 0 }), locationMitKopf)).toContain('Bestellzeit: 12:00 Uhr')
    })

    it('druckt SOFORT, wenn die Fertigungszeit ganz fehlt', () => {
      const ohne = kopfOrder()
      delete (ohne as Record<string, unknown>).estimatedDuration

      expect(renderToText(ohne, locationMitKopf)).toContain('SOFORT')
    })

    it('steht unter dem Bestellart-Badge, nicht darueber', () => {
      const text = renderToText(kopfOrder(), locationMitKopf)

      expect(text.indexOf('AUSSEN')).toBeGreaterThan(-1)
      expect(text.indexOf('AUSSEN')).toBeLessThan(text.indexOf('12:15'))
    })

    it('druckt INNEN fuer dine-in', () => {
      expect(renderToText(kopfOrder({ dineLocation: 'dine-in' }), locationMitKopf)).toContain('INNEN')
    })
  })

  describe('Metablock', () => {
    it('weist die Registrierungszeit als „Bestellzeit" aus', () => {
      const text = renderToText(kopfOrder(), locationMitKopf)

      expect(text).toContain('Bestellzeit: 12:00 Uhr')
      expect(text).not.toContain('Uhrzeit:')
      expect(text).toContain('Datum: 20.9.2026')
    })

    // #1257: Kasse, Datum und Bestellzeit in einer Zeile, sonst die drei Zeilen von vorher.
    const metaZeilen = (paperWidth: PaperWidth, deviceName?: string) =>
      decodeEscPosLines(renderOrderReceipt(kopfOrder(), locationMitKopf, { paperWidth }, deviceName), 30).filter(z =>
        /Kasse:|Datum:|Bestellzeit:/.test(z.text),
      )

    it('setzt auf 80 mm alle drei Angaben in eine Zeile, die Mitte in die Papiermitte', () => {
      const zeilen = metaZeilen('80mm', 'Kasse')

      expect(zeilen.map(z => z.text.replace(/ +/g, ' '))).toEqual([
        'Kasse: Kasse Datum: 20.9.2026 Bestellzeit: 12:00 Uhr',
      ])
      const zeile = zeilen[0]
      expect(zeile.charDots).toBe(9)
      // Linker Rand bis rechter Rand: volle Papierbreite, also randbuendig links und rechts.
      expect(zeile.leadDots).toBe(0)
      expect(zeile.contentDots).toBe(48 * 12)
      // Die Mitte „Datum: 20.9.2026" sitzt mittig — gemessen an ihrer Lage in der Zeile.
      const start = zeile.text.indexOf('Datum:') * 9
      const mitte = start + ('Datum: 20.9.2026'.length * 9) / 2
      expect(Math.abs(mitte - (48 * 12) / 2)).toBeLessThanOrEqual(9)
    })

    it.each(['80mm', '58mm'] as const)(
      'setzt ohne Kassennamen auf %s Datum links und Bestellzeit rechts',
      paperWidth => {
        expect(metaZeilen(paperWidth).map(z => z.text.replace(/ +/g, ' '))).toEqual([
          'Datum: 20.9.2026 Bestellzeit: 12:00 Uhr',
        ])
      },
    )

    it.each([
      ['58mm', 'Kasse'],
      ['80mm', 'Theke links am Fenster'],
    ] as const)('faellt auf %s mit Kasse „%s" auf drei Zeilen zurueck', (paperWidth, deviceName) => {
      expect(metaZeilen(paperWidth, deviceName).map(z => z.text)).toEqual([
        `Kasse: ${deviceName}`,
        'Datum: 20.9.2026',
        'Bestellzeit: 12:00 Uhr',
      ])
    })
  })

  // Die eigentliche Messung: sitzt die Zeile auf dem PAPIER mittig? Die Anzahl
  // der Leerzeichen allein beweist das nicht — sie wird in den Spalten des Fonts
  // gezaehlt, der fuer den Text gilt, und die Polsterung selbst kann in einer
  // anderen Zellenbreite gedruckt werden (das war der Fehler in #342).
  describe('Zentrierung, in Dots gemessen', () => {
    it.each([
      ['80mm', 48],
      ['58mm', 32],
    ] as const)('setzt die Abholzeit auf %s mittig', (paperWidth, columns) => {
      const zeilen = kopfZeilen(kopfOrder(), locationMitKopf, paperWidth)
      const abholzeit = zeilen.find(z => z.text.includes('12:15'))

      expect(abholzeit).toBeDefined()
      // Toleranz: eine Zellenbreite. Der Encoder rundet die halbe Restbreite ab
      // (`>> 1`), mehr als eine Zelle Versatz ist deshalb nie Rundung.
      expect(Math.abs(centerOffsetDots(abholzeit!, columns))).toBeLessThanOrEqual(abholzeit!.charDots)
    })

    it.each([
      ['80mm', 48],
      ['58mm', 32],
    ] as const)('setzt SOFORT, Badge und Bestellnummer auf %s mittig', (paperWidth, columns) => {
      const zeilen = kopfZeilen(kopfOrder({ estimatedDuration: 0 }), locationMitKopf, paperWidth)

      for (const suche of ['Bestellnummer', '1458', 'AUSSEN', 'SOFORT']) {
        const zeile = zeilen.find(z => z.text.includes(suche))
        expect(zeile, `Zeile „${suche}" nicht gefunden`).toBeDefined()
        expect(Math.abs(centerOffsetDots(zeile!, columns)), `Zeile „${suche}" nicht mittig`).toBeLessThanOrEqual(
          zeile!.charDots,
        )
      }
    })
  })
})

describe('order-receipt.renderer — Druckerrolle und Bon-Variante (#347)', () => {
  const filiale = {
    name: 'Koetters Fritte',
    address: { street: 'Dahler Strasse 35', postalCode: '58091', city: 'Hagen' },
    phone: '02331 1234567',
    settings: { ...location.settings, generalSettings: { timezone: 'Europe/Berlin' } },
  }

  // `signed` ist die einzige Form, die QR-Code UND Signaturzeilen erzeugt —
  // damit misst der Test die groesste Differenz zwischen den Varianten.
  const tse = {
    status: 'signed',
    transactionNumber: 4711,
    signatureCounter: 815,
    logTime: '2026-09-20T12:00:05.000Z',
    signatureValue: 'AAECAwQFBgcICQ==',
    simulated: false,
  }

  const bonOrder = (overrides: Record<string, unknown> = {}) => ({
    dailySequenceNumber: 1458,
    dineLocation: 'take-out',
    recordingDate: '2026-09-20T10:00:00.000Z',
    estimatedDuration: 15,
    lineItems: [
      { _id: 'li-r1', name: 'Nuggets', topic: 'Speisen', amount: 2, price: 3.5, taxInside: 7, taxOutside: 7 },
      { _id: 'li-r2', name: 'Pommes', topic: 'Speisen', amount: 1, price: 2.9, taxInside: 7, taxOutside: 7 },
    ],
    ...overrides,
  })

  describe('receiptVariantForRole — der Bestands-Default', () => {
    // 🚨 Der teuerste Fehler dieses Features waere, `undefined` als `kitchen` zu
    // werten: Jede Bestandsinstallation verloere still Filialkopf und TSE-Block
    // vom Kundenbeleg. Deshalb steht hier jeder Eingabewert einzeln.
    it.each([
      [undefined, 'full'],
      [null, 'full'],
      ['both', 'full'],
      ['receipt', 'full'],
      ['kitchen', 'kitchen'],
      ['', 'full'],
      ['KITCHEN', 'full'],
      ['kueche', 'full'],
    ] as const)('%s → %s', (role, erwartet) => {
      expect(receiptVariantForRole(role)).toBe(erwartet)
    })
  })

  describe('Filialkopf', () => {
    it('druckt Name, Strasse, PLZ/Ort und Telefon auf dem Vollbon', () => {
      const text = renderToText(bonOrder(), filiale, { variant: 'full' })

      expect(text).toContain('Koetters Fritte')
      expect(text).toContain('Dahler Strasse 35')
      expect(text).toContain('58091 Hagen')
      expect(text).toContain('Tel. 02331 1234567')
    })

    it('laesst ihn auf dem Kuechenbon vollstaendig weg', () => {
      const text = renderToText(bonOrder(), filiale, { variant: 'kitchen' })

      for (const teil of ['Koetters Fritte', 'Dahler Strasse', '58091', 'Hagen', 'Tel.']) {
        expect(text, `„${teil}" gehoert nicht auf den Kuechenbon`).not.toContain(teil)
      }
    })

    it('ist der Default — ohne Variante rendert der Vollbon', () => {
      expect(renderToText(bonOrder(), filiale)).toContain('Dahler Strasse 35')
    })

    it('steht ueber der Bestellnummer, nicht darunter', () => {
      const text = renderToText(bonOrder(), filiale, { variant: 'full' })

      expect(text.indexOf('Koetters Fritte')).toBeLessThan(text.indexOf('Bestellnummer'))
      expect(text.indexOf('Tel. 02331')).toBeLessThan(text.indexOf('Bestellnummer'))
    })

    it.each([
      ['80mm', 48],
      ['58mm', 32],
    ] as const)('setzt jede Kopfzeile auf %s mittig — in Dots gemessen', (paperWidth, columns) => {
      // Die Messung in Dots ist der Kern: Der alte Kopf vor #342 hatte in JEDER
      // Zeile dieselbe Anzahl Leerzeichen und war trotzdem verschoben, weil ihre
      // BREITE falsch war (Font A statt Font B). Eine Assertion auf den Text
      // haette das durchgewunken — genau daran fiel der Fehler monatelang nicht
      // auf, weil der Kopfbereich ungetestet war.
      const zeilen = decodeEscPosLines(renderOrderReceipt(bonOrder(), filiale, { paperWidth, variant: 'full' }), 12)

      for (const suche of ['Koetters Fritte', 'Dahler Strasse 35', '58091 Hagen', 'Tel. 02331 1234567']) {
        const zeile = zeilen.find(z => z.text.includes(suche))
        expect(zeile, `Zeile „${suche}" nicht gefunden`).toBeDefined()
        expect(Math.abs(centerOffsetDots(zeile!, columns)), `Zeile „${suche}" nicht mittig`).toBeLessThanOrEqual(
          zeile!.charDots,
        )
      }
    })

    it('erzeugt ohne Filial-Stammdaten keinen leeren Kopf', () => {
      const zeilen = decodeEscPosLines(
        renderOrderReceipt(bonOrder(), { settings: location.settings }, { variant: 'full' }),
        10,
      )
      const erste = zeilen.findIndex(z => z.text.trim().length > 0)

      expect(erste).toBe(1)
      expect(zeilen[erste].text.trim()).toBe('Bestellnummer')
    })

    it('laesst eine fehlende Telefonnummer weg statt ein nacktes „Tel." zu drucken', () => {
      const ohneTelefon = { ...filiale, phone: '   ' }
      const text = renderToText(bonOrder(), ohneTelefon, { variant: 'full' })

      expect(text).toContain('58091 Hagen')
      expect(text).not.toContain('Tel.')
    })
  })

  describe('TSE-Block', () => {
    it('steht auf dem Vollbon', () => {
      const text = renderToText(bonOrder({ tse }), filiale, { variant: 'full' })

      expect(text).toContain('TSE-Signatur')
      expect(text).toContain('Transaktion: 4711')
      expect(text).toContain('815')
    })

    it('fehlt auf dem Kuechenbon', () => {
      const text = renderToText(bonOrder({ tse }), filiale, { variant: 'kitchen' })

      expect(text).not.toContain('TSE-Signatur')
      expect(text).not.toContain('Transaktion: 4711')
    })

    it('laesst auch den Ausfallhinweis (§146a) auf dem Kuechenbon weg', () => {
      const ausfall = { tse: { status: 'unavailable', transactionNumber: 4712 } }

      // Assertion auf reines ASCII: Der Strom ist latin1-dekodiert, der Encoder
      // schreibt Sonderzeichen aber in seiner eigenen Codepage.
      expect(renderToText(bonOrder(ausfall), filiale, { variant: 'full' })).toContain('nachsigniert')
      expect(renderToText(bonOrder(ausfall), filiale, { variant: 'kitchen' })).not.toContain('nachsigniert')
    })

    it('macht den Kuechenbon messbar kuerzer — der QR-Code faellt weg', () => {
      const voll = renderOrderReceipt(bonOrder({ tse }), filiale, { variant: 'full' })
      const kueche = renderOrderReceipt(bonOrder({ tse }), filiale, { variant: 'kitchen' })

      expect(kueche.length).toBeLessThan(voll.length)
    })
  })

  describe('Was in BEIDEN Varianten gleich bleibt', () => {
    // Der Kuechenbon behaelt Preise und Summen — bewusst entschieden (#347):
    // Die Kueche soll sehen, was der Gast zahlt. Unterschied sind allein
    // Filialkopf und TSE-Block. Faellt dieser Test, hat die Variante an der
    // Rechnung gedreht, und das darf sie nie.
    const posten = ['Nuggets', 'Pommes', '2x', 'Gesamt']

    it.each(posten)('druckt „%s" auf beiden Varianten', teil => {
      expect(renderToText(bonOrder(), filiale, { variant: 'full' })).toContain(teil)
      expect(renderToText(bonOrder(), filiale, { variant: 'kitchen' })).toContain(teil)
    })

    it('weist dieselbe Gesamtsumme aus', () => {
      // 2 × 3,50 + 1 × 2,90 = 9,90
      expect(renderToText(bonOrder(), filiale, { variant: 'full' })).toContain('9,90')
      expect(renderToText(bonOrder(), filiale, { variant: 'kitchen' })).toContain('9,90')
    })

    it('weist einen Nachlass in beiden Varianten identisch aus', () => {
      const mitRabatt = bonOrder({
        appliedDiscounts: [makeApplied({ name: 'Personalessen', valuePercent: 50 })],
      })

      for (const variant of ['full', 'kitchen'] as const) {
        const text = renderToText(mitRabatt, filiale, { variant })
        // 9,90 − 50 % = 4,95
        expect(text, `Nachlasszeile fehlt auf ${variant}`).toContain('Nachlass: Personalessen')
        expect(text, `Nachlassbetrag falsch auf ${variant}`).toContain('-4,95 EUR')
        expect(text, `Gesamtsumme falsch auf ${variant}`).toContain('4,95 EUR')
      }
    })

    it('unterscheidet sich zwischen den Varianten AUSSCHLIESSLICH um Kopf und TSE', () => {
      // Gegenprobe zur Aufzaehlung oben: Eine Order ohne TSE laesst beide Varianten
      // ab „Bestellnummer" byte-identisch werden — davor steht seit #1257 der Kopf
      // (Filiale bzw. Systemzeile). Faellt das, schaltet die Variante noch etwas
      // Drittes, das niemand benannt hat.
      const abBestellnummer = (bytes: Uint8Array) => {
        const text = new TextDecoder('latin1').decode(bytes)
        return Array.from(bytes.subarray(text.indexOf('Bestellnummer')))
      }
      const voll = renderOrderReceipt(bonOrder(), filiale, { variant: 'full' })
      const kueche = renderOrderReceipt(bonOrder(), filiale, { variant: 'kitchen' })

      expect(abBestellnummer(kueche)).toEqual(abBestellnummer(voll))
    })

    it('druckt die Systemzeile nur auf dem Kuechenbon', () => {
      expect(renderToText(bonOrder(), filiale, { variant: 'kitchen' })).toContain('Panary-Bestellsystem')
      expect(renderToText(bonOrder(), filiale, { variant: 'full' })).not.toContain('Panary-Bestellsystem')
    })
  })
})

describe('order-receipt.renderer — Modifier je Stück (#698)', () => {
  const order = (extra: Record<string, unknown>) => ({
    dailySequenceNumber: 7,
    dineLocation: 'take-out',
    recordingDate: '2026-10-14T10:00:00.000Z',
    lineItems: [
      {
        _id: 'li-1',
        name: 'Burger',
        topic: 'Burger',
        amount: 2,
        price: 8,
        taxInside: 19,
        taxOutside: 7,
        modifiers: [{ _id: 'm-1', name: 'Kaese', price: 1, amount: 1, taxInside: 19, taxOutside: 7, topic: 'Extras' }],
        ...extra,
      },
    ],
  })

  it("weist bei modifierScope 'unit' den Aufpreis für alle Stück mit „je“ aus", () => {
    const text = renderToText(order({ modifierScope: 'unit' }), location)
    expect(text).toContain('je 1x Kaese')
    expect(text).toContain('2,00 EUR')
    // Positionssumme 2 × 8,00 + 2 × 1,00 — der Bon rechnet sich auf.
    expect(text).toContain('18,00 EUR')
  })

  it('lässt eine Bestandszeile ohne Merkmal unverändert: einmal je Zeile, ohne „je“', () => {
    const text = renderToText(order({}), location)
    // Menge 1 trägt seit #1257 keine Angabe mehr.
    expect(text).toContain('Kaese')
    expect(text).not.toContain('1x Kaese')
    expect(text).toContain('1,00 EUR')
    expect(text).toContain('17,00 EUR')
  })
})

describe('order-receipt.renderer — Modifier auf Komponenten-Zeilen (#698)', () => {
  it('weist den mit der Menge skalierten Betrag aus, den die Engine schon vorher rechnete', () => {
    const order = {
      dailySequenceNumber: 8,
      dineLocation: 'take-out',
      recordingDate: '2026-10-14T10:00:00.000Z',
      lineItems: [
        {
          _id: 'li-1',
          name: 'Burger-Menue',
          topic: 'Menues',
          amount: 2,
          price: 8,
          taxInside: 19,
          taxOutside: 7,
          components: [{ _id: 'c-1', name: 'Pommes', price: 2, amount: 1, taxInside: 19, taxOutside: 7 }],
          modifiers: [
            { _id: 'm-1', name: 'Kaese', price: 1, amount: 1, taxInside: 19, taxOutside: 7, topic: 'Extras' },
          ],
        },
      ],
    }
    const text = renderToText(order, location)
    // Vorher druckte die Modifier-Zeile 1,00, obwohl die Positionssumme 2 × 1,00 enthielt.
    expect(text).toContain('je 1x Kaese')
    expect(text).toContain('2,00 EUR')
    // 2 × 8,00 + 2 × 1,00 + 2 × 2,00 Pommes
    expect(text).toContain('22,00 EUR')
  })
})

describe('Gesamtzeile in genau einer Zeile (#758)', () => {
  // Bis #758 brach auf 58 mm JEDER Betrag um („Gesamt 35,91" / „EUR"), weil die
  // Betragsspalte fest 45 % breit war. Die alten Specs prueften nur `toContain`
  // und sahen das nicht — hier zaehlt deshalb die Zeilenzahl.
  const gesamtZeilen = (price: number, paperWidth: PaperWidth) => {
    const order = {
      dailySequenceNumber: 7,
      dineLocation: 'take-out',
      recordingDate: '2026-09-20T10:00:00.000Z',
      lineItems: [{ _id: 'li-g1', name: 'Platte', topic: 'Speisen', amount: 1, price, taxInside: 7, taxOutside: 7 }],
    }
    const bytes = renderOrderReceipt(order, location, { paperWidth, variant: 'kitchen' })
    // Bis zum Schnittbefehl dekodieren — dessen Laenge kennt die Tabelle bewusst nicht.
    const cut = bytes.findIndex((byte, i) => byte === 0x1d && bytes[i + 1] === 0x56)
    const zeilen = decodeEscPosLines(bytes.subarray(0, cut === -1 ? bytes.length : cut), 500)
    const start = zeilen.findIndex(z => z.text.startsWith('Gesamt'))
    expect(start, 'Zeile „Gesamt" nicht gefunden').toBeGreaterThan(-1)
    // Alles zwischen „Gesamt" und der abschliessenden Trennlinie gehoert zur Gesamtzeile.
    // Die Trennlinie ist ein cp437-Rahmenzeichen, latin1 dekodiert als Wiederholung eines Zeichens.
    const ende = zeilen.findIndex((z, i) => i > start && /^(.)\1{19,}$/.test(z.text))
    expect(ende, 'Trennlinie nach „Gesamt" nicht gefunden').toBeGreaterThan(start)
    return zeilen.slice(start, ende).map(z => z.text.replace(/ +/g, ' '))
  }

  it.each([
    [35.91, '58mm', '35,91 EUR'],
    [35.91, '80mm', '35,91 EUR'],
    [1234.56, '58mm', '1234,56 EUR'],
    [1234.56, '80mm', '1234,56 EUR'],
  ] as const)('%s auf %s', (price, paperWidth, betrag) => {
    expect(gesamtZeilen(price, paperWidth)).toEqual([`Gesamt ${betrag}`])
  })

  // #1257: Die Summe steht in Positionsgroesse. Ein `GS !` mit Wert ungleich 0
  // vergroesserte Breite oder Hoehe.
  it('druckt „Gesamt" ohne Vergroesserung', () => {
    const order = {
      dailySequenceNumber: 7,
      dineLocation: 'take-out',
      recordingDate: '2026-09-20T10:00:00.000Z',
      lineItems: [{ _id: 'li-g1', name: 'Platte', topic: 'Speisen', amount: 1, price: 9, taxInside: 7, taxOutside: 7 }],
    }
    const bytes = renderOrderReceipt(order, location, { variant: 'kitchen' })
    const ab = new TextDecoder('latin1').decode(bytes).lastIndexOf('Gesamt')
    const rest = bytes.subarray(ab - 20)
    const vergroessert = rest.findIndex((b, i) => b === 0x1d && rest[i + 1] === 0x21 && rest[i + 2] !== 0)

    expect(vergroessert).toBe(-1)
  })
})

describe('order-receipt.renderer — Mengenangabe erst ab 2 (#1257)', () => {
  const order = (amount: number, modAmount: number, extra: Record<string, unknown> = {}) => ({
    dailySequenceNumber: 7,
    dineLocation: 'take-out',
    recordingDate: '2026-10-14T10:00:00.000Z',
    lineItems: [
      {
        _id: 'li-1',
        name: 'Burger',
        topic: 'Burger',
        amount,
        price: 8,
        taxInside: 19,
        taxOutside: 7,
        modifiers: [
          { _id: 'm-1', name: 'Kaese', price: 1, amount: modAmount, taxInside: 19, taxOutside: 7, topic: 'Extras' },
        ],
        ...extra,
      },
    ],
  })
  const zeilen = (o: Record<string, unknown>) =>
    decodeEscPosLines(renderOrderReceipt(o, location), 22)
      .map(z => z.text.replace(/\s+\S+ EUR$/, ''))
      .filter(t => /Burger|Kaese/.test(t) && t !== 'BURGER')

  it('laesst die Menge 1 an Position und Modifier weg', () => {
    expect(zeilen(order(1, 1))).toEqual(['Burger', 'Kaese'])
  })

  it('druckt die Menge ab 2', () => {
    expect(zeilen(order(2, 2))).toEqual(['2x Burger', '2x Kaese'])
  })

  it('behaelt „je 1x" bei Modifiern je Stück', () => {
    expect(zeilen(order(2, 1, { modifierScope: 'unit' }))).toEqual(['2x Burger', 'je 1x Kaese'])
  })

  it('druckt OHNE-Zeilen ohne Menge', () => {
    expect(zeilen(order(1, -1))).toEqual(['Burger', 'OHNE Kaese'])
  })
})

describe('order-receipt.renderer — Modifier je Menü-Komponente (#1127)', () => {
  const POMMES = '019ecd00-0000-7000-8000-000000000001'
  const COLA = '019ecd00-0000-7000-8000-000000000002'
  const mod = (name: string, price: number, componentExternalId?: string) => ({
    _id: `m-${name}`,
    name,
    price,
    amount: 1,
    taxInside: 19,
    taxOutside: 7,
    topic: 'Extras',
    ...(componentExternalId ? { componentExternalId } : {}),
  })
  const order = (modifiers: Record<string, unknown>[]) => ({
    dailySequenceNumber: 9,
    dineLocation: 'take-out',
    recordingDate: '2026-10-26T10:00:00.000Z',
    lineItems: [
      {
        _id: 'li-1',
        name: 'XXL Hamburger',
        topic: 'Menues',
        amount: 1,
        price: 12,
        taxInside: 19,
        taxOutside: 7,
        isMenu: true,
        modifierScope: 'unit',
        menuSideDish: { externalId: POMMES, name: 'Pommes', price: 1, amount: 1, taxInside: 19, taxOutside: 7 },
        menuDrink: { externalId: COLA, name: 'Cola Zero', price: 3.5, amount: 1, taxInside: 19, taxOutside: 7 },
        modifiers,
      },
    ],
  })
  const lines = (o: Record<string, unknown>, variant: 'full' | 'kitchen') =>
    decodeEscPosLines(renderOrderReceipt(o, location, { variant }), 24)
  const positions = (o: Record<string, unknown>, variant: 'full' | 'kitchen') => {
    const all = lines(o, variant).map(l => l.text)
    const start = all.findIndex(t => t.includes('XXL Hamburger'))
    return all.slice(start, start + 5)
  }

  it.each(['full', 'kitchen'] as const)('druckt auf dem %s-Bon die Soße eingerückt unter der Pommes', variant => {
    const o = order([mod('Bacon', 1.5), mod('Mayo', 0.5, POMMES)])

    expect(positions(o, variant).map(t => t.replace(/\s+\S+ EUR$/, ''))).toEqual([
      'XXL Hamburger',
      'Bacon',
      '+ Pommes',
      'Mayo',
      '+ Cola Zero',
    ])
    const all = lines(o, variant)
    const bacon = all.find(l => l.text.includes('Bacon'))!
    const mayo = all.find(l => l.text.includes('Mayo'))!
    expect(mayo.leadDots).toBeGreaterThan(bacon.leadDots)
    // Preisspalte endet an derselben Stelle.
    expect(mayo.leadDots + mayo.contentDots).toBe(bacon.leadDots + bacon.contentDots)
  })

  // core#1579: Ohne Zuordnung eines Extras zu einem Bestandteil stand das Getränk vor dem Hauptgericht, das als
  // Modifier läuft. Jetzt gilt dieselbe Reihenfolge wie mit Zuordnung: Hauptgericht samt Extras, Beilage, Getränk.
  it.each(['full', 'kitchen'] as const)(
    'druckt ohne Zuordnung auf dem %s-Bon erst die Modifier des Hauptgerichts, dann Beilage und Getränk',
    variant => {
      expect(
        positions(order([mod('Bacon', 1.5), mod('Mayo', 0.5)]), variant).map(t => t.replace(/\s+\S+ EUR$/, '')),
      ).toEqual(['XXL Hamburger', 'Bacon', 'Mayo', '+ Pommes', '+ Cola Zero'])
    },
  )

  it('fällt bei einer unbekannten Referenz auf die Hauptartikel-Darstellung zurück', () => {
    const unbekannt = '019ecd00-0000-7000-8000-0000000000ff'
    expect(positions(order([mod('Mayo', 0.5, unbekannt)]), 'full')[1]).toContain('Mayo')
  })

  // core#1570: Ein Menü mit zwei Beilagen-Gruppen trägt beide als components[]; der Bon druckt jede mit ihren Extras.
  it('druckt zwei Beilagen mit je eigenen Extras unter der jeweiligen Beilage', () => {
    const SALAT = '019ecd00-0000-7000-8000-0000000000aa'
    const o = order([mod('Mayo', 0.5, POMMES), mod('Dressing', 0.2, SALAT)])
    const line = (o.lineItems as Record<string, unknown>[])[0]
    line['menuSideDish'] = null
    line['menuDrink'] = null
    const bestandteil = (externalId: string, name: string, role: string) => ({
      _id: `c-${externalId}`,
      externalId,
      name,
      role,
      price: 0,
      amount: 1,
      taxInside: 19,
      taxOutside: 7,
      topic: 'Menues',
    })
    line['components'] = [
      bestandteil(POMMES, 'Pommes', 'side'),
      bestandteil(SALAT, 'Salat', 'side'),
      bestandteil(COLA, 'Cola Zero', 'drink'),
    ]

    const zeilen = positions(o, 'full').map(t => t.replace(/\s+\S+ EUR$/, ''))
    expect(zeilen).toEqual(['XXL Hamburger', '+ Pommes', 'Mayo', '+ Salat', 'Dressing'])
  })

  it('druckt den festgeschriebenen Aufschlag einer Beilage aus components[] in der Betragsspalte', () => {
    const o = order([])
    const line = (o.lineItems as Record<string, unknown>[])[0]
    line['menuSideDish'] = null
    line['menuDrink'] = null
    line['components'] = [
      {
        _id: 'c-1',
        externalId: POMMES,
        name: 'Pommes',
        role: 'side',
        price: 1,
        amount: 1,
        surcharge: 0.6,
        taxInside: 19,
        taxOutside: 7,
        topic: 'Menues',
      },
    ]

    const zeile = positions(o, 'full').find(t => t.includes('+ Pommes'))
    expect(zeile).toMatch(/0,60/)
  })

  it('ändert keine Summe: Gesamt mit und ohne Zuordnung bitgenau gleich', () => {
    // Der Fuss mit dem Schnitt liegt hinter dem, was der Layout-Decoder kennt — die Summe steht im Klartext.
    const gesamt = (o: Record<string, unknown>) => {
      const text = renderToText(o, location)
      return /\d+,\d{2}/.exec(text.slice(text.lastIndexOf('Gesamt')))?.[0]
    }
    const mit = gesamt(order([mod('Bacon', 1.5), mod('Mayo', 0.5, POMMES)]))
    // 12,00 Menü + 1,50 Bacon + 0,50 Mayo + 1,00 Pommes + 3,50 Cola — die Engine zählt die Komponenten voll
    expect(mit).toBe('18,50')
    expect(mit).toBe(gesamt(order([mod('Bacon', 1.5), mod('Mayo', 0.5)])))
  })
})

describe('order-receipt.renderer — Währung abschaltbar (#1258)', () => {
  // Eine Order, die jede Betragsstelle des Bons belegt: Kombination (Positionen +
  // Kombisumme), Menü mit Beilagen-Aufpreis, Modifier mit Preis, Nachlass, Gesamt.
  const order = {
    dailySequenceNumber: 12,
    dineLocation: 'take-out',
    recordingDate: '2026-11-01T10:00:00.000Z',
    lineItems: [
      {
        _id: 'k-1',
        name: 'Burger',
        topic: 'Burger',
        amount: 1,
        price: 8,
        taxInside: 19,
        taxOutside: 7,
        bundleNumber: 1,
      },
      {
        _id: 'k-2',
        name: 'Cola',
        topic: 'Getraenke',
        amount: 1,
        price: 2.5,
        taxInside: 19,
        taxOutside: 19,
        bundleNumber: 1,
      },
      {
        ...buildMenuOrder(1).lineItems[0],
        modifiers: [{ _id: 'm-1', name: 'Kaese', price: 1, amount: 1, taxInside: 19, taxOutside: 7, topic: 'Extras' }],
      },
    ],
    appliedDiscounts: [makeApplied({ name: 'Stammgast', valuePercent: 10 })],
  }
  const mitWaehrung = (showCurrency?: boolean) => ({
    settings: {
      ...location.settings,
      receiptSettings: showCurrency === undefined ? {} : { showCurrency },
    },
  })
  const betraege = (text: string) => text.match(/-?\d+,\d{2}(?: EUR)?/g) ?? []

  it.each(['full', 'kitchen'] as const)('druckt ohne gesetztes Feld an jeder Betragsstelle „EUR" (%s)', variant => {
    for (const filiale of [location, mitWaehrung()]) {
      const alle = betraege(renderToText(order, filiale, { variant }))
      // Positionen Burger/Cola, Kombisumme, Menü, Beilagen-Aufpreis, Modifier, Nachlass, Gesamt
      expect(alle.length).toBeGreaterThanOrEqual(8)
      expect(alle.filter(b => !b.endsWith(' EUR'))).toEqual([])
    }
  })

  it.each(['full', 'kitchen'] as const)('druckt bei showCurrency: false nirgends „EUR" (%s)', variant => {
    const text = renderToText(order, mitWaehrung(false), { variant })
    expect(text).not.toContain('EUR')
    // Dieselben Beträge in derselben Reihenfolge, nur ohne Währung.
    const vorher = betraege(renderToText(order, location, { variant })).map(b => b.replace(' EUR', ''))
    expect(betraege(text)).toEqual(vorher)
    expect(betraege(text)).toEqual(expect.arrayContaining(['10,50', '0,50', '1,00']))
    expect(text).toContain('Nachlass: Stammgast')
  })

  it('verhält sich bei showCurrency: true byte-identisch zum fehlenden Feld', () => {
    expect(Array.from(renderOrderReceipt(order, mitWaehrung(true)))).toEqual(
      Array.from(renderOrderReceipt(order, location)),
    )
  })

  it.each([undefined, false])('passt die Trennlinie über der Kombisumme an die Betragsbreite an (%s)', show => {
    const bytes = renderOrderReceipt(order, mitWaehrung(show))
    // Bis zum Schnittbefehl dekodieren — dessen Laenge kennt die Tabelle bewusst nicht.
    const cut = bytes.findIndex((byte, i) => byte === 0x1d && bytes[i + 1] === 0x56)
    const zeilen = decodeEscPosLines(bytes.subarray(0, cut === -1 ? bytes.length : cut), 500)
    const linie = zeilen.findIndex(z => /^-+$/.test(z.text.trim()))
    expect(linie, 'Trennlinie über der Kombisumme fehlt').toBeGreaterThan(-1)
    const summe = zeilen[linie + 1]
    expect(summe.text.trim()).toBe(show === false ? '10,50' : '10,50 EUR')
    expect(zeilen[linie].text.trim().length).toBe(summe.text.trim().length)
    // Rechtsbündig: Linie und Betrag enden an derselben Stelle.
    expect(zeilen[linie].leadDots + zeilen[linie].contentDots).toBe(summe.leadDots + summe.contentDots)
  })
})

describe('order-receipt.renderer — Nachbestellung (core#1140)', () => {
  const tischOrder = (table: string) => ({ ...buildMenuOrder(1), table })

  it.each(['kitchen', 'full'] as const)(
    'nennt im %s-Bon „Nachbestellung“ und den Tisch in einer Kopfzeile',
    variant => {
      const text = renderToText(tischOrder('4'), location, { variant, followUp: true })
      expect(text).toMatch(/Nachbestellung . Tisch 4/)
      expect(text).not.toContain('Tisch: 4')
    },
  )

  it('druckt ohne Referenz den Tisch wie bisher', () => {
    const text = renderToText(tischOrder('4'), location, { followUp: false })
    expect(text).toContain('Tisch: 4')
    expect(text).not.toContain('Nachbestellung')
  })

  it('wird auf 58 mm einfach breit, solange die Kopfzeile in 32 Zeichen passt', () => {
    const bytes = renderOrderReceipt(tischOrder('12'), location, { paperWidth: '58mm', followUp: true })
    // Bis zum Schnittbefehl dekodieren — dessen Laenge kennt die Tabelle bewusst nicht. Seit #1444 umbrechen die
    // Unterzeilen auf 58 mm nicht mehr, der Bon hat weniger als 30 Zeilen.
    const cut = bytes.findIndex((byte, i) => byte === 0x1d && bytes[i + 1] === 0x56)
    const zeilen = decodeEscPosLines(bytes.subarray(0, cut === -1 ? bytes.length : cut), 500)
    const kopf = zeilen.filter(z => z.text.includes('Nachbestellung'))
    expect(kopf).toHaveLength(1)
    expect(kopf[0].text.trim()).toMatch(/^Nachbestellung . Tisch 12$/)
    // 58 mm = 32 Font-A-Spalten à 12 Dots. Doppelte Breite haette 2 × 25 Zeichen gebraucht.
    expect(kopf[0].contentDots).toBeLessThanOrEqual(32 * 12)
  })

  it('teilt die Kopfzeile auf zwei Zeilen, wenn sie auch einfach breit nicht passt', () => {
    const zeilen = decodeEscPosLines(
      renderOrderReceipt(tischOrder('Terrasse am Fenster'), location, { paperWidth: '58mm', followUp: true }),
      30,
    ).map(z => z.text.trim())
    expect(zeilen).toContain('Nachbestellung')
    expect(zeilen).toContain('Tisch: Terrasse am Fenster')
    expect(zeilen.some(z => z.includes('Nachbestellung ·'))).toBe(false)
  })
})

// #1444 — Die Unterzeilen (Menue-Komponenten, Modifier, Extras) drucken in Font B, rechneten ihre Spaltenbreiten
// aber in Font-A-Zeichen: 4 + 36 + 12 = 52 Font-B-Zeichen = 468 Dots auf einem 576 Dots breiten 80-mm-Bon. Der
// Betrag endete 108 Dots (12 Zeichen) vor der Kante der Hauptzeile. Gemessen wird deshalb die rechte Kante in
// Dots, nicht der Text — in Zeichen sieht die Abweichung nach einer ordentlichen Spalte aus.
describe('order-receipt.renderer — Betragsspalte der Unterzeilen (#1444)', () => {
  const POMMES = '019ecd00-0000-7000-8000-000000000011'
  const COLA = '019ecd00-0000-7000-8000-000000000012'
  const mod = (name: string, price: number, componentExternalId?: string) => ({
    _id: `m-${name}`,
    name,
    price,
    amount: 1,
    taxInside: 19,
    taxOutside: 7,
    topic: 'Extras',
    ...(componentExternalId ? { componentExternalId } : {}),
  })
  const order = {
    dailySequenceNumber: 9,
    dineLocation: 'take-out',
    recordingDate: '2026-11-15T10:00:00.000Z',
    lineItems: [
      {
        _id: 'li-1',
        name: 'Hamburger 100gr',
        topic: 'Menues',
        amount: 1,
        price: 8,
        taxInside: 19,
        taxOutside: 7,
        isMenu: true,
        modifierScope: 'unit',
        menuSideDish: {
          externalId: POMMES,
          name: 'Pommes',
          price: 3,
          amount: 1,
          surcharge: 2,
          taxInside: 19,
          taxOutside: 7,
        },
        menuDrink: {
          externalId: COLA,
          name: 'Coca Cola LIGHT',
          price: 5.5,
          amount: 1,
          surcharge: 2,
          taxInside: 19,
          taxOutside: 7,
        },
        modifiers: [mod('Mayonaise', 0.7, POMMES), mod('Extra Gauda', 2)],
      },
    ],
  }
  const rechteKante = (z: { leadDots: number; contentDots: number }): number => z.leadDots + z.contentDots

  describe.each([
    ['80mm', 576],
    ['58mm', 384],
  ] as const)('%s', (paperWidth, papierDots) => {
    it.each([
      ['mit EUR', true],
      ['ohne EUR', false],
    ])('endet jeder Betrag der Unterzeilen an der Kante der Hauptzeile (%s)', (_name, showCurrency) => {
      const loc = { ...location, settings: { ...location.settings, receiptSettings: { showCurrency } } }
      const bytes = renderOrderReceipt(order, loc, { paperWidth, variant: 'full' })
      // Bis zum Schnittbefehl dekodieren — dessen Laenge kennt die Tabelle bewusst nicht.
      const cut = bytes.findIndex((byte, i) => byte === 0x1d && bytes[i + 1] === 0x56)
      const zeilen = decodeEscPosLines(bytes.subarray(0, cut === -1 ? bytes.length : cut), 500)
      const betrag = showCurrency ? /\d,\d\d EUR$/ : /\d,\d\d$/
      const haupt = zeilen.find(z => z.text.includes('Hamburger 100gr'))!
      const unter = ['Pommes', 'Mayonaise', 'Coca Cola LIGHT', 'Extra Gauda'].map(
        name => [name, zeilen.find(z => z.text.includes(name))] as const,
      )

      expect(haupt.text).toMatch(betrag)
      expect(rechteKante(haupt)).toBe(papierDots)
      for (const [name, zeile] of unter) {
        expect(zeile, `Zeile „${name}" fehlt`).toBeDefined()
        expect(zeile!.charDots, `„${name}" nicht in Font B`).toBe(9)
        expect(zeile!.text, `„${name}" ohne Betrag`).toMatch(betrag)
        // Font B ist 9 Dots breit: Auf 58 mm sind es 42 Zeichen (378 Dots) auf 384 Dots Papier. Eine Zelle
        // Abstand ist die Rundung der Zeichenzahl, kein Spaltenversatz.
        const abstand = rechteKante(haupt) - rechteKante(zeile!)
        expect(abstand, `„${name}": ${abstand} Dots vor der Kante der Hauptzeile`).toBeGreaterThanOrEqual(0)
        expect(abstand, `„${name}": ${abstand} Dots vor der Kante der Hauptzeile`).toBeLessThan(9)
      }
    })
  })
})

describe('order-receipt.renderer — Mengenspalte und Nummernspalte (#1707)', () => {
  const MODIFIER = {
    _id: 'm-1',
    name: 'ExtraKaese',
    price: 3,
    amount: 1,
    taxInside: 19,
    taxOutside: 7,
    topic: 'Extras',
  }
  const item = (
    name: string,
    amount: number,
    number: [string, number] | null,
    extra: Record<string, unknown> = {},
  ) => ({
    _id: `li-${name}`,
    name,
    topic: 'Pizza',
    amount,
    price: 9.5,
    taxInside: 19,
    taxOutside: 7,
    ...(number ? { acronym: number[0], index: number[1] } : {}),
    ...extra,
  })
  const bon = (lineItems: unknown[], extra: Record<string, unknown> = {}) => ({
    dailySequenceNumber: 7,
    dineLocation: 'take-out',
    recordingDate: '2026-12-27T10:00:00.000Z',
    lineItems,
    ...extra,
  })
  const druck = (o: Record<string, unknown>, paperWidth: PaperWidth, variant: 'kitchen' | 'full' = 'kitchen') => {
    const bytes = renderOrderReceipt(o, location, { paperWidth, variant })
    const cut = bytes.findIndex((byte, i) => byte === 0x1d && bytes[i + 1] === 0x56)
    return decodeEscPosLines(bytes.subarray(0, cut === -1 ? bytes.length : cut), 500)
  }
  const zeile = (zeilen: ReturnType<typeof druck>, name: string) => {
    const z = zeilen.find(l => l.text.includes(name))
    expect(z, `Zeile „${name}" fehlt`).toBeDefined()
    return z!
  }
  // Font A: jedes Zeichen 12 Dots. Position des ersten Zeichens von `teil` in Dots.
  const startDot = (z: { text: string; leadDots: number }, teil: string): number =>
    z.leadDots + z.text.indexOf(teil) * 12
  const endDot = (z: { text: string; leadDots: number }, teil: string): number => startDot(z, teil) + teil.length * 12
  const rechteKante = (z: { leadDots: number; contentDots: number }): number => z.leadDots + z.contentDots

  describe.each([
    ['80mm', 576],
    ['58mm', 384],
  ] as const)('%s', (paperWidth, papierDots) => {
    const gemischt = bon([
      item('Salami', 12, ['P', 1]),
      item('Hawaii', 2, ['P', 12], { modifiers: [MODIFIER] }),
      item('Diavolo', 1, ['P', 123]),
    ])

    it('stellt Mengen rechtsbuendig und Namen untereinander, Betraege an einer Kante', () => {
      const zeilen = druck(gemischt, paperWidth)
      const [a, b, c] = ['Salami', 'Hawaii', 'Diavolo'].map(n => zeile(zeilen, n))

      expect(a.text).toMatch(/^12x \(P {3}1\) Salami/)
      expect(b.text).toMatch(/^2x \(P {2}12\) Hawaii/)
      expect(b.leadDots).toBe(12)
      expect(c.text).toMatch(/^\(P 123\) Diavolo/)
      expect(c.leadDots).toBe(48)
      // `12x` und `2x` enden an derselben Kante, die Klammern beginnen an derselben Stelle (Menge 1 ohne Angabe).
      expect(endDot(a, '12x')).toBe(36)
      expect(endDot(b, '2x')).toBe(36)
      expect(startDot(a, '(P')).toBe(48)
      expect(startDot(b, '(P')).toBe(48)
      expect(startDot(c, '(P')).toBe(48)
      // Die Namen stehen untereinander, weil die Nummer in der Klammer aufgefuellt ist.
      expect(startDot(a, 'Salami')).toBe(startDot(b, 'Hawaii'))
      expect(startDot(b, 'Hawaii')).toBe(startDot(c, 'Diavolo'))
      for (const z of [a, b, c]) expect(rechteKante(z)).toBe(papierDots)
    })

    it('laesst die Mengenspalte weg, solange ueberall Menge 1 steht', () => {
      const zeilen = druck(bon([item('Salami', 1, ['P', 1]), item('Diavolo', 1, ['P', 123])]), paperWidth)

      expect(zeile(zeilen, 'Salami').text).toMatch(/^\(P {3}1\) Salami/)
      expect(zeile(zeilen, 'Salami').leadDots).toBe(0)
      expect(zeile(zeilen, 'Diavolo').text).toMatch(/^\(P 123\) Diavolo/)
      expect(rechteKante(zeile(zeilen, 'Salami'))).toBe(papierDots)
    })

    it('waechst mit der groessten Menge des Bons: 120x', () => {
      const zeilen = druck(bon([item('Salami', 120, ['P', 1]), item('Hawaii', 2, ['P', 2])]), paperWidth)

      expect(endDot(zeile(zeilen, 'Salami'), '120x')).toBe(48)
      expect(endDot(zeile(zeilen, 'Hawaii'), '2x')).toBe(48)
      expect(startDot(zeile(zeilen, 'Salami'), '(P')).toBe(60)
      expect(startDot(zeile(zeilen, 'Hawaii'), '(P')).toBe(60)
    })

    it('richtet die Spalte nach den GEDRUCKTEN Mengen, nicht nach dem Rohfeld (Split)', () => {
      const o = bon([item('Salami', 12, ['P', 1]), item('Hawaii', 2, ['P', 2])], {
        splitOff: [{ _id: 's-1', lineItemRowId: 'li-Salami', amount: 11 }],
      })
      const zeilen = druck(o, paperWidth)

      // Uebrig bleibt 1x Salami: Hoechstmenge ist 2, die Spalte `2x ` und nicht `12x `.
      expect(startDot(zeile(zeilen, 'Salami'), '(P')).toBe(36)
      expect(startDot(zeile(zeilen, 'Hawaii'), '(P')).toBe(36)
    })

    it('richtet Artikel ohne Nummer im selben Block an den Namen der anderen aus', () => {
      const zeilen = druck(
        bon([item('Salami', 2, ['P', 1]), item('Pommes', 1, null), item('Hawaii', 1, ['P', 12])]),
        paperWidth,
      )

      expect(startDot(zeile(zeilen, 'Pommes'), 'Pommes')).toBe(startDot(zeile(zeilen, 'Salami'), 'Salami'))
      expect(startDot(zeile(zeilen, 'Hawaii'), 'Hawaii')).toBe(startDot(zeile(zeilen, 'Salami'), 'Salami'))
    })

    it('rechnet die Nummernbreite je Warengruppe: Getraenke ohne Nummer ruecken nicht ein', () => {
      const zeilen = druck(
        bon([
          item('Salami', 2, ['P', 123]),
          item('Cola', 1, null, { topic: 'Getraenke' }),
          item('Wasser', 2, null, { topic: 'Getraenke' }),
        ]),
        paperWidth,
      )

      expect(startDot(zeile(zeilen, 'Cola'), 'Cola')).toBe(36)
      expect(startDot(zeile(zeilen, 'Wasser'), 'Wasser')).toBe(36)
      expect(startDot(zeile(zeilen, 'Salami'), '(P')).toBe(36)
    })

    it('fuellt auch verschieden lange Kuerzel im selben Block auf', () => {
      const zeilen = druck(bon([item('Salami', 1, ['P', 1]), item('Tiramisu', 1, ['DES', 12])]), paperWidth)

      expect(zeile(zeilen, 'Salami').text).toMatch(/^\(P {4}1\) Salami/)
      expect(zeile(zeilen, 'Tiramisu').text).toMatch(/^\(DES 12\) Tiramisu/)
      expect(startDot(zeile(zeilen, 'Salami'), 'Salami')).toBe(startDot(zeile(zeilen, 'Tiramisu'), 'Tiramisu'))
    })

    it('beginnt eine Fortsetzungszeile unter der Klammer, nicht unter der Menge', () => {
      const zeilen = druck(bon([item('Salami Spezial mit sehr langem Namen und Extras dazu', 3, ['P', 5])]), paperWidth)
      const erste = zeilen.findIndex(l => l.text.includes('Salami'))
      const folge = zeilen[erste + 1]

      expect(zeilen[erste].text).toMatch(/^3x \(P 5\) Salami/)
      // Die Folgezeile traegt den Rest des Namens, nicht Menge oder Betrag.
      expect(folge.text).toMatch(/^\S+( \S+)*$/)
      expect(folge.text).not.toMatch(/EUR|\dx/)
      expect(folge.text.length).toBeGreaterThan(0)
      expect(folge.leadDots).toBe(36)
      expect(rechteKante(zeilen[erste])).toBe(papierDots)
    })

    it('rueckt Extras und Menue-Beilagen um die Mengenspalte ein, Betraege bleiben an der Kante', () => {
      const menue = item('Menue', 12, ['M', 4], {
        topic: 'Menues',
        isMenu: true,
        menuSideDish: { name: 'Pommes', price: 1.5, amount: 1, surcharge: 0.5, taxInside: 19, taxOutside: 7 },
        menuDrink: { name: 'Hauslimo', price: 3.5, amount: 1, taxInside: 19, taxOutside: 7 },
        modifiers: [MODIFIER],
      })
      const zeilen = druck(bon([item('Hawaii', 2, ['P', 12], { modifiers: [MODIFIER] }), menue]), paperWidth)
      const hawaii = zeile(zeilen, 'Hawaii')
      const hauptMenue = zeile(zeilen, 'Menue')

      for (const [haupt, name] of [
        [hawaii, 'ExtraKaese'],
        [hauptMenue, 'Pommes'],
        [hauptMenue, 'ExtraKaese'],
      ] as const) {
        // Die Unterzeile ist die erste mit diesem Namen NACH ihrer Hauptzeile — nicht die letzte im Bon.
        const unter = zeilen.slice(zeilen.indexOf(haupt) + 1).find(l => l.text.includes(name))!
        expect(unter, `Unterzeile „${name}" fehlt`).toBeDefined()
        // Mindestens so weit rechts vom Klammeranfang wie bisher (4 Zeichen Font B = 36 Dots), nie links davon.
        const abstand = unter.leadDots - startDot(haupt, '(')
        expect(unter.charDots, `„${name}" nicht in Font B`).toBe(9)
        expect(abstand, `„${name}": ${abstand} Dots Einrueckung`).toBeGreaterThanOrEqual(36)
        expect(abstand, `„${name}": ${abstand} Dots Einrueckung`).toBeLessThan(36 + 9)
        const kante = rechteKante(haupt) - rechteKante(unter)
        expect(kante, `„${name}": ${kante} Dots vor der Kante der Hauptzeile`).toBeGreaterThanOrEqual(0)
        expect(kante, `„${name}": ${kante} Dots vor der Kante der Hauptzeile`).toBeLessThan(9)
      }
    })

    it('teilt die Mengenspalte zwischen Kombination und Einzelartikeln', () => {
      const o = bon([
        item('Salami', 1, ['P', 1], { bundleNumber: 1 }),
        item('Cola', 1, ['G', 7], { bundleNumber: 1, topic: 'Getraenke' }),
        item('Hawaii', 12, ['P', 2]),
      ])
      const zeilen = druck(o, paperWidth)

      expect(startDot(zeile(zeilen, 'Salami'), '(P')).toBe(48)
      expect(startDot(zeile(zeilen, 'Cola'), '(G')).toBe(48)
      expect(startDot(zeile(zeilen, 'Hawaii'), '(P')).toBe(48)
    })

    it('druckt Vollbon und Kuechenbon an denselben Stellen', () => {
      const k = druck(gemischt, paperWidth, 'kitchen')
      const v = druck(gemischt, paperWidth, 'full')

      for (const name of ['Salami', 'Hawaii', 'Diavolo']) {
        expect(zeile(v, name).text).toBe(zeile(k, name).text)
        expect(zeile(v, name).leadDots).toBe(zeile(k, name).leadDots)
      }
    })
  })
})
