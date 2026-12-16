// Edge-Service `user-preferences`: der Aufrufer schreibt nur eigene Einstellungen (panary/panary-core#1662).
//
// Bis hierher erzwang der Edge die `userId` nur beim Lesen (Query-Resolver). `create` nahm sie aus dem Body,
// `patch` ließ sie durch: Ein Aufrufer konnte fremden Benutzern Werte unterschieben oder die eigene Zeile
// umhängen. Über die echte Hook-Kette (`provider: 'rest'`) gegen die migrierte Test-SQLite
// (test/global-setup.ts); jeder Test legt Benutzer und Zeilen selbst an (testing.md §10.2).
import assert from 'assert'
import { uuidv7 } from 'uuidv7'
import { onTestFinished } from 'vitest'

import { app } from '../../../src/app'

type Preference = { _id: string; userId: string; key: string; value: unknown; tenantId?: string }

describe('user-preferences — userId gehört dem Aufrufer', () => {
  const tenantId = uuidv7()

  beforeAll(async () => {
    await app.setup()
  })

  afterAll(async () => {
    await app.teardown()
  })

  const asUser = (userId: string, role = 'tenant:staff') =>
    ({ provider: 'rest', authenticated: true, user: { _id: userId, role, tenantId, locationId: null } }) as never

  const prefs = () => app.service('user-preferences')

  /** Je Test eigene Benutzer-IDs: der Schlüssel ist pro Benutzer eindeutig (`idx_user_prefs_user_key`). */
  const twoUsers = () => ({ me: uuidv7(), other: uuidv7() })

  const stored = async (id: string) =>
    (await prefs().get(id, { provider: undefined } as never)) as unknown as Preference

  const createOwn = async (userId: string, key: string, value: unknown = 'dark') => {
    const created = (await prefs().create({ userId, key, value } as never, asUser(userId))) as unknown as Preference
    onTestFinished(async () => {
      await prefs().remove(created._id, { provider: undefined } as never)
    })
    return created
  }

  it('create mit fremder userId im Body speichert die userId des Aufrufers', async () => {
    const { me, other } = twoUsers()

    const created = (await prefs().create(
      { userId: other, key: 'theme', value: 'dark' } as never,
      asUser(me),
    )) as unknown as Preference
    onTestFinished(async () => {
      await prefs().remove(created._id, { provider: undefined } as never)
    })

    assert.strictEqual(created.userId, me, 'Antwort trägt die userId des Aufrufers')
    assert.strictEqual((await stored(created._id)).userId, me, 'Zeile in der SQLite trägt die userId des Aufrufers')
    const ofOther = (await prefs().find({
      provider: undefined,
      query: { userId: other },
      paginate: false,
    } as never)) as unknown as Preference[]
    assert.strictEqual(
      ofOther.filter(p => p.key === 'theme' && p.tenantId === tenantId).length,
      0,
      'für den fremden Benutzer entsteht nichts',
    )
  })

  it('create mit eigener userId funktioniert unverändert', async () => {
    const { me } = twoUsers()
    const created = await createOwn(me, 'language', 'de')
    assert.strictEqual((await stored(created._id)).userId, me)
    assert.strictEqual((await stored(created._id)).value, 'de')
  })

  it('patch mit userId im Body ändert die userId der Zeile nicht', async () => {
    const { me, other } = twoUsers()
    const created = await createOwn(me, 'theme')

    await prefs().patch(created._id, { userId: other, value: 'light' } as never, asUser(me))

    const row = await stored(created._id)
    assert.strictEqual(row.userId, me, 'Besitzer bleibt der Aufrufer')
    assert.strictEqual(row.value, 'light', 'der Wert selbst ist änderbar')
  })

  it('patch auf die Zeile eines anderen Benutzers → 404, Zeile unverändert', async () => {
    const { me, other } = twoUsers()
    const foreign = await createOwn(other, 'theme', 'dark')

    await assert.rejects(prefs().patch(foreign._id, { value: 'light' } as never, asUser(me)), { code: 404 })
    assert.strictEqual((await stored(foreign._id)).value, 'dark')
  })

  it('get und find sehen nur die eigenen Einstellungen', async () => {
    const { me, other } = twoUsers()
    const mine = await createOwn(me, 'theme')
    const foreign = await createOwn(other, 'theme')

    await assert.rejects(prefs().get(foreign._id, asUser(me)), { code: 404 })
    assert.strictEqual(((await prefs().get(mine._id, asUser(me))) as unknown as Preference)._id, mine._id)

    // Auch ein Filter auf die fremde userId liefert nichts Fremdes zurück.
    const found = (await prefs().find({
      ...(asUser(me) as object),
      query: { userId: other },
      paginate: false,
    } as never)) as unknown as Preference[]
    // Der Query-Resolver überschreibt den Filter mit der eigenen userId: die eigene Zeile ist da, die fremde nicht.
    assert.ok(
      found.some(p => p._id === mine._id),
      'die eigene Zeile wird geliefert',
    )
    assert.ok(!found.some(p => p._id === foreign._id), 'die fremde Zeile wird nicht geliefert')
    assert.ok(found.every(p => p.userId === me))
  })

  it('remove auf die Zeile eines anderen Benutzers → 404, Zeile bleibt', async () => {
    const { me, other } = twoUsers()
    const foreign = await createOwn(other, 'theme')

    await assert.rejects(prefs().remove(foreign._id, asUser(me)), { code: 404 })
    assert.strictEqual((await stored(foreign._id)).userId, other)
  })

  it('interner Aufruf ohne Benutzer behält die mitgelieferte userId (Sync-Apply, Skripte)', async () => {
    const { other } = twoUsers()
    const created = (await prefs().create(
      { userId: other, key: 'theme', value: 'dark', tenantId } as never,
      { provider: undefined } as never,
    )) as unknown as Preference
    onTestFinished(async () => {
      await prefs().remove(created._id, { provider: undefined } as never)
    })
    assert.strictEqual(created.userId, other)
  })
})
