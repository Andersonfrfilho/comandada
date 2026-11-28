import { describe, expect, it } from 'bun:test'
import {
  brazilianDateToIso,
  consumptionCsv,
  consumptionSpreadsheet,
  defaultPeriod,
  isoToBrazilianDate,
  maskBrazilianDate,
  type ConsumptionRow,
} from './stockConsumptionReport'

const row: ConsumptionRow = {
  ingredientId: 'flour',
  ingredientName: 'Farinha; "tipo 1" & cia',
  unit: 'kg',
  expected: '2.5000',
  recorded: '2.0000',
  difference: '-0.5000',
  differencePercent: '-20.0',
  entries: '10.0000',
  adjustments: '0.0000',
  losses: '0.1000',
  currentLevel: '7.4000',
  status: 'under',
}

describe('datas do filtro', () => {
  it('mascara enquanto digita e converte para ISO', () => {
    expect(maskBrazilianDate('2811')).toBe('28/11')
    expect(maskBrazilianDate('28112026999')).toBe('28/11/2026')
    expect(brazilianDateToIso('28/11/2026')).toBe('2026-11-28')
    expect(isoToBrazilianDate('2026-11-28')).toBe('28/11/2026')
  })
  it('recusa data incompleta ou inexistente', () => {
    expect(brazilianDateToIso('28/11')).toBe('')
    expect(brazilianDateToIso('31/02/2026')).toBe('')
  })
  it('período padrão são os últimos 30 dias incluindo hoje', () => {
    expect(defaultPeriod(new Date(2026, 10, 28, 12))).toEqual({ from: '2026-10-30', to: '2026-11-28' })
  })
})

describe('exportação', () => {
  it('CSV com ponto e vírgula, vírgula decimal e texto escapado', () => {
    const csv = consumptionCsv([row])
    const [header, line] = csv.replace('﻿', '').split('\n')
    expect(header).toBe('Insumo;Unidade;Esperado;Baixado;Diferença;Diferença (%);Entradas;Ajustes;Perdas;Saldo atual;Situação')
    expect(line).toBe('"Farinha; ""tipo 1"" & cia";kg;2,5;2;-0,5;-20;10;0;0,1;7,4;Baixa a menos')
  })
  it('planilha tem número como número e escapa o XML do nome', () => {
    const sheet = consumptionSpreadsheet([row])
    expect(sheet).toContain('<Data ss:Type="Number">2.5</Data>')
    expect(sheet).toContain('Farinha; &quot;tipo 1&quot; &amp; cia')
  })
})
