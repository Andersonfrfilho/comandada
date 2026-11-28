import { useEffect, useState } from 'react'
import { brazilianDateToIso, isoToBrazilianDate, maskBrazilianDate } from '@/lib/stockConsumptionReport'

// Data digitável DD/MM/AAAA sem o seletor nativo do navegador; só avisa a tela quando a data é real.
export function MaskedDateInput({ value, onChange, ariaLabel }: {
  readonly value: string
  readonly onChange: (isoDate: string) => void
  readonly ariaLabel: string
}): JSX.Element {
  const [text, setText] = useState(isoToBrazilianDate(value))

  useEffect(() => {
    setText((current) => (brazilianDateToIso(current) === value ? current : isoToBrazilianDate(value)))
  }, [value])

  function handleChange(raw: string) {
    const masked = maskBrazilianDate(raw)
    setText(masked)
    const iso = brazilianDateToIso(masked)
    if (iso) onChange(iso)
  }

  const isInvalid = text.length === 10 && !brazilianDateToIso(text)
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      placeholder="DD/MM/AAAA"
      aria-label={ariaLabel}
      aria-invalid={isInvalid}
      value={text}
      onChange={(event) => handleChange(event.target.value)}
      className={`w-full rounded-lg border bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 ${isInvalid ? 'border-red-400' : 'border-gray-300'}`}
    />
  )
}
