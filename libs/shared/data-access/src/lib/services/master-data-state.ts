/**
 * Beleg, dass der Stammdatenbestand des Servers vollständig ist. `stamp` ändert sich mit jedem neuen Bootstrap der
 * Edge, so fällt auch ein Lauf auf, der ganz zwischen zwei Abfragen liegt.
 */
export interface MasterDataState {
  readonly stamp: string | null
}

/**
 * Liest den Beleg aus der `/health`-Antwort (core#1721). `null` heißt unvollständig oder unbekannt, auch bei einer
 * Edge, die das Feld noch nicht kennt. Die Cloud hat keinen Bootstrap, ihr Bestand ist nie halb gefüllt.
 */
export function parseMasterDataState(health: unknown): MasterDataState | null {
  const data = health as {
    systemMode?: unknown
    masterData?: { complete?: unknown; bootstrapStartedAt?: unknown }
  } | null
  if (data?.systemMode === 'cloud') return { stamp: null }
  if (data?.masterData?.complete !== true) return null
  const startedAt = data.masterData.bootstrapStartedAt
  return { stamp: typeof startedAt === 'string' ? startedAt : null }
}
