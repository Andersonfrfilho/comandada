import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { PurchaseHooks } from '@adatechnology/purchase-contracts'

import * as schema from '@/infra/database/schema'

type Database = NodePgDatabase<typeof schema>

export const PURCHASE_ALERT_ACTION = {
  APPROVAL_REQUESTED: 'purchase_approval_requested',
  ORDER_LATE: 'purchase_order_late',
} as const

/**
 * Avisos de Compras pelo mesmo canal do aviso de vencimento do contas a pagar: o histórico do restaurante
 * (`audit_logs`), lido por quem administra. Uma linha por pedido.
 */
export function createPurchaseAlertHooks(database: Database): Pick<PurchaseHooks, 'onApprovalRequested' | 'onOrdersLate'> {
  return {
    async onApprovalRequested(event) {
      await database.insert(schema.auditLogs).values({
        establishmentId: event.companyId,
        action: PURCHASE_ALERT_ACTION.APPROVAL_REQUESTED,
        resourceType: 'purchase_order',
        resourceId: event.orderId,
        metadata: { number: event.number, total: event.total, requestedBy: event.requestedBy ?? null, requiredPermission: 'purchases:manage' },
      })
    },
    async onOrdersLate(event) {
      if (event.orders.length === 0) return
      await database.insert(schema.auditLogs).values(
        event.orders.map((order) => ({
          establishmentId: event.companyId,
          action: PURCHASE_ALERT_ACTION.ORDER_LATE,
          resourceType: 'purchase_order',
          resourceId: order.orderId,
          metadata: {
            number: order.number,
            supplierId: order.supplierId,
            supplierName: order.supplierName,
            expectedAt: order.expectedAt,
            daysLate: order.daysLate,
          },
        }))
      )
    },
  }
}
