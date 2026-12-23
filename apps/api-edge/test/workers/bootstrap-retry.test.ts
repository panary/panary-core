// Bootstrap-Fehler, Wiederholung und „Erneut versuchen" (panary/panary-core#1687) gegen die migrierte
// Test-SQLite und die volle Hook-Kette. Die Cloud ist ein `fetch`-Stub: Es geht um das Verhalten des Edge, nicht
// um die Cloud. Geprueft wird am gespeicherten Zustand der Verbindung (`bootstrapStatus`, `bootstrapFailure`).
//
// Die Verbindung traegt dieselbe Mandanten-ID wie der Edge (kein Restamp), damit der Test die Tabellen der
// geteilten Test-DB nicht umstempelt; der Restamp-Guard steht in `bootstrap-failure.spec.ts`.
import assert from 'assert'
import { uuidv7 } from 'uuidv7'
import { onTestFinished, vi } from 'vitest'

import {
  BootstrapFailureKind,
  BootstrapStatus,
  InitialSyncDirection,
  PairingStatus,
  type BootstrapFailure,
  type CloudConnection,
} from '@panary/cloud-connection/domain'
import { app } from '../../src/app'
import { runBootstrap } from '../../src/workers/cloud-bootstrap-runner.worker'
import { encryptCloudToken } from '../../src/utils/cloud-token-cipher'

type RetryService = {
  retryBootstrap: (
    data: { cloudConnectionId: string },
    params?: unknown,
  ) => Promise<{ _id: string; bootstrapStatus: string }>
}

interface PushedBody {
  service: string
  ops: Array<{ _id: string; entityId: string }>
}

const knex = () => app.get('sqliteClient') as any
const connections = () => app.service('cloud-connection') as any

const waitFor = async (condition: () => Promise<boolean>, timeoutMs = 8000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await condition()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('Bedingung nicht rechtzeitig erfuellt')
}

const readConnection = (id: string): Promise<CloudConnection> => connections().get(id, { provider: undefined })

/** Eine Filiale mit Datensatz am Edge, eine Verbindung im Zustand `status`, die Cloud als Stub. */
async function arrange(status: string, failure?: BootstrapFailure, overrides: Record<string, unknown> = {}) {
  const tenantId = uuidv7()
  const id = uuidv7()
  const location = (await app.service('locations').create(
    {
      name: 'Filiale #1687',
      tenantId,
      address: { street: 'Teststr. 1', city: 'Teststadt', postalCode: '12345', country: 'DE' },
    } as never,
    { provider: undefined },
  )) as { _id: string }
  const now = new Date().toISOString()
  await knex()
    .table('cloud-connection')
    .insert({
      _id: id,
      tenantId,
      cloudUrl: 'https://cloud.example.test',
      cloudToken: encryptCloudToken('test-token-1687'),
      cloudEdgeId: uuidv7(),
      pairingStatus: PairingStatus.CONNECTED,
      syncEnabled: 1,
      initialDirection: InitialSyncDirection.BOOTSTRAP_EDGE_TO_CLOUD,
      bootstrapStatus: status,
      bootstrapFailure: failure ? JSON.stringify(failure) : null,
      preflightSnapshot: JSON.stringify({
        cloudTenantId: tenantId,
        cloudTenantName: '',
        cloudInventory: { products: 0, productGroups: 0, users: 0, corporateCustomers: 0, customers: 0 },
        edgeInventory: { products: 0, productGroups: 0, users: 0, corporateCustomers: 0, customers: 0 },
        suggestedDirection: InitialSyncDirection.BOOTSTRAP_EDGE_TO_CLOUD,
        requiresTenantIdRestamp: false,
        requiresLocationIdRestamp: false,
        edgeTenantId: tenantId,
        edgeLocationId: null,
        capturedAt: now,
      }),
      createdAt: now,
      updatedAt: now,
      ...overrides,
    })
  onTestFinished(async () => {
    await knex().table('cloud-connection').where({ _id: id }).del()
    await knex().table('locations').where({ _id: location._id }).del()
    await knex().table('sync-runs').where({ tenantId }).del()
    await knex().table('bootstrap-reports').where({ tenantId }).del()
    await knex().table('sync-outbox').where({ entityId: location._id }).del()
  })
  return { id, tenantId, locationId: location._id }
}

type CloudReply = (body: PushedBody, call: number) => Response | Promise<Response>

