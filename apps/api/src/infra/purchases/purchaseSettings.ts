import { and, eq, inArray } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'

import * as schema from '@/infra/database/schema'

export const PURCHASES_ENABLED_SETTING_KEY = 'purchases.enabled'
export const PURCHASES_APPROVAL_THRESHOLD_SETTING_KEY = 'purchases.approval_threshold'

const MONEY_PATTERN = /^\d+(\.\d{1,2})?$/

export type PurchaseSettings = {
  /** Ligado por padrão (decisão do Anderson); `purchases.enabled = false` desliga o restaurante. */
  readonly enabled: boolean
  /** Total (2 casas) acima do qual o pedido pede aprovação; `null` = nunca pede. */
  readonly approvalThreshold: string | null
}

type Database = NodePgDatabase<typeof schema>

export function parseEnabledSetting(value: unknown): boolean {
  return value !== false && value !== 'false'
}

// Aceita número ou texto ("1500", "1500.5", "1500,50"); vazio, zero ou inválido = sem limite.
export function parseApprovalThresholdSetting(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const text = String(value).trim().replace(',', '.')
  if (!MONEY_PATTERN.test(text)) return null
  const cents = Math.round(Number(text) * 100)
  if (!Number.isFinite(cents) || cents <= 0) return null
  return (cents / 100).toFixed(2)
}

export function createPurchaseSettingsReader(database: Database): (establishmentId: string) => Promise<PurchaseSettings> {
  return async (establishmentId) => {
    const rows = await database
      .select({ key: schema.settings.key, value: schema.settings.value })
      .from(schema.settings)
      .where(
        and(
          eq(schema.settings.establishmentId, establishmentId),
          inArray(schema.settings.key, [PURCHASES_ENABLED_SETTING_KEY, PURCHASES_APPROVAL_THRESHOLD_SETTING_KEY])
        )
      )
    const valueOf = (key: string): unknown => rows.find((row) => row.key === key)?.value
    return {
      enabled: parseEnabledSetting(valueOf(PURCHASES_ENABLED_SETTING_KEY)),
      approvalThreshold: parseApprovalThresholdSetting(valueOf(PURCHASES_APPROVAL_THRESHOLD_SETTING_KEY)),
    }
  }
}
