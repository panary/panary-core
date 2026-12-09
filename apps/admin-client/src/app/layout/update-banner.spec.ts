import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { TranslateModule } from '@ngx-translate/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { UpdateMonitorService } from '../core/update-monitor.service'
import { UpdateBannerComponent } from './update-banner'

/** Je Test ein eigener Monitor-Stub (testing.md §10): Aufrufe werden an dieser Instanz gezählt. */
async function render(visible: boolean, latestVersion: string | null = '26.11.17') {
  const monitor = {
    visible: signal(visible),
    latestVersion: signal(latestVersion),
    start: vi.fn(),
    dismiss: vi.fn(),
    reload: vi.fn(),
  }
  await TestBed.configureTestingModule({
    imports: [UpdateBannerComponent, TranslateModule.forRoot()],
    providers: [{ provide: UpdateMonitorService, useValue: monitor }],
  }).compileComponents()
  const fixture = TestBed.createComponent(UpdateBannerComponent)
  await fixture.whenStable()
  fixture.detectChanges()
  const el = fixture.nativeElement as HTMLElement
  return { monitor, fixture, el, banner: () => el.querySelector('[data-testid="update-banner"]') }
}

afterEach(() => {
  TestBed.resetTestingModule()
})

describe('UpdateBannerComponent', () => {
  it('startet die Überwachung beim Anlegen', async () => {
    const { monitor } = await render(false)
    expect(monitor.start).toHaveBeenCalledTimes(1)
  })

  it('zeigt nichts, solange der Monitor keinen Hinweis meldet', async () => {
    const { banner } = await render(false)
    expect(banner()).toBeNull()
  })

  it('zeigt den Hinweis mit der gemeldeten Version und beiden Knöpfen', async () => {
    const { banner, el } = await render(true, '26.11.17')
    expect(banner()).not.toBeNull()
    const buttons = Array.from(el.querySelectorAll('button'))
    expect(buttons).toHaveLength(2)
  })

  it('ist eine weiße Pille mit dünnem grünem Rand und schwarzem Knopf, in beiden Themes gleich (core#1609, core#1615)', async () => {
    const { banner, el } = await render(true)
    const pill = banner() as HTMLElement
    expect(['bg-white', 'border', 'border-green-200', 'text-gray-900'].map(c => pill.classList.contains(c))).toEqual([
      true,
      true,
      true,
      true,
    ])
    // Rand wie der Toast im cloud-NotificationCenter: 1 px in green-200, nicht mehr 2 px in green-600.
    expect(['border-2', 'border-green-600'].map(c => pill.classList.contains(c))).toEqual([false, false])
    // Flacher als zuvor: 8 px Innenabstand oben und unten statt 12 px (cloud-Pille ebenso).
    expect(['py-2', 'py-3'].map(c => pill.classList.contains(c))).toEqual([true, false])
    const text = pill.querySelector('p') as HTMLElement
    expect([text.classList.contains('font-normal'), text.classList.contains('font-semibold')]).toEqual([true, false])
    // Pixelgleich mit cloud: Standardpalette statt Theme-Tokens, keine dark:-Varianten, keine Deckkraft-Modifier.
    const alles = Array.from(el.querySelectorAll('[class]')).flatMap(n => Array.from(n.classList))
    expect(alles.filter(c => /^dark:|accent|surface|^text-ink|^bg-ink|^(bg|text|border)-.*\/\d+$/.test(c))).toEqual([])
    const icons = el.querySelectorAll('app-icon')
    expect(icons).toHaveLength(2)
    expect(icons[0].classList.contains('text-green-700')).toBe(true)
    const wrapper = pill.parentElement as HTMLElement
    expect(['bottom-4', 'z-[1000]', 'w-[92vw]'].map(c => wrapper.classList.contains(c))).toEqual([true, true, true])
    const [reload, later] = Array.from(el.querySelectorAll('button'))
    expect(reload.querySelector('app-icon')).not.toBeNull()
    expect(['bg-gray-900', 'text-white', 'hover:bg-gray-800'].map(c => reload.classList.contains(c))).toEqual([
      true,
      true,
      true,
    ])
    expect(later.classList.contains('text-gray-700')).toBe(true)
  })

  it('„Neu laden“ ruft reload, „Später“ ruft dismiss', async () => {
    const { monitor, el } = await render(true)
    const [reload, later] = Array.from(el.querySelectorAll('button'))
    reload.click()
    expect(monitor.reload).toHaveBeenCalledTimes(1)
    expect(monitor.dismiss).not.toHaveBeenCalled()
    later.click()
    expect(monitor.dismiss).toHaveBeenCalledTimes(1)
  })

  it('blendet den Hinweis aus, sobald der Monitor ihn zurücknimmt', async () => {
    const { monitor, fixture, banner } = await render(true)
    expect(banner()).not.toBeNull()
    monitor.visible.set(false)
    fixture.detectChanges()
    expect(banner()).toBeNull()
  })
})
