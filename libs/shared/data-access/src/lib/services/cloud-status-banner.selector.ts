/**
 * Priorisierte Auswahl EINES Cloud-Status-Banners.
 *
 * Statt mehrerer gleichzeitig gestapelter Banner (Offline, Re-Pairing, Sync-Alter,
 * Token-Ablauf …) wird genau der Zustand mit der hoechsten Gewichtung angezeigt.
 * Die Leiter bildet die Kausalitaet ab: eine Wurzelursache (kein Edge-Kontakt →
 * Re-Pairing noetig → Token abgelaufen → Cloud nicht erreichbar) unterdrueckt die
 * nachgelagerten Symptome (Sync-Alter).
 *
 * Diese Funktion ist bewusst PURE (kein DI, keine Signals) — der
 * `CloudStatusBannerService` wrappt sie in ein `computed()`. So ist die gesamte
 * Prioritaetslogik ohne Angular-TestBed unit-testbar.
 */

/** Phosphor-Bold-Icons des Banners — die Namen stehen in der Registry von `@panary/shared/ui-common`. */
export type CloudBannerIcon = 'lock' | 'wifi-slash' | 'cloud-slash' | 'cloud-arrow-up' | 'key' | 'warning-octagon'

export type CloudBannerLevel = 'crit' | 'warn' | 'info'
export type CloudBannerActionKind = 'reload' | 'activate-offline-mode' | 'end-emergency-override'

export interface CloudBannerAction {
  kind: CloudBannerActionKind
  /** i18n-Key des Button-Labels. */
  labelKey: string
}

export interface CloudBanner {
  /** Stabile ID des Banner-Zustands (fuer trackBy / Tests). */
  id: string
  level: CloudBannerLevel
  /** Phosphor-Bold-Icon; Namen müssen in der Registry von `@panary/shared/ui-common` stehen (das Banner typprüft). */
  icon: CloudBannerIcon
  /** i18n-Key der Hauptnachricht. */
  messageKey: string
  params?: Record<string, string | number>
  /** Optionale zweite Zeile (Erklaerung). */
  sublineKey?: string
  sublineParams?: Record<string, string | number>
  /** Optionale Handlungsaktion (Reload bzw. Offline-Modus aktivieren). */
  action?: CloudBannerAction
}

/** Flacher Eingabe-State — gespeist aus den `ConnectionService`-Signals. */
export interface CloudStatusState {
  // Client ↔ Edge (WebSocket)
  connectionStatus: 'disconnected' | 'connecting' | 'connected' | 'authenticated' | 'error'
  /** Connect-Tier: Offline-Cache aktiv → der POS arbeitet offline weiter (Cache + Outbox). */
  offlineCacheActive?: boolean
  /** Anzahl noch ausstehender Outbox-Einträge (offline erzeugte Mutationen). */
  outboxPendingCount?: number
  // Tier-3-Gate (Edge mit Cloud-Sync)
  showsCloudSyncStatus: boolean
  // Edge ↔ Cloud
  cloudNeedsRePairing: boolean
  cloudTokenErrorReason: string | null
  tokenLevel: 'ok' | 'warn' | 'crit'
  tokenRemainingSec: number | null
  syncLevel: 'ok' | 'warn' | 'crit'
  syncAgeSec: number | null
  cloudUnreachable: boolean
  offlineModeActive: boolean
  offlineModeRemainingMin: number
  lastCloudContactAgeMin: number | null
  /** Notfall-Modus aktiv: lokale Drucker-Patches werden angenommen (ADR 0001). */
  emergencyOverrideActive: boolean
  emergencyOverrideSinceMin: number | null
  /**
   * Host zeigt den Notfall-Banner an. Default-`false`-Semantik beim Aufrufer:
   * der Zustand ist ein Administrations-Detail mit einer RBAC-pflichtigen
   * Aktion — auf der Kasse waere er dauerhaftes Rauschen ohne
   * Handlungsmoeglichkeit und wuerde dort `sync-stale` verdraengen.
   */
  showEmergencyOverride?: boolean
  /** Cloud-direkt: Mandant gesperrt (`TENANT_SUSPENDED`). */
  tenantSuspended?: boolean
  tenantStatus?: string | null
}

