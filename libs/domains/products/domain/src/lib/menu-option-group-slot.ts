/**
 * Platz, in dem die Kasse die Wahl einer Auswahlgruppe bucht: `side` (Beilage), `drink` (Getränk) oder `null`
 * für alles andere, das als Modifier läuft (Soßen, Extras). Die Zuordnung hängt allein am Gruppennamen.
 *
 * Bildet `selectOptionGroupItem` der Kasse exakt nach: `beilage`/`side` und `getränk`/`drink`, ohne `getraenk`.
 * `roleFromGroupName` erkennt zusätzlich `getraenk`; die beiden anzugleichen würde Gruppen vom Extra in den
 * Getränke-Platz verschieben und ist eine eigene Entscheidung (core#1455).
 */
export type MenuOptionGroupSlot = 'side' | 'drink'

export function menuOptionGroupSlot(groupName: string | null | undefined): MenuOptionGroupSlot | null {
  const name = (groupName || '').toLowerCase()
  if (name.includes('beilage') || name.includes('side')) return 'side'
  if (name.includes('getränk') || name.includes('drink')) return 'drink'
  return null
}

/**
 * Art einer Optionsgruppe: `side` (Beilage), `drink` (Getränk) oder `extra` (alles andere, läuft an der Kasse als
 * Modifier). Entspricht dem Feld `kind` an `optionGroupSchema`.
 */
export type MenuOptionGroupKind = 'side' | 'drink' | 'extra'

/**
 * Wirksame Art einer Gruppe: das Feld `kind`, wenn gesetzt, sonst die Erkennung am Namen (`menuOptionGroupSlot`,
 * `null` wird `extra`). Kasse und Steuerprüfung gehen beide hierüber, damit sie dieselbe Gruppe gleich lesen
 * (ADR 0072, Entscheidung 3). Ein unbekannter Wert in `kind` (neuerer Stand, anderes System) zählt als nicht gesetzt.
 */
export function menuOptionGroupKind(
  group: { name?: string | null; kind?: string | null } | null | undefined,
): MenuOptionGroupKind {
  const kind = group?.kind
  if (kind === 'side' || kind === 'drink' || kind === 'extra') return kind
  return menuOptionGroupSlot(group?.name) ?? 'extra'
}
