import { isExpenseError, type ExpenseModule } from '@adatechnology/expense-module'
import type { PayablesPort } from '@adatechnology/purchase-contracts'

export const PURCHASES_EXPENSE_CATEGORY_NAME = 'Compras de insumos'

function sameName(left: string, right: string): boolean {
  return left.trim().localeCompare(right.trim(), 'pt-BR', { sensitivity: 'base' }) === 0
}

/** Categoria "Compras de insumos" do restaurante, criada na primeira vez (nome repetido = lê de novo). */
export async function ensurePurchasesCategoryId(expenseModule: ExpenseModule, companyId: string): Promise<string> {
  const findExisting = async (): Promise<string | undefined> => {
    const categories = await expenseModule.expenses.listCategories({ companyId, includeInactive: true })
    return categories.find((category) => sameName(category.name, PURCHASES_EXPENSE_CATEGORY_NAME))?.id
  }
  const existing = await findExisting()
  if (existing) return existing
  try {
    const created = await expenseModule.expenses.createCategory({ companyId, name: PURCHASES_EXPENSE_CATEGORY_NAME, costGroup: 'in_unit' })
    return created.id
  } catch (error) {
    if (!isExpenseError(error) || error.code !== 'EXPENSE_CATEGORY_NAME_TAKEN') throw error
    const raced = await findExisting()
    if (!raced) throw error
    return raced
  }
}

/** Chegada de compra → conta a pagar com as parcelas da nota. `sourceRef` torna o reenvio idempotente. */
export function createPurchasePayablesPort(expenseModule: ExpenseModule): PayablesPort {
  return {
    async createPayable(request) {
      const categoryId = await ensurePurchasesCategoryId(expenseModule, request.companyId)
      const invoiceNote = request.invoiceNumber ? `NF ${request.invoiceNumber}` : null
      const { expense } = await expenseModule.expenses.createExpense({
        companyId: request.companyId,
        createdBy: request.actorId ?? null,
        expense: {
          kind: 'variable',
          categoryId,
          name: request.description,
          expectedAmount: request.total,
          installments: request.installments.map(({ dueDate, amount }) => ({ dueDate, amount })),
          supplier: request.supplier.name,
          payeeName: request.supplier.name,
          payeeRef: request.supplier.id,
          sourceRef: request.sourceRef,
          notes: invoiceNote,
        },
      })
      return { payableRef: expense.id }
    },
  }
}
