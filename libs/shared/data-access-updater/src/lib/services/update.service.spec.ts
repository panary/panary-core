import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  UPDATE_CHECK_TIMEOUT_MS,
  UPDATE_DOWNLOAD_TIMEOUT_MS,
  UPDATE_ERROR_ATTENTION_MS,
  UpdateService,
} from './update.service'

const checkMock = vi.fn()
const relaunchMock = vi.fn()
vi.mock('@tauri-apps/plugin-updater', () => ({ check: (options: unknown) => checkMock(options) }))
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: () => relaunchMock() }))

const g = globalThis as unknown as { window?: unknown; localStorage?: unknown }

function installTauri(version = '26.12.5', diagnose: () => Promise<unknown> = () => Promise.reject(new Error('aus'))) {
  const invoke = vi.fn((cmd: string) => (cmd === 'diagnose_update_endpoint' ? diagnose() : Promise.resolve(version)))
  g.window = { __TAURI_INTERNALS__: {}, __TAURI__: { core: { invoke } } }
  return invoke
}

function installStorage() {
  const store = new Map<string, string>()
  g.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  }
  return store
}

describe('UpdateService', () => {
  beforeEach(() => {
    checkMock.mockReset()
    relaunchMock.mockReset()
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    installStorage()
  })

  afterEach(() => {
    delete g.window
    delete g.localStorage
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('sollte initial kein Update anzeigen', () => {
    const service = new UpdateService()
    expect(service.hasUpdate()).toBe(false)
    expect(service.updateAvailable()).toBeNull()
    expect(service.isChecking()).toBe(false)
    expect(service.isDownloading()).toBe(false)
    expect(service.downloadProgress()).toBe(0)
    expect(service.lastResult()).toBeNull()
    expect(service.needsAttention()).toBe(false)
  })

  it('markiert den Browser-Modus als unsupported statt zu prüfen', async () => {
    const service = new UpdateService()
    service.startPeriodicCheck()
    expect(service.lastResult()).toBe('unsupported')
    expect(await service.checkForUpdate()).toBe('unsupported')
    expect(checkMock).not.toHaveBeenCalled()
    service.stopPeriodicCheck()
  })

  describe('in Tauri', () => {
    it('meldet "aktuell" und merkt sich den erfolgreichen Zeitpunkt', async () => {
      const invoke = installTauri()
      checkMock.mockResolvedValue(null)
      const service = new UpdateService()

      expect(await service.checkForUpdate()).toBe('up-to-date')

      expect(service.lastResult()).toBe('up-to-date')
      expect(service.lastError()).toBeNull()
      expect(service.lastCheckAt()).not.toBeNull()
      expect(service.lastSuccessfulCheckAt()).toBe(service.lastCheckAt())
      expect(service.hasUpdate()).toBe(false)
      expect(service.needsAttention()).toBe(false)
      expect(invoke).toHaveBeenCalledWith('plugin:app|version')
      await vi.waitFor(() => expect(service.installedVersion()).toBe('26.12.5'))
      expect(new UpdateService().lastSuccessfulCheckAt()).toBe(service.lastSuccessfulCheckAt())
    })

    it('meldet ein gefundenes Update und ruft check mit Timeout auf', async () => {
      installTauri()
      checkMock.mockResolvedValue({ version: '26.12.6', date: '2026-12-10', body: null })
      const service = new UpdateService()

      expect(await service.checkForUpdate()).toBe('update-available')

      expect(checkMock).toHaveBeenCalledWith({ timeout: UPDATE_CHECK_TIMEOUT_MS })
      expect(service.updateAvailable()).toEqual({ version: '26.12.6', date: '2026-12-10', body: undefined })
      expect(service.lastResult()).toBe('update-available')
      expect(service.needsAttention()).toBe(true)
    })

    it('hält einen Fehler fest, gibt isChecking frei und lässt die nächste Prüfung zu', async () => {
      installTauri()
      checkMock.mockRejectedValueOnce('error sending request for url (https://github.com/x)')
      const service = new UpdateService()

      expect(await service.checkForUpdate()).toBe('error')

      expect(service.isChecking()).toBe(false)
      expect(service.lastResult()).toBe('error')
      expect(service.lastError()).toEqual({
        phase: 'check',
        kind: 'network',
        message: 'error sending request for url (https://github.com/x)',
      })
      expect(service.lastSuccessfulCheckAt()).toBeNull()

      checkMock.mockResolvedValueOnce(null)
      expect(await service.checkForUpdate()).toBe('up-to-date')
      expect(service.lastError()).toBeNull()
    })

    describe('Ursache eines Netzwerkfehlers', () => {
      const DNS_CHAIN = {
        ok: false,
        status: null,
        chain: ['error sending request for url (https://github.com/x)', 'client error (Connect)', 'dns error'],
      }

      it('ruft den Befehl bei network genau einmal auf und trägt Ursache und Kette ein', async () => {
        const invoke = installTauri('26.12.5', () => Promise.resolve(DNS_CHAIN))
        checkMock.mockRejectedValue('error sending request for url (https://github.com/x)')
        const service = new UpdateService()

        expect(await service.checkForUpdate()).toBe('error')

        await vi.waitFor(() => expect(service.lastError()?.cause).toBe('dns'))
        expect(service.lastError()?.chain).toEqual(DNS_CHAIN.chain)
        expect(service.lastError()?.kind).toBe('network')
        expect(invoke.mock.calls.filter(([cmd]) => cmd === 'diagnose_update_endpoint')).toHaveLength(1)
      })

      it('ruft den Befehl bei anderen Fehlerklassen nicht auf', async () => {
        const invoke = installTauri('26.12.5', () => Promise.resolve(DNS_CHAIN))
        checkMock.mockRejectedValue('The signature verification failed')
        const service = new UpdateService()

        await service.checkForUpdate()
        await Promise.resolve()

        expect(invoke.mock.calls.some(([cmd]) => cmd === 'diagnose_update_endpoint')).toBe(false)
        expect(service.lastError()?.cause).toBeUndefined()
      })

      it('bleibt bei „Netzwerk“, wenn der Befehl selbst scheitert, und meldet das Ergebnis trotzdem', async () => {
        const invoke = installTauri('26.12.5', () => Promise.reject(new Error('Command not found')))
        checkMock.mockRejectedValue('error sending request')
        const service = new UpdateService()

        expect(await service.checkForUpdate()).toBe('error')
        await vi.waitFor(() => expect(invoke.mock.calls.some(([cmd]) => cmd === 'diagnose_update_endpoint')).toBe(true))
        await vi.waitFor(() => expect(console.warn).toHaveBeenCalled())

        expect(service.lastError()).toEqual({ phase: 'check', kind: 'network', message: 'error sending request' })
      })

      it('überschreibt keinen neueren Zustand mit einer verspäteten Antwort', async () => {
        let answer: (value: unknown) => void = () => undefined
        installTauri('26.12.5', () => new Promise(resolve => (answer = resolve)))
        checkMock.mockRejectedValueOnce('error sending request')
        const service = new UpdateService()
        await service.checkForUpdate()

        checkMock.mockResolvedValueOnce(null)
        await service.checkForUpdate()
        answer(DNS_CHAIN)
        await Promise.resolve()
        await Promise.resolve()

        expect(service.lastResult()).toBe('up-to-date')
        expect(service.lastError()).toBeNull()
      })

      it('setzt keine Ursache, wenn der Endpoint beim Nachprüfen antwortet', async () => {
        const invoke = installTauri('26.12.5', () => Promise.resolve({ ok: true, status: 200, chain: [] }))
        checkMock.mockRejectedValue('error sending request')
        const service = new UpdateService()

        await service.checkForUpdate()
        await vi.waitFor(() => expect(invoke.mock.calls.some(([cmd]) => cmd === 'diagnose_update_endpoint')).toBe(true))
        await vi.waitFor(() => expect(console.info).toHaveBeenCalledWith(expect.stringContaining('erreichbar')))

        expect(service.lastError()?.cause).toBeUndefined()
        expect(service.lastError()?.kind).toBe('network')
      })

      it('verwirft eine Antwort ungültiger Form', async () => {
        installTauri('26.12.5', () => Promise.resolve({ chain: 'kaputt' }))
        checkMock.mockRejectedValue('error sending request')
        const service = new UpdateService()

        await service.checkForUpdate()
        await vi.waitFor(() => expect(service.lastError()?.kind).toBe('network'))
        await Promise.resolve()

        expect(service.lastError()?.cause).toBeUndefined()
      })
    })

    it('überspringt eine Prüfung, solange schon eine läuft', async () => {
      installTauri()
      let finish: (value: null) => void = () => undefined
      checkMock.mockReturnValue(new Promise(resolve => (finish = resolve)))
      const service = new UpdateService()

      const first = service.checkForUpdate()
      await vi.waitFor(() => expect(checkMock).toHaveBeenCalledTimes(1))
      expect(await service.checkForUpdate()).toBeNull()
      finish(null)
      expect(await first).toBe('up-to-date')
      expect(checkMock).toHaveBeenCalledTimes(1)
    })

    it('zeigt einen Fehler erst nach 24 h ohne Erfolg als Hinweis', async () => {
      installTauri()
      checkMock.mockRejectedValue('error sending request')
      const service = new UpdateService()
      service.lastSuccessfulCheckAt.set(new Date(Date.now() - 60 * 60 * 1000).toISOString())

      await service.checkForUpdate()
      expect(service.needsAttention()).toBe(false)

      service.lastSuccessfulCheckAt.set(new Date(Date.now() - UPDATE_ERROR_ATTENTION_MS - 1000).toISOString())
      expect(service.needsAttention()).toBe(true)

      service.lastSuccessfulCheckAt.set(null)
      expect(service.needsAttention()).toBe(true)
    })

    it('zeigt den Punkt auf einem durchlaufenden Terminal, sobald ein wiederholter Fehler die 24 h überschreitet', async () => {
      installTauri()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-01T08:00:00Z'))
      const service = new UpdateService()
      checkMock.mockResolvedValueOnce(null)
      await service.checkForUpdate()

      vi.setSystemTime(new Date('2026-12-01T09:00:00Z'))
      checkMock.mockRejectedValue('error sending request')
      await service.checkForUpdate()
      expect(service.needsAttention()).toBe(false)

      // Nächste Prüfung mehr als 24 h nach dem letzten Erfolg, ohne dass lastSuccessfulCheckAt angefasst wird.
      vi.setSystemTime(new Date('2026-12-02T09:30:00Z'))
      await service.checkForUpdate()
      expect(service.needsAttention()).toBe(true)
    })

    describe('downloadAndInstall', () => {
      it('lädt mit Timeout, meldet den Fortschritt und startet neu', async () => {
        installTauri()
        const downloadAndInstall = vi.fn(async (onEvent: (event: unknown) => void) => {
          onEvent({ event: 'Started', data: { contentLength: 200 } })
          onEvent({ event: 'Progress', data: { chunkLength: 100 } })
        })
        checkMock.mockResolvedValue({ version: '26.12.6', downloadAndInstall })
        const service = new UpdateService()

        await service.downloadAndInstall()

        expect(checkMock).toHaveBeenCalledWith({ timeout: UPDATE_CHECK_TIMEOUT_MS })
        expect(downloadAndInstall).toHaveBeenCalledWith(expect.any(Function), { timeout: UPDATE_DOWNLOAD_TIMEOUT_MS })
        expect(service.downloadProgress()).toBe(50)
        expect(relaunchMock).toHaveBeenCalledTimes(1)
      })

      it('setzt bei einem Installationsfehler Phase install und gibt isDownloading frei', async () => {
        installTauri()
        const downloadAndInstall = vi.fn().mockRejectedValue('Zugriff verweigert. (os error 5)')
        checkMock.mockResolvedValue({ version: '26.12.6', downloadAndInstall })
        const service = new UpdateService()
        service.updateAvailable.set({ version: '26.12.6' })

        await service.downloadAndInstall()

        expect(service.isDownloading()).toBe(false)
        expect(service.downloadProgress()).toBe(0)
        expect(service.lastResult()).toBe('error')
        expect(service.lastError()).toEqual({
          phase: 'install',
          kind: 'install',
          message: 'Zugriff verweigert. (os error 5)',
        })
        expect(service.hasUpdate()).toBe(true)
        expect(relaunchMock).not.toHaveBeenCalled()
      })

      it('macht sichtbar, dass beim Installieren kein Update mehr gefunden wird', async () => {
        installTauri()
        checkMock.mockResolvedValue(null)
        const service = new UpdateService()
        service.updateAvailable.set({ version: '26.12.6' })

        await service.downloadAndInstall()

        expect(service.hasUpdate()).toBe(false)
        expect(service.lastResult()).toBe('up-to-date')
        expect(service.isDownloading()).toBe(false)
      })

      it('lässt eine periodische Prüfung während der Installation nicht dazwischenfunken', async () => {
        installTauri()
        let finish: () => void = () => undefined
        const downloadAndInstall = vi.fn(() => new Promise<void>(resolve => (finish = resolve)))
        checkMock.mockResolvedValue({ version: '26.12.6', downloadAndInstall })
        const service = new UpdateService()

        const install = service.downloadAndInstall()
        await vi.waitFor(() => expect(downloadAndInstall).toHaveBeenCalled())
        checkMock.mockClear()
        expect(await service.checkForUpdate()).toBeNull()
        expect(checkMock).not.toHaveBeenCalled()
        finish()
        await install
      })
    })
  })
})
