import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import path from 'path'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { sql } from 'drizzle-orm'
import { Pool } from 'pg'

import * as schema from '@/infra/database/schema'
import { runRecipeStockMigrations } from '@/infra/database/runRecipeStockMigrations'
import { createRecipeStockModules, type RecipeStockModules } from '@/infra/recipes/recipeStockModules'
import { DeductOrderStockUseCase } from '@/modules/products/application/use-cases/DeductOrderStockUseCase'
import { RestoreOrderStockUseCase } from '@/modules/products/application/use-cases/RestoreOrderStockUseCase'
import { GetStockConsumptionReportUseCase, type StockConsumptionInput } from './GetStockConsumptionReportUseCase'

// Relatório "Estoque x consumo" contra Postgres. Sem TEST_DATABASE_URL o teste é pulado.
const DATABASE_URL = process.env['TEST_DATABASE_URL']
const MIGRATIONS_FOLDER = path.join(import.meta.dir, '../../../../../drizzle/migrations')
const DAY_IN_MILLISECONDS = 86_400_000

describe.skipIf(!DATABASE_URL)('Relatório estoque x consumo (Postgres)', () => {
  let pool: Pool
  let db: NodePgDatabase<typeof schema>
  let modules: RecipeStockModules
  let deduct: DeductOrderStockUseCase
  let restore: RestoreOrderStockUseCase
  let report: GetStockConsumptionReportUseCase
  let establishmentId: string
  let otherEstablishmentId: string
  let flourId: string
  let cakeId: string
  let sodaId: string
  let comboId: string

  const query = (overrides: Partial<StockConsumptionInput> = {}): StockConsumptionInput => ({
    establishmentId,
    range: { from: new Date(Date.now() - DAY_IN_MILLISECONDS), to: new Date(Date.now() + DAY_IN_MILLISECONDS) },
    page: 1,
    pageSize: 20,
    sortBy: 'name',
    sortDirection: 'asc',
    ...overrides,
  })

  async function newOrder(productId: string, quantity: number, status: schema.Order['status'] = 'completed'): Promise<string> {
    const [order] = await db.insert(schema.orders).values({ establishmentId, channel: 'manual', type: 'pickup', totalAmount: '30', status, productionStartedAt: new Date() }).returning()
    await db.insert(schema.orderItems).values({ orderId: order!.id, productId, productName: 'Item', unitPrice: '30', quantity, totalPrice: '30' })
    return order!.id
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL })
    db = drizzle(pool, { schema })
    await runRecipeStockMigrations({ db })
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER })
    modules = createRecipeStockModules({ database: db, isStockEnabled: () => true })
    deduct = new DeductOrderStockUseCase(db, modules.stockModule.useCases.deductOrder)
    restore = new RestoreOrderStockUseCase(db)
    report = new GetStockConsumptionReportUseCase(db, (lookup) => modules.recipeModule.useCases.lookupRecipes.execute(lookup))
  })

  afterAll(async () => {
    await pool?.end()
  })

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE establishments CASCADE`)
    await db.execute(sql`TRUNCATE recipes.recipe_lines, recipes.recipes, recipes.ingredients, stock.movements, stock.batches, stock.levels, stock.deductions CASCADE`)
    const [first, second] = await db.insert(schema.establishments).values([{ name: 'Demo' }, { name: 'Outra' }]).returning({ id: schema.establishments.id })
    establishmentId = first!.id
    otherEstablishmentId = second!.id

    const flour = await modules.recipeModule.useCases.createIngredient.execute({
      companyId: establishmentId,
      input: { name: 'Farinha', unit: 'kg', costPerUnit: '10', supplier: null, notes: null },
    })
    flourId = flour.id
    await modules.stockModule.useCases.receiveBatch.execute({
      companyId: establishmentId,
      input: { ingredientId: flourId, quantity: '10', batchCode: 'L1', costPerUnit: '10', expiresAt: new Date(Date.now() + DAY_IN_MILLISECONDS).toISOString() },
    })
    const products = await db.insert(schema.products).values([
      { establishmentId, name: 'Bolo', slug: 'bolo', price: '30' },
      { establishmentId, name: 'Refri', slug: 'refri', price: '8' },
      { establishmentId, name: 'Combo', slug: 'combo', price: '50', isKit: true },
    ]).returning({ id: schema.products.id, name: schema.products.name })
    cakeId = products.find((product) => product.name === 'Bolo')!.id
    sodaId = products.find((product) => product.name === 'Refri')!.id
    comboId = products.find((product) => product.name === 'Combo')!.id
    await modules.recipeModule.useCases.saveRecipe.execute({
      companyId: establishmentId,
      productId: cakeId,
      input: { yieldPortions: '1', preparationTimeMinutes: null, instructions: '', lines: [{ ingredientId: flourId, quantity: '200', unit: 'g', notes: null }] },
    })
    await db.insert(schema.productComponents).values({ kitProductId: comboId, componentProductId: cakeId, quantity: 2 })
  })

  it('pedido baixado (bolo e combo) bate com o esperado e fica ok', async () => {
    const cakeOrder = await newOrder(cakeId, 3)
    const comboOrder = await newOrder(comboId, 1)
    await deduct.execute({ orderId: cakeOrder, establishmentId })
    await deduct.execute({ orderId: comboOrder, establishmentId })

    const result = await report.execute(query())

    // 3 bolos x 200 g + 1 combo x 2 bolos x 200 g = 1 kg.
    expect(result.data).toHaveLength(1)
    expect(result.data[0]).toMatchObject({ ingredientName: 'Farinha', unit: 'kg', expected: '1.0000', recorded: '1.0000', difference: '0.0000', currentLevel: '9.0000', status: 'ok' })
  })

  it('pedido cancelado fica fora do esperado e a devolução sai do registrado', async () => {
    const kept = await newOrder(cakeId, 1)
    const cancelled = await newOrder(cakeId, 5)
    await deduct.execute({ orderId: kept, establishmentId })
    await deduct.execute({ orderId: cancelled, establishmentId })
    await db.update(schema.orders).set({ status: 'cancelled' }).where(sql`id = ${cancelled}`)
    await restore.execute({ orderId: cancelled, establishmentId })

    const [row] = (await report.execute(query())).data
    expect(row).toMatchObject({ expected: '0.2000', recorded: '0.2000', status: 'ok' })
  })

  it('pedido que ninguém baixou aparece como baixa a menos, e produto sem ficha é listado', async () => {
    await newOrder(cakeId, 10)
    await newOrder(sodaId, 4)

    const result = await report.execute(query())

    expect(result.data[0]).toMatchObject({ ingredientName: 'Farinha', expected: '2.0000', recorded: '0.0000', difference: '-2.0000', status: 'under' })
    expect(result.productsWithoutRecipe).toEqual([{ productId: sodaId, productName: 'Item', quantity: 4 }])
    expect(result.statusCounts.under).toBe(1)
  })

  it('período sem pedidos e sem movimento não lista o insumo; busca e status filtram', async () => {
    const outside = { from: new Date(Date.now() - 10 * DAY_IN_MILLISECONDS), to: new Date(Date.now() - 9 * DAY_IN_MILLISECONDS) }
    expect((await report.execute(query({ range: outside }))).total).toBe(0)

    await newOrder(cakeId, 1)
    expect((await report.execute(query({ search: 'farin' }))).total).toBe(1)
    expect((await report.execute(query({ search: 'ovo' }))).total).toBe(0)
    expect((await report.execute(query({ status: 'ok' }))).total).toBe(0)
  })

  it('nunca mostra dado de outra empresa', async () => {
    await newOrder(cakeId, 1)
    expect((await report.execute(query({ establishmentId: otherEstablishmentId }))).total).toBe(0)
  })
})
