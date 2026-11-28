import { formatDecimal } from '@/lib/listing'
import type { ConsumptionRow } from '@/lib/stockConsumptionReport'
import { ConsumptionStatusPill } from './ConsumptionStatusPill'

const QUANTITY_DIGITS = 3

export function formatQuantity(value: string, unit: string): string {
  return `${formatDecimal(value, QUANTITY_DIGITS)} ${unit}`
}

export function formatSignedQuantity(value: string, unit: string): string {
  const prefix = Number(value) > 0 ? '+' : ''
  return `${prefix}${formatQuantity(value, unit)}`
}

function Metric({ label, value }: { readonly label: string; readonly value: string }): JSX.Element {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-gray-500">{label}</dt>
      <dd className="truncate text-sm font-medium text-gray-900">{value}</dd>
    </div>
  )
}

// Celular: um cartão por insumo, com as mesmas informações da tabela.
export function ConsumptionCards({ rows }: { readonly rows: readonly ConsumptionRow[] }): JSX.Element {
  return (
    <ul className="space-y-3 md:hidden">
      {rows.map((row) => (
        <li key={row.ingredientId} className="rounded-xl bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-start justify-between gap-2">
            <p className="min-w-0 break-words font-medium text-gray-900">{row.ingredientName}</p>
            <ConsumptionStatusPill status={row.status} />
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
            <Metric label="Esperado" value={formatQuantity(row.expected, row.unit)} />
            <Metric label="Baixado" value={formatQuantity(row.recorded, row.unit)} />
            <Metric label="Diferença" value={formatSignedQuantity(row.difference, row.unit)} />
            <Metric label="Saldo atual" value={formatQuantity(row.currentLevel, row.unit)} />
            <Metric label="Entradas" value={formatQuantity(row.entries, row.unit)} />
            <Metric label="Ajustes / perdas" value={`${formatSignedQuantity(row.adjustments, row.unit)} / ${formatQuantity(row.losses, row.unit)}`} />
          </dl>
        </li>
      ))}
    </ul>
  )
}
