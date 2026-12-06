/**
 * Abschlusskette nach „Bestellen" → Im Haus/Außer Haus (core#1069): Pager, Tisch, Fertigungszeit im selben Raster.
 * Eine Erstnutzerin bemerkte den Wechsel von der Pager- zur Tischwahl nicht — beide Raster zeigen nur Zahlen. Der
 * Schrittkopf über dem Raster nennt deshalb die ganze Folge samt schon gewählter Werte.
 */
export type ClosingStep = 'pager' | 'table' | 'time'

export interface ClosingStepView {
  key: ClosingStep
  label: string
  state: 'done' | 'current' | 'next'
  /** Gewählter Wert eines erledigten Schritts („Pager 7"); `null` heißt übersprungen. */
  value: string | null
}

/** Beschriftung je Schritt in der Sprache des Geräts; die Funktionen selbst bleiben frei von festen Texten (core#1598). */
export type ClosingStepLabels = Record<ClosingStep, string>

/**
 * Die Folge, wie die Kasse sie durchläuft: Die Tischwahl fragt jede Filiale mit aktiven Tischen, mit oder ohne Pager
 * (core#1308), die Fertigungszeit fragt nur Außer Haus (#343). Eine Nachbestellung bringt ihren Tisch
 * mit (`tablePreset`, core#1140): Dann fragt die Kette ihn nicht.
 */
export function closingSteps(options: {
  showPagers: boolean
  showTables: boolean
  takeOut: boolean
  tablePreset?: boolean
}): ClosingStep[] {
  const steps: ClosingStep[] = []
  if (options.showPagers) steps.push('pager')
  if (options.showTables && !options.tablePreset) steps.push('table')
  if (options.takeOut) steps.push('time')
  return steps
}

export function closingStepViews(
  steps: readonly ClosingStep[],
  current: ClosingStep | null,
  chosen: { pager?: number | null; table?: string | null },
  labels: ClosingStepLabels,
): ClosingStepView[] {
  const at = current ? steps.indexOf(current) : -1
  if (at < 0) return []
  return steps.map((key, index) => ({
    key,
    label: labels[key],
    state: index < at ? 'done' : index === at ? 'current' : 'next',
    value: index < at ? chosenValue(key, chosen, labels) : null,
  }))
}

function chosenValue(
  key: ClosingStep,
  chosen: { pager?: number | null; table?: string | null },
  labels: ClosingStepLabels,
): string | null {
  if (key === 'pager' && chosen.pager != null) return `${labels.pager} ${chosen.pager}`
  if (key === 'table' && chosen.table) return `${labels.table} ${chosen.table}`
  return null
}
