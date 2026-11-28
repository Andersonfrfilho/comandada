import type { ExpenseHooks, ExpenseOccurrenceEvent } from '@adatechnology/expense-module'

export const PURCHASE_RECEIPT_SOURCE_PREFIX = 'purchase-receipt:'

type RecordPayment = (params: {
  readonly companyId: string
  readonly payableRef: string
  readonly installmentNumber: number
  readonly paidAmount: string | null
  readonly paidAt: string | null
}) => Promise<unknown>

export function isPurchaseReceiptExpense(event: ExpenseOccurrenceEvent): boolean {
  return event.expense.sourceRef?.startsWith(PURCHASE_RECEIPT_SOURCE_PREFIX) === true
}

/**
 * Baixa (ou reabertura) de uma parcela no contas a pagar → situação de pagamento da nota em Compras.
 * Só contas que vieram de Compras; o resto do contas a pagar não muda. A reabertura chega com `paidAmount` nulo.
 */
export function createPurchasePaymentSyncHooks(resolveRecordPayment: () => Promise<RecordPayment>): ExpenseHooks {
  async function syncPayment(event: ExpenseOccurrenceEvent): Promise<void> {
    if (!isPurchaseReceiptExpense(event)) return
    const recordPayment = await resolveRecordPayment()
    await recordPayment({
      companyId: event.companyId,
      payableRef: event.expense.id,
      installmentNumber: event.occurrence.installmentNumber ?? 1,
      paidAmount: event.occurrence.paidAmount,
      paidAt: event.occurrence.paidAt,
    })
  }

  return {
    onOccurrenceSettled: syncPayment,
    onOccurrenceReopened: syncPayment,
    onHookError: (error, hook) => {
      console.error(`[ExpenseModule] ${hook} falhou`, error instanceof Error ? error.message : error)
    },
  }
}
