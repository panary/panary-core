import { describe, expect, it } from 'vitest'
import { parseMasterDataState } from './master-data-state'

describe('parseMasterDataState', () => {
  it('belegt den vollständigen Bestand einer Edge samt Bootstrap-Stempel', () => {
    const health = {
      systemMode: 'connected',
      masterData: { complete: true, bootstrapStartedAt: '2026-01-02T03:04:05Z' },
    }

    expect(parseMasterDataState(health)).toEqual({ stamp: '2026-01-02T03:04:05Z' })
  })

  it('belegt eine Edge ohne Bootstrap ohne Stempel', () => {
    const health = { systemMode: 'standalone', masterData: { complete: true, bootstrapStartedAt: null } }

    expect(parseMasterDataState(health)).toEqual({ stamp: null })
  })

  it('liefert nichts, solange die Edge den Bestand als unvollständig meldet', () => {
    const health = { systemMode: 'connected', masterData: { complete: false, bootstrapStartedAt: null } }

    expect(parseMasterDataState(health)).toBeNull()
  })

  it.each([undefined, null, {}, { systemMode: 'connected' }, { systemMode: 'standalone', masterData: {} }])(
    'liefert nichts ohne ausdrückliche Bestätigung (%o)',
    health => {
      expect(parseMasterDataState(health)).toBeNull()
    },
  )

  it('braucht in der Cloud keine Bestätigung', () => {
    expect(parseMasterDataState({ systemMode: 'cloud' })).toEqual({ stamp: null })
  })
})
