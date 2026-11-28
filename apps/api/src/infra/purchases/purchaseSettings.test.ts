import { describe, expect, it } from 'bun:test'

import { parseApprovalThresholdSetting, parseEnabledSetting } from './purchaseSettings'

describe('parseEnabledSetting', () => {
  it('liga só com true explícito', () => {
    expect(parseEnabledSetting(true)).toBe(true)
    expect(parseEnabledSetting('true')).toBe(true)
    expect(parseEnabledSetting(undefined)).toBe(false)
    expect(parseEnabledSetting('sim')).toBe(false)
    expect(parseEnabledSetting(false)).toBe(false)
  })
})

describe('parseApprovalThresholdSetting', () => {
  it('normaliza para duas casas', () => {
    expect(parseApprovalThresholdSetting('1500')).toBe('1500.00')
    expect(parseApprovalThresholdSetting(1500.5)).toBe('1500.50')
    expect(parseApprovalThresholdSetting('1500,25')).toBe('1500.25')
  })

  it('vazio, zero ou inválido = sem limite', () => {
    expect(parseApprovalThresholdSetting(undefined)).toBeNull()
    expect(parseApprovalThresholdSetting('')).toBeNull()
    expect(parseApprovalThresholdSetting('0')).toBeNull()
    expect(parseApprovalThresholdSetting('-10')).toBeNull()
    expect(parseApprovalThresholdSetting('abc')).toBeNull()
  })
})
