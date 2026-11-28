import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { ZERO, parseDecimal, type Rational } from '@adatechnology/recipe-contracts'
import { ingredients as recipeIngredients } from '@adatechnology/recipe-module'
import { levels, movements } from '@adatechnology/stock-module'

import * as schema from '@/infra/database/schema'
import { createKitExpandingRecipeSource } from '@/infra/recipes/kitRecipeSource'
import { orderReturnCondition } from '@/modules/products/shared/orderStockMovements'
import {
  CONSUMPTION_STATUSES,
  buildConsumptionRow,
  computeExpectedConsumption,
  sortConsumptionRows,
  type ConsumptionRow,
  type ConsumptionSortField,
  type ConsumptionStatus,
  type MovementTotals,
  type SoldProduct,
} from '../../shared/stockConsumption'
import type { DateRange } from '../../shared/revenue'

type Database = NodePgDatabase<typeof schema>
type LookupRecipes = Parameters<typeof createKitExpandingRecipeSource>[0]['lookupRecipes']

// Status em que o pedido já baixou o estoque (`UpdateOrderStatusUseCase`); cancelado fica de fora.
const DEDUCTED_STATUSES = ['in_production', 'ready', 'in_delivery', 'picked_up', 'completed'] as const
const ORDER_OUT_KEY_PATTERN = 'order:%'

export type StockConsumptionInput = {
  readonly establishmentId: string
  readonly range: DateRange
  readonly page: number
  readonly pageSize: number
  readonly search?: string
  readonly status?: ConsumptionStatus
  readonly sortBy: ConsumptionSortField
  readonly sortDirection: 'asc' | 'desc'
}

