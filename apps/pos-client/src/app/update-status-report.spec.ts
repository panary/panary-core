import { describe, expect, it } from 'vitest'
import { addFormats, Ajv } from '@feathersjs/schema'
import { deviceUpdateStatusReportSchema } from '@panary/devices/domain'
import { buildUpdateStatusReport, type UpdateStatusSnapshot } from './update-status-report'

// Dieselbe Ajv-Konfiguration wie der Edge-Validator (`Value.Check` scheitert an `StringEnum`).
const ajv = addFormats(new Ajv({}), ['date-time'])
const validateReport = ajv.compile(deviceUpdateStatusReportSchema)

const NOW = new Date('2026-12-12T10:00:00.000Z')

const snapshot = (overrides: Partial<UpdateStatusSnapshot> = {}): UpdateStatusSnapshot => ({
  installedVersion: '26.12.9',
  lastCheckAt: '2026-12-12T09:30:00.000Z',
  lastResult: 'up-to-date',
  lastError: null,
  updateAvailable: null,
  ...overrides,
})

describe('buildUpdateStatusReport', () => {
  it('meldet eine erfolgreiche Prüfung ohne optionale Felder', () => {
    expect(buildUpdateStatusReport(snapshot(), '0.0.0', NOW)).toEqual({
      installedVersion: '26.12.9',
      lastCheckAt: '2026-12-12T09:30:00.000Z',
      result: 'up-to-date',
    })
  })

  it('nennt die verfügbare Version', () => {
    const report = buildUpdateStatusReport(
      snapshot({ lastResult: 'update-available', updateAvailable: { version: '26.12.10' } }),
      '0.0.0',
      NOW,
    )
    expect(report).toEqual({
      installedVersion: '26.12.9',
      lastCheckAt: '2026-12-12T09:30:00.000Z',
      result: 'update-available',
      availableVersion: '26.12.10',
    })
  })

  it('meldet Fehlerklasse, Phase und Meldung, nie Ursache oder Fehlerkette', () => {
    const report = buildUpdateStatusReport(
      snapshot({
        lastResult: 'error',
        lastError: {
          phase: 'check',
          kind: 'network',
          message: 'error sending request',
          cause: 'dns',
          chain: ['a', 'b'],
        } as never,
      }),
      '0.0.0',
      NOW,
    )
    expect(report).toEqual({
      installedVersion: '26.12.9',
      lastCheckAt: '2026-12-12T09:30:00.000Z',
      result: 'error',
      errorKind: 'network',
      errorPhase: 'check',
      errorMessage: 'error sending request',
    })
  })

  it('kürzt die Fehlermeldung auf 300 Zeichen', () => {
    const report = buildUpdateStatusReport(
      snapshot({ lastResult: 'error', lastError: { phase: 'install', kind: 'install', message: 'x'.repeat(500) } }),
      '0.0.0',
      NOW,
    )
    expect(report.errorMessage).toHaveLength(300)
  })

  it('lässt eine leere Fehlermeldung weg statt eine leere Zeichenkette zu senden', () => {
    const report = buildUpdateStatusReport(
      snapshot({ lastResult: 'error', lastError: { phase: 'check', kind: 'unknown', message: '' } }),
      '0.0.0',
      NOW,
    )
    expect(report).not.toHaveProperty('errorMessage')
    expect(report.errorKind).toBe('unknown')
  })

  it('macht aus einer unbekannten Fehlerklasse „unknown“', () => {
    const report = buildUpdateStatusReport(
      snapshot({
        lastResult: 'error',
        lastError: { phase: 'check', kind: 'neu-erfunden' as never, message: 'm' },
      }),
      '0.0.0',
      NOW,
    )
    expect(report.errorKind).toBe('unknown')
  })

  it('füllt außerhalb von Tauri Version, Zeitpunkt und Ergebnis auf', () => {
    const report = buildUpdateStatusReport(
      snapshot({ installedVersion: null, lastCheckAt: null, lastResult: null }),
      '26.12.9',
      NOW,
    )
    expect(report).toEqual({
      installedVersion: '26.12.9',
      lastCheckAt: '2026-12-12T10:00:00.000Z',
      result: 'unsupported',
    })
  })

  it('hält die Versionsgrenze von 32 Zeichen ein', () => {
    const report = buildUpdateStatusReport(
      snapshot({ installedVersion: 'v'.repeat(40), updateAvailable: { version: 'w'.repeat(40) } }),
      '0.0.0',
      NOW,
    )
    expect(report.installedVersion).toHaveLength(32)
    expect(report.availableVersion).toHaveLength(32)
  })

  it('erzeugt in jedem Zustand einen Satz, den das Vertragsschema annimmt', () => {
    const snapshots = [
      snapshot(),
      snapshot({ lastResult: 'update-available', updateAvailable: { version: '26.12.10' } }),
      snapshot({ lastResult: 'error', lastError: { phase: 'install', kind: 'signature', message: 'bad' } }),
      snapshot({ installedVersion: null, lastCheckAt: null, lastResult: null }),
    ]
    for (const s of snapshots) {
      const report = buildUpdateStatusReport(s, '26.12.9', NOW)
      expect(validateReport(report), JSON.stringify(validateReport.errors)).toBe(true)
    }
  })
})
