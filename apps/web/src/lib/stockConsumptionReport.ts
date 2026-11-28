export const CONSUMPTION_STATUS_LABELS = {
  ok: 'Ok',
  under: 'Baixa a menos',
  over: 'Baixa a mais',
  no_recipe: 'Sem ficha',
  negative: 'Estoque negativo',
} as const
export type ConsumptionStatus = keyof typeof CONSUMPTION_STATUS_LABELS

export const CONSUMPTION_STATUS_HINTS: Record<ConsumptionStatus, string> = {
  ok: 'A baixa registrada está a menos de 2% do que as fichas esperavam.',
  under: 'Saiu menos do estoque do que os pedidos pedem: provável pedido sem baixa ou ficha com quantidade a mais.',
  over: 'Saiu mais do estoque do que os pedidos pedem: provável desperdício, ajuste ou ficha com quantidade a menos.',
  no_recipe: 'Saiu estoque deste insumo, mas nenhuma ficha vendida no período o usa.',
  negative: 'O saldo está abaixo de zero: provável entrada de compra que ninguém lançou.',
}

export const CONSUMPTION_STATUS_COLORS: Record<ConsumptionStatus, string> = {
  ok: 'bg-green-100 text-green-800',
  under: 'bg-amber-100 text-amber-800',
  over: 'bg-orange-100 text-orange-800',
  no_recipe: 'bg-purple-100 text-purple-800',
  negative: 'bg-red-100 text-red-700',
}

export const CONSUMPTION_STATUSES = Object.keys(CONSUMPTION_STATUS_LABELS) as ConsumptionStatus[]

export interface ConsumptionRow {
  ingredientId: string
  ingredientName: string
  unit: string
  expected: string
  recorded: string
  difference: string
  differencePercent: string | null
  entries: string
  adjustments: string
  losses: string
  currentLevel: string
  status: ConsumptionStatus
}

export interface ProductWithoutRecipe {
  productId: string
  productName: string
  quantity: number
}

export interface ConsumptionReport {
  data: ConsumptionRow[]
  total: number
  page: number
  pageSize: number
  totalPages: number
  statusCounts: Record<ConsumptionStatus, number>
  productsWithoutRecipe: ProductWithoutRecipe[]
}

export const CONSUMPTION_SORT_FIELDS = ['name', 'expected', 'recorded', 'difference', 'entries', 'currentLevel', 'status'] as const
export type ConsumptionSortField = (typeof CONSUMPTION_SORT_FIELDS)[number]

const DAY_IN_MILLISECONDS = 86_400_000
export const DEFAULT_PERIOD_DAYS = 30

/** "AAAA-MM-DD" do dia do calendário local. */
export function toIsoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

export function defaultPeriod(now: Date = new Date()): { from: string; to: string } {
  return { from: toIsoDate(new Date(now.getTime() - (DEFAULT_PERIOD_DAYS - 1) * DAY_IN_MILLISECONDS)), to: toIsoDate(now) }
}

/** "2026-11-28" → "28/11/2026"; texto que não é data volta vazio. */
export function isoToBrazilianDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return match ? `${match[3]}/${match[2]}/${match[1]}` : ''
}

/** Digitação com máscara: só dígitos, barras nos lugares (até 8 dígitos). */
export function maskBrazilianDate(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8)
  if (digits.length <= 2) return digits
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`
}

/** "28/11/2026" → "2026-11-28"; vazio quando incompleta ou inexistente (31/02). */
export function brazilianDateToIso(text: string): string {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text)
  if (!match) return ''
  const [, day, month, year] = match
  const date = new Date(Number(year), Number(month) - 1, Number(day))
  const isReal = date.getFullYear() === Number(year) && date.getMonth() === Number(month) - 1 && date.getDate() === Number(day)
  return isReal ? `${year}-${month}-${day}` : ''
}

const STATUS_FILE_HEADER = ['Insumo', 'Unidade', 'Esperado', 'Baixado', 'Diferença', 'Diferença (%)', 'Entradas', 'Ajustes', 'Perdas', 'Saldo atual', 'Situação'] as const

function exportCells(row: ConsumptionRow): (string | number)[] {
  return [
    row.ingredientName,
    row.unit,
    Number(row.expected),
    Number(row.recorded),
    Number(row.difference),
    row.differencePercent === null ? '' : Number(row.differencePercent),
    Number(row.entries),
    Number(row.adjustments),
    Number(row.losses),
    Number(row.currentLevel),
    CONSUMPTION_STATUS_LABELS[row.status],
  ]
}

function decimalComma(value: number): string {
  return String(Math.round(value * 10_000) / 10_000).replace('.', ',')
}

/** Ponto e vírgula e vírgula decimal: abre direto no Excel em português. */
export function consumptionCsv(rows: readonly ConsumptionRow[]): string {
  const escape = (cell: string) => (/[;"\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)
  const lines = rows.map((row) =>
    exportCells(row)
      .map((cell) => escape(typeof cell === 'number' ? decimalComma(cell) : cell))
      .join(';')
  )
  return `﻿${[STATUS_FILE_HEADER.join(';'), ...lines].join('\n')}\n`
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Planilha XML 2003 (.xls): o Excel e o LibreOffice abrem com números de verdade, sem biblioteca extra. */
export function consumptionSpreadsheet(rows: readonly ConsumptionRow[]): string {
  const cell = (value: string | number) =>
    typeof value === 'number'
      ? `<Cell><Data ss:Type="Number">${value}</Data></Cell>`
      : `<Cell><Data ss:Type="String">${escapeXml(value)}</Data></Cell>`
  const xmlRow = (cells: (string | number)[]) => `<Row>${cells.map(cell).join('')}</Row>`
  const body = [xmlRow([...STATUS_FILE_HEADER]), ...rows.map((row) => xmlRow(exportCells(row)))].join('')
  return `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Estoque x consumo"><Table>${body}</Table></Worksheet></Workbook>`
}
