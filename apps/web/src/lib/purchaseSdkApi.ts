/**
 * Implementação do contrato `PurchaseApi` do @adatechnology/purchase-ui sobre as rotas do `purchase-module`
 * (`/sdk/purchases`). Método que o cargo não pode usar fica de fora: o botão some da tela.
 */

import type { PurchaseOrder, Receipt, SupplierItem } from '@adatechnology/purchase-contracts'
import type { PurchaseApi } from '@adatechnology/purchase-ui'

import { SDK_PATH, buildQuery, sdkGet, sdkPatch, sdkPost } from '@/lib/sdkHttp'

const PURCHASES = SDK_PATH.PURCHASES
const SUPPLIER_ITEMS_PAGE_SIZE = 100

export type PurchaseApiAccess = {
  /** `purchases:write`: criar, enviar, receber, cancelar, cadastrar fornecedor. */
  readonly canWrite: boolean
  /** `purchases:manage`: aprovar e recusar pedido acima do limite. */
  readonly canApprove: boolean
}

type Paginated<TRow> = { readonly data: readonly TRow[]; readonly pagination: { readonly total: number } }

const readApi = {
  getCapabilities: () => sdkGet(`${PURCHASES}/capabilities`),
  listOrders: ({ status, ...params }) => sdkGet(`${PURCHASES}/orders${buildQuery({ ...params, status: status?.join(',') })}`),
  getOrder: (id) => sdkGet(`${PURCHASES}/orders/${id}`),
  getOrderMessage: (id, { withPrices }) => sdkGet(`${PURCHASES}/orders/${id}/message${buildQuery({ withPrices })}`),
  listReceipts: (params) => sdkGet(`${PURCHASES}/receipts${buildQuery({ ...params })}`),
  listSuppliers: (params) => sdkGet(`${PURCHASES}/suppliers${buildQuery({ ...params })}`),
  listSupplierItems: async (supplierId) => {
    const page = await sdkGet<Paginated<SupplierItem>>(
      `${PURCHASES}/supplier-items${buildQuery({ supplierId, page: 1, pageSize: SUPPLIER_ITEMS_PAGE_SIZE })}`
    )
    return page.data
  },
  getSpendReport: (query) => sdkGet(`${PURCHASES}/reports/spend${buildQuery({ ...query })}`),
  getSupplierPerformance: (query) => sdkGet(`${PURCHASES}/reports/suppliers${buildQuery({ ...query })}`),
} satisfies PurchaseApi

const writeApi = {
  createOrder: (input) => sdkPost(`${PURCHASES}/orders`, input),
  submitOrder: (id) => sdkPost(`${PURCHASES}/orders/${id}/submit`, {}),
  sendOrder: async (id, params) => (await sdkPost<{ order: PurchaseOrder }>(`${PURCHASES}/orders/${id}/send`, params)).order,
  cancelOrder: (id, reason) => sdkPost(`${PURCHASES}/orders/${id}/cancel`, { reason }),
  closeOrder: (id, reason) => sdkPost(`${PURCHASES}/orders/${id}/close`, reason ? { reason } : {}),
  duplicateOrder: (id) => sdkPost(`${PURCHASES}/orders/${id}/duplicate`, {}),
  receiveOrder: (orderId, input) => sdkPost<Receipt>(`${PURCHASES}/orders/${orderId}/receipts`, input),
  retryReceipt: (id) => sdkPost(`${PURCHASES}/receipts/${id}/retry`, {}),
  previewNfe: (input) => sdkPost(`${PURCHASES}/nfe/preview`, input),
  createSupplier: (input) => sdkPost(`${PURCHASES}/suppliers`, input),
  updateSupplier: (id, input) => sdkPatch(`${PURCHASES}/suppliers/${id}`, input),
} satisfies Partial<PurchaseApi>

const approveApi = {
  approveOrder: (id) => sdkPost(`${PURCHASES}/orders/${id}/approve`, {}),
  rejectOrder: (id, reason) => sdkPost(`${PURCHASES}/orders/${id}/reject`, { reason }),
} satisfies Partial<PurchaseApi>

export function createPurchaseSdkApi(access: PurchaseApiAccess): PurchaseApi {
  return {
    ...readApi,
    ...(access.canWrite ? writeApi : {}),
    ...(access.canApprove ? approveApi : {}),
  }
}

/** Sonda barata: uma página de um fornecedor. */
export async function probePurchases(): Promise<void> {
  await sdkGet(`${PURCHASES}/suppliers${buildQuery({ page: 1, pageSize: 1 })}`)
}
