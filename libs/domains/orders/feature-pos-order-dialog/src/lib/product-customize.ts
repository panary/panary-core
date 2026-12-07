import type { OrderLineItem } from '@panary/orders/data-access'
import type { ProductSchema } from '@panary/products/domain'

/**
 * Anpassen-Panel des Bestelldialogs (#639): Zutaten abwählen, Extras hinzufügen.
 *
 * Reine Funktionen ohne Angular — der Dialog mutiert die Bestellzeile, diese Datei
 * liest sie aus und liefert das View-Model. Die OHNE-Funktionstaste ist entfallen:
 * Zutaten werden abgewählt, Extras nur hinzugefügt und per Minus wieder entfernt.
 */

type IngredientReference = OrderLineItem['ingredientReferences'][number]
type RecipeReference = OrderLineItem['recipeReferences'][number]

/** Was `toggleIngredientRemoval` zum Abwählen braucht — Zutat und ganze Rezeptur haben dieselbe Form (#1626). */
export type RemovableReference = Pick<IngredientReference, 'externalId' | 'ingredientName' | 'priceAdjustment'>

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Präfix des Modifiers, der eine abgewählte Zutat kennzeichnet (`docs/domains/modifier-ohne-marker.md`). */
export const REMOVED_INGREDIENT_PREFIX = 'Ohne '

/**
 * Gruppe „Alle Extras" im Sheet (#1085): alle Modifier des Katalogs, die nicht schon in einer
 * Optionsgruppe des Produkts stehen. Ersetzt das frühere Extras-Raster mit ABBRUCH-Taste.
 */
export const ALL_MODIFIERS_GROUP_ID = 'all-modifiers'
/** Nur der Rückfallname im Modell: Das Panel erkennt die Gruppe an der ID und zeigt die übersetzte Überschrift. */
export const ALL_MODIFIERS_GROUP_NAME = 'Alle Extras'
/** Thema der Extras ohne Optionsgruppe — wie `_extraTopic` im Bestelldialog. */
export const EXTRA_TOPIC = 'Extras'

/** Für wie viele Stück einer Zeile gilt eine Anpassung im Panel (#699)? */
export type CustomizeScope = 'one' | 'all'

export interface CustomizeIngredient {
  externalId: string
  name: string
  /** Vorzeichenbehaftet, Abzug negativ — so pflegt ihn der Cloud-Zutaten-Dialog. */
  priceAdjustment: number
  removed: boolean
}

export interface CustomizeOption {
  productId: string
  name: string
  price: number
  amount: number
  /** Optionsgruppen zeigen jedes Produkt, buchen lässt sich nur ein Modifier (#273). */
  isModifier: boolean
}

export interface CustomizeGroup {
  id: string
  name: string
  minSelections: number
  /** `null` = unbegrenzt (`maxSelections: 0` im Katalog). */
  maxSelections: number | null
  selected: number
  /** Wie viele noch fehlen, bis `minSelections` erreicht ist. */
  missing: number
  full: boolean
  options: CustomizeOption[]
}

/**
 * Ein Teil der Zusammenfassung im Kopf des Panels. Strukturiert statt als fertiger Text, damit das Panel die
 * Wörter („ohne“, „2×“) in der Sprache des Geräts setzt (core#1585); Namen bleiben Katalogdaten.
 */
export interface CustomizeSummaryPart {
  kind: 'removed' | 'extra'
  name: string
  /** Bei `removed` immer 1, bei `extra` die gebuchte Menge. */
  amount: number
}

export interface CustomizeModel {
  name: string
  amount: number
  ingredients: CustomizeIngredient[]
  groups: CustomizeGroup[]
  /** Kurzform der Anpassungen in Anzeigereihenfolge, z. B. „ohne Ketchup · 2× Käse"; leer = nichts geändert. */
  summary: CustomizeSummaryPart[]
  canFinish: boolean
  /** Ist die Gruppe „Alle Extras" eingeblendet? */
  showingAllModifiers: boolean
  /** Weder abwählbare Zutaten noch Extras — das Sheet zeigt einen Leerzustand (#1085). */
  empty: boolean
}

