import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { randomUUID } from 'crypto'
import path from 'path'
import { and, eq, sql } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { createExpenseModule, runExpenseMigrations, type ExpenseModule } from '@adatechnology/expense-module'
import { createOrderSchema, createSupplierSchema, listSuppliersQuerySchema, receiveSchema } from '@adatechnology/purchase-contracts'
import { listLevelsQuerySchema } from '@adatechnology/stock-contracts'
import { runPurchaseMigrations, type PurchaseModule } from '@adatechnology/purchase-module'
import { Pool } from 'pg'

import * as schema from '@/infra/database/schema'
import { runRecipeStockMigrations } from '@/infra/database/runRecipeStockMigrations'
import { createRecipeStockModules, type RecipeStockModules } from '@/infra/recipes/recipeStockModules'
import { PURCHASE_ALERT_ACTION } from './purchaseAlerts'
import { PURCHASES_EXPENSE_CATEGORY_NAME } from './purchasePayables'
import { createPurchasePaymentSyncHooks } from './purchasePaymentSync'
import { createComandadaPurchaseModule } from './purchaseModule'
import { createPurchaseSettingsReader } from './purchaseSettings'
import { createPurchaseStockPorts } from './purchaseStockPorts'

// Compras ligado à ficha, ao estoque e ao contas a pagar do Comandada, contra Postgres de verdade.
// Sem TEST_DATABASE_URL o teste é pulado. Ex.: TEST_DATABASE_URL=postgres://… bun test purchaseModule
const DATABASE_URL = process.env['TEST_DATABASE_URL']
const MIGRATIONS_FOLDER = path.join(import.meta.dir, '../../../drizzle/migrations')

