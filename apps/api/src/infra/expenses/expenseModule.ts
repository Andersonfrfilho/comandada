import { createExpenseModule, type ExpenseModule } from '@adatechnology/expense-module'

import { db } from '@/infra/database/connection'
import { createPurchasePaymentSyncHooks } from '@/infra/purchases/purchasePaymentSync'

/**
 * Contas a pagar (SDK `@adatechnology/expense-module`): schema `expense`, migrations próprias.
 * `companyId` do módulo = `establishmentId` do restaurante. Uma instância por processo: o módulo usa a conexão do host.
 * Baixa ou reabertura de conta que veio de Compras (`sourceRef` `purchase-receipt:`) atualiza a nota em Compras.
 */
export const expenseModule: ExpenseModule = createExpenseModule({
  db,
  timeZone: 'America/Sao_Paulo',
  hooks: createPurchasePaymentSyncHooks(async () => {
    // Compras importa este arquivo: a referência é resolvida só na hora da baixa.
    const { purchaseModule } = await import('@/infra/purchases/purchaseModule')
    return (params) => purchaseModule.useCases.receipts.recordPayment(params)
  }),
})
