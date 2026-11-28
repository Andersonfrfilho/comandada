import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Info } from 'lucide-react'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/authStore'
import { toast } from '@/stores/toastStore'
import { useListParams } from '@/hooks/useListParams'
import { formatDecimal, formatInteger } from '@/lib/listing'
import {
  CONSUMPTION_SORT_FIELDS,
  CONSUMPTION_STATUSES,
  CONSUMPTION_STATUS_LABELS,
  consumptionCsv,
  consumptionSpreadsheet,
  defaultPeriod,
  type ConsumptionReport,
  type ConsumptionRow,
  type ConsumptionSortField,
  type ConsumptionStatus,
} from '@/lib/stockConsumptionReport'
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable'
import { Pagination } from '@/components/ui/Pagination'
import { FilterBar, FilterField, FilterSelect, SearchField } from '@/components/ui/ListFilters'
import { MaskedDateInput } from '@/components/ui/MaskedDateInput'
import { ConsumptionCards, formatQuantity, formatSignedQuantity } from './components/ConsumptionCards'
import { ConsumptionExportMenu, type ExportFormat, type ExportScope } from './components/ConsumptionExportMenu'
import { ConsumptionStatusPill } from './components/ConsumptionStatusPill'
import { ProductsWithoutRecipe } from './components/ProductsWithoutRecipe'

const EXPORT_PAGE_SIZE = 100
const STATUS_OPTIONS = CONSUMPTION_STATUSES.map((status) => ({ value: status, label: CONSUMPTION_STATUS_LABELS[status] }))

function isConsumptionStatus(value: string): value is ConsumptionStatus {
  return CONSUMPTION_STATUSES.some((status) => status === value)
}

