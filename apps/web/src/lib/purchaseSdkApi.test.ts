import { describe, expect, it } from 'bun:test'

import { createPurchaseSdkApi } from './purchaseSdkApi'

describe('createPurchaseSdkApi', () => {
  it('só leitura: sem botões de criar, receber ou aprovar', () => {
    const api = createPurchaseSdkApi({ canWrite: false, canApprove: false })
    expect(api.listOrders).toBeDefined()
    expect(api.createOrder).toBeUndefined()
    expect(api.receiveOrder).toBeUndefined()
    expect(api.approveOrder).toBeUndefined()
  })

  it('escrever não dá aprovar; manage dá aprovar e recusar', () => {
    const writer = createPurchaseSdkApi({ canWrite: true, canApprove: false })
    expect(writer.createOrder).toBeDefined()
    expect(writer.approveOrder).toBeUndefined()
    const approver = createPurchaseSdkApi({ canWrite: true, canApprove: true })
    expect(approver.approveOrder).toBeDefined()
    expect(approver.rejectOrder).toBeDefined()
  })

  it('sem porta de demanda, sem sugestão', () => {
    expect(createPurchaseSdkApi({ canWrite: true, canApprove: true }).getSuggestion).toBeUndefined()
  })
})
