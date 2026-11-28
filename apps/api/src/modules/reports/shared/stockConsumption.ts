import {
  ZERO,
  add,
  compare,
  convertQuantity,
  divide,
  formatDecimal,
  fromInteger,
  multiply,
  parseDecimal,
  subtract,
  type RecipeUnit,
  type Rational,
  type Recipe,
} from '@adatechnology/recipe-contracts'

export const CONSUMPTION_STATUS = {
  OK: 'ok',
  UNDER: 'under',
  OVER: 'over',
  NO_RECIPE: 'no_recipe',
  NEGATIVE: 'negative',
} as const
export type ConsumptionStatus = (typeof CONSUMPTION_STATUS)[keyof typeof CONSUMPTION_STATUS]
export const CONSUMPTION_STATUSES: readonly ConsumptionStatus[] = Object.values(CONSUMPTION_STATUS)

// Diferença de até 2% do esperado é arredondamento de porção, não erro de baixa.
const TOLERANCE_PERCENT = 2

export type SoldProduct = {
  readonly productId: string
  readonly productName: string
  readonly quantity: number
}

export type ExpectedConsumption = {
  readonly expectedByIngredient: Map<string, Rational>
  readonly productsWithoutRecipe: SoldProduct[]
}

/** Esperado = quantidade vendida × linha da ficha ÷ rendimento, na unidade do insumo. Combo já chega expandido na ficha. */
export function computeExpectedConsumption(params: {
  readonly sold: readonly SoldProduct[]
  readonly recipes: readonly Recipe[]
  readonly ingredients: readonly { readonly id: string; readonly unit: RecipeUnit }[]
}): ExpectedConsumption {
  const recipesByProductId = new Map(params.recipes.map((recipe) => [recipe.productId, recipe]))
  const ingredientsById = new Map(params.ingredients.map((ingredient) => [ingredient.id, ingredient]))
  const expectedByIngredient = new Map<string, Rational>()
  const productsWithoutRecipe: SoldProduct[] = []

  for (const product of params.sold) {
    const recipe = recipesByProductId.get(product.productId)
    if (!recipe || recipe.lines.length === 0) {
      productsWithoutRecipe.push(product)
      continue
    }
    const portions = divide(fromInteger(product.quantity), parseDecimal(recipe.yieldPortions))
    for (const line of recipe.lines) {
      const ingredient = ingredientsById.get(line.ingredientId)
      if (!ingredient) continue
      const converted = convertQuantity({
        quantity: multiply(parseDecimal(line.quantity), portions),
        from: line.unit,
        to: ingredient.unit,
      })
      if (!converted) continue
      expectedByIngredient.set(line.ingredientId, add(expectedByIngredient.get(line.ingredientId) ?? ZERO, converted))
    }
  }
  return { expectedByIngredient, productsWithoutRecipe }
}

function absolute(value: Rational): Rational {
  return compare(value, ZERO) < 0 ? subtract(ZERO, value) : value
}

export function classifyConsumption(params: {
  readonly expected: Rational
  readonly recorded: Rational
  readonly currentLevel: Rational
}): ConsumptionStatus {
  const { expected, recorded, currentLevel } = params
  if (compare(currentLevel, ZERO) < 0) return CONSUMPTION_STATUS.NEGATIVE
  if (compare(expected, ZERO) === 0) {
    return compare(recorded, ZERO) === 0 ? CONSUMPTION_STATUS.OK : CONSUMPTION_STATUS.NO_RECIPE
  }
  const difference = subtract(recorded, expected)
  const tolerance = divide(multiply(expected, fromInteger(TOLERANCE_PERCENT)), fromInteger(100))
  if (compare(absolute(difference), tolerance) <= 0) return CONSUMPTION_STATUS.OK
  return compare(difference, ZERO) < 0 ? CONSUMPTION_STATUS.UNDER : CONSUMPTION_STATUS.OVER
}

export type MovementTotals = {
  readonly consumption: Rational
  readonly returns: Rational
  readonly entries: Rational
  readonly adjustments: Rational
  readonly losses: Rational
}

export type ConsumptionRow = {
  readonly ingredientId: string
  readonly ingredientName: string
  readonly unit: string
  readonly expected: string
  readonly recorded: string
  readonly difference: string
  readonly differencePercent: string | null
  readonly entries: string
  readonly adjustments: string
  readonly losses: string
  readonly currentLevel: string
  readonly status: ConsumptionStatus
}

const SCALE = 4

export function buildConsumptionRow(params: {
  readonly ingredient: { readonly id: string; readonly name: string; readonly unit: string }
  readonly expected: Rational
  readonly movements: MovementTotals
  readonly currentLevel: Rational
}): ConsumptionRow {
  const { ingredient, expected, movements, currentLevel } = params
  const recorded = subtract(movements.consumption, movements.returns)
  const difference = subtract(recorded, expected)
  const hasExpected = compare(expected, ZERO) !== 0
  return {
    ingredientId: ingredient.id,
    ingredientName: ingredient.name,
    unit: ingredient.unit,
    expected: formatDecimal(expected, SCALE),
    recorded: formatDecimal(recorded, SCALE),
    difference: formatDecimal(difference, SCALE),
    differencePercent: hasExpected ? formatDecimal(divide(multiply(difference, fromInteger(100)), expected), 1) : null,
    entries: formatDecimal(movements.entries, SCALE),
    adjustments: formatDecimal(movements.adjustments, SCALE),
    losses: formatDecimal(movements.losses, SCALE),
    currentLevel: formatDecimal(currentLevel, SCALE),
    status: classifyConsumption({ expected, recorded, currentLevel }),
  }
}

export const CONSUMPTION_SORT_FIELDS = ['name', 'expected', 'recorded', 'difference', 'entries', 'currentLevel', 'status'] as const
export type ConsumptionSortField = (typeof CONSUMPTION_SORT_FIELDS)[number]

const STATUS_ORDER: Readonly<Record<ConsumptionStatus, number>> = { negative: 0, no_recipe: 1, under: 2, over: 3, ok: 4 }

function sortValue(row: ConsumptionRow, field: ConsumptionSortField): string | number {
  if (field === 'name') return row.ingredientName
  if (field === 'status') return STATUS_ORDER[row.status]
  return Number(row[field])
}

export function sortConsumptionRows(rows: readonly ConsumptionRow[], field: ConsumptionSortField, direction: 'asc' | 'desc'): ConsumptionRow[] {
  const multiplier = direction === 'asc' ? 1 : -1
  return [...rows].sort((first, second) => {
    const firstValue = sortValue(first, field)
    const secondValue = sortValue(second, field)
    const order = typeof firstValue === 'number' && typeof secondValue === 'number'
      ? firstValue - secondValue
      : String(firstValue).localeCompare(String(secondValue), 'pt-BR', { sensitivity: 'base', numeric: true })
    return order * multiplier || first.ingredientName.localeCompare(second.ingredientName, 'pt-BR')
  })
}
