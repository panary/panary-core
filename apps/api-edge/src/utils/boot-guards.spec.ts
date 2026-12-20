import { describe, expect, it } from 'vitest'

import { TOKEN_KEY_MIN_LENGTH, TOKEN_KEY_RECOMMENDED_LENGTH } from './cloud-token-cipher'
import {
  assertFeathersSecret,
  assertTokenEncryptionKey,
  CONFIG_ENV_ALLOWLIST,
  CONFIG_ENV_DENYLIST,
  FEATHERS_SECRET_MIN_LENGTH,
  FEATHERS_SECRET_PLACEHOLDER,
  filterConfigEnv,
} from './boot-guards'

const VALID_SECRET = 'x'.repeat(FEATHERS_SECRET_MIN_LENGTH)

describe('filterConfigEnv', () => {
  it('uebertraegt erlaubte Schluessel als String', () => {
    const result = filterConfigEnv({ PORT: 3030, SYSTEM_MODE: 'cloud', TZ: 'Europe/Berlin' })

    expect(result.applied).toEqual({ PORT: '3030', SYSTEM_MODE: 'cloud', TZ: 'Europe/Berlin' })
    expect(result.rejected).toEqual([])
    expect(result.denied).toEqual([])
  })

  // Der eigentliche Hebel von #323: Der Setup-Endpunkt schreibt diese Datei,
  // und bis hierher konnte er damit den JWT-Schluessel bestimmen.
  it('verwirft FEATHERS_SECRET aus der Config-Datei', () => {
    const result = filterConfigEnv({ FEATHERS_SECRET: 'vom-angreifer-gewaehlt' })

    expect(result.applied).toEqual({})
    expect(result.denied).toContain('FEATHERS_SECRET')
  })

  it.each(CONFIG_ENV_DENYLIST)('verwirft den Denylisten-Schluessel %s', key => {
    const result = filterConfigEnv({ [key]: 'egal' })

    expect(result.applied).toEqual({})
    expect(result.denied).toEqual([key])
  })

  it('meldet unbekannte Schluessel als verworfen', () => {
    const result = filterConfigEnv({ EVIL_KEY: 'boom' })

    expect(result.applied).toEqual({})
    expect(result.rejected).toEqual(['EVIL_KEY'])
    expect(result.denied).toEqual([])
  })

  // Eine Warnung, die bei jedem normalen Boot feuert, wird ueberlesen.
  it('uebergeht die Setup-Payload-Felder still', () => {
    const result = filterConfigEnv({
      shopName: 'Baeckerei Meier',
      locationName: 'Hauptstandort',
      businessType: 'CAFE_BAKERY',
      adminEmail: 'chef@example.com',
      adminPassword: 'geheim',
      mode: 'standalone',
    })

    expect(result.applied).toEqual({})
    expect(result.rejected).toEqual([])
    expect(result.denied).toEqual([])
  })

  it('ignoriert verschachtelte Objekte und Arrays', () => {
    const result = filterConfigEnv({ nested: { a: 1 }, list: [1, 2], PORT: 3030 })

    expect(result.applied).toEqual({ PORT: '3030' })
    expect(result.rejected).toEqual([])
  })

  // Die Denyliste dokumentiert die Absicht; ueberschnitte sie sich mit der
  // Allowlist, entschiede die Reihenfolge im Code statt der Absicht.
  it('haelt Allow- und Denyliste ueberschneidungsfrei', () => {
    const overlap = CONFIG_ENV_ALLOWLIST.filter(key => CONFIG_ENV_DENYLIST.includes(key))

    expect(overlap).toEqual([])
  })
})

describe('assertFeathersSecret', () => {
  it('laesst ein ausreichend langes Secret durch', () => {
    expect(() => assertFeathersSecret(VALID_SECRET)).not.toThrow()
  })

  it.each([undefined, null, '', '   ', 42])('wirft, wenn das Secret fehlt (%s)', value => {
    expect(() => assertFeathersSecret(value)).toThrow(/nicht gesetzt/)
  })

  it('wirft beim Platzhalter aus dem oeffentlichen Repo', () => {
    expect(() => assertFeathersSecret(FEATHERS_SECRET_PLACEHOLDER)).toThrow(/Platzhalter/)
  })

  it('wirft bei zu kurzem Secret', () => {
    expect(() => assertFeathersSecret('x'.repeat(FEATHERS_SECRET_MIN_LENGTH - 1))).toThrow(/zu kurz/)
  })

  // Die Meldung landet im Container-Log eines Geraets, vor dem niemand sitzt.
  it('nennt in jeder Fehlermeldung den Behebungsweg', () => {
    for (const value of [undefined, FEATHERS_SECRET_PLACEHOLDER, 'kurz']) {
      expect(() => assertFeathersSecret(value)).toThrow(/openssl rand -base64 32/)
    }
  })

  it('akzeptiert ein Secret mit umgebenden Leerzeichen anhand seines getrimmten Werts', () => {
    expect(() => assertFeathersSecret(`  ${VALID_SECRET}  `)).not.toThrow()
    expect(() => assertFeathersSecret(`  ${FEATHERS_SECRET_PLACEHOLDER}  `)).toThrow(/Platzhalter/)
  })
})

describe('assertTokenEncryptionKey', () => {
  it('laesst einen ausreichend langen Schluessel durch', () => {
    expect(() => assertTokenEncryptionKey('x'.repeat(TOKEN_KEY_RECOMMENDED_LENGTH))).not.toThrow()
  })

  // Entscheidung vom 2026-11-19 (#1499): Bestandsschluessel bleiben gueltig, ein neuer machte den
  // verschluesselten Token unlesbar. Die Grenze ist die des Ciphers, nicht eine zweite.
  it.each([TOKEN_KEY_MIN_LENGTH, TOKEN_KEY_RECOMMENDED_LENGTH - 1])(
    'laesst einen Bestandsschluessel mit %i Zeichen durch',
    length => {
      expect(() => assertTokenEncryptionKey('x'.repeat(length))).not.toThrow()
    },
  )

  it.each([undefined, null, '', 42])('wirft, wenn der Schluessel fehlt (%s)', value => {
    expect(() => assertTokenEncryptionKey(value)).toThrow(/ist nicht gesetzt/)
  })

  it('wirft unter der Mindestlaenge und nennt Laenge und Grenze, nie den Wert', () => {
    const short = 'geheim7'
    expect(short.length).toBe(TOKEN_KEY_MIN_LENGTH - 1)

    let message = ''
    try {
      assertTokenEncryptionKey(short)
    } catch (err) {
      message = (err as Error).message
    }

    expect(message).toMatch(/zu kurz \(7 Zeichen, mindestens 8 noetig\)/)
    expect(message).not.toContain(short)
  })

  // Die Meldung landet im Container-Log eines Geraets, vor dem niemand sitzt.
  it('nennt in jeder Fehlermeldung beide Behebungswege', () => {
    for (const value of [undefined, 'kurz']) {
      expect(() => assertTokenEncryptionKey(value)).toThrow(/get\.panary\.cloud/)
      expect(() => assertTokenEncryptionKey(value)).toThrow(/openssl rand -base64 32/)
      expect(() => assertTokenEncryptionKey(value)).toThrow(/URSPRUENGLICHEN/)
    }
  })

  // Anders als beim FEATHERS_SECRET wird nicht getrimmt: Der Cipher leitet aus dem rohen Wert ab.
  it('misst die rohe Laenge wie der Cipher, ohne zu trimmen', () => {
    expect(() => assertTokenEncryptionKey(`   ${'x'.repeat(5)}`)).not.toThrow()
  })
})
