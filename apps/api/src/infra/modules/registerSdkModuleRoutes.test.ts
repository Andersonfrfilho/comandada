import { describe, expect, it } from 'bun:test'
import { createCouponRoutes } from '@adatechnology/coupon-module'
import { createPurchaseRoutes } from '@adatechnology/purchase-module'
import { createRecipeRoutes } from '@adatechnology/recipe-module'
import { createStockRoutes } from '@adatechnology/stock-module'
import { createModuleFetchRouter } from '@adatechnology/module-http/fetch'

import { couponModule } from '@/infra/coupons/couponModule'
import { purchaseModule } from '@/infra/purchases/purchaseModule'
import { recipeModule, stockModule } from '@/infra/recipes/recipeStockModules'
import { createModuleAuthResolver, mapPermissionsToScopes } from './moduleAuthResolver'
import { COUPON_SERVICE_SCOPE, MODULE_BASE_PATH, RECIPES_DELETE_SCOPE, STOCK_DELETE_SCOPE } from './moduleScopes.constant'
import { requireDeleteScope, selectHttpCouponRoutes, selectHttpPurchaseRoutes } from './registerSdkModuleRoutes'

const COMPANY_ID = '00000000-0000-4000-8000-00000000000a'

describe('rotas de cupom expostas por HTTP', () => {
  const routes = selectHttpCouponRoutes(createCouponRoutes({ module: couponModule }))

  it('não registra resgate nem liberação', () => {
    const paths = routes.map((route) => route.path)
    expect(paths).not.toContain('/redemptions')
    expect(paths).not.toContain('/redemptions/release')
  })

  it('mantém validar, cotar e automático para a equipe', () => {
    const paths = routes.map((route) => route.path)
    for (const path of ['/coupons/validate', '/coupons/quote', '/coupons/automatic']) expect(paths).toContain(path)
  })

  it('resgate com token de caixa responde 404 e a cotação passa da autenticação e do escopo', async () => {
    const authResolver = createModuleAuthResolver(async () => ({
      id: 'user-1',
      establishmentId: COMPANY_ID,
      email: 'caixa@example.com',
      name: 'Caixa',
      role: 'caixa',
      permissions: [{ resource: 'cashier', action: 'write' }],
    }))
    expect(COUPON_SERVICE_SCOPE).toBe('coupons:service')
    const router = createModuleFetchRouter({ routes, basePath: MODULE_BASE_PATH.COUPONS, authResolver })
    const call = (path: string) =>
      router.handle(
        new Request(`http://localhost${MODULE_BASE_PATH.COUPONS}${path}`, {
          method: 'POST',
          headers: { authorization: 'Bearer any', 'content-type': 'application/json' },
          body: JSON.stringify({}),
        }),
        { ip: '127.0.0.1' }
      )

    expect((await call('/redemptions')).status).toBe(404)
    expect((await call('/redemptions/release')).status).toBe(404)
    const quote = await call('/coupons/quote')
    expect([401, 403, 404]).not.toContain(quote.status)
  })
})

describe('rotas de apagar de ficha técnica e estoque', () => {
  const targets = [
    { basePath: MODULE_BASE_PATH.RECIPES, scope: RECIPES_DELETE_SCOPE, routes: requireDeleteScope(createRecipeRoutes({ module: recipeModule }), RECIPES_DELETE_SCOPE) },
    { basePath: MODULE_BASE_PATH.STOCK, scope: STOCK_DELETE_SCOPE, routes: requireDeleteScope(createStockRoutes({ module: stockModule }), STOCK_DELETE_SCOPE) },
  ]

  function resolverFor(actions: readonly string[]) {
    return createModuleAuthResolver(async () => ({
      id: 'user-1',
      establishmentId: COMPANY_ID,
      email: 'gerente@example.com',
      name: 'Gerente',
      role: 'manager',
      permissions: actions.map((action) => ({ resource: 'products', action })),
    }))
  }

  for (const target of targets) {
    const deleteRoutes = target.routes.filter((route) => route.method === 'DELETE')

    it(`${target.basePath}: só quem tem products:delete passa nas rotas DELETE`, async () => {
      const withWriteOnly = createModuleFetchRouter({ routes: target.routes, basePath: target.basePath, authResolver: resolverFor(['read', 'write']) })
      const withDelete = createModuleFetchRouter({ routes: target.routes, basePath: target.basePath, authResolver: resolverFor(['read', 'write', 'delete']) })
      for (const route of deleteRoutes) {
        const path = route.path.replace(/:[A-Za-z]+/g, '00000000-0000-4000-8000-000000000001')
        const call = (router: typeof withDelete) =>
          router.handle(new Request(`http://localhost${target.basePath}${path}`, { method: 'DELETE', headers: { authorization: 'Bearer any' } }), { ip: '127.0.0.1' })
        const denied = await call(withWriteOnly)
        expect(denied.status).toBe(403)
        expect((await denied.json()) as { error: { code: string } }).toMatchObject({ error: { code: 'FORBIDDEN' } })
        expect([401, 403]).not.toContain((await call(withDelete)).status)
      }
    })

    it(`${target.basePath}: as rotas DELETE pedem o escopo ${target.scope}`, () => {
      for (const route of deleteRoutes) expect(route.requiredScopes).toEqual([target.scope])
    })
  }

  it('existe ao menos uma rota DELETE nas fichas', () => {
    expect(targets[0]!.routes.some((route) => route.method === 'DELETE')).toBe(true)
  })
})

describe('rotas de Compras expostas por HTTP', () => {
  const routes = selectHttpPurchaseRoutes(createPurchaseRoutes({ module: purchaseModule }))

  it('não registra as rotas de serviço', () => {
    expect(routes.some((route) => route.path.startsWith('/service/'))).toBe(false)
    expect(routes.map((route) => route.path)).toContain('/orders')
  })

  it('cozinha sem purchases recebe 403; purchases:manage aprova sem poder escrever', async () => {
    expect(mapPermissionsToScopes([{ resource: 'kitchen', action: 'write' }])).not.toContain('purchase:read')
    const managerScopes = mapPermissionsToScopes([{ resource: 'purchases', action: 'manage' }])
    expect(managerScopes).toContain('purchase:approve')
    expect(managerScopes).not.toContain('purchase:write')
    expect(mapPermissionsToScopes([{ resource: 'purchases', action: 'write' }])).toEqual(['purchase:read', 'purchase:write'])

    const authResolver = createModuleAuthResolver(async () => ({
      id: 'user-1',
      establishmentId: COMPANY_ID,
      email: 'cozinha@example.com',
      name: 'Cozinha',
      role: 'cozinha',
      permissions: [{ resource: 'kitchen', action: 'write' }],
    }))
    const router = createModuleFetchRouter({ routes, basePath: MODULE_BASE_PATH.PURCHASES, authResolver })
    const response = await router.handle(
      new Request(`http://localhost${MODULE_BASE_PATH.PURCHASES}/orders`, { headers: { authorization: 'Bearer any' } }),
      { ip: '127.0.0.1' }
    )
    expect(response.status).toBe(403)
  })
})
