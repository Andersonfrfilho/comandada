import { useQuery } from '@tanstack/react-query'

import { ApiError } from '@/lib/api'
import { probePurchases } from '@/lib/purchaseSdkApi'
import { useAuthStore } from '@/stores/authStore'

const PURCHASE_DISABLED_CODE = 'PURCHASE_DISABLED'
export const PURCHASES_ENABLED_QUERY_KEY = ['sdk-purchases-enabled'] as const

type PurchasesEnabledState = {
  readonly isLoading: boolean
  readonly isEnabled: boolean
}

/**
 * Compras desligado no restaurante responde 404 `PURCHASE_DISABLED` a toda rota. Uma listagem de um fornecedor é a
 * sonda; outro erro (rede, permissão) não conta como "desligado".
 */
export function usePurchasesEnabled(): PurchasesEnabledState {
  const hasSession = useAuthStore((state) => state.accessToken !== null)

  const { data, isLoading } = useQuery({
    queryKey: PURCHASES_ENABLED_QUERY_KEY,
    enabled: hasSession,
    staleTime: 60_000,
    retry: false,
    queryFn: async (): Promise<boolean> => {
      try {
        await probePurchases()
        return true
      } catch (error) {
        if (error instanceof ApiError && error.code === PURCHASE_DISABLED_CODE) return false
        throw error
      }
    },
  })

  return { isLoading: hasSession && isLoading, isEnabled: data === true }
}
