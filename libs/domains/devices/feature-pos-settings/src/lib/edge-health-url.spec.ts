import { describe, expect, it } from 'vitest'
import { edgeHealthUrl } from './edge-health-url'

describe('edgeHealthUrl', () => {
  it('nimmt die serverUrl der gekoppelten Gerätekonfiguration (Sandbox-Port 13030)', () => {
    expect(edgeHealthUrl('http://localhost:13030', 'http://localhost:3030')).toBe('http://localhost:13030/health')
  })

  it('nimmt einen Edge auf anderem Host, auch mit Pfad oder Query', () => {
    expect(edgeHealthUrl('http://10.10.100.77:3030/setup?x=1', '')).toBe('http://10.10.100.77:3030/health')
  })

  it('fällt ohne serverUrl auf die konfigurierte API-Adresse zurück', () => {
    expect(edgeHealthUrl(null, 'http://edge.local:3030')).toBe('http://edge.local:3030/health')
    expect(edgeHealthUrl('   ', 'http://edge.local:3030')).toBe('http://edge.local:3030/health')
  })

  it('liefert null, wenn keine brauchbare Adresse vorliegt', () => {
    expect(edgeHealthUrl(undefined, undefined)).toBeNull()
    expect(edgeHealthUrl('', '')).toBeNull()
    expect(edgeHealthUrl('nicht-mal-eine-url', '')).toBeNull()
  })
})