export type StockConsumptionReport = {
  readonly data: ConsumptionRow[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
  readonly totalPages: number
  readonly statusCounts: Record<ConsumptionStatus, number>
  readonly productsWithoutRecipe: SoldProduct[]
}

type MovementTotalsRow = Record<'ingredient_id' | 'consumption' | 'returns' | 'entries' | 'adjustments' | 'losses', string | null>

function toRational(value: string | null): Rational {
  return value === null ? ZERO : parseDecimal(value)
}

export class GetStockConsumptionReportUseCase {
  constructor(
    private readonly db: Database,
    private readonly lookupRecipes: LookupRecipes
  ) {}

  async execute(input: StockConsumptionInput): Promise<StockConsumptionReport> {
    const [sold, movementTotals, levelRows, ingredientRows] = await Promise.all([
      this.findSoldProducts(input),
      this.findMovementTotals(input),
      this.db
        .select({ ingredientId: levels.ingredientId, quantity: sql<string>`sum(${levels.quantity})` })
        .from(levels)
        .where(eq(levels.companyId, input.establishmentId))
        .groupBy(levels.ingredientId),
      this.db
        .select({ id: recipeIngredients.id, name: recipeIngredients.name, unit: recipeIngredients.unit })
        .from(recipeIngredients)
        .where(eq(recipeIngredients.companyId, input.establishmentId)),
    ])

    const source = createKitExpandingRecipeSource({ database: this.db, lookupRecipes: this.lookupRecipes })
    const lookedUp = await source.lookup({ companyId: input.establishmentId, productIds: sold.map((product) => product.productId) })
    const { expectedByIngredient, productsWithoutRecipe } = computeExpectedConsumption({
      sold,
      recipes: lookedUp.recipes,
      ingredients: lookedUp.ingredients,
    })

    const levelsByIngredient = new Map(levelRows.map((row) => [row.ingredientId, parseDecimal(row.quantity)]))
    const zeroTotals: MovementTotals = { consumption: ZERO, returns: ZERO, entries: ZERO, adjustments: ZERO, losses: ZERO }
    const totalsByIngredient = new Map<string, MovementTotals>(
      movementTotals.map((row) => [
        row.ingredient_id ?? '',
        {
          consumption: toRational(row.consumption),
          returns: toRational(row.returns),
          entries: toRational(row.entries),
          adjustments: toRational(row.adjustments),
          losses: toRational(row.losses),
        },
      ])
    )

    const allRows = ingredientRows
      .map((ingredient) =>
        buildConsumptionRow({
          ingredient,
          expected: expectedByIngredient.get(ingredient.id) ?? ZERO,
          movements: totalsByIngredient.get(ingredient.id) ?? zeroTotals,
          currentLevel: levelsByIngredient.get(ingredient.id) ?? ZERO,
        })
      )
      .filter(isActiveRow)

    const searched = input.search ? allRows.filter((row) => normalizeText(row.ingredientName).includes(normalizeText(input.search ?? ''))) : allRows
    const statusCounts = Object.fromEntries(CONSUMPTION_STATUSES.map((status) => [status, 0])) as Record<ConsumptionStatus, number>
    for (const row of searched) statusCounts[row.status] += 1

    const filtered = input.status ? searched.filter((row) => row.status === input.status) : searched
    const sorted = sortConsumptionRows(filtered, input.sortBy, input.sortDirection)
    const offset = (input.page - 1) * input.pageSize
    return {
      data: sorted.slice(offset, offset + input.pageSize),
      total: sorted.length,
      page: input.page,
      pageSize: input.pageSize,
      totalPages: Math.max(1, Math.ceil(sorted.length / input.pageSize)),
      statusCounts,
      productsWithoutRecipe,
    }
  }

  private async findSoldProducts(input: StockConsumptionInput): Promise<SoldProduct[]> {
    // Momento em que o pedido baixou: início do preparo; sem ele, o primeiro marco que existir.
    const deductedAt = sql`coalesce(${schema.orders.productionStartedAt}, ${schema.orders.readyAt}, ${schema.orders.dispatchedAt}, ${schema.orders.completedAt}, ${schema.orders.receivedAt})`
    const rows = await this.db
      .select({
        productId: schema.orderItems.productId,
        productName: sql<string>`max(${schema.orderItems.productName})`,
        quantity: sql<number>`cast(sum(${schema.orderItems.quantity}) as integer)`,
      })
      .from(schema.orderItems)
      .innerJoin(schema.orders, eq(schema.orderItems.orderId, schema.orders.id))
      .where(and(
        eq(schema.orders.establishmentId, input.establishmentId),
        inArray(schema.orders.status, [...DEDUCTED_STATUSES]),
        isNotNull(schema.orderItems.productId),
        sql`${deductedAt} >= ${input.range.from.toISOString()}::timestamptz`,
        sql`${deductedAt} < ${input.range.to.toISOString()}::timestamptz`,
      ))
      .groupBy(schema.orderItems.productId)
    return rows.flatMap((row) => (row.productId ? [{ productId: row.productId, productName: row.productName, quantity: row.quantity }] : []))
  }

  private async findMovementTotals(input: StockConsumptionInput): Promise<MovementTotalsRow[]> {
    const isOrderOut = sql`(${movements.kind} = 'out' AND ${movements.sourceKey} LIKE ${ORDER_OUT_KEY_PATTERN})`
    const isReturn = orderReturnCondition
    const result = await this.db.execute<MovementTotalsRow>(sql`
      SELECT ${movements.ingredientId} AS ingredient_id,
        sum(-${movements.delta}) FILTER (WHERE ${isOrderOut}) AS consumption,
        sum(${movements.delta}) FILTER (WHERE ${isReturn}) AS returns,
        sum(${movements.delta}) FILTER (WHERE ${movements.kind} = 'in' AND NOT coalesce(${isReturn}, false)) AS entries,
        sum(${movements.delta}) FILTER (WHERE ${movements.kind} = 'adjust' OR (${movements.kind} = 'out' AND NOT coalesce(${isOrderOut}, false))) AS adjustments,
        sum(-${movements.delta}) FILTER (WHERE ${movements.kind} = 'loss') AS losses
      FROM ${movements}
      WHERE ${movements.companyId} = ${input.establishmentId}
        AND ${movements.createdAt} >= ${input.range.from.toISOString()}::timestamptz
        AND ${movements.createdAt} < ${input.range.to.toISOString()}::timestamptz
      GROUP BY ${movements.ingredientId}
    `)
    return result.rows
  }
}

function normalizeText(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
}

function isActiveRow(row: ConsumptionRow): boolean {
  return [row.expected, row.recorded, row.entries, row.adjustments, row.losses].some((value) => Number(value) !== 0) || row.status === 'negative'
}
