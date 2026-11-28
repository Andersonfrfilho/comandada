import { describe, expect, it } from 'bun:test'
import { ZERO, parseDecimal, type Ingredient, type Recipe, type RecipeUnit } from '@adatechnology/recipe-contracts'

import { buildKitRecipes } from '@/infra/recipes/kitRecipes'
import {
  buildConsumptionRow,
  classifyConsumption,
  computeExpectedConsumption,
  sortConsumptionRows,
  type MovementTotals,
} from './stockConsumption'

const COMPANY_ID = 'company-1'

function recipe(productId: string, yieldPortions: string, lines: { ingredientId: string; quantity: string; unit: RecipeUnit }[]): Recipe {
  return {
    id: productId,
    companyId: COMPANY_ID,
    productId,
    yieldPortions,
    preparationTimeMinutes: null,
    instructions: '',
    lines: lines.map((line, position) => ({ id: `${productId}-${position}`, notes: null, position, ...line })),
    createdAt: '',
    updatedAt: '',
  }
}

const ingredients = [
  { id: 'flour', unit: 'kg' },
  { id: 'egg', unit: 'un' },
] as unknown as readonly Ingredient[]

function toNumber(value: { numerator: bigint; denominator: bigint } | undefined): number {
  return value ? Number(value.numerator) / Number(value.denominator) : Number.NaN
}

describe('computeExpectedConsumption', () => {
  it('converte gramas da ficha para o quilo do insumo e divide pelo rendimento', () => {
    const cake = recipe('cake', '4', [{ ingredientId: 'flour', quantity: '800', unit: 'g' }])
    const { expectedByIngredient } = computeExpectedConsumption({ sold: [{ productId: 'cake', productName: 'Bolo', quantity: 3 }], recipes: [cake], ingredients })
    // 3 porções x 800 g / 4 = 600 g = 0,6 kg.
    expect(toNumber(expectedByIngredient.get('flour'))).toBeCloseTo(0.6, 6)
  })

  it('expande combo pelas fichas dos componentes e soma com a venda avulsa', () => {
    const cake = recipe('cake', '1', [{ ingredientId: 'flour', quantity: '200', unit: 'g' }, { ingredientId: 'egg', quantity: '2', unit: 'un' }])
    const bread = recipe('bread', '1', [{ ingredientId: 'flour', quantity: '100', unit: 'g' }])
    const [combo] = buildKitRecipes({
      companyId: COMPANY_ID,
      components: [
        { kitProductId: 'combo', componentProductId: 'cake', quantity: 1 },
        { kitProductId: 'combo', componentProductId: 'bread', quantity: 2 },
      ],
      recipesByProductId: new Map([['cake', cake], ['bread', bread]]),
    })
    const { expectedByIngredient } = computeExpectedConsumption({
      sold: [
        { productId: 'combo', productName: 'Combo', quantity: 3 },
        { productId: 'bread', productName: 'Pão', quantity: 1 },
      ],
      recipes: [combo!, bread],
      ingredients,
    })
    // 3 combos x (200 + 2 x 100) g + 1 pão x 100 g = 1300 g = 1,3 kg; ovos: 3 x 2.
    expect(toNumber(expectedByIngredient.get('flour'))).toBeCloseTo(1.3, 6)
    expect(toNumber(expectedByIngredient.get('egg'))).toBe(6)
  })

  it('lista o produto vendido sem ficha e não inventa consumo', () => {
    const { expectedByIngredient, productsWithoutRecipe } = computeExpectedConsumption({
      sold: [{ productId: 'soda', productName: 'Refrigerante', quantity: 5 }],
      recipes: [],
      ingredients,
    })
    expect(expectedByIngredient.size).toBe(0)
    expect(productsWithoutRecipe).toEqual([{ productId: 'soda', productName: 'Refrigerante', quantity: 5 }])
  })
})

describe('classifyConsumption', () => {
  const classify = (expected: string, recorded: string, level = '5') =>
    classifyConsumption({ expected: parseDecimal(expected), recorded: parseDecimal(recorded), currentLevel: parseDecimal(level) })

  it('aceita diferença de até 2% como ok', () => {
    expect(classify('10', '10.2')).toBe('ok')
    expect(classify('10', '9.8')).toBe('ok')
  })
  it('separa baixa a menos e a mais', () => {
    expect(classify('10', '8')).toBe('under')
    expect(classify('10', '12')).toBe('over')
  })
  it('saiu estoque sem nenhuma ficha vendida usando o insumo é "sem ficha"', () => {
    expect(classify('0', '3')).toBe('no_recipe')
    expect(classify('0', '0')).toBe('ok')
  })
  it('saldo negativo vale mais que o resto', () => {
    expect(classify('10', '10', '-1')).toBe('negative')
  })
})

describe('buildConsumptionRow', () => {
  const totals = (overrides: Partial<MovementTotals>): MovementTotals => ({ consumption: ZERO, returns: ZERO, entries: ZERO, adjustments: ZERO, losses: ZERO, ...overrides })

  it('desconta a devolução do pedido cancelado do consumo registrado', () => {
    const row = buildConsumptionRow({
      ingredient: { id: 'flour', name: 'Farinha', unit: 'kg' },
      expected: parseDecimal('2'),
      movements: totals({ consumption: parseDecimal('3'), returns: parseDecimal('1') }),
      currentLevel: parseDecimal('7'),
    })
    expect(row.recorded).toBe('2.0000')
    expect(row.difference).toBe('0.0000')
    expect(row.status).toBe('ok')
  })

  it('mostra a diferença em percentual do esperado', () => {
    const row = buildConsumptionRow({
      ingredient: { id: 'flour', name: 'Farinha', unit: 'kg' },
      expected: parseDecimal('10'),
      movements: totals({ consumption: parseDecimal('7') }),
      currentLevel: parseDecimal('3'),
    })
    expect(row.difference).toBe('-3.0000')
    expect(row.differencePercent).toBe('-30.0')
    expect(row.status).toBe('under')
  })

  it('ordena por diferença e desempata pelo nome', () => {
    const make = (name: string, recorded: string) => buildConsumptionRow({
      ingredient: { id: name, name, unit: 'kg' },
      expected: ZERO,
      movements: totals({ consumption: parseDecimal(recorded) }),
      currentLevel: ZERO,
    })
    const sorted = sortConsumptionRows([make('B', '1'), make('A', '1'), make('C', '5')], 'difference', 'desc')
    expect(sorted.map((row) => row.ingredientName)).toEqual(['C', 'A', 'B'])
  })
})