/**
 * Spaltenzahl des Zutaten-Rasters im Anpassen-Panel (core#1584): bis vier Zutaten zwei Spalten, darüber drei.
 * Mehr Spalten machen die Namen unlesbar (Pilotkunde, 1920×1080: sechs Tasten, vier abgeschnitten); weniger
 * ließen bei 12 Zutaten eine lange Scrollliste. Die Breite begrenzt das Panel selbst (siehe `INGREDIENT_GRID_CLASSES`).
 */
export function ingredientColumns(count: number): 2 | 3 {
  return count <= 4 ? 2 : 3
}

/**
 * Tailwind-Klassen je Spaltenzahl — als vollständige Literale, weil Tailwind v4 keine zusammengesetzten Namen
 * erzeugt. Container-Queries messen das Panel, nicht das Fenster: unter 28rem eine Spalte, unter 44rem höchstens
 * zwei (gemessene Panelbreiten: 518 px = 2 Spalten, 774 px = 3). 1 Spalte und 2 Spalten gelten für beide Zählungen.
 */
export const INGREDIENT_GRID_CLASSES: Record<2 | 3, string> = {
  2: 'grid-cols-1 @md:grid-cols-2',
  3: 'grid-cols-1 @md:grid-cols-2 @[44rem]:grid-cols-3',
}

export function ingredientGridClass(count: number): string {
  return INGREDIENT_GRID_CLASSES[ingredientColumns(count)]
}

export interface CustomizeCatalog {
  findProductById(id: string): ProductSchema | undefined
  isModifier(product: ProductSchema): boolean
}

/**
 * Eine Rezeptur ist abwählbar, wenn sie `isRemovable` trägt UND eine uuid-`externalId` hat: Die steht im Modifier
 * als `removesIngredientExternalId` (`format: 'uuid'`), ein anderer Wert ließe die Bestellung ablehnen (#1626).
 */
function isRemovableRecipe(recipe: Pick<RecipeReference, 'externalId' | 'isRemovable'>): boolean {
  return !!recipe.isRemovable && UUID_PATTERN.test(recipe.externalId ?? '')
}

/** Hat das Produkt etwas, das sich im Panel anpassen lässt? */
export function hasCustomizableContent(
  product: Pick<ProductSchema, 'ingredientReferences' | 'recipeReferences' | 'optionGroups'>,
): boolean {
  const removable =
    (product.ingredientReferences ?? []).some(ing => ing.isRemovable) ||
    (product.recipeReferences ?? []).some(isRemovableRecipe)
  const options = (product.optionGroups ?? []).some(group => group.options.length > 0)
  return removable || options
}

/** Öffnet sich das Panel beim Antippen des Produkts von selbst? */
export function opensCustomizeAutomatically(product: ProductSchema): boolean {
  return product.ui?.showOptionsAuto === true && hasCustomizableContent(product)
}

/**
 * Findet die abwählbare Zutat oder ganze Rezeptur zu einer `externalId` der Zeile und bringt sie in die Form für
 * `toggleIngredientRemoval`. Bei Rezepturen ist der Name `recipeName`, wie bei Zutaten `ingredientName` (nicht der
 * Anzeigename), damit der Bon „Ohne <Katalogname>" trägt.
 */
export function findRemovableReference(
  lineItem: Pick<OrderLineItem, 'ingredientReferences' | 'recipeReferences'>,
  externalId: string,
): RemovableReference | undefined {
  const ingredient = (lineItem.ingredientReferences ?? []).find(ing => ing.externalId === externalId && ing.isRemovable)
  if (ingredient) return ingredient
  const recipe = (lineItem.recipeReferences ?? []).find(rec => rec.externalId === externalId && isRemovableRecipe(rec))
  return recipe
    ? { externalId: recipe.externalId, ingredientName: recipe.recipeName, priceAdjustment: recipe.priceAdjustment }
    : undefined
}

