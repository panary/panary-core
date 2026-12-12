/**
 * Adresse der Health-Prüfung für die Karte „Edge Server“ (Einstellungen → Info).
 *
 * Die Karte fragte früher fest `http://localhost:3030/health` ab. Das trifft nur den Edge auf demselben Gerät mit
 * Standardport; in der Sandbox (Edge auf 13030) und bei jeder Kasse, deren Edge auf einem anderen Host läuft,
 * meldete sie „Nicht erreichbar“, obwohl der Edge antwortete (panary/panary-core#1649).
 *
 * Reihenfolge wie bei `resolveEdgeBaseUrl` (Bon-Druck) und `ConnectionService.createSocket`: `serverUrl` der
 * gekoppelten Gerätekonfiguration, sonst die konfigurierte API-Adresse. Gibt `null` zurück, wenn keine brauchbare
 * Adresse vorliegt — dann gibt es nichts zu prüfen, und die Karte zeigt „Nicht erreichbar“ ohne Netzaufruf.
 */
export function edgeHealthUrl(
  deviceServerUrl: string | null | undefined,
  configuredApiUrl: string | null | undefined,
): string | null {
  const raw = deviceServerUrl?.trim() || configuredApiUrl?.trim()
  if (!raw) return null
  try {
    return `${new URL(raw).origin}/health`
  } catch {
    return null
  }
}
