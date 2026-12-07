import { describe, expect, it } from 'vitest'
import { CANONICAL_UNITS, canonicalizeUnit, unitLabel } from './unit'

// core#1582: Dieselbe Wertematrix wie der Cloud-Katalog (cloud#2446), damit Edge und Cloud nicht auseinanderlaufen.
describe('canonicalizeUnit', () => {
  it.each([
    ['g', 'g'],
    ['kg', 'kg'],
    ['ml', 'ml'],
    ['l', 'l'],
    ['piece', 'piece'],
    ['portion', 'portion'],
    ['cm', 'cm'],
    ['m', 'm'],
    ['m2', 'm2'],
    ['GRAM', 'g'],
    ['KILOGRAM', 'kg'],
    ['MILLILITER', 'ml'],
    ['LITER', 'l'],
    ['PIECE', 'piece'],
    ['PORTION', 'portion'],
    ['CENTIMETER', 'cm'],
    ['METER', 'm'],
    ['SQUARE_METER', 'm2'],
    ['Stk', 'piece'],
    ['stk', 'piece'],
    ['Stk.', 'piece'],
    [' STK ', 'piece'],
    ['Stück', 'piece'],
    ['st', 'piece'],
    ['pcs', 'piece'],
    ['Kilogramm', 'kg'],
    ['Liter', 'l'],
    ['Gramm', 'g'],
    ['gr', 'g'],
    ['KG', 'kg'],
    ['L', 'l'],
    ['Piece', 'piece'],
    ['m²', 'm2'],
  ])('%s → %s', (raw, expected) => {
    expect(canonicalizeUnit(raw)).toBe(expected)
  })

  it.each(['CENTILITER', 'cl', 'kart', 'pak', 'Kiste', 'Sack'])('unbekannte Einheit %s bleibt unverändert', raw => {
    expect(canonicalizeUnit(raw)).toBe(raw)
  })

  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    'Objekt-Eigenschaftsnamen wie %s bleiben unverändert (kein Prototype-Treffer)',
    raw => {
      expect(canonicalizeUnit(raw)).toBe(raw)
    },
  )

  it('leer, null und undefined ergeben den leeren String', () => {
    expect(canonicalizeUnit('')).toBe('')
    expect(canonicalizeUnit('   ')).toBe('')
    expect(canonicalizeUnit(null)).toBe('')
    expect(canonicalizeUnit(undefined)).toBe('')
  })

  it('entfernt mehrere Schlusspunkte und lässt Unbekanntes mit Punkten unverändert', () => {
    expect(canonicalizeUnit('Stk...')).toBe('piece')
    expect(canonicalizeUnit(' kg. ')).toBe('kg')
    expect(canonicalizeUnit('Kiste.')).toBe('Kiste.')
    expect(canonicalizeUnit('...')).toBe('...')
  })

  it('verarbeitet eine lange Punktfolge in linearer Zeit (kein Regex-Backtracking, CodeQL js/polynomial-redos)', () => {
    const raw = `x${'.'.repeat(200_000)}y`
    const start = performance.now()
    expect(canonicalizeUnit(raw)).toBe(raw)
    expect(performance.now() - start).toBeLessThan(500)
  })

  it('ist idempotent und liefert für jede bekannte Schreibweise einen Wert der Kurzform', () => {
    for (const raw of ['KILOGRAM', 'Stk.', 'Liter', 'gr', 'PIECE', 'm²']) {
      const once = canonicalizeUnit(raw)
      expect(CANONICAL_UNITS as readonly string[]).toContain(once)
      expect(canonicalizeUnit(once)).toBe(once)
    }
  })
})

describe('unitLabel', () => {
  it.each([
    ['piece', 'Stk'],
    ['PIECE', 'Stk'],
    ['Stk', 'Stk'],
    ['Stk.', 'Stk'],
    ['Stück', 'Stk'],
    ['portion', 'Port.'],
    ['m2', 'm²'],
    ['SQUARE_METER', 'm²'],
    ['kg', 'kg'],
    ['KILOGRAM', 'kg'],
    ['LITER', 'l'],
    ['g', 'g'],
    ['ml', 'ml'],
  ])('%s → %s', (raw, expected) => {
    expect(unitLabel(raw)).toBe(expected)
  })

  it.each(['CENTILITER', 'kart', 'Kiste'])('unbekannte Einheit %s erscheint unverändert', raw => {
    expect(unitLabel(raw)).toBe(raw)
  })

  it('leer, null und undefined ergeben den leeren String', () => {
    expect(unitLabel('')).toBe('')
    expect(unitLabel(null)).toBe('')
    expect(unitLabel(undefined)).toBe('')
  })

  it('jedes Label ist eindeutig, und ein Label kanonisiert zurück auf seinen Wert', () => {
    const labels = CANONICAL_UNITS.map(unitLabel)
    expect(new Set(labels).size).toBe(labels.length)
    for (const unit of CANONICAL_UNITS) expect(canonicalizeUnit(unitLabel(unit))).toBe(unit)
  })
})
