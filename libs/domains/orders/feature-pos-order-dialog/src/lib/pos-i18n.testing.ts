import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * Stand-in für `TranslateService` in den Specs, gespeist aus den echten Sprachdateien des POS (core#1598).
 *
 * Der frühere Stub `instant: key => key` gab den Schlüssel zurück: Sobald die Komponente übersetzt, hätten alle Specs, die
 * deutsche Wortlaute prüfen, den Schlüssel gesehen. Mit `de` liefert dieser Stub denselben Text wie der echte Dienst,
 * mit `en` und `tr` kann ein Test beweisen, dass kein deutscher Text mehr durchkommt. Ein fehlender Schlüssel gibt wie bei
 * ngx-translate den Schlüssel zurück, **ohne** Rückfall auf Deutsch, damit eine Lücke in `en` oder `tr` auffällt.
 */
export type PosLanguage = 'de' | 'en' | 'tr'

const cache = new Map<PosLanguage, unknown>()

/** Inhalt von `apps/pos-client/src/assets/i18n/<lang>.json`. */
export function posTranslations(lang: PosLanguage): Record<string, unknown> {
  if (!cache.has(lang)) {
    const file = fileURLToPath(
      new URL(`../../../../../../apps/pos-client/src/assets/i18n/${lang}.json`, import.meta.url),
    )
    cache.set(lang, JSON.parse(readFileSync(file, 'utf8')))
  }
  return cache.get(lang) as Record<string, unknown>
}

function lookup(dictionary: unknown, key: string): string | undefined {
  let node = dictionary
  for (const part of key.split('.')) {
    if (node === null || typeof node !== 'object') return undefined
    node = (node as Record<string, unknown>)[part]
  }
  return typeof node === 'string' ? node : undefined
}

/** Wie `TranslateService.instant`: Schlüsselpfad mit Punkten, `{{param}}` im Text wird ersetzt. */
export function posInstant(lang: PosLanguage, key: string, params?: Record<string, unknown>): string {
  const text = lookup(posTranslations(lang), key)
  if (text === undefined) return key
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) =>
    params && name in params ? String(params[name]) : match,
  )
}

/** Wert für `{ provide: TranslateService, useValue: … }`. */
export function posTranslateStub(lang: PosLanguage = 'de') {
  return { instant: (key: string, params?: Record<string, unknown>) => posInstant(lang, key, params) }
}