/**
 * Ist dieser Modifier die Abwahl einer Zutat oder ganzen Rezeptur? Seit #640 trägt er `removesIngredientExternalId`.
 * Der Rückfall auf Präfix + `externalId` deckt Zeilen, die vor dem Feld angelegt wurden.
 */
export function isRemovalModifier(mod: OrderLineItem['modifiers'][number]): boolean {
  return !!mod.removesIngredientExternalId || mod.name.startsWith(REMOVED_INGREDIENT_PREFIX)
}

function removalIndex(lineItem: OrderLineItem, ingredientExternalId: string): number {
  return lineItem.modifiers.findIndex(
    mod =>
      mod.removesIngredientExternalId === ingredientExternalId ||
      (mod.externalId === ingredientExternalId && mod.name.startsWith(REMOVED_INGREDIENT_PREFIX)),
  )
}

export function isIngredientRemoved(lineItem: OrderLineItem, ingredientExternalId: string): boolean {
  return removalIndex(lineItem, ingredientExternalId) !== -1
}

/**
 * Schaltet eine Zutat zwischen „drin" und „ohne". Gibt zurück, ob sie danach abgewählt ist.
 * Abgewählt heißt: genau ein Modifier „Ohne X" mit `amount 1` und dem Preis-Effekt der Zutat.
 */
export function toggleIngredientRemoval(
  lineItem: OrderLineItem,
  ingredient: RemovableReference,
  topic: string,
): boolean {
  const index = removalIndex(lineItem, ingredient.externalId)
  if (index !== -1) {
    lineItem.modifiers.splice(index, 1)
    return false
  }
  lineItem.modifiers.push({
    _id: ingredient.externalId,
    externalId: ingredient.externalId,
    name: REMOVED_INGREDIENT_PREFIX + ingredient.ingredientName,
    amount: 1,
    price: ingredient.priceAdjustment || 0,
    parentId: lineItem.externalId,
    taxInside: lineItem.taxInside,
    taxOutside: lineItem.taxOutside,
    topic,
    recipeReferences: [],
    ingredientReferences: [],
    removesIngredientExternalId: ingredient.externalId,
  })
  return true
}

/**
 * Gebuchte Menge eines Options-Produkts auf der Zeile — Bestands-Marker mit `amount −1` zählen nicht, Modifier einer
 * Menü-Komponente (#1127) auch nicht: Das Sheet passt den Hauptartikel an.
 */
function amountOf(lineItem: OrderLineItem, productId: string): number {
  return lineItem.modifiers
    .filter(mod => mod._id === productId && !isRemovalModifier(mod) && !mod.componentExternalId)
    .reduce((sum, mod) => sum + Math.max(0, mod.amount), 0)
}

/**
 * `allModifiers` gesetzt = „Alle Extras" ist eingeblendet. `product` ist bei einem Menü (BUNDLE)
 * `undefined`: Dessen Optionsgruppen sind Menüschritte, keine Extras. `extraTopic` ist das Thema, unter
 * dem „Alle Extras" bucht — nur solche Modifier gelten als gebuchte Extras außerhalb der Produktgruppen,
 * nicht die Menüschritte eines Menüs.
 */
