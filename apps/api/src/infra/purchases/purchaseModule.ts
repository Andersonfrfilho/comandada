import { eq } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { ExpenseModule } from '@adatechnology/expense-module'
import { createPurchaseModule, type PurchaseModule } from '@adatechnology/purchase-module'
import type { RecipeModule } from '@adatechnology/recipe-module'
import { receiveBatchSchema } from '@adatechnology/stock-contracts'
import type { StockModule } from '@adatechnology/stock-module'

import { db } from '@/infra/database/connection'
import * as schema from '@/infra/database/schema'
import { expenseModule } from '@/infra/expenses/expenseModule'
import { recipeModule, stockModule } from '@/infra/recipes/recipeStockModules'
import { createIngredientCostHook } from './ingredientCostFromReceipt'
import { createPurchaseAlertHooks } from './purchaseAlerts'
import { createPurchasePayablesPort } from './purchasePayables'
import { createPurchaseSettingsReader, type PurchaseSettings } from './purchaseSettings'

type Database = NodePgDatabase<typeof schema>

type CreateComandadaPurchaseModuleParams = {
  readonly database: Database
  readonly expenseModule: ExpenseModule
  readonly recipeModule: RecipeModule
  readonly stockModule: StockModule
  readonly readSettings?: (establishmentId: string) => Promise<PurchaseSettings>
}

/**
 * Compras (SDK `@adatechnology/purchase-module`): schema `purchase`, migrations próprias, `companyId` = `establishmentId`.
 * `itemRef` = id do insumo da ficha técnica. Ligado: ficha (catálogo e custo), estoque (entrada do lote) e contas a pagar.
 * Envio ao fornecedor só por "copiar texto" (sem porta `dispatch`) até haver um modelo aprovado na Meta.
 * Sugestão de compra fica desligada (sem porta `demand`).
 */
export function createComandadaPurchaseModule(params: CreateComandadaPurchaseModuleParams): PurchaseModule {
  const { database } = params
  const readSettings = params.readSettings ?? createPurchaseSettingsReader(database)

  async function establishmentName(establishmentId: string): Promise<string> {
    const [row] = await database
      .select({ name: schema.establishments.name })
      .from(schema.establishments)
      .where(eq(schema.establishments.id, establishmentId))
      .limit(1)
    return row?.name ?? ''
  }

  return createPurchaseModule({
    db: database,
    config: {
      isEnabledForCompany: async (establishmentId) => (await readSettings(establishmentId)).enabled,
      approvalThresholdFor: async (establishmentId) => (await readSettings(establishmentId)).approvalThreshold,
      companyNameFor: establishmentName,
      timeZone: 'America/Sao_Paulo',
    },
    providers: {
      catalog: {
        async findItems({ companyId, itemRefs }) {
          const ingredients = await params.recipeModule.useCases.findIngredients.execute({ companyId, ingredientIds: itemRefs })
          return ingredients.map((ingredient) => ({ itemRef: ingredient.id, name: ingredient.name, unit: ingredient.unit }))
        },
      },
      stock: {
        async receive({ companyId, actorId, itemRef, ...line }) {
          await params.stockModule.useCases.receiveBatch.execute({
            companyId,
            ...(actorId ? { actorId } : {}),
            input: receiveBatchSchema.parse({
              ingredientId: itemRef,
              quantity: line.quantity,
              unit: line.unit,
              batchCode: line.batchCode,
              costPerUnit: line.costPerUnit,
              expiresAt: line.expiresAt,
              supplierId: line.supplierId,
              reason: line.reason,
              sourceKey: line.sourceKey,
            }),
          })
        },
      },
      payables: createPurchasePayablesPort(params.expenseModule),
    },
    hooks: {
      ...createPurchaseAlertHooks(database),
      onReceiptPosted: createIngredientCostHook({
        findIngredients: (query) => params.recipeModule.useCases.findIngredients.execute(query),
        updateIngredientCost: async ({ companyId, actorId, ingredientId, costPerUnit }) => {
          await params.recipeModule.useCases.updateIngredient.execute({
            companyId,
            ...(actorId ? { actorId } : {}),
            id: ingredientId,
            input: { costPerUnit },
          })
        },
        warn: (message, meta) => console.warn(message, meta),
      }),
    },
  })
}

export const purchaseModule: PurchaseModule = createComandadaPurchaseModule({ database: db, expenseModule, recipeModule, stockModule })