/** Ersetzt `fetch`: Jeder Aufruf von `/sync-bootstrap` geht an `reply`; die Aufrufe stehen in `calls`. */
function stubCloud(reply: CloudReply, { onlyBootstrapPush = true } = {}) {
  const calls: PushedBody[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body?: string }) => {
      if (onlyBootstrapPush) assert.ok(String(url).endsWith('/sync-bootstrap'), `unerwarteter Cloud-Aufruf: ${url}`)
      const body = JSON.parse(init?.body ?? '{}') as PushedBody
      calls.push(body)
      return reply(body, calls.length)
    }),
  )
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  return calls
}

const accepted = (body: PushedBody): Response =>
  Response.json({
    accepted: body.ops.map(op => op._id),
    rejected: [],
    completed: true,
    serverTimestamp: new Date().toISOString(),
  })

describe('cloud-bootstrap-runner — Fehler, Wiederholung, Erneut versuchen (#1687)', () => {
  beforeAll(async () => {
    await app.setup()
  })

  // Andere Suiten lassen CONNECTED-Verbindungen stehen; `resumePendingBootstraps` und die Sync-Auswahl griffen
  // sonst auf eine fremde Zeile.
  beforeEach(async () => {
    await knex().table('cloud-connection').del()
  })

  afterAll(async () => {
    await knex().table('cloud-connection').del()
    await app.teardown()
  })

  it('speichert eine Ablehnung der Cloud mit Code, Werten und Datensatz-ID und wiederholt sie nicht', async () => {
    const { id, locationId } = await arrange(BootstrapStatus.IN_PROGRESS)
    const calls = stubCloud(body =>
      Response.json({
        accepted: [],
        rejected: [
          {
            _id: body.ops[0]._id,
            reason: 'Geschaeftstag offen',
            code: 'BUSINESSDAY_OPEN_CONFLICT',
            // Eine Cloud ohne cloud#2679 labelt solche Ablehnungen `transient` — der Edge darf daran nicht
            // wiederholen, sonst laeuft er endlos gegen denselben Datensatz.
            classification: 'transient',
            params: { edgeDayDate: '2026-12-23', cloudDayDate: '2026-12-22', tenantId: 'darf-nicht-landen' },
          },
        ],
        completed: true,
        serverTimestamp: new Date().toISOString(),
      }),
    )

    await runBootstrap(app, id, { retryDelayMs: () => 10 })

    const connection = await readConnection(id)
    assert.strictEqual(connection.bootstrapStatus, BootstrapStatus.FAILED)
    assert.strictEqual(calls.length, 1, 'eine Ablehnung wird nicht automatisch wiederholt')
    const failure = connection.bootstrapFailure as BootstrapFailure
    assert.strictEqual(failure.kind, BootstrapFailureKind.REJECTED)
    assert.strictEqual(failure.service, 'locations')
    assert.strictEqual(failure.rejectedTotal, 1)
    assert.strictEqual(failure.rejects?.[0].code, 'BUSINESSDAY_OPEN_CONFLICT')
    assert.strictEqual(failure.rejects?.[0].entityId, locationId, 'die Ablehnung nennt den Datensatz, nicht die Op')
    assert.deepStrictEqual(failure.rejects?.[0].params, { edgeDayDate: '2026-12-23', cloudDayDate: '2026-12-22' })
  })

  it('setzt aus failed per retryBootstrap fort, ohne neues Pairing, und raeumt den Fehler weg', async () => {
    const { id } = await arrange(BootstrapStatus.FAILED, {
      kind: BootstrapFailureKind.REJECTED,
      service: 'locations',
      rejectedTotal: 1,
      rejects: [{ code: 'BUSINESSDAY_OPEN_CONFLICT', reason: 'x' }],
      at: new Date().toISOString(),
    })
    await knex().table('cloud-connection').where({ _id: id }).update({ bootstrapError: 'alter Fehlertext' })
    // Die Cloud antwortet erst, wenn der Test den Zustand direkt nach dem Aufruf gelesen hat.
    let release!: () => void
    const gate = new Promise<void>(resolve => (release = resolve))
    const calls = stubCloud(async body => {
      await gate
      return accepted(body)
    })

    const result = await (connections() as RetryService).retryBootstrap(
      { cloudConnectionId: id },
      { provider: undefined },
    )

    assert.strictEqual(result._id, id)
    const running = await readConnection(id)
    assert.strictEqual(running.bootstrapStatus, BootstrapStatus.IN_PROGRESS)
    assert.ok(!running.bootstrapFailure, 'der rote Kasten ist sofort weg, nicht erst nach dem Lauf')
    assert.ok(!running.bootstrapError)
    release()
    await waitFor(async () => (await readConnection(id)).bootstrapStatus === BootstrapStatus.DONE)
    const connection = await readConnection(id)
    assert.ok(!connection.bootstrapFailure)
    assert.strictEqual(connection.pairingStatus, PairingStatus.CONNECTED)
    assert.ok(calls.length >= 1)
  })

  it('haelt bei 503 den Bootstrap auf in-progress, nennt den naechsten Versuch und schliesst ihn danach ab', async () => {
    const { id } = await arrange(BootstrapStatus.IN_PROGRESS)
    const seenAtSecondAttempt: { status?: string; failure?: BootstrapFailure | null } = {}
    const calls = stubCloud(async (body, call) => {
      if (call === 1) return new Response('Service Unavailable', { status: 503 })
      const connection = await readConnection(id)
      seenAtSecondAttempt.status = connection.bootstrapStatus
      seenAtSecondAttempt.failure = connection.bootstrapFailure
      return accepted(body)
    })

    const running = runBootstrap(app, id, { retryDelayMs: () => 400 })
    await waitFor(async () => Boolean((await readConnection(id)).bootstrapFailure?.nextRetryAt))
    const waiting = await readConnection(id)
    assert.strictEqual(waiting.bootstrapStatus, BootstrapStatus.IN_PROGRESS, 'vorlaeufig, nicht failed')
    assert.strictEqual(waiting.bootstrapFailure?.kind, BootstrapFailureKind.TRANSIENT)
    assert.strictEqual(waiting.bootstrapFailure?.httpStatus, 503)
    assert.strictEqual(waiting.bootstrapFailure?.attempt, 1)
    await running

    assert.strictEqual(calls.length, 2)
    assert.strictEqual(seenAtSecondAttempt.status, BootstrapStatus.IN_PROGRESS)
    assert.strictEqual(seenAtSecondAttempt.failure?.attempt, 1)
    assert.strictEqual(
      seenAtSecondAttempt.failure?.nextRetryAt,
      undefined,
      'der Versuch laeuft: die abgelaufene Wartezeit steht nicht mehr da',
    )
    const connection = await readConnection(id)
    assert.strictEqual(connection.bootstrapStatus, BootstrapStatus.DONE)
    assert.ok(!connection.bootstrapFailure)
  })

  it('gibt nach der Obergrenze automatischer Versuche auf: failed mit transient, ohne naechsten Versuch', async () => {
    const { id } = await arrange(BootstrapStatus.IN_PROGRESS)
    const calls = stubCloud(() => new Response('Service Unavailable', { status: 503 }))

    await runBootstrap(app, id, { retryDelayMs: () => 5, maxAutoAttempts: 3 })

    assert.strictEqual(calls.length, 3)
    const connection = await readConnection(id)
    assert.strictEqual(connection.bootstrapStatus, BootstrapStatus.FAILED)
    assert.strictEqual(connection.bootstrapFailure?.kind, BootstrapFailureKind.TRANSIENT)
    assert.strictEqual(connection.bootstrapFailure?.nextRetryAt, undefined)
  })

  it('verdraengt einen wartenden Lauf, wenn retryBootstrap den Versuch vorholt', async () => {
    const { id } = await arrange(BootstrapStatus.IN_PROGRESS)
    const calls = stubCloud((body, call) =>
      call === 1 ? new Response('Service Unavailable', { status: 503 }) : accepted(body),
    )

    const waiting = runBootstrap(app, id, { retryDelayMs: () => 60_000 })
    await waitFor(async () => Boolean((await readConnection(id)).bootstrapFailure?.nextRetryAt))
    await (connections() as RetryService).retryBootstrap({ cloudConnectionId: id }, { provider: undefined })

    await waitFor(async () => (await readConnection(id)).bootstrapStatus === BootstrapStatus.DONE)
    await waiting // endet sofort, nicht erst nach den 60 s
    assert.strictEqual(calls.length, 2, 'ein Fehlversuch und ein Erfolg: der verdraengte Lauf versucht nichts mehr')
  })

  it('wiederholt bei einem Netzfehler und bricht ab, wenn die Verbindung waehrend der Wartezeit getrennt wird', async () => {
    const { id } = await arrange(BootstrapStatus.IN_PROGRESS)
    const calls = stubCloud(() => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    })

    const running = runBootstrap(app, id, { retryDelayMs: () => 100 })
    await waitFor(async () => calls.length >= 1)
    await knex().table('cloud-connection').where({ _id: id }).update({ pairingStatus: PairingStatus.DISCONNECTED })
    await running

    assert.strictEqual(calls.length, 1, 'nach dem Trennen kein weiterer Versuch')
    assert.strictEqual((await readConnection(id)).bootstrapStatus, BootstrapStatus.IN_PROGRESS)
  })

  it('setzt bei ungueltigem Token auf failed (auth) und lehnt retryBootstrap mit dem Hinweis auf neues Pairing ab', async () => {
    const { id } = await arrange(BootstrapStatus.IN_PROGRESS)
    const calls = stubCloud(() => new Response('Edge-Token ungueltig', { status: 401 }))

    await runBootstrap(app, id, { retryDelayMs: () => 10 })

    const connection = await readConnection(id)
    assert.strictEqual(connection.bootstrapStatus, BootstrapStatus.FAILED)
    assert.strictEqual(connection.bootstrapFailure?.kind, BootstrapFailureKind.AUTH)
    assert.strictEqual(calls.length, 1)
    await assert.rejects(
      (connections() as RetryService).retryBootstrap({ cloudConnectionId: id }, { provider: undefined }),
      /neu pairen/,
    )
  })

  it('lehnt retryBootstrap bei preflight-missing und fehlendem Pairing-Stand ab', async () => {
    const missing = await arrange(BootstrapStatus.FAILED, {
      kind: BootstrapFailureKind.PREFLIGHT_MISSING,
      at: new Date().toISOString(),
    })
    await assert.rejects(
      (connections() as RetryService).retryBootstrap({ cloudConnectionId: missing.id }, { provider: undefined }),
      /neu pairen/,
    )

    const noSnapshot = await arrange(BootstrapStatus.FAILED, undefined, { preflightSnapshot: null })
    await assert.rejects(
      (connections() as RetryService).retryBootstrap({ cloudConnectionId: noSnapshot.id }, { provider: undefined }),
      /unvollstaendig/,
    )
    assert.strictEqual((await readConnection(noSnapshot.id)).bootstrapStatus, BootstrapStatus.FAILED)
  })

  it('Pull-Modus: ist die Cloud nicht erreichbar, bleiben die lokalen Stammdaten stehen (kein Truncate)', async () => {
    const { id, locationId } = await arrange(BootstrapStatus.IN_PROGRESS, undefined, {
      initialDirection: InitialSyncDirection.PULL_CLOUD_TO_EDGE,
      // Ein Backup-Pfad ueberspringt das Auto-Backup der Test-Datenbank.
      preTenantIdRestampBackupPath: '/dev/null',
    })
    stubCloud(
      () => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
      },
      { onlyBootstrapPush: false },
    )

    await runBootstrap(app, id, { retryDelayMs: () => 5, maxAutoAttempts: 1 })

    assert.strictEqual((await readConnection(id)).bootstrapStatus, BootstrapStatus.FAILED)
    const stillThere = await knex().table('locations').where({ _id: locationId }).first()
    assert.ok(stillThere, 'die Filiale wurde nicht vor dem fehlgeschlagenen Pull geleert')
  })

  it('lehnt retryBootstrap ab, wenn nichts fehlgeschlagen ist oder die Verbindung getrennt ist', async () => {
    const done = await arrange(BootstrapStatus.DONE)
    await assert.rejects(
      (connections() as RetryService).retryBootstrap({ cloudConnectionId: done.id }, { provider: undefined }),
      /keinen fehlgeschlagenen Bootstrap/,
    )
    await knex()
      .table('cloud-connection')
      .where({ _id: done.id })
      .update({ bootstrapStatus: BootstrapStatus.FAILED, pairingStatus: PairingStatus.DISCONNECTED })
    await assert.rejects(
      (connections() as RetryService).retryBootstrap({ cloudConnectionId: done.id }, { provider: undefined }),
      /nicht verbunden/,
    )
    await assert.rejects(
      (connections() as RetryService).retryBootstrap([{ cloudConnectionId: done.id }] as never, {
        provider: undefined,
      }),
      /cloudConnectionId fehlt/,
    )
  })
})
