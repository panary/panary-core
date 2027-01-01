import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { type CloudStatusState, selectActiveBanner, tenantSuspensionShown } from './cloud-status-banner.selector'

/** Basis-State: alles gesund, Tier 3 (Edge mit Cloud-Sync), keine Auffaelligkeit. */
const healthy = (): CloudStatusState => ({
  connectionStatus: 'authenticated',
  showsCloudSyncStatus: true,
  cloudNeedsRePairing: false,
  cloudTokenErrorReason: null,
  tokenLevel: 'ok',
  tokenRemainingSec: 10 * 3600,
  syncLevel: 'ok',
  syncAgeSec: 30,
  cloudUnreachable: false,
  offlineModeActive: false,
  offlineModeRemainingMin: 0,
  lastCloudContactAgeMin: 0,
  emergencyOverrideActive: false,
  emergencyOverrideSinceMin: null,
  // Admin belegt den Token; der POS laesst ihn ungesetzt.
  showEmergencyOverride: true,
})

describe('selectActiveBanner — Prioritaetsleiter', () => {
  it('gibt null zurueck, wenn alles gesund ist', () => {
    expect(selectActiveBanner(healthy())).toBeNull()
  })

  it('Screenshot-Case: pairing connected, Token abgelaufen, Sync warn, Cloud stale → token-expired', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      tokenLevel: 'crit',
      tokenRemainingSec: -120,
      syncLevel: 'warn',
      syncAgeSec: 12 * 60,
      cloudUnreachable: true,
      lastCloudContactAgeMin: 12,
    })
    expect(banner?.id).toBe('token-expired')
    expect(banner?.messageKey).toBe('CLOUD_STATUS.TOKEN_EXPIRED')
  })

  it('Re-Pairing schlaegt Token-abgelaufen (w90 > w70)', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      cloudNeedsRePairing: true,
      cloudTokenErrorReason: 'token-expired',
      tokenLevel: 'crit',
      tokenRemainingSec: -60,
    })
    expect(banner?.id).toBe('re-pairing-required')
    expect(banner?.sublineKey).toBe('CLOUD_STATUS.REPAIRING_REASON_TOKEN_EXPIRED')
  })

  // core#1701: Nach dem 401 meldet der Edge `standalone`, `showsCloudSyncStatus` ist dann `false`.
  it('Re-Pairing erscheint auch ohne Tier-3-Gate (Edge meldet nach dem 401 standalone)', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      showsCloudSyncStatus: false,
      cloudNeedsRePairing: true,
      cloudTokenErrorReason: 'edge-revoked',
    })
    expect(banner?.id).toBe('re-pairing-required')
    expect(banner?.sublineKey).toBe('CLOUD_STATUS.REPAIRING_REASON_EDGE_REVOKED')
  })

  it.each([
    ['edge-revoked', 'CLOUD_STATUS.REPAIRING_REASON_EDGE_REVOKED'],
    ['token-expired', 'CLOUD_STATUS.REPAIRING_REASON_TOKEN_EXPIRED'],
    ['unauthorized', 'CLOUD_STATUS.REPAIRING_REASON_UNAUTHORIZED'],
  ])('Re-Pairing: Grund %s hat einen eigenen Text statt des Rohcodes', (reason, key) => {
    const banner = selectActiveBanner({ ...healthy(), cloudNeedsRePairing: true, cloudTokenErrorReason: reason })
    expect(banner?.sublineKey).toBe(key)
    expect(banner?.sublineParams).toBeUndefined()
  })

  it('Re-Pairing: unbekannter Grund zeigt den Rohcode, fehlender Grund keine Zeile', () => {
    const unknown = selectActiveBanner({ ...healthy(), cloudNeedsRePairing: true, cloudTokenErrorReason: 'neu' })
    expect(unknown?.sublineKey).toBe('CLOUD_STATUS.REPAIRING_REASON')
    expect(unknown?.sublineParams).toEqual({ reason: 'neu' })
    const none = selectActiveBanner({ ...healthy(), cloudNeedsRePairing: true, cloudTokenErrorReason: null })
    expect(none?.sublineKey).toBeUndefined()
  })

  it('ohne Re-Pairing und ohne Tier-3-Gate bleibt es beim bisherigen Verhalten: kein Banner', () => {
    expect(selectActiveBanner({ ...healthy(), showsCloudSyncStatus: false })).toBeNull()
  })

  it('client-offline schlaegt alles (w100)', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      connectionStatus: 'disconnected',
      cloudNeedsRePairing: true,
      tokenLevel: 'crit',
      tokenRemainingSec: -60,
      cloudUnreachable: true,
    })
    expect(banner?.id).toBe('client-offline')
    expect(banner?.action?.kind).toBe('reload')
  })

  it('Offline-Modus aktiv schlaegt Token-abgelaufen + Cloud-unreachable (w80)', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      offlineModeActive: true,
      offlineModeRemainingMin: 47,
      tokenLevel: 'crit',
      tokenRemainingSec: -60,
      syncLevel: 'crit',
      syncAgeSec: 40 * 60,
    })
    expect(banner?.id).toBe('offline-mode-active')
    expect(banner?.sublineParams).toEqual({ minutes: 47 })
  })

  it('cloud-unreachable mit Action + Subline, wenn Token gueltig (w60)', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      cloudUnreachable: true,
      lastCloudContactAgeMin: 4,
      syncLevel: 'crit',
      syncAgeSec: 35 * 60,
    })
    expect(banner?.id).toBe('cloud-unreachable')
    expect(banner?.action?.kind).toBe('activate-offline-mode')
    expect(banner?.sublineParams).toEqual({ minutes: 4 })
  })

  it('token-expiring-soon nutzt Stunden-Key ab 60 min Rest', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      tokenLevel: 'warn',
      tokenRemainingSec: 3 * 3600,
    })
    expect(banner?.id).toBe('token-expiring-soon')
    expect(banner?.messageKey).toBe('CLOUD_STATUS.TOKEN_EXPIRES_IN_HOURS')
    expect(banner?.params).toEqual({ hours: 3 })
  })

  it('sync-stale (info-Level bei warn) als niedrigste Prioritaet', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      syncLevel: 'warn',
      syncAgeSec: 12 * 60,
    })
    expect(banner?.id).toBe('sync-stale')
    expect(banner?.level).toBe('info')
    expect(banner?.params).toEqual({ minutes: 12 })
  })

  it('sync-stale erklaert die Ueberfaelligkeit und grenzt sie von der Verbindung ab', () => {
    // Ohne diese Subline liest sich eine Altersangabe wie ein Verbindungsdefekt.
    // Genau das war die Verwechslung: „Letzter Cloud-Sync vor 21 min" neben
    // „Online — letzter Kontakt gerade eben".
    const withAge = selectActiveBanner({ ...healthy(), syncLevel: 'warn', syncAgeSec: 12 * 60 })
    expect(withAge?.sublineKey).toBe('CLOUD_STATUS.SYNC_OVERDUE_SUBLINE')

    const never = selectActiveBanner({ ...healthy(), syncLevel: 'crit', syncAgeSec: null })
    expect(never?.messageKey).toBe('CLOUD_STATUS.SYNC_NEVER')
    expect(never?.sublineKey).toBe('CLOUD_STATUS.SYNC_OVERDUE_SUBLINE')
  })

  it('kein Cloud-Banner ausserhalb Tier 3 (showsCloudSyncStatus=false)', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      showsCloudSyncStatus: false,
      tokenLevel: 'crit',
      tokenRemainingSec: -60,
      cloudUnreachable: true,
      syncLevel: 'crit',
      syncAgeSec: null,
    })
    expect(banner).toBeNull()
  })

  it('client-offline gilt auch ausserhalb Tier 3 (Edge nicht erreichbar)', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      showsCloudSyncStatus: false,
      connectionStatus: 'error',
    })
    expect(banner?.id).toBe('client-offline')
  })

  it('connect-offline ueberschreibt client-offline bei aktivem Offline-Cache', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      connectionStatus: 'error',
      offlineCacheActive: true,
    })
    expect(banner?.id).toBe('connect-offline')
    expect(banner?.level).toBe('warn')
    // Ohne ausstehende Outbox-Einträge: reiner TSE-/Bargeld-Hinweis, kein Zähler.
    expect(banner?.sublineKey).toBe('CLOUD_STATUS.CONNECT_OFFLINE_SUBLINE')
    expect(banner?.sublineParams).toBeUndefined()
  })

  it('connect-offline zeigt den Outbox-Zähler bei ausstehenden Einträgen', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      connectionStatus: 'disconnected',
      offlineCacheActive: true,
      outboxPendingCount: 3,
    })
    expect(banner?.id).toBe('connect-offline')
    expect(banner?.sublineKey).toBe('CLOUD_STATUS.CONNECT_OFFLINE_SUBLINE_PENDING')
    expect(banner?.sublineParams).toEqual({ count: 3 })
  })
})