function downloadFile(content: string, filename: string, mimeType: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

export function StockConsumptionPage() {
  const accessToken = useAuthStore((state) => state.accessToken)
  const initialPeriod = defaultPeriod()
  const list = useListParams<ConsumptionSortField>({
    sortFields: CONSUMPTION_SORT_FIELDS,
    defaultSort: { field: 'status', direction: 'asc' },
  })
  const from = list.filter('from') || initialPeriod.from
  const to = list.filter('to') || initialPeriod.to
  const statusParam = list.filter('status')
  const status: ConsumptionStatus | '' = isConsumptionStatus(statusParam) ? statusParam : ''
  const [isExporting, setIsExporting] = useState(false)

  function buildQuery(page: number, pageSize: number): string {
    const params = new URLSearchParams({ from, to, page: String(page), pageSize: String(pageSize), sortBy: list.sort.field, sortDirection: list.sort.direction })
    if (list.search) params.set('search', list.search)
    if (status) params.set('status', status)
    return params.toString()
  }

  const query = buildQuery(list.page, list.pageSize)
  const { data, isLoading, isError } = useQuery({
    queryKey: ['stock-consumption', query],
    queryFn: () => api.get<ConsumptionReport>(`/reports/stock-consumption?${query}`, accessToken ?? undefined),
    placeholderData: (previous) => previous,
  })

  async function fetchAllRows(): Promise<ConsumptionRow[]> {
    const first = await api.get<ConsumptionReport>(`/reports/stock-consumption?${buildQuery(1, EXPORT_PAGE_SIZE)}`, accessToken ?? undefined)
    const otherPages = Array.from({ length: first.totalPages - 1 }, (_, index) => index + 2)
    const rest = await Promise.all(
      otherPages.map((page) => api.get<ConsumptionReport>(`/reports/stock-consumption?${buildQuery(page, EXPORT_PAGE_SIZE)}`, accessToken ?? undefined))
    )
    return [...first.data, ...rest.flatMap((report) => report.data)]
  }

  async function handleExport(format: ExportFormat, scope: ExportScope) {
    setIsExporting(true)
    try {
      const rows = scope === 'page' ? (data?.data ?? []) : await fetchAllRows()
      const baseName = `estoque-x-consumo-${from}-a-${to}`
      if (format === 'csv') downloadFile(consumptionCsv(rows), `${baseName}.csv`, 'text/csv;charset=utf-8')
      else downloadFile(consumptionSpreadsheet(rows), `${baseName}.xls`, 'application/vnd.ms-excel')
    } catch {
      toast.error('Não foi possível exportar. Tente de novo.')
    } finally {
      setIsExporting(false)
    }
  }

  const columns: ReadonlyArray<DataTableColumn<ConsumptionRow, ConsumptionSortField>> = [
    { key: 'name', header: 'Insumo', sortField: 'name', render: (row) => <span className="font-medium text-gray-900">{row.ingredientName}</span> },
    { key: 'expected', header: 'Esperado', align: 'right', sortField: 'expected', defaultDirection: 'desc', render: (row) => <span className="whitespace-nowrap">{formatQuantity(row.expected, row.unit)}</span> },
    { key: 'recorded', header: 'Baixado', align: 'right', sortField: 'recorded', defaultDirection: 'desc', render: (row) => <span className="whitespace-nowrap">{formatQuantity(row.recorded, row.unit)}</span> },
    {
      key: 'difference',
      header: 'Diferença',
      align: 'right',
      sortField: 'difference',
      render: (row) => (
        <span className="whitespace-nowrap font-medium">
          {formatSignedQuantity(row.difference, row.unit)}
          {row.differencePercent !== null && <span className="ml-1 text-xs font-normal text-gray-500">({formatDecimal(row.differencePercent, 1)}%)</span>}
        </span>
      ),
    },
    { key: 'entries', header: 'Entradas', align: 'right', sortField: 'entries', defaultDirection: 'desc', render: (row) => <span className="whitespace-nowrap">{formatQuantity(row.entries, row.unit)}</span> },
    { key: 'adjustments', header: 'Ajustes', align: 'right', render: (row) => <span className="whitespace-nowrap">{formatSignedQuantity(row.adjustments, row.unit)}</span> },
    { key: 'losses', header: 'Perdas', align: 'right', render: (row) => <span className="whitespace-nowrap">{formatQuantity(row.losses, row.unit)}</span> },
    { key: 'currentLevel', header: 'Saldo', align: 'right', sortField: 'currentLevel', defaultDirection: 'desc', render: (row) => <span className="whitespace-nowrap">{formatQuantity(row.currentLevel, row.unit)}</span> },
    { key: 'status', header: 'Situação', sortField: 'status', render: (row) => <ConsumptionStatusPill status={row.status} /> },
  ]

  const hasActiveFilters = !!list.search || !!status
  const rows = data?.data ?? []
  return (
    <div className="mx-auto max-w-6xl p-4 md:p-6">
      <Link to="/reports" className="mb-3 inline-flex min-h-[44px] items-center gap-1 text-sm text-gray-500 hover:text-gray-800">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Relatórios
      </Link>
      <div className="mb-4">
        <h1 className="text-xl font-bold text-gray-900">Estoque x consumo</h1>
        <p className="text-sm text-gray-500">O que os pedidos vendidos deveriam ter gasto de cada insumo contra o que o estoque registrou.</p>
      </div>
      <div className="mb-4 flex gap-2 rounded-xl bg-blue-50 p-3 text-sm text-blue-900" role="note">
        <Info className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden />
        <p>
          O esperado usa as fichas como estão hoje: ficha editada no meio do período muda o esperado de todo o período. Entram pedidos em
          produção ou adiante; cancelados ficam de fora. Pedido nunca é bloqueado por falta de estoque, então este relatório mostra o que
          faltou lançar.
        </p>
      </div>

      <FilterBar
        hasActiveFilters={hasActiveFilters}
        onClear={() => {
          list.setSearchInput('')
          list.setFilter('status', null)
          list.setFilter('search', null)
        }}
      >
        <SearchField value={list.searchInput} onChange={list.setSearchInput} placeholder="Nome do insumo" label="Buscar insumo" />
        <FilterField label="De" className="w-full sm:w-40">
          <MaskedDateInput value={from} onChange={(value) => list.setFilter('from', value)} ariaLabel="Data inicial" />
        </FilterField>
        <FilterField label="Até" className="w-full sm:w-40">
          <MaskedDateInput value={to} onChange={(value) => list.setFilter('to', value)} ariaLabel="Data final" />
        </FilterField>
        <FilterField label="Situação" className="w-full sm:w-48">
          <FilterSelect value={status} onChange={(value) => list.setFilter('status', value || null)} options={STATUS_OPTIONS} allLabel="Todas" ariaLabel="Situação" />
        </FilterField>
        <div className="w-full sm:ml-auto sm:w-auto">
          <ConsumptionExportMenu onExport={handleExport} isBusy={isExporting} isDisabled={rows.length === 0} />
        </div>
      </FilterBar>

      <p className="mb-3 text-sm text-gray-600" aria-live="polite">
        {data ? `${formatInteger(data.total)} ${data.total === 1 ? 'insumo' : 'insumos'} no filtro` : ' '}
      </p>

      {isError && <p className="py-10 text-center text-red-500">Erro ao carregar o relatório.</p>}
      <ProductsWithoutRecipe products={data?.productsWithoutRecipe ?? []} />

      <div className="hidden md:block">
        <DataTable
          caption="Estoque x consumo por insumo"
          columns={columns}
          rows={rows}
          rowKey={(row) => row.ingredientId}
          isLoading={isLoading}
          emptyMessage={hasActiveFilters ? 'Nenhum insumo com esses filtros' : 'Nenhum consumo nem movimento de estoque no período'}
          sort={list.sort}
          onSort={list.setSort}
          minWidthClassName="min-w-[960px]"
          footer={<Pagination page={list.page} pageSize={list.pageSize} total={data?.total ?? 0} onPageChange={list.setPage} onPageSizeChange={list.setPageSize} />}
        />
      </div>
      <ConsumptionCards rows={rows} />
      <div className="md:hidden">
        {rows.length === 0 && !isLoading && <p className="py-10 text-center text-gray-400">Nenhum consumo nem movimento de estoque no período</p>}
        <Pagination variant="standalone" page={list.page} pageSize={list.pageSize} total={data?.total ?? 0} onPageChange={list.setPage} onPageSizeChange={list.setPageSize} />
      </div>
    </div>
  )
}
