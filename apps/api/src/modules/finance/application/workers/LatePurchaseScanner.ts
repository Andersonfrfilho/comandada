import { purchaseModule } from '@/infra/purchases/purchaseModule'
import { financeDueQueue } from '@/infra/queue/financeQueue'
import { FINANCE_DUE_JOB } from '@/infra/queue/QueueNames.constant'

const SCAN_CRON = '0 8 * * *'
const SCAN_TIME_ZONE = 'America/Sao_Paulo'

/**
 * Rodada diária de Compras: pedidos com previsão vencida e ainda abertos. O módulo avisa cada pedido uma vez por dia
 * (`onOrdersLate` → histórico do restaurante, o mesmo canal do aviso de vencimento das contas).
 */
export async function scanLatePurchaseOrders(): Promise<void> {
  const result = await purchaseModule.useCases.jobs.scanLateOrders()
  console.log('[LatePurchaseScanner] rodada de pedidos de compra atrasados', result)
}

export async function scheduleLatePurchaseScan(): Promise<void> {
  await financeDueQueue.add(
    FINANCE_DUE_JOB.SCAN_LATE_PURCHASES,
    {},
    {
      repeat: { pattern: SCAN_CRON, tz: SCAN_TIME_ZONE },
      jobId: 'late-purchase-scan',
      removeOnComplete: { count: 50 },
      removeOnFail: { count: 50 },
    }
  )
}