describe('selectActiveBanner — Notfall-Modus (w35)', () => {
  it('zeigt den Notfall-Banner mit Beenden-Aktion, wenn sonst alles ruhig ist', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      emergencyOverrideActive: true,
      emergencyOverrideSinceMin: 12,
    })

    expect(banner?.id).toBe('emergency-override-active')
    expect(banner?.action?.kind).toBe('end-emergency-override')
    expect(banner?.sublineParams).toEqual({ minutes: 12 })
  })

  // Der Notfall-Modus ueberlebt den Ausfall (Reconcile laesst das Flag bei
  // offenen Konflikten stehen) — genau dann ist er der einzig verbliebene
  // Banner und traegt die eigentliche Aussage: nicht abgeglichene Aenderungen.
  it('schlaegt sync-stale, weil das nur ein Symptom desselben Ausfalls ist', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      emergencyOverrideActive: true,
      syncLevel: 'crit',
      syncAgeSec: 3600,
    })

    expect(banner?.id).toBe('emergency-override-active')
  })

  // cloud-unreachable traegt die activate-offline-mode-Aktion, ohne die
  // Bestellungen blockiert bleiben — die darf nicht verdeckt werden.
  it('weicht cloud-unreachable, tokenexpired und Re-Pairing', () => {
    const withEmergency = { ...healthy(), emergencyOverrideActive: true }

    expect(selectActiveBanner({ ...withEmergency, cloudUnreachable: true })?.id).toBe('cloud-unreachable')
    expect(selectActiveBanner({ ...withEmergency, tokenLevel: 'crit', tokenRemainingSec: 0 })?.id).toBe('token-expired')
    expect(selectActiveBanner({ ...withEmergency, cloudNeedsRePairing: true })?.id).toBe('re-pairing-required')
  })

  // Der Zustand ist ein Administrations-Detail mit RBAC-pflichtiger Aktion —
  // auf der Kasse waere er dauerhaftes Rauschen ohne Handlungsmoeglichkeit und
  // wuerde dort ausserdem sync-stale verdraengen.
  it('erscheint nicht, wenn der Host ihn nicht freischaltet (POS)', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      showEmergencyOverride: false,
      emergencyOverrideActive: true,
      syncLevel: 'warn',
      syncAgeSec: 600,
    })

    expect(banner?.id).toBe('sync-stale')
  })

  it('erscheint nicht ausserhalb von Tier 3', () => {
    const banner = selectActiveBanner({
      ...healthy(),
      showsCloudSyncStatus: false,
      emergencyOverrideActive: true,
    })

    expect(banner).toBeNull()
  })

  it('laesst die Subline-Params weg, wenn die Dauer unbekannt ist', () => {
    const banner = selectActiveBanner({ ...healthy(), emergencyOverrideActive: true })

    expect(banner?.sublineParams).toBeUndefined()
  })
})

