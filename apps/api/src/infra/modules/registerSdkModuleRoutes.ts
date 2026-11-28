import { createCouponRoutes } from '@adatechnology/coupon-module'
import { createModuleFetchRouter } from '@adatechnology/module-http/fetch'
import type { ModuleRouteTable } from '@adatechnology/module-http'
import { createPurchaseRoutes } from '@adatechnology/purchase-module'
import { createRecipeRoutes } from '@adatechnology/recipe-module'
import { createStockRoutes } from '@adatechnology/stock-module'

import { couponModule } from '@/infra/coupons/couponModule'
import { purchaseModule } from '@/infra/purchases/purchaseModule'
import { buildCorsAndSecurityHeaders, type Router } from '@/infra/http/router'
import { recipeModule, stockModule } from '@/infra/recipes/recipeStockModules'
import { clientIp } from '@/modules/storefront/infra/http/StorefrontController'
import { createModuleAuthResolver } from './moduleAuthResolver'
import { MODULE_BASE_PATH, RECIPES_DELETE_SCOPE, STOCK_DELETE_SCOPE } from './moduleScopes.constant'

type MountModuleParams = {
  readonly router: Router
  readonly routes: ModuleRouteTable
  readonly basePath: string
}

// O `Router` do Comandada não tem curinga: cada rota da tabela do módulo vira uma rota própria.
function mountModule({ router, routes, basePath }: MountModuleParams): void {
  const moduleRouter = createModuleFetchRouter({ routes, basePath, authResolver: createModuleAuthResolver() })

  async function handle(request: Request): Promise<Response> {
    const response = await moduleRouter.handle(request, { ip: clientIp(Object.fromEntries(request.headers)) })
    const headers = new Headers(response.headers)
    buildCorsAndSecurityHeaders(request.headers.get('origin') ?? '').forEach((value, name) => headers.set(name, value))
    return new Response(response.body, { status: response.status, headers })
  }

  for (const route of routes) router.raw(route.method, `${basePath}${route.path}`, handle)
}

// Resgatar e liberar uso de cupom é decisão do backend (com o total que ele calculou): nunca por token de usuário.
const BACKEND_ONLY_COUPON_PATHS: ReadonlySet<string> = new Set(['/redemptions', '/redemptions/release'])

export function selectHttpCouponRoutes(routes: ModuleRouteTable): ModuleRouteTable {
  return routes.filter((route) => !BACKEND_ONLY_COUPON_PATHS.has(route.path))
}

// O escopo de escrita dos módulos vem de products:write; apagar exige o escopo próprio (products:delete).
export function requireDeleteScope(routes: ModuleRouteTable, deleteScope: string): ModuleRouteTable {
  return routes.map((route) => (route.method === 'DELETE' ? { ...route, requiredScopes: [deleteScope] } : route))
}

// Rotas `/service/*` de Compras são de backend para backend: o Comandada chama os use cases direto.
export function selectHttpPurchaseRoutes(routes: ModuleRouteTable): ModuleRouteTable {
  return routes.filter((route) => !route.path.startsWith('/service/'))
}

export function registerSdkModuleRoutes(router: Router): void {
  mountModule({ router, routes: requireDeleteScope(createRecipeRoutes({ module: recipeModule }), RECIPES_DELETE_SCOPE), basePath: MODULE_BASE_PATH.RECIPES })
  mountModule({ router, routes: requireDeleteScope(createStockRoutes({ module: stockModule }), STOCK_DELETE_SCOPE), basePath: MODULE_BASE_PATH.STOCK })
  mountModule({ router, routes: selectHttpCouponRoutes(createCouponRoutes({ module: couponModule })), basePath: MODULE_BASE_PATH.COUPONS })
  mountModule({ router, routes: selectHttpPurchaseRoutes(createPurchaseRoutes({ module: purchaseModule })), basePath: MODULE_BASE_PATH.PURCHASES })
}