/**
 * i18n-Key mit verständlichem Text zum Grund, den der Edge bei einem 401 speichert (`tokenErrorReason`). Unbekannte
 * Gründe haben keinen Text; dann zeigt der Banner den Rohcode (`REPAIRING_REASON`).
 */
const REPAIRING_REASON_KEYS: Readonly<Record<string, string>> = {
  'edge-revoked': 'CLOUD_STATUS.REPAIRING_REASON_EDGE_REVOKED',
  'token-expired': 'CLOUD_STATUS.REPAIRING_REASON_TOKEN_EXPIRED',
  unauthorized: 'CLOUD_STATUS.REPAIRING_REASON_UNAUTHORIZED',
}
const rePairingReasonKey = (reason: string | null): string | undefined =>
  reason ? REPAIRING_REASON_KEYS[reason] : undefined

/**
 * Waehlt den hoechstpriorisierten aktiven Banner.
 * Reihenfolge = Gewichtung (oben = hoechste). Erster Treffer gewinnt; kein
 * Treffer → `null` (kein Banner).
 */
export function selectActiveBanner(s: CloudStatusState): CloudBanner | null {
  // (w120) Mandant gesperrt — eine Verbindungsstörung erklärt den 403 nicht, und nur der
  //     Inhaber kann es lösen. Höchste Gewichtung.
  if (s.tenantSuspended) {
    return {
      id: 'tenant-suspended',
      level: 'crit',
      icon: 'lock',
      messageKey: 'CLOUD_STATUS.TENANT_SUSPENDED',
      sublineKey:
        s.tenantStatus === 'ARCHIVED'
          ? 'CLOUD_STATUS.TENANT_SUSPENDED_SUBLINE_ARCHIVED'
          : 'CLOUD_STATUS.TENANT_SUSPENDED_SUBLINE',
    }
  }

  // 0. (w110) Connect-Tier offline MIT aktivem Offline-Cache — der POS arbeitet
  //    weiter (Cache + Outbox). Andere Botschaft als das generische client-offline:
  //    kein Reload, sondern Bargeld-/Nachreich-Hinweis.
  if (s.offlineCacheActive && (s.connectionStatus === 'disconnected' || s.connectionStatus === 'error')) {
    const pending = s.outboxPendingCount ?? 0
    return {
      id: 'connect-offline',
      level: 'warn',
      icon: 'wifi-slash',
      messageKey: 'CLOUD_STATUS.CONNECT_OFFLINE',
      // Mit ausstehenden Bestellungen den Zähler zeigen; sonst der reine TSE-/Bargeld-Hinweis.
      sublineKey: pending > 0 ? 'CLOUD_STATUS.CONNECT_OFFLINE_SUBLINE_PENDING' : 'CLOUD_STATUS.CONNECT_OFFLINE_SUBLINE',
      ...(pending > 0 ? { sublineParams: { count: pending } } : {}),
    }
  }

  // 1. (w100) Client offline — Edge nicht erreichbar. Unterdrueckt alle
  //    Cloud-Aussagen (deren /health-State ist dann ohnehin veraltet).
  if (s.connectionStatus === 'disconnected' || s.connectionStatus === 'error') {
    return {
      id: 'client-offline',
      level: 'crit',
      icon: 'wifi-slash',
      messageKey: 'CLOUD_STATUS.CLIENT_OFFLINE',
      action: { kind: 'reload', labelKey: 'CLOUD_STATUS.RELOAD' },
    }
  }

  // 2. (w90) Re-Pairing erforderlich — Cloud hat den Edge-Token abgelehnt. Bewusst VOR dem Tier-3-Gate: Nach dem 401
  //    steht die Verbindung auf `disconnected`, der Edge meldet dann `systemMode: standalone`, und
  //    `showsCloudSyncStatus` ist `false` (core#1701). Die übrigen Cloud-Banner bleiben dort stumm, denn ohne
  //    Verbindung gibt es weder Sync-Alter noch Token-Ablauf zu melden.
  if (s.cloudNeedsRePairing) {
    const reasonKey = rePairingReasonKey(s.cloudTokenErrorReason)
    return {
      id: 're-pairing-required',
      level: 'crit',
      icon: 'cloud-slash',
      messageKey: 'CLOUD_STATUS.REPAIRING_REQUIRED',
      ...(reasonKey
        ? { sublineKey: reasonKey }
        : s.cloudTokenErrorReason
          ? { sublineKey: 'CLOUD_STATUS.REPAIRING_REASON', sublineParams: { reason: s.cloudTokenErrorReason } }
          : {}),
    }
  }

  // Cloud-Banner (3–8) nur in Tier 3 (Edge mit Cloud-Sync).
  if (s.showsCloudSyncStatus) {
    // 3. (w80) Offline-Modus aktiv — vom Operator bewusst gesetzt; der Countdown
    //    darf nicht vom Symptom (Token/Unreachable) verdeckt werden.
    if (s.offlineModeActive) {
      return {
        id: 'offline-mode-active',
        level: 'warn',
        icon: 'cloud-slash',
        messageKey: 'CLOUD_STATUS.OFFLINE_MODE_ACTIVE',
        sublineKey: 'CLOUD_STATUS.OFFLINE_MODE_ACTIVE_SUBLINE',
        sublineParams: { minutes: s.offlineModeRemainingMin },
      }
    }

    // 4. (w70) Token abgelaufen — Re-Pairing noetig (Pairing evtl. noch 'connected').
    if (s.tokenLevel === 'crit' && s.tokenRemainingSec !== null && s.tokenRemainingSec <= 0) {
      return {
        id: 'token-expired',
        level: 'crit',
        icon: 'key',
        messageKey: 'CLOUD_STATUS.TOKEN_EXPIRED',
      }
    }

    // 5. (w60) Cloud nicht erreichbar — Bestellungen blockiert, Offline-Modus moeglich.
    if (s.cloudUnreachable) {
      return {
        id: 'cloud-unreachable',
        level: 'crit',
        icon: 'cloud-slash',
        messageKey: 'CLOUD_STATUS.CLOUD_UNREACHABLE',
        sublineKey: 'CLOUD_STATUS.ORDERS_BLOCKED',
        ...(s.lastCloudContactAgeMin !== null ? { sublineParams: { minutes: s.lastCloudContactAgeMin } } : {}),
        action: { kind: 'activate-offline-mode', labelKey: 'CLOUD_STATUS.ACTIVATE_OFFLINE_MODE' },
      }
    }

    // 6. (w40) Token laeuft bald ab — Vorlaufwarnung.
    if (s.tokenLevel === 'warn') {
      const minutes = s.tokenRemainingSec !== null ? Math.floor(s.tokenRemainingSec / 60) : 0
      const useHours = minutes >= 60
      return {
        id: 'token-expiring-soon',
        level: 'warn',
        icon: 'key',
        messageKey: useHours ? 'CLOUD_STATUS.TOKEN_EXPIRES_IN_HOURS' : 'CLOUD_STATUS.TOKEN_EXPIRES_IN_MINUTES',
        params: useHours ? { hours: Math.floor(minutes / 60) } : { minutes },
      }
    }

    // 6b. (w35) Notfall-Modus aktiv — der Edge nimmt lokale Drucker-Patches an,
    //     die noch nicht mit der Cloud abgeglichen sind (ADR 0001).
    //
    //     Bewusst UNTER den vier aktionspflichtigen Meldungen: `cloud-unreachable`
    //     (w60) traegt die `activate-offline-mode`-Aktion, ohne die Bestellungen
    //     blockiert bleiben — die duerfte dieser Banner nicht verdecken. Und ueber
    //     `sync-stale`, das nur ein Symptom desselben Ausfalls ist.
    //
    //     Die eigentliche Daueraussage ist ohnehin nicht die Ausfallwarnung,
    //     sondern „es liegen nicht abgeglichene lokale Aenderungen vor": dieser
    //     Zustand ueberlebt den Ausfall, weil der Reconcile das Flag bei offenen
    //     Konflikten stehen laesst. Dann ist er der einzig verbliebene Banner.
    if (s.emergencyOverrideActive && s.showEmergencyOverride) {
      return {
        id: 'emergency-override-active',
        level: 'warn',
        icon: 'warning-octagon',
        messageKey: 'CLOUD_STATUS.EMERGENCY_OVERRIDE_ACTIVE',
        sublineKey: 'CLOUD_STATUS.EMERGENCY_OVERRIDE_SUBLINE',
        ...(s.emergencyOverrideSinceMin !== null ? { sublineParams: { minutes: s.emergencyOverrideSinceMin } } : {}),
        action: { kind: 'end-emergency-override', labelKey: 'CLOUD_STATUS.END_EMERGENCY_MODE' },
      }
    }

    // 7./8. (w30/w20) Datenabgleich ueberfaellig — rein informativ (niedrigste
    //       Prioritaet).
    //
    //       `syncLevel` misst NICHT mehr das absolute Alter, sondern die
    //       Ueberfaelligkeit gegenueber dem naechsten vom Edge eingeplanten
    //       Abgleich (ConnectionService.syncStaleness). Damit erscheint dieser
    //       Banner in `scheduled`/`manual`/`disabled` nur noch dann, wenn
    //       tatsaechlich ein Termin gerissen wurde — vorher stand er dort
    //       dauerhaft, obwohl der Edge exakt nach Vorgabe lief.
    //
    //       Die Subline sagt genau das: nicht „alt", sondern „ueberfaellig".
    //       Ohne sie liest sich eine Altersangabe wie ein Defekt, sobald der
    //       Betreiber einen bewusst seltenen Abgleich eingestellt hat.
    if (s.syncLevel === 'crit' || s.syncLevel === 'warn') {
      const level: CloudBannerLevel = s.syncLevel === 'crit' ? 'warn' : 'info'
      if (s.syncAgeSec === null) {
        return {
          id: 'sync-stale',
          level,
          icon: 'cloud-arrow-up',
          messageKey: 'CLOUD_STATUS.SYNC_NEVER',
          sublineKey: 'CLOUD_STATUS.SYNC_OVERDUE_SUBLINE',
        }
      }
      const minutes = Math.floor(s.syncAgeSec / 60)
      const useHours = minutes >= 60
      return {
        id: 'sync-stale',
        level,
        icon: 'cloud-arrow-up',
        messageKey: useHours ? 'CLOUD_STATUS.SYNC_AGE_HOUR' : 'CLOUD_STATUS.SYNC_AGE_MIN',
        params: useHours ? { hours: Math.floor(minutes / 60) } : { minutes },
        sublineKey: 'CLOUD_STATUS.SYNC_OVERDUE_SUBLINE',
      }
    }
  }

  return null
}

/**
 * In welchem Tier der Sperr-Banner erscheint (#1401): überall, wo eine Cloud die Sperre melden kann —
 * `cloud-direct` direkt, `edge-with-cloud` über den Pull des Edge. `standalone` hat keine Cloud.
 */
export function tenantSuspensionShown(tier: 'cloud-direct' | 'standalone' | 'edge-with-cloud' | 'unknown'): boolean {
  return tier === 'cloud-direct' || tier === 'edge-with-cloud'
}