describe('selectActiveBanner — Mandant gesperrt', () => {
  it('schlägt jede Verbindungsmeldung (höchste Gewichtung)', () => {
    const banner = selectActiveBanner({ ...healthy(), tenantSuspended: true, cloudUnreachable: true })
    expect(banner?.id).toBe('tenant-suspended')
  })

  it('ARCHIVED nennt den Abschluss nicht als Ausweg', () => {
    const banner = selectActiveBanner({ ...healthy(), tenantSuspended: true, tenantStatus: 'ARCHIVED' })
    expect(banner?.sublineKey).toBe('CLOUD_STATUS.TENANT_SUSPENDED_SUBLINE_ARCHIVED')
  })
})

describe('tenantSuspensionShown (#1401)', () => {
  it('zeigt die Sperre im Tier cloud-direct', () => {
    expect(tenantSuspensionShown('cloud-direct')).toBe(true)
  })

  it('zeigt die Sperre auch im Tier edge-with-cloud, weil der Edge sie aus seinem Pull meldet', () => {
    expect(tenantSuspensionShown('edge-with-cloud')).toBe(true)
  })

  it('zeigt sie weder standalone noch bei unbekanntem Tier', () => {
    expect(tenantSuspensionShown('standalone')).toBe(false)
    expect(tenantSuspensionShown('unknown')).toBe(false)
  })
})

describe('Re-Pairing-Texte (i18n)', () => {
  const root = resolve(__dirname, '../../../../../..')
  const KEYS = ['REPAIRING_REASON_EDGE_REVOKED', 'REPAIRING_REASON_TOKEN_EXPIRED', 'REPAIRING_REASON_UNAUTHORIZED']
  const files = ['admin', 'pos'].flatMap(app =>
    ['de', 'en', 'tr'].map(lang => `apps/${app}-client/src/assets/i18n/${lang}.json`),
  )

  it.each(files)('%s trägt alle Gründe mit Text', file => {
    const status = JSON.parse(readFileSync(resolve(root, file), 'utf8')).CLOUD_STATUS as Record<string, string>
    for (const key of KEYS) expect(status[key]?.length ?? 0).toBeGreaterThan(30)
  })
})
