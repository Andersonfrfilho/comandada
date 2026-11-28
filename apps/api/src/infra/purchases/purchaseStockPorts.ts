import type { PurchaseModule } from '@adatechnology/purchase-module'
import type { IncomingSupplyPort, SupplierDirectoryPort } from '@adatechnology/stock-contracts'

type PurchaseStockPortsDependencies = {
  /** Compras e estoque se referem: o módulo é resolvido só na hora da chamada. */
  readonly resolvePurchaseModule: () => Promise<PurchaseModule>
  readonly isPurchasesEnabled: (establishmentId: string) => Promise<boolean>
}

/**
 * Estoque lendo de Compras: o que está a caminho (saldo projetado) e os fornecedores (Compras é a fonte; o cadastro
 * de fornecedor do estoque fica só leitura). Com Compras desligado no restaurante, nada a caminho e nenhum fornecedor.
 */
export function createPurchaseStockPorts(dependencies: PurchaseStockPortsDependencies): {
  readonly incoming: IncomingSupplyPort
  readonly supplierDirectory: SupplierDirectoryPort
} {
  return {
    incoming: {
      async getIncoming({ companyId, ingredientIds }) {
        if (ingredientIds.length === 0 || !(await dependencies.isPurchasesEnabled(companyId))) return []
        const purchases = await dependencies.resolvePurchaseModule()
        const rows = await purchases.useCases.insights.incoming({ companyId, itemRefs: ingredientIds })
        return rows.map((row) => ({ ingredientId: row.itemRef, quantity: row.quantity, unit: row.unit, nextExpectedAt: row.nextExpectedAt }))
      },
    },
    supplierDirectory: {
      async findSuppliers({ companyId, ids }) {
        if (ids.length === 0 || !(await dependencies.isPurchasesEnabled(companyId))) return []
        const purchases = await dependencies.resolvePurchaseModule()
        const suppliers = await purchases.useCases.suppliers.findMany({ companyId, ids })
        return suppliers.map((supplier) => ({
          id: supplier.id,
          name: supplier.name,
          document: supplier.document,
          contactName: supplier.contactName,
          email: supplier.email,
          phone: supplier.phone ?? supplier.whatsapp,
          isActive: supplier.isActive,
        }))
      },
    },
  }
}
