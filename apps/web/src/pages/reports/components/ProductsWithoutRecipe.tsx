import { useState } from 'react'
import { AlertTriangle, ChevronDown } from 'lucide-react'
import { plural } from '@/lib/listing'
import type { ProductWithoutRecipe } from '@/lib/stockConsumptionReport'

export function ProductsWithoutRecipe({ products }: { readonly products: readonly ProductWithoutRecipe[] }): JSX.Element | null {
  const [isOpen, setIsOpen] = useState(false)
  if (products.length === 0) return null
  return (
    <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((current) => !current)}
        className="flex min-h-[44px] w-full items-center gap-2 px-4 py-3 text-left text-sm font-medium text-amber-900"
      >
        <AlertTriangle className="h-4 w-4 flex-shrink-0" aria-hidden />
        <span className="flex-1">{plural(products.length, 'produto vendido sem ficha', 'produtos vendidos sem ficha')}: o consumo deles não entra no esperado</span>
        <ChevronDown className={`h-4 w-4 flex-shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {isOpen && (
        <ul className="divide-y divide-amber-200 border-t border-amber-200 px-4 text-sm text-amber-900">
          {products.map((product) => (
            <li key={product.productId} className="flex justify-between gap-3 py-2">
              <span className="min-w-0 break-words">{product.productName}</span>
              <span className="whitespace-nowrap">{plural(product.quantity, 'vendido', 'vendidos')}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