export function buildCustomizeModel(
  lineItem: OrderLineItem,
  product: ProductSchema | undefined,
  catalog: CustomizeCatalog,
  allModifiers?: readonly ProductSchema[],
  extraTopic = EXTRA_TOPIC,
): CustomizeModel {
  const references = lineItem.ingredientReferences ?? product?.ingredientReferences ?? []
  const recipes = lineItem.recipeReferences ?? product?.recipeReferences ?? []
  // Eine Rezeptur, die zweimal am Produkt hängt, teilt die `externalId` und wird gemeinsam abgewählt: eine Kachel.
  const seen = new Set<string>()
  const ingredients: CustomizeIngredient[] = [
    ...references
      .filter(ing => ing.isRemovable)
      .map(ing => ({
        externalId: ing.externalId,
        name: ing.displayName || ing.ingredientName,
        priceAdjustment: ing.priceAdjustment || 0,
      })),
    ...recipes.filter(isRemovableRecipe).map(rec => ({
      externalId: rec.externalId,
      name: rec.displayName || rec.recipeName,
      priceAdjustment: rec.priceAdjustment || 0,
    })),
  ]
    .filter(entry => !seen.has(entry.externalId) && !!seen.add(entry.externalId))
    .map(entry => ({ ...entry, removed: isIngredientRemoved(lineItem, entry.externalId) }))

  const groups: CustomizeGroup[] = (product?.optionGroups ?? [])
    .map(group => {
      const options: CustomizeOption[] = []
      for (const option of group.options) {
        const optionProduct = catalog.findProductById(option.productId)
        if (!optionProduct) continue
        options.push({
          productId: option.productId,
          name: optionProduct.name,
          price: optionProduct.price || 0,
          amount: amountOf(lineItem, option.productId),
          isModifier: catalog.isModifier(optionProduct),
        })
      }
      const selected = options.reduce((sum, option) => sum + option.amount, 0)
      const minSelections = group.minSelections ?? 0
      const maxSelections = group.maxSelections ? group.maxSelections : null
      return {
        id: group.id,
        name: group.name,
        minSelections,
        maxSelections,
        selected,
        missing: Math.max(0, minSelections - selected),
        full: maxSelections !== null && selected >= maxSelections,
        options,
      }
    })
    .filter(group => group.options.length > 0)

  // Gebuchte Extras außerhalb der Produktgruppen bleiben sichtbar, auch bei ausgeblendetem „Alle Extras"
  // — sonst zeigte das Sheet nach dem Wiederöffnen „Keine Extras" und das Extra ließe sich nicht zurücknehmen.
  const inProductGroups = new Set(groups.flatMap(group => group.options.map(option => option.productId)))
  const booked = lineItem.modifiers
    .filter(mod => mod.topic === extraTopic && mod.amount > 0 && !isRemovalModifier(mod) && !mod.componentExternalId)
    .map(
      mod => catalog.findProductById(mod._id) ?? ({ _id: mod._id, name: mod.name, price: mod.price } as ProductSchema),
    )
  const candidates = [...(allModifiers ?? []), ...booked].filter(
    (modifier, index, all) =>
      !inProductGroups.has(modifier._id) && all.findIndex(other => other._id === modifier._id) === index,
  )
  const extraOptions: CustomizeOption[] = candidates
    .map(modifier => ({
      productId: modifier._id,
      name: modifier.name,
      price: modifier.price || 0,
      amount: amountOf(lineItem, modifier._id),
      isModifier: catalog.isModifier(modifier),
    }))
    .filter(option => allModifiers || option.amount > 0)
  if (extraOptions.length > 0) {
    groups.push({
      id: ALL_MODIFIERS_GROUP_ID,
      name: ALL_MODIFIERS_GROUP_NAME,
      minSelections: 0,
      maxSelections: null,
      selected: extraOptions.reduce((sum, option) => sum + option.amount, 0),
      missing: 0,
      full: false,
      options: extraOptions,
    })
  }

  const summary: CustomizeSummaryPart[] = [
    ...ingredients
      .filter(ing => ing.removed)
      .map((ing): CustomizeSummaryPart => ({ kind: 'removed', name: ing.name, amount: 1 })),
    ...groups.flatMap(group =>
      group.options
        .filter(option => option.amount > 0)
        .map((option): CustomizeSummaryPart => ({ kind: 'extra', name: option.name, amount: option.amount })),
    ),
  ]

  return {
    name: lineItem.name,
    amount: lineItem.amount,
    ingredients,
    groups,
    summary,
    canFinish: groups.every(group => group.missing === 0),
    showingAllModifiers: !!allModifiers,
    empty: ingredients.length === 0 && groups.length === 0,
  }
}
