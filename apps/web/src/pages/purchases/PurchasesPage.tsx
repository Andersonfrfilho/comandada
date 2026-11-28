import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import '@adatechnology/purchase-ui/styles.css'
import {
  PurchaseOrdersWorkspace,
  PurchaseProvider,
  PurchaseReportsWorkspace,
  PurchaseSuppliersWorkspace,
  type PurchaseCapabilities,
} from '@adatechnology/purchase-ui'
import { Link } from 'react-router-dom'

import { usePurchasesEnabled } from '@/hooks/usePurchasesEnabled'
import { createPurchaseSdkApi } from '@/lib/purchaseSdkApi'
import { useCan } from '@/stores/authStore'
import { StockTabs, type StockTabOption } from '@/pages/stock/StockTabs'

const PURCHASE_TAB = {
  ORDERS: 'orders',
  SUPPLIERS: 'suppliers',
  REPORTS: 'reports',
} as const
type PurchaseTab = (typeof PURCHASE_TAB)[keyof typeof PURCHASE_TAB]

// Sugestão de compra fica de fora até o Comandada ligar a porta de demanda do estoque.
const PURCHASE_TABS: readonly StockTabOption<PurchaseTab>[] = [
  { id: PURCHASE_TAB.ORDERS, label: 'Pedidos' },
  { id: PURCHASE_TAB.SUPPLIERS, label: 'Fornecedores' },
  { id: PURCHASE_TAB.REPORTS, label: 'Relatórios' },
]

/** Sem porta de demanda no Comandada: não há sugestão de compra para indicar na lista vazia. */
const PURCHASE_MESSAGES = { emptyOrders: 'Nenhum pedido ainda. Crie o primeiro em Novo pedido.' } as const

const PURCHASES_CAPABILITIES_QUERY_KEY = ['sdk-purchases-capabilities'] as const

export function PurchasesPage() {
  const { isEnabled, isLoading } = usePurchasesEnabled()
  const canWrite = useCan({ resource: 'purchases', action: 'write' })
  const canApprove = useCan({ resource: 'purchases', action: 'manage' })
  const canEditSettings = useCan({ resource: 'settings', action: 'write' })
  const purchaseApi = useMemo(() => createPurchaseSdkApi({ canWrite, canApprove }), [canWrite, canApprove])
  const [activeTab, setActiveTab] = useState<PurchaseTab>(PURCHASE_TAB.ORDERS)

  const { data: capabilities } = useQuery({
    queryKey: PURCHASES_CAPABILITIES_QUERY_KEY,
    enabled: isEnabled,
    staleTime: 5 * 60_000,
    queryFn: (): Promise<PurchaseCapabilities> => purchaseApi.getCapabilities!(),
  })

  return (
    <div className="space-y-4 p-4 lg:p-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-gray-900">Compras</h1>
      </header>
      {!isLoading && !isEnabled && (
        <div className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-600">
          <p className="font-semibold text-gray-900">Compras está desligado neste restaurante.</p>
          <p className="mt-1">
            Ligado, você cadastra fornecedores, faz pedidos de compra, confere a chegada com a nota e a conta entra no
            contas a pagar.
          </p>
          {canEditSettings && (
            <Link to="/settings" className="mt-3 inline-block font-semibold text-brand-700 hover:underline">
              Ligar em Configurações
            </Link>
          )}
        </div>
      )}
      {isEnabled && (
        <PurchaseProvider api={purchaseApi} messages={PURCHASE_MESSAGES}>
          <StockTabs tabs={PURCHASE_TABS} activeTab={activeTab} onChange={setActiveTab} />
          {activeTab === PURCHASE_TAB.ORDERS && <PurchaseOrdersWorkspace dispatchChannels={capabilities?.dispatchChannels ?? ['manual']} />}
          {activeTab === PURCHASE_TAB.SUPPLIERS && <PurchaseSuppliersWorkspace />}
          {activeTab === PURCHASE_TAB.REPORTS && <PurchaseReportsWorkspace />}
        </PurchaseProvider>
      )}
    </div>
  )
}
