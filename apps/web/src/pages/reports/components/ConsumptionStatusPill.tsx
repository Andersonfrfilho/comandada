import { CONSUMPTION_STATUS_COLORS, CONSUMPTION_STATUS_HINTS, CONSUMPTION_STATUS_LABELS, type ConsumptionStatus } from '@/lib/stockConsumptionReport'

export function ConsumptionStatusPill({ status }: { readonly status: ConsumptionStatus }): JSX.Element {
  return (
    <span
      title={CONSUMPTION_STATUS_HINTS[status]}
      tabIndex={0}
      className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${CONSUMPTION_STATUS_COLORS[status]}`}
    >
      {CONSUMPTION_STATUS_LABELS[status]}
    </span>
  )
}
