import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Download } from 'lucide-react'

export type ExportScope = 'filter' | 'page'
export type ExportFormat = 'csv' | 'excel'

const OPTIONS: ReadonlyArray<{ format: ExportFormat; scope: ExportScope; label: string }> = [
  { format: 'csv', scope: 'filter', label: 'CSV: todos do filtro' },
  { format: 'csv', scope: 'page', label: 'CSV: só esta página' },
  { format: 'excel', scope: 'filter', label: 'Excel: todos do filtro' },
  { format: 'excel', scope: 'page', label: 'Excel: só esta página' },
]

export function ConsumptionExportMenu({ onExport, isBusy, isDisabled }: {
  readonly onExport: (format: ExportFormat, scope: ExportScope) => void
  readonly isBusy: boolean
  readonly isDisabled: boolean
}): JSX.Element {
  const [isOpen, setIsOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!isOpen) return
    function handlePointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setIsOpen(false)
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setIsOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isOpen])

  return (
    <div ref={containerRef} className="relative w-full sm:w-auto">
      <button
        type="button"
        disabled={isDisabled || isBusy}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((current) => !current)}
        className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-50 sm:w-auto"
      >
        <Download className="h-4 w-4" aria-hidden />
        {isBusy ? 'Exportando...' : 'Exportar'}
        <ChevronDown className="h-4 w-4" aria-hidden />
      </button>
      {isOpen && (
        <div role="menu" className="absolute right-0 z-20 mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-gray-200 bg-white py-1 shadow-lg">
          {OPTIONS.map((option) => (
            <button
              key={`${option.format}-${option.scope}`}
              type="button"
              role="menuitem"
              onClick={() => {
                setIsOpen(false)
                onExport(option.format, option.scope)
              }}
              className="block min-h-[44px] w-full px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