describe.skipIf(!DATABASE_URL)('Compras no Comandada (Postgres)', () => {
  let pool: Pool
  let db: NodePgDatabase<typeof schema>
  let stockModules: RecipeStockModules
  let expenses: ExpenseModule
  let purchases: PurchaseModule
  let establishmentId: string
  let otherEstablishmentId: string
  let salmonId: string
  const buyer = randomUUID()
  const manager = randomUUID()

  async function setSetting(key: string, value: unknown, establishment = establishmentId): Promise<void> {
    await db.insert(schema.settings).values({ establishmentId: establishment, key, value })
  }

  async function newEstablishment(name: string): Promise<string> {
    const [row] = await db.insert(schema.establishments).values({ name }).returning({ id: schema.establishments.id })
    return row!.id
  }

  async function sentOrder(quantity: string, expectedAt = '2099-12-01') {
    const supplier = await purchases.useCases.suppliers.create({
      companyId: establishmentId,
      input: createSupplierSchema.parse({ name: 'Peixaria', whatsapp: '+55 11 99999-0000', paymentTermDays: [30, 60] }),
    })
    const draft = await purchases.useCases.orders.create({
      companyId: establishmentId,
      actorId: buyer,
      input: createOrderSchema.parse({
        supplierId: supplier.id,
        expectedAt,
        lines: [{ itemRef: salmonId, itemName: 'Salmão', purchaseUnit: 'kg', quantity, unitPrice: '80' }],
      }),
    })
    await purchases.useCases.orders.submit({ companyId: establishmentId, actorId: buyer, id: draft.id })
    const sent = await purchases.useCases.orders.send({
      companyId: establishmentId,
      actorId: buyer,
      id: draft.id,
      input: { channel: 'manual', withPrices: false },
    })
    return { supplier, order: sent.order }
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL })
    db = drizzle(pool, { schema })
    await runRecipeStockMigrations({ db })
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER })
    await runExpenseMigrations({ db, migrate })
    await runPurchaseMigrations({ db, migrate })
    // Mesma montagem do processo: estoque lê de Compras, contas a pagar avisa Compras na baixa.
    const readSettings = createPurchaseSettingsReader(db)
    stockModules = createRecipeStockModules({
      database: db,
      isStockEnabled: () => true,
      purchasePorts: createPurchaseStockPorts({
        resolvePurchaseModule: async () => purchases,
        isPurchasesEnabled: async (id) => (await readSettings(id)).enabled,
      }),
    })
    expenses = createExpenseModule({
      db,
      hooks: createPurchasePaymentSyncHooks(async () => (params) => purchases.useCases.receipts.recordPayment(params)),
    })
    purchases = createComandadaPurchaseModule({ database: db, expenseModule: expenses, ...stockModules })
  })

  afterAll(async () => {
    await pool?.end()
  })

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE establishments CASCADE`)
    await db.execute(sql`TRUNCATE recipes.recipe_lines, recipes.recipes, recipes.ingredients, stock.movements, stock.batches, stock.levels, stock.deductions CASCADE`)
    await db.execute(sql`TRUNCATE purchase.receipt_payments, purchase.receipt_lines, purchase.receipts, purchase.order_lines, purchase.orders, purchase.order_counters, purchase.supplier_items, purchase.suppliers CASCADE`)
    await db.execute(sql`TRUNCATE expense.expenses CASCADE`)
    establishmentId = await newEstablishment('Yuyaki')
    otherEstablishmentId = await newEstablishment('Outro')
    await setSetting('purchases.enabled', true)
    await setSetting('purchases.enabled', true, otherEstablishmentId)
    const salmon = await stockModules.recipeModule.useCases.createIngredient.execute({
      companyId: establishmentId,
      input: { name: 'Salmão', unit: 'kg', costPerUnit: '70', supplier: null, notes: null },
    })
    salmonId = salmon.id
  })

  it('desligado no restaurante: Compras responde que não existe', async () => {
    const offId = await newEstablishment('Sem compras')
    await expect(purchases.useCases.suppliers.list({ companyId: offId, query: listSuppliersQuerySchema.parse({}) })).rejects.toMatchObject({
      code: 'PURCHASE_DISABLED',
    })
  })

  it('acima do limite pede aprovação, avisa no histórico e quem pediu não aprova', async () => {
    await setSetting('purchases.approval_threshold', '1000')
    const supplier = await purchases.useCases.suppliers.create({ companyId: establishmentId, input: createSupplierSchema.parse({ name: 'Peixaria' }) })
    const draft = await purchases.useCases.orders.create({
      companyId: establishmentId,
      actorId: buyer,
      input: createOrderSchema.parse({
        supplierId: supplier.id,
        lines: [{ itemRef: salmonId, itemName: 'Salmão', purchaseUnit: 'kg', quantity: '20', unitPrice: '80' }],
      }),
    })
    const pending = await purchases.useCases.orders.submit({ companyId: establishmentId, actorId: buyer, id: draft.id })
    expect(pending.status).toBe('pending_approval')
    await expect(purchases.useCases.orders.approve({ companyId: establishmentId, actorId: buyer, id: draft.id })).rejects.toMatchObject({
      code: 'PURCHASE_SELF_APPROVAL',
    })
    const approved = await purchases.useCases.orders.approve({ companyId: establishmentId, actorId: manager, id: draft.id })
    expect(approved.status).toBe('approved')
    const alerts = await db
      .select()
      .from(schema.auditLogs)
      .where(and(eq(schema.auditLogs.establishmentId, establishmentId), eq(schema.auditLogs.action, PURCHASE_ALERT_ACTION.APPROVAL_REQUESTED)))
    expect(alerts).toHaveLength(1)
    expect(alerts[0]?.resourceId).toBe(draft.id)
  })

  it('chegada parcial: entra no estoque uma vez, o resto fica a caminho, conta parcelada e custo do insumo atualizado', async () => {
    const { order } = await sentOrder('10')
    const line = order.lines[0]!
    const input = receiveSchema.parse({
      idempotencyKey: 'chegada-1',
      invoiceKey: '35261112345678000190550010000010011000010010',
      invoiceNumber: '1001',
      freight: '20',
      lines: [{ orderLineId: line.id, quantity: '4', unitPrice: '80', batchCode: 'L1', expiresAt: '2026-12-10' }],
    })
    const first = await purchases.useCases.receipts.receive({ companyId: establishmentId, actorId: buyer, orderId: order.id, input })
    const again = await purchases.useCases.receipts.receive({ companyId: establishmentId, actorId: buyer, orderId: order.id, input })
    expect(again.id).toBe(first.id)
    expect(first.stockStatus).toBe('done')
    expect(first.payableStatus).toBe('done')

    const [level] = await stockModules.stockModule.useCases.getLevels.getLevels({ companyId: establishmentId, ingredientIds: [salmonId] })
    expect(Number(level?.quantity)).toBe(4)
    const [levelView] = (await stockModules.stockModule.useCases.listLevels.execute({ companyId: establishmentId, query: listLevelsQuerySchema.parse({}) })).data
    expect(Number(levelView?.incomingQuantity)).toBe(6)
    const incoming = await purchases.useCases.insights.incoming({ companyId: establishmentId, itemRefs: [salmonId] })
    expect(Number(incoming[0]?.quantity)).toBe(6)

    // Frete de 20 nos 4 kg: 80 + 5 = 85 por kg.
    const salmon = await stockModules.recipeModule.useCases.getIngredient.execute({ companyId: establishmentId, id: salmonId })
    expect(Number(salmon.costPerUnit)).toBe(85)

    const expense = await expenses.expenses.findExpenseBySourceRef({ companyId: establishmentId, sourceRef: `purchase-receipt:${first.id}` })
    expect(expense?.supplier).toBe('Peixaria')
    const occurrences = await expenses.expenses.listOccurrences({ companyId: establishmentId, expenseId: expense!.id })
    expect(occurrences).toHaveLength(2)
    const categories = await expenses.expenses.listCategories({ companyId: establishmentId })
    expect(categories.filter((category) => category.name === PURCHASES_EXPENSE_CATEGORY_NAME)).toHaveLength(1)

    await expect(
      purchases.useCases.receipts.receive({
        companyId: establishmentId,
        actorId: buyer,
        orderId: order.id,
        input: receiveSchema.parse({ ...input, idempotencyKey: 'chegada-2' }),
      })
    ).rejects.toMatchObject({ code: 'PURCHASE_INVOICE_ALREADY_RECEIVED' })
  })

  it('baixa das parcelas no contas a pagar deixa a nota paga; reabrir volta para parcial', async () => {
    const { order } = await sentOrder('2')
    const receipt = await purchases.useCases.receipts.receive({
      companyId: establishmentId,
      actorId: buyer,
      orderId: order.id,
      input: receiveSchema.parse({ idempotencyKey: 'chegada-paga', lines: [{ orderLineId: order.lines[0]!.id, quantity: '2' }] }),
    })
    const expense = await expenses.expenses.findExpenseBySourceRef({ companyId: establishmentId, sourceRef: `purchase-receipt:${receipt.id}` })
    const occurrences = await expenses.expenses.listOccurrences({ companyId: establishmentId, expenseId: expense!.id })
    for (const occurrence of occurrences) {
      await expenses.expenses.settleOccurrence({ companyId: establishmentId, id: occurrence.id })
    }
    expect((await purchases.useCases.receipts.get({ companyId: establishmentId, id: receipt.id })).paymentStatus).toBe('paid')

    await expenses.expenses.reopenOccurrence({ companyId: establishmentId, id: occurrences[0]!.id })
    expect((await purchases.useCases.receipts.get({ companyId: establishmentId, id: receipt.id })).paymentStatus).toBe('partial')
  })

  it('pedido com previsão vencida vira aviso de atraso no histórico, uma vez por dia', async () => {
    const { order } = await sentOrder('1', '2020-01-10')
    await purchases.useCases.jobs.scanLateOrders()
    await purchases.useCases.jobs.scanLateOrders()
    const alerts = await db
      .select()
      .from(schema.auditLogs)
      .where(and(eq(schema.auditLogs.establishmentId, establishmentId), eq(schema.auditLogs.action, PURCHASE_ALERT_ACTION.ORDER_LATE)))
    expect(alerts.map((alert) => alert.resourceId)).toEqual([order.id])
  })

  it('outro restaurante não vê o pedido', async () => {
    const { order } = await sentOrder('1')
    await expect(purchases.useCases.orders.get({ companyId: otherEstablishmentId, id: order.id })).rejects.toMatchObject({ statusCode: 404 })
  })
})
