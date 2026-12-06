import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// core#1585: Fehlt ein Schlüssel in en oder tr, zeigt der POS wegen `fallbackLang: 'de'` still Deutsch, und kein
// Test merkt es. Verglichen werden die Schlüsselpfade, nicht die Werte.
const LANGS = ['de', 'en', 'tr'] as const

const load = (lang: string): unknown =>
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../../../../../../apps/pos-client/src/assets/i18n/${lang}.json`, import.meta.url)),
      'utf8',
    ),
  )

/** Alle Blattpfade, z. B. `ORDER_DIALOG.CUSTOMIZE`; Arrays zählen als Blatt. */
function paths(node: unknown, prefix = ''): string[] {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return [prefix]
  return Object.entries(node).flatMap(([key, value]) => paths(value, prefix ? `${prefix}.${key}` : key))
}

describe('POS-Sprachdateien — gleiche Schlüssel in de, en und tr (core#1585)', () => {
  const de = new Set(paths(load('de')))

  it('de.json ist nicht leer', () => {
    expect(de.size).toBeGreaterThan(500)
  })

  for (const lang of LANGS.filter(l => l !== 'de')) {
    it(`${lang}.json hat dieselben Schlüssel wie de.json`, () => {
      const other = new Set(paths(load(lang)))
      expect([...de].filter(path => !other.has(path))).toEqual([])
      expect([...other].filter(path => !de.has(path))).toEqual([])
    })
  }
})
