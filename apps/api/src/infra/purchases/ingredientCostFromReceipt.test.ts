import { describe, expect, it } from 'bun:test'
import type { ReceiptPostedLine } from '@adatechnology/purchase-contracts'
import type { Ingredient } from '@adatechnology/recipe-contracts'

import { createIngredientCostHook, planIngredientCostUpdates } from './ingredientCostFromReceipt'

function ingredient(id: string, unit: Ingredient['unit']): Ingredient {
  return { id, companyId: 'company-1', name: id, unit, costPerUnit: '1.0000', supplier: null, notes: null, createdAt: '', updatedAt: '' }
}

function line(itemRef: string | null, stockUnit: ReceiptPostedLine['stockUnit'], landedUnitCost: string | null): ReceiptPostedLine {
  return { itemRef, itemName: itemRef ?? 'livre', stockUnit, stockQuantity: '1', landedUnitCost, averageCost: '9.9900' }
}

describe('planIngredientCostUpdates', () => {
  it('usa o último custo de chegada, não a média', () => {
    const plan = planIngredientCostUpdates([line('salmao', 'kg', '82.4500')], [ingredient('salmao', 'kg')])
    expect(plan.updates).toEqual([{ ingredientId: 'salmao', costPerUnit: '82.4500' }])
  })

  it('pula item livre, sem custo, de unidade diferente ou que não existe', () => {
    const plan = planIngredientCostUpdates(
      [line(null, null, '5'), line('arroz', 'kg', null), line('shoyu', 'ml', '0.02'), line('sumiu', 'kg', '3')],
      [ingredient('arroz', 'kg'), ingredient('shoyu', 'l')]
    )
    expect(plan.updates).toEqual([])
    expect(plan.skipped).toEqual([
      { ingredientId: 'shoyu', reason: 'unit_mismatch' },
      { ingredientId: 'sumiu', reason: 'ingredient_not_found' },
    ])
  })
})

describe('createIngredientCostHook', () => {
  it('atualiza cada insumo uma vez e avisa o que pulou', async () => {
    const updated: unknown[] = []
    const warnings: unknown[] = []
    const hook = createIngredientCostHook({
      findIngredients: async () => [ingredient('salmao', 'kg'), ingredient('shoyu', 'l')],
      updateIngredientCost: async (params) => {
        updated.push(params)
      },
      warn: (_message, meta) => warnings.push(meta),
    })
    await hook({
      companyId: 'company-1',
      actorId: 'user-1',
      receiptId: 'receipt-1',
      orderId: 'order-1',
      supplierId: 'supplier-1',
      total: '100.00',
      lines: [line('salmao', 'kg', '80.0000'), line('salmao', 'kg', '81.0000'), line('shoyu', 'ml', '0.02')],
    })
    expect(updated).toEqual([{ companyId: 'company-1', actorId: 'user-1', ingredientId: 'salmao', costPerUnit: '81.0000' }])
    expect(warnings).toHaveLength(1)
  })
})
