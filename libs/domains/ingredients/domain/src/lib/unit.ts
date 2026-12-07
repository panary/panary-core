/**
 * Kanonische Einheiten (Enum-Kurzform): die einzige Form, in der die Edge eine Einheit speichert (cloud#2446).
 * Wertgleich mit `UnitsOfMeasurement` im Cloud-Katalog, damit Edge und Cloud für dieselbe Abschreibung dieselbe
 * Zeichenfolge führen.
 */
export const CANONICAL_UNITS = ['g', 'kg', 'ml', 'l', 'piece', 'portion', 'cm', 'm', 'm2'] as const

export type CanonicalUnit = (typeof CANONICAL_UNITS)[number]

/**
 * Langform (Enum-Schlüssel, rospos-Import) → Kurzform. Alles, was nicht gemappt werden kann, kommt unverändert zurück.
 */
const LONG_TO_SHORT_UNIT: Readonly<Record<string, CanonicalUnit>> = Object.freeze({
  GRAM: 'g',
  KILOGRAM: 'kg',
  MILLILITER: 'ml',
  LITER: 'l',
  PIECE: 'piece',
  PORTION: 'portion',
  CENTIMETER: 'cm',
  METER: 'm',
  SQUARE_METER: 'm2',
})

/**
 * Weitere bekannte Schreibweisen (kleingeschrieben, ohne Leerraum und Schlusspunkt) → Kurzform.
 * Bewusst NICHT enthalten: `cl`/`CENTILITER` (kein Gegenstück in der Kurzform), Einkaufseinheiten wie `kart`, `pak`,
 * „Kiste“, „Sack“ — sie bleiben unverändert.
 */
const UNIT_ALIASES: Readonly<Record<string, CanonicalUnit>> = Object.freeze({
  stk: 'piece',
  stück: 'piece',
  stueck: 'piece',
  st: 'piece',
  pcs: 'piece',
  kilogramm: 'kg',
  liter: 'l',
  gramm: 'g',
  gr: 'g',
  port: 'portion',
  'm²': 'm2',
})

/** Anzeige-Labels, wo die Kurzform nicht selbst lesbar ist; alle übrigen Kurzformen sind schon das Label. */
const UNIT_DISPLAY_LABELS: Readonly<Partial<Record<CanonicalUnit, string>>> = Object.freeze({
  piece: 'Stk',
  portion: 'Port.',
  m2: 'm²',
})

/**
 * Bildet jede bekannte Schreibweise einer Einheit auf die Kurzform ab (`g kg ml l piece portion cm m m2`),
 * groß-/kleinschreibungs-, leerraum- und punkttolerant (`Stk.`, ` PIECE `, `Kilogramm`).
 *
 * Unbekanntes (`CENTILITER`, `kart`, „Kiste“) kommt unverändert zurück, damit ein Vergleich zweier unbekannter
 * Einheiten exakt bleibt; leer, `null` und `undefined` ergeben `''`. Rein und abhängigkeitsfrei.
 */
export function canonicalizeUnit(raw: string | undefined | null): string {
  if (!raw) return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  // Schlusspunkte per Schleife statt Regex: `/\.+$/` ist auf langen Punktfolgen quadratisch (CodeQL js/polynomial-redos).
  let end = trimmed.length
  while (end > 0 && trimmed[end - 1] === '.') end--
  const key = trimmed.slice(0, end).trim().toLowerCase()
  const short = (CANONICAL_UNITS as readonly string[]).find(unit => unit === key)
  if (short) return short
  // `Object.hasOwn`: Ein Fremdwert wie `constructor` darf nicht die Prototype-Eigenschaft treffen.
  const upper = key.toUpperCase()
  if (Object.hasOwn(LONG_TO_SHORT_UNIT, upper)) return LONG_TO_SHORT_UNIT[upper]
  if (Object.hasOwn(UNIT_ALIASES, key)) return UNIT_ALIASES[key]
  return trimmed
}

/**
 * Anzeige einer Einheit: die eine Funktion für jede Stelle, an der ein Mensch eine Einheit liest. Normalisiert über
 * `canonicalizeUnit` (`piece`, `PIECE`, `Stk.` → „Stk“, `KILOGRAM` → „kg“) und gibt Unbekanntes unverändert zurück.
 * Nur für die Anzeige: gespeichert wird `canonicalizeUnit`, nie das Label.
 */
export function unitLabel(raw: string | undefined | null): string {
  const canonical = canonicalizeUnit(raw)
  return Object.hasOwn(UNIT_DISPLAY_LABELS, canonical)
    ? (UNIT_DISPLAY_LABELS[canonical as CanonicalUnit] as string)
    : canonical
}
