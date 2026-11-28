import type { PurchaseHooks, ReceiptPostedLine } from '@adatechnology/purchase-contracts'
import type { Ingredient } from '@adatechnology/recipe-contracts'

type ReceiptPostedEvent = Parameters<NonNullable<PurchaseHooks['onReceiptPosted']>>[0]

type IngredientCostDependencies = {
  readonly findIngredients: (params: { readonly companyId: string; readonly ingredientIds: readonly string[] }) => Promise<readonly Ingredient[]>
  readonly updateIngredientCost: (params: {
    readonly companyId: string
    readonly actorId?: string
    readonly ingredientId: string
    readonly costPerUnit: string
  }) => Promise<void>
  readonly warn: (message: string, meta: Record<string, unknown>) => void
}

export type IngredientCostUpdate = { readonly ingredientId: string; readonly costPerUnit: string }

/**
 * Política do Comandada: o custo do insumo na ficha técnica passa a ser o **último custo de chegada** (preço com frete
 * e desconto rateados, já na unidade de estoque). A mesma linha recebida duas vezes no mesmo recebimento fica com a última.
 * Unidade da chegada diferente da do insumo não é convertida: pula e registra, para o dono conferir.
 */
export function planIngredientCostUpdates(
  lines: readonly ReceiptPostedLine[],
  ingredients: readonly Ingredient[]
): { readonly updates: readonly IngredientCostUpdate[]; readonly skipped: readonly { ingredientId: string; reason: string }[] } {
  const byId = new Map(ingredients.map((ingredient) => [ingredient.id, ingredient]))
  const updates = new Map<string, string>()
  const skipped: { ingredientId: string; reason: string }[] = []
  for (const line of lines) {
    if (!line.itemRef || !line.landedUnitCost) continue
    const ingredient = byId.get(line.itemRef)
    if (!ingredient) {
      skipped.push({ ingredientId: line.itemRef, reason: 'ingredient_not_found' })
      continue
    }
    if (line.stockUnit !== ingredient.unit) {
      skipped.push({ ingredientId: line.itemRef, reason: 'unit_mismatch' })
      continue
    }
    updates.set(line.itemRef, line.landedUnitCost)
  }
  return { updates: [...updates].map(([ingredientId, costPerUnit]) => ({ ingredientId, costPerUnit })), skipped }
}

export function createIngredientCostHook(dependencies: IngredientCostDependencies): (event: ReceiptPostedEvent) => Promise<void> {
  return async (event) => {
    const ingredientIds = [...new Set(event.lines.flatMap((line) => (line.itemRef ? [line.itemRef] : [])))]
    if (ingredientIds.length === 0) return
    const ingredients = await dependencies.findIngredients({ companyId: event.companyId, ingredientIds })
    const plan = planIngredientCostUpdates(event.lines, ingredients)
    for (const update of plan.updates) {
      await dependencies.updateIngredientCost({ companyId: event.companyId, ...(event.actorId ? { actorId: event.actorId } : {}), ...update })
    }
    for (const skip of plan.skipped) {
      dependencies.warn('[Purchases] custo do insumo não atualizado pela chegada', {
        companyId: event.companyId,
        receiptId: event.receiptId,
        ...skip,
      })
    }
  }
}
