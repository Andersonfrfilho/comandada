import { describe, expect, it } from 'bun:test'
import type { ExpenseOccurrenceEvent } from '@adatechnology/expense-module'

import { createPurchasePaymentSyncHooks } from './purchasePaymentSync'

function event(sourceRef: string | null, occurrence: Partial<ExpenseOccurrenceEvent['occurrence']>): ExpenseOccurrenceEvent {
  return {
    companyId: 'company-1',
    expense: { id: 'expense-1', sourceRef } as ExpenseOccurrenceEvent['expense'],
    occurrence: { installmentNumber: 2, paidAmount: '100.00', paidAt: '2026-11-28', ...occurrence } as ExpenseOccurrenceEvent['occurrence'],
  }
}

describe('createPurchasePaymentSyncHooks', () => {
  it('leva a baixa de conta de Compras para a nota', async () => {
    const calls: unknown[] = []
    const hooks = createPurchasePaymentSyncHooks(async () => async (params) => calls.push(params))
    await hooks.onOccurrenceSettled?.(event('purchase-receipt:abc', {}))
    expect(calls).toEqual([
      { companyId: 'company-1', payableRef: 'expense-1', installmentNumber: 2, paidAmount: '100.00', paidAt: '2026-11-28' },
    ])
  })

  it('parcela única sem número vira a parcela 1; reabrir manda pagamento nulo', async () => {
    const calls: { installmentNumber: number; paidAmount: string | null }[] = []
    const hooks = createPurchasePaymentSyncHooks(async () => async (params) => calls.push(params))
    await hooks.onOccurrenceReopened?.(event('purchase-receipt:abc', { installmentNumber: null, paidAmount: null, paidAt: null }))
    expect(calls[0]?.installmentNumber).toBe(1)
    expect(calls[0]?.paidAmount).toBeNull()
  })

  it('ignora contas que não vieram de Compras', async () => {
    let resolved = false
    const hooks = createPurchasePaymentSyncHooks(async () => {
      resolved = true
      return async () => undefined
    })
    await hooks.onOccurrenceSettled?.(event(null, {}))
    await hooks.onOccurrenceSettled?.(event('outra-coisa:1', {}))
    expect(resolved).toBe(false)
  })
})
