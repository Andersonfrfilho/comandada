# Evidência: fase 2 (cópia de dados para os módulos de ficha técnica e estoque)

- Data: 2026-11-27
- Banco: PostgreSQL 16 local descartável (container `pgvector/pgvector:pg16`, removido ao fim). Nenhum dado de staging ou produção.
- Dados: seed de desenvolvimento do repositório (fictício) mais uma fixture fictícia (3 insumos, 3 produtos, 1 combo, lote, 2 pedidos, ajuste, perda, devolução e movimento de quantidade zero).
- Migration: `apps/api/drizzle/migrations/0061_recipe_stock_sdk.sql` (journal idx 60). Só `INSERT ... ON CONFLICT DO NOTHING`; nenhuma tabela antiga é alterada.

## Ordem no boot

`runRecipeStockMigrations` (schemas `recipes` e `stock`) agora roda **antes** do `migrate` do Drizzle (`connection.ts`). Sem isso a 0061
falharia em banco novo e em banco existente. A migration aborta com mensagem clara se os schemas não existirem ou se houver dado bloqueante
(unidade fora do módulo, custo negativo, linha com quantidade <= 0, insumo de outra empresa, lote inválido).

- Banco vazio (boot completo, 61 migrations): passou, cópia sem efeito.
- Banco com dados: apagada a linha 0061 do journal do Drizzle e refeito o boot: aplicou pelo caminho do Drizzle (125 baixas, 153 movimentos).

## Antes (§3.1)

| Conferência | Resultado |
|---|---|
| insumos | 7 |
| linhas de ficha | 8 |
| produtos com ficha | 4 |
| produtos com preparo | 6 |
| lotes | 9 |
| movimentos (total / quantidade <> 0) | 154 / 153 |
| tipos de movimento | in 9, out 141, return 1, adjustment 2, loss 1 |
| bloqueantes (unidade/custo, linha <= 0, outra empresa, lote inválido) | 0, 0, 0, 0 |
| unidade da linha diferente da do insumo | g/kg 1, ml/l 1, un/kg 1 |
| schemas novos (recipes, stock) | todos vazios |

## Depois (§3.3)

| Tabela nova | Linhas |
|---|---|
| recipes.ingredients | 7 |
| recipes.recipes | 7 |
| recipes.recipe_lines | 8 |
| stock.levels | 7 |
| stock.batches | 9 |
| stock.movements | 153 (o de quantidade 0 foi ignorado) |
| stock.deductions | 125 (um por item de pedido com baixa valendo) |

- `ingredients_ok`, `lines_ok`, `batches_ok`, `movements_ok`, `levels_ok`: todos verdadeiros.
- Saldo e mínimo diferentes entre `ingredients` e `stock.levels`: 0.
- Sinais: `out` só negativo (141), `in` positivo (10 = 9 + 1 devolução), `loss` negativo, nenhum sinal errado.
- Unidade da linha: `g` em insumo `kg` fica `g`; `ml` em `l` fica `ml`; `un` em insumo `kg` (dimensão diferente) vira `kg`; linha na mesma unidade não muda.
- Baixas: pedido com `out` valendo recebe uma `deduction` por item (125 = 125 esperadas); pedido com devolução posterior ao `out` não recebe.

## Idempotência

Segunda execução do mesmo arquivo: todos os 7 `INSERT` voltaram `0` linhas; contagens iguais.

## Testes

- `bun run typecheck`: limpo.
- `bun test` sem banco: 301 passam, 0 falham (integrações puladas).
- `TEST_DATABASE_URL=… bun test integration`: 51 passam, 0 falham, incluindo o novo `recipeStockSdkCopy.integration.test.ts` (7 arquivos).

## Decisões em aberto com o dono

1. Linha com mesma dimensão e unidade diferente (ex.: 300 g num insumo em kg): a migration mantém a unidade da linha e o módulo converte (o custo da ficha passa a refletir a conversão). A alternativa, migrar tudo na unidade do insumo, é trocar o `CASE` por `i.unit`.
2. Combos (`product_components`): a baixa marca as `deductions` por item do pedido (`order:<pedido>:<item>`); a chave por componente depende de como a fase 4 monta o `lineKey`.

---

# Evidência: fase 3 (API passa a usar os módulos de ficha técnica e estoque)

- Data: 2026-11-28
- Banco: PostgreSQL 16 local descartável (`pgvector/pgvector:pg16`, container `comandada-rsc-test-pg3`, removido ao fim). Nenhum dado de staging ou produção.

## O que foi trocado

| Antes | Agora |
|---|---|
| `DeductStockForOrderUseCase` | `DeductOrderStockUseCase`: um `lineKey` por item do pedido (`order_items.id`) sobre `stockModule.useCases.deductOrder`. A chave gravada é exatamente `order:<pedido>:<item>`, igual às marcas migradas. |
| Combo (`product_components`) | A fonte de fichas do módulo de estoque (`infra/recipes/kitRecipeSource.ts`) devolve, para o combo, uma ficha de rendimento 1 com os insumos dos componentes somados (`kitRecipes.ts`). Um combo é uma linha e uma chave. |
| `RestoreStockForOrderUseCase` | O módulo de estoque **não tem devolução**. `RestoreOrderStockUseCase` usa as portas de persistência exportadas (`createDrizzleStockPersistence`): devolve ao mesmo lote e ao saldo o que a baixa tirou, grava entrada com chave `order-return:<pedido>`, e apaga as marcas `order:<pedido>:*` de `stock.deductions` (produzir de novo baixa de novo, como antes). Entende também a baixa/devolução migrada (`order:<pedido>:legacy`). |
| `StockExpiryAlerter` | `scanExpiringBatches({ withinDays })` do módulo, na maior janela configurada; o gancho `onBatchesExpiring` grava o aviso (auditoria) só dentro da janela de cada restaurante (`settings.stock.expiry_alert_days`). A consulta antiga lia a configuração de um restaurante qualquer; agora lê a de cada um. |
| Espelho do preparo | `hooks.onRecipeSaved/onRecipeRemoved` atualizam `products.preparation_time_minutes` e `preparation_instructions`; `reconcilePreparationMirror` no boot (depois do `migrate`) só atualiza linhas diferentes. `CatalogController` não aceita mais os dois campos. |
| `GetIngredientsRankingUseCase` | Lê `stock.movements` ⋈ `recipes.ingredients`. Mantém o líquido (saída menos devolução) da consulta antiga. |
| Custo do estoque do mês (`ExpenseController`) | Lê `stock.movements` ⋈ `stock.batches`. |
| Rotas `/ingredients*`, `/stock-batches*`, `/stock-movements*` | Mesmo caminho, mesmo formato de resposta, agora adaptadores dos módulos (o painel segue funcionando até a fase 4). |

## Tabelas antigas ainda lidas por código vivo

Nenhuma, exceto a lista de sincronização da loja (`modules/sync/shared/syncTables.constant.ts`), que fica como está até a decisão do §5.5. As demais referências estão nas definições de schema e em testes de migração.

## Testes

- `bun run typecheck` (api e web): limpo.
- `bun test` sem banco (api): 307 passam, 82 pulados, 0 falham. Web: 126 passam.
- `TEST_DATABASE_URL=… bun test` (api, todos os arquivos): 371 passam, 0 falham. Novos: `OrderStockSdk.integration.test.ts` (combo, repetição, simultâneo, devolução, paridade do ranking), `LegacyStockRoutes.integration.test.ts` (rotas antigas, espelho, validade), `kitRecipes.test.ts`, `stockExpiry.test.ts`, `DeductOrderStockUseCase.test.ts`. `OrderMoney.integration.test.ts` passou a montar os módulos.

## Diferenças de comportamento (decisão do dono)

1. **Baixa nunca trava o pedido.** Antes, `in_production` recusava a transição se faltasse saldo e o produto não aceitasse negativo (`allow_negative_stock`). O módulo deixa o saldo ficar negativo e mostra o furo.
2. **Estoque desligado = sem baixa.** Empresa sem lote nem movimento e sem `stock.enabled` não baixa nada (antes baixava e podia travar). A primeira escrita pelas rotas antigas liga o estoque (salvo `stock.enabled = false`).
3. **Estoque baixo** continua `quantidade <= mínimo` nas rotas antigas (o módulo marca só `<`).
4. **Perda no custo do estoque** (`ExpenseController`): antes a perda, gravada com sinal negativo, *diminuía* o custo do mês; agora soma, como diz o comentário original.
5. Entrada de lote: o custo médio do insumo continua sendo atualizado (no adaptador); saldo negativo conta como zero na média.
6. Motivo é obrigatório em ajuste e perda (já era no formulário).

---

# Evidência: fase 4 (painel usa `recipes-ui` e `stock-ui`)

- Data: 2026-11-28
- Ambiente: PostgreSQL 16 e Redis descartáveis (`comandada-rsc-test-pg4`, `comandada-rsc-test-redis4`, removidos ao fim), API local na 3391 com o seed de desenvolvimento, painel no Vite na 4391, Chromium (Playwright) a 1366 e 375 px, `deviceScaleFactor` 2. Nada de staging ou produção.

## O que foi trocado

| Antes | Agora |
|---|---|
| `IngredientManager` (barra de 224 px do cardápio, rotas `/ingredients`) | Página `/stock` ("Insumos e estoque", menu Gestão): abas Insumos (`IngredientsWorkspace`, com `IngredientStockButton` na linha quando há estoque), Saldos (`StockLevelsWorkspace`) e Inventário (`InventoryWorkspace`). A barra do cardápio ganhou só um link para ela. |
| `RecipeManager` | `RecipeEditor` (`ProductRecipeEditor`) no modal de edição do produto e na página do produto, com `salePriceCents` do preço atual. Os campos de tempo e modo de preparo saíram do formulário do produto (a ficha é a dona; a API espelha em `products`). |
| `RecipeCostBadge` (duas consultas por produto) | `useRecipeCosts`: um `POST /sdk/recipes/recipe-costs` por 500 produtos, chave estável (todos os produtos da empresa, não muda com o filtro). Ficha sem linhas aparece como "Sem ficha técnica". |
| `StockBatchList`, `StockAdjustmentForm`, `StockMovementHistory` | `IngredientStockPanel` (dentro do botão de estoque do insumo). |
| `ExpiringBatchBadge` (`/stock-batches/expiring/count`) | `StockAlertBadges`: "abaixo do mínimo" (`listLevels({ belowMinimum: true })`, total) e "lotes vencendo" (`GET /sdk/stock/batches?expiringWithinDays=7`, total). |
| `StockCard` da página do produto (`/ingredients`, soma de saldo sem conversão) | `ProductStockCard`: ficha e saldos pelo SDK; a quantidade por porção vem convertida para a unidade do insumo (`cost.lines[].quantityInIngredientUnit / yieldPortions`). O aviso de unidade diferente saiu (o módulo converte). |
| (não existia) | Página `/shopping-list` ("Lista de compras", menu Gestão) com `ShoppingListWorkspace`. |

Apagados: `IngredientManager.tsx`, `RecipeManager.tsx`, `StockAdjustmentForm.tsx`, `StockBatchList.tsx`, `StockMovementHistory.tsx`, `hasUnitMismatch` (e seu teste). O painel não chama mais `/ingredients*`, `/stock-batches*` nem `/stock-movements*` (`grep` em `apps/web/src` vazio; o que sobra com "ingredients" é `/reports/ingredients-ranking`).

## Ligação

- `lib/recipesSdkApi.ts` (`RecipesApi`) e `lib/stockSdkApi.ts` (`StockApi`) sobre o `api` do painel, via `lib/sdkHttp.ts` (abre o envelope `{ data }`; lista vem em `{ data: { data, pagination } }`). 404 de `GET /recipes/:productId` vira `null`. Exportações usam `api.getBlob`/`api.postBlob` (novos, passam pela renovação de token).
- `lib/api.ts` entende `{ error: { code, message } }` dos módulos (antes o código se perdia e a mensagem virava a genérica) e guarda o corpo em `ApiError.body`, que é onde `readErrorCode` do SDK procura.
- `RecipesStockProviders` envolve o `Outlet` do layout: `renderSelect` com o `Select` do painel (rótulo em cima), pt-BR, `styles.css` dos dois pacotes. Tokens `--arc-*` no `:root` (`index.css`), `--arc-accent` ligado a `--brand-600`, então a marca do restaurante vale.
- Dependências diretas novas em `apps/web`: `@adatechnology/recipe-contracts` e `stock-contracts` 0.1.0 (já estavam no lock).
- API: `GET /agenda` passou a devolver `items: [{ productId, quantity }]` em cada encomenda (a lista de compras precisa dos produtos, não do texto `itemsSummary`).

## Estoque ligado ou não

Nenhuma rota diz isso. `useStockEnabled` faz uma listagem de uma linha em `/sdk/stock/levels`: 200 = ligado; 404 `STOCK_DISABLED` = desligado; outro erro não conta como desligado. Desligado: a página mostra só a aba Insumos, sem botão de estoque, sem badges, sem card de estoque no produto. O `StockProvider` fica sempre montado (só contexto), para a página não remontar quando a sonda responde.

## Lista de compras

Origens: encomendas da agenda (`GET /agenda?date=`) de hoje, de amanhã e dos próximos 7 dias, somando por produto e ignorando as canceladas. Reservas de mesa não têm itens (só mesa e pessoas), então não entram. Produto sem ficha aparece no aviso do próprio componente.

## Verificação visual (dev seed; duas encomendas agendadas e quantidades alteradas por SQL só para exercitar a compra)

| Tela | 1366 | 375 |
|---|---|---|
| Insumos (4 resultados, botão de estoque na linha) | `scrollWidth - innerWidth` = 0 | 0 (cartões) |
| Estoque do insumo (saldo, mínimo, entrada, lotes, movimentos) | 0 | 0 |
| Novo insumo, seletor de unidade (menu do painel, opções visíveis por cima do modal) | 0 | 0 |
| Saldos | 0 | 0 |
| Produto: ficha técnica, custo e "rende 112 porções" | 0 | 0 (tabela do card rola dentro do cartão, como já era) |
| Cardápio (custos em lote) e modal de edição com `RecipeEditor` | 0 | 0 |
| Lista de compras (origem "próximos 7 dias", 180 marmitas, gerar, exportar) | 0 | 0 |

- `<select>` nativos: 0 em todas as telas novas. No modal de edição do produto há 3 (`product-unit`, `product-catalog`, `product-section`) e um `input[type=number]`, todos do `ProductForm` do `products-ui` (fora do escopo; vai para o SDK). Há também o `input[type=file]` oculto do `ProductPhotoManager`, que já existia.
- Console e respostas >= 400 do painel contra a API: nenhum erro nos dois tamanhos.
- Prints (2x): `docs/adoption/recipe-stock-coupons/screens/` (`insumos`, `estoque-do-insumo`, `novo-insumo-select`, `saldos`, `produto-ficha`, `catalogo-editar-produto`, `lista-de-compras`, cada um `-1366.png` e `-375.png`).

## Testes

- `apps/web`: `bun run typecheck` limpo; `bun test src` 129 passam (126 antes, menos 1 do `hasUnitMismatch` removido, mais 4 novos em `sdkHttp.test.ts`); `bun run build` ok.
- `apps/api`: `bun run typecheck` limpo.

## Lacunas

1. Empresa com estoque desligado não tem como ligá-lo: antes a primeira escrita pelas rotas antigas ligava (`ensureStockEnabledForCompany`), e o painel não as usa mais. Falta uma rota ou configuração para ligar (decisão do dono).
2. O aviso de validade do painel usa 7 dias fixos; a janela por restaurante (`settings.stock.expiry_alert_days`) não é lida pelo painel.
3. Combos (`product_components`) não têm ficha própria no `recipe-module`: na lista de compras entram como "sem ficha".

---

# Evidência: fase 4b (cupons: página Campanhas, escopo de serviço, testes do módulo)

- Data: 2026-11-28
- Ambiente: PostgreSQL 16 e Redis descartáveis (`comandada-rsc-test-pg5`, `comandada-rsc-test-redis5`, removidos ao fim), API local na 3392 com o seed de desenvolvimento, painel no Vite na 4392, Chromium (Playwright) a 1366 e 375 px, `deviceScaleFactor` 2. Nada de staging ou produção. Nenhum desconto é aplicado a pedido: fora de escopo até o dono decidir (nota fiscal, caixa, delivery/mesa, captação).

## O que foi feito

- Página `/campaigns` ("Campanhas", menu Gestão, permissão `settings:write`, a mesma que dá o escopo `coupons:admin`): `CampaignsWorkspace` dentro de `CouponsProvider` (pt-BR, fuso `America/Sao_Paulo`, `renderSelect` com o `Select` do painel via `RecipesSelectField`). Tokens `--acp-*` no `:root`, ligados à marca (`--brand-600`). `LeadCaptureDialog` e `publicApi` **não** foram montados.
- `lib/couponsSdkApi.ts` (`CouponsAdminApi`) sobre `/sdk/coupons`. Diferença para recipes/stock: as listas do `coupon-module` chegam como `{ data: [...], pagination }` (o corpo todo é a página), por isso `sdkGetPage` em vez do `unwrap`. Exportação por `api.getBlob` (`codes` é o segmento de códigos). Descoberto na verificação visual: o primeiro adaptador desembrulhava a lista e a tela quebrava com `Cannot read properties of undefined (reading 'total')`.
- Escopos (`moduleScopes.constant.ts`): `orders:write` e `cashier:write` passam a levar `coupons:service`. Esse é o escopo das rotas de serviço do módulo (`/coupons/validate`, `/coupons/quote`, `/coupons/automatic`, `/redemptions`, `/redemptions/release`; aceitam `coupons:service` ou `coupons:admin`). Atendente, garçom, caixa e gerente fecham pedido, então podem cotar; só `settings:write` (admin e gerente) administra campanhas. Cozinha e entregador não recebem nada. Conferido na API: caixa `quote` 200, `GET /campaigns` 403; cozinha `quote` 403.
- Atenção: `coupons:service` também cobre `POST /redemptions` e `/redemptions/release` (caixa resgatou com 201 no teste). Hoje isso é inofensivo (nenhum pedido chama), mas a rota aceita `orderRef` e itens vindos do cliente: quando o resgate entrar no pedido, o certo é o backend resgatar com o total que ele mesmo calculou e o painel não chamar `/redemptions` direto.

## Testes

- `apps/api`: `bun run typecheck` limpo; `bun test` 310 passam, 91 pulam, 0 falham (sem banco; antes 307/82/0: +3 de escopo, +7 de integração pulados). Com banco (`TEST_DATABASE_URL`, Postgres descartável): `couponModule.integration.test.ts`, 7 de 7 passam: cotação percentual (10% de R$ 100,00 = R$ 10,00, nada gravado); cotação de valor fixo; 10 resgates simultâneos num limite de 3 resultam em 3; liberar devolve o uso; liberar duas vezes não devolve dois; resgatar de novo o mesmo pedido reaproveita a linha (inclusive depois de liberada, sem duplicar); cupom de outra empresa.
- Cupom de outra empresa: a resposta real **não é 404**. O resgate recusa com 422 `COUPON_NOT_APPLICABLE` e os mesmos `details` de um código que não existe (não revela a campanha); a cotação devolve `valid: false, discountCents: 0` sem lançar. O teste fixa esse comportamento.
- `apps/web`: `bun run typecheck` limpo; `bun test src` 135 passam (129 + 6 do adaptador); `bun run build` ok.

## Verificação visual (3 campanhas criadas pela API: fixa, lote, agendada)

| Tela | 1366 | 375 |
|---|---|---|
| Lista (busca, situação, total, exportar, nova campanha, tabela, itens por página) | `scrollWidth - innerWidth` = 0 | 0 |
| Campanha aberta: abas Configuração, Códigos, Contatos, Usos, Relatório | 0 | 0 |
| Editor "Nova campanha" | 0 | 0 |
| Contatos com filtro de período | 0 | 0 |

- `select`, `input[type=date|time|datetime-local|number]` nativos: 0 em todas as telas. Console e respostas >= 400: nenhum erro nos dois tamanhos.
- O painel **não tem componente de intervalo de datas da casa** (as telas atuais usam `input type="date"` nativo, ex.: Pedidos). Para não importar controle nativo, o filtro de período usa o padrão do pacote (dois campos com máscara `DD/MM/AAAA`, sem seletor nativo), sem `renderDateRangeInput`. Falta o range da casa (digitável, atalhos, feriados) previsto em `feature-review.md`: vai para o SDK/design system, não para o app.
- Menu: gerente vê "Campanhas"; caixa não vê e `/campaigns` redireciona para `/cashier`.
- Prints (2x): `docs/adoption/recipe-stock-coupons/screens/campanhas-1366.png` e `campanhas-375.png`.

## Pendente (decisão do dono)

Resgate/liberação na criação e no cancelamento do pedido, desconto no total, caixa, nota fiscal (NF-e/NFC-e), campo de cupom no painel/cardápio online, cupom no robô do WhatsApp, captação de contatos. Plano de pontos de ligação entregue no relatório da fase.

---

# Evidência: fase 5 (resgate só pelo backend, chave de estoque no painel, limpeza)

- Data: 2026-11-28. Nada de staging ou produção.

## O que foi feito

- **Segurança de cupons:** `registerSdkModuleRoutes.ts` filtra a tabela de rotas do `coupon-module` (`selectHttpCouponRoutes`) e não monta `POST /sdk/coupons/redemptions` nem `/redemptions/release`. Quem resgata ou libera é o backend, chamando `couponModule.useCases.redeemCoupon`/release direto, com o total que ele calculou. `/coupons/validate`, `/coupons/quote` e `/coupons/automatic` continuam para a equipe (`coupons:service`). Teste novo (`registerSdkModuleRoutes.test.ts`): as duas rotas não estão na tabela, as três de serviço estão, e com um token de caixa o resgate e a liberação respondem 404 enquanto a cotação passa de autenticação e escopo (não dá 401/403/404).
- **Chave de estoque:** Configurações → Gerais → "O que o bot aceita" ganhou o interruptor "Controlar estoque" (`stock.enabled`, o mesmo `role="switch"` da página; gravação pelo `PUT /settings`, que exige `settings:write`). Texto: desligado, os pedidos não baixam o estoque e as telas de estoque ficam indisponíveis. Sem valor gravado, o interruptor mostra o estado real (sonda `useStockEnabled`, que reflete o padrão "já usa estoque = ligado"), não "desligado". Ao salvar, a consulta `sdk-stock-enabled` é invalidada. O resolvedor da API já dá prioridade ao valor explícito (`stockEnabled.ts`, coberto por `stockEnabled.test.ts`).
- **Limpeza:** `ingredientId()` do seed do catálogo (sobrou da fase 3) e `inArray` do `ExpenseController`. Os demais avisos de `noUnusedLocals` nos arquivos da branch já existiam em `main` (container, `authenticate`) e ficaram.
- **Título duplicado "Insumos":** o `IngredientsWorkspace` só aceita `renderRowActions`; o título vem do locale (`ingredientsTitle`). Sem prop para esconder, **não alterado**.
- **Dados de cliente:** nenhuma linha adicionada na branch cita nome, telefone, CNPJ/CPF ou e-mail reais; só IDs sintéticos e `example.com`. Já existiam em `main` (não são desta branch) testes de integração com o nome "Yuyaki" e e-mails `@yuyaki.test`, e o script `db:seed:yuyaki`: contrariam `generic-products.md` e merecem limpeza própria. Prints em `screens/` vêm do seed de desenvolvimento (não abertos um a um nesta fase).

## Testes

- `apps/api`: typecheck limpo; `bun test` 313 passam, 91 pulam, 0 falham. `apps/web`: typecheck limpo; `bun test src` 135 passam; `bun run build` ok.
- Não verificado no navegador: o interruptor novo (só typecheck e build).

---

# Revisão (correções dos achados)

- Data: 2026-11-28. Banco: PostgreSQL 16 descartável (`comandada-rsc-test-pg6`), nenhum dado de staging ou produção.

1. **Apagar exige `products:delete`.** `products:write` vira `recipes:write`/`stock:write`, e as rotas DELETE dos módulos aceitavam isso. Agora `products:delete` vira os escopos novos `recipes:delete` e `stock:delete`, e `requireDeleteScope` (em `registerSdkModuleRoutes.ts`) troca os `requiredScopes` de toda rota DELETE de ficha e de estoque por esse escopo único. Quem só escreve recebe 403 `FORBIDDEN` no envelope do próprio módulo; é a regra das rotas antigas (quem tem `delete` sem `write` também passa, como antes). Teste em `registerSdkModuleRoutes.test.ts`: cada rota DELETE dá 403 com leitura+escrita e passa da autenticação com leitura+escrita+apagar.
2. **Guarda da 0061** ganhou: estoque mínimo negativo (`levels_minimum_not_negative`), tempo de preparo negativo (`recipes_preparation_not_negative`) e tipo de movimento desconhecido (o `kind` do módulo tem 10 caracteres e só os cinco tipos conhecidos são mapeados). Conferidas as demais restrições dos módulos: custo, quantidade da linha, rendimento (fixo em 1), lote (quantidade e restante), delta zero (já filtrado), tamanhos de texto (cortados por `left`) e precisão numérica (a origem é `numeric(10,4)`, menor que a do destino). Segue levantando erro, sem reparo automático; testado com um insumo de mínimo negativo. Novo `preflight.sql`: só SELECT, sem coluna de dado pessoal, devolve uma linha por condição bloqueante com a contagem, as contagens do §3.1 e a lista `line_unit, ingredient_unit, total`.
3. **`hasStockRows`** também considera `stock.levels` com `quantity <> 0` (saldo sem lote nem movimento conta como estoque em uso). Teste de integração: com saldo, ligado; zerado, desligado.
4. **Baixa x devolução do mesmo pedido.** O módulo de estoque não aceita executor nem transação do chamador, então não dá para pôr a baixa na mesma transação. Escolhido: `DeductOrderStockUseCase` abre uma transação, trava a linha do pedido (`SELECT ... FOR UPDATE`, a mesma que a devolução já travava) e chama o módulo com a trava ainda de pé. O módulo usa outra conexão e não toca em `orders`, então não há deadlock; a devolução espera a baixa terminar (e vice-versa). Dentro da trava, relê o status: se o pedido foi cancelado depois de o chamador lê-lo (`observedStatus`, passado por `UpdateOrderStatusUseCase`), não baixa. Reabrir um pedido que o chamador já via cancelado continua baixando. Testes: unitário (cancelado no meio x reabertura) e de integração (cancelado no meio não baixa; baixa e devolução simultâneas, 5 rodadas, terminam coerentes).
5. **Devolução sem baixa valendo** agora também apaga as marcas `order:<pedido>:%` de `stock.deductions`, para o pedido reaberto baixar. Teste de integração.

## Testes

- `bun run typecheck` (api): limpo. Web não foi tocado.
- `bun test` sem banco: 319 passam, 95 puladas (os 4 testes novos de banco), 0 falham (linha de base 313/91/0).
- `TEST_DATABASE_URL=… bun test` (api inteira): 394 passam, 0 falham (inclui os 4 novos em `OrderStockSdk.integration.test.ts`).

---

# Evidência: relatório "Estoque x consumo"

- Data: 2026-11-28. Banco: PostgreSQL 16 descartável (`comandada-rsc-test-pg7`) e Redis descartável; nada de staging ou produção.

## O que foi feito

- **Rota:** `GET /reports/stock-consumption` (`authenticate` + `reports:read`, como o ranking de insumos). `companyId` só do token. Query: `from`, `to` (AAAA-MM-DD, dias do calendário de `America/Sao_Paulo`, os dois inclusos, máximo 366 dias), `search`, `status`, `page`, `pageSize` (máx. 100), `sortBy` (`name|expected|recorded|difference|entries|currentLevel|status`), `sortDirection`. Resposta: `data`, `total`, `page`, `pageSize`, `totalPages`, `statusCounts` (do filtro de busca, antes do filtro de situação) e `productsWithoutRecipe`.
- **Código:** `GetStockConsumptionReportUseCase` (4 consultas em paralelo: vendido por produto, totais de movimento por insumo, saldos, insumos; mais uma busca de fichas em lote pela fonte que expande combo) e o cálculo puro em `modules/reports/shared/stockConsumption.ts`.
- **Esperado:** soma de quantidade vendida x linha da ficha / rendimento, convertida para a unidade do insumo (g para kg etc.), com combo expandido por `createKitExpandingRecipeSource` (a mesma da baixa). Entram pedidos nos status em que a baixa acontece (`in_production`, `ready`, `in_delivery`, `picked_up`, `completed`); cancelado fica de fora. Momento do pedido: `production_started_at`, senão o primeiro marco existente. **Limitação:** usa as fichas de hoje; ficha editada no meio do período muda o esperado (aviso na tela).
- **Registrado:** saída (`out`) com chave `order:%` menos a devolução por cancelamento (como no ranking), por `created_at` do movimento. Também: entradas (`in` que não é devolução), ajustes (`adjust` e `out` sem chave de pedido, com sinal), perdas (`loss`), saldo atual. Insumo sem esperado, sem movimento e com saldo >= 0 não aparece.
- **Situação:** `negative` (saldo < 0, vale mais que o resto), `no_recipe` (saiu estoque e nenhuma ficha vendida usa o insumo), `under`/`over` (diferença além de 2% do esperado), `ok`. Produtos vendidos sem ficha (ou combo sem ficha de componentes) vêm numa lista à parte com a quantidade vendida.
- **Tela:** `/reports/stock-consumption` (botão "Estoque x consumo" em Relatórios; mesma permissão `reports:read`). Busca primeiro, período digitável DD/MM/AAAA (`MaskedDateInput`, sem controle nativo), situação com o Select da casa, tabela zebrada com ordenação, paginação no servidor e total, cartões abaixo de `md`, pílula por situação, exportação CSV e Excel (.xls XML 2003, sem dependência nova), "todos do filtro" (busca todas as páginas de 100) ou "só esta página".
- Sem mudança de dependência, schema ou migration.

## Testes

- `apps/api`: `stockConsumption.test.ts` (unitário: g para kg com rendimento, combo + venda avulsa, produto sem ficha, tolerância, devolução, ordenação). `GetStockConsumptionReportUseCase.integration.test.ts` (Postgres): bolo + combo batem; cancelado fora do esperado e devolução descontada; pedido sem baixa vira "baixa a menos" e produto sem ficha é listado; período, busca e situação; outra empresa não vê nada.
- `apps/web`: `stockConsumptionReport.test.ts` (máscara e conversão de data, período padrão, CSV e planilha).
- Gates: api typecheck limpo, `bun test` 329 passam / 102 puladas / 0 falham (com banco, os de relatório: 19 de 19); web typecheck limpo, `bun test src` 140 passam, `bun run build` ok.

## Verificação visual (seed de desenvolvimento + insumos de demonstração)

- 1366 e 375: `scrollWidth - innerWidth` = 0; `select`/`date`/`number` nativos: 0; console e respostas >= 400: nenhum erro. 24 insumos, 20 linhas por página, 20 cartões no celular.
- Prints (2x): `screens/estoque-x-consumo-1366.png` e `estoque-x-consumo-375.png` (o de 375 mostra o topo e os filtros; os cartões ficam abaixo da dobra).
- Pendente: o range de datas da casa (atalhos, feriados) não existe no painel; segue a lacuna registrada na fase de campanhas. Tooltip da pílula é `title` + foco por teclado (sem toque).

## Próximos passos: fornecedores e compras

- **Fornecedor é genérico: vai para o SDK, não para uma tabela da ComandAdA.** O `stock-module` (schema `stock`) é o dono natural: fornecedor (nome, contato, prazo) e a ligação fornecedor-insumo (`ingredient_id`, preço, embalagem, prazo) ficam lá, por PR no SDK (branch, changeset, testes) e o app só configura. Hoje `recipes.ingredients.supplier` é texto livre e continua só como rótulo até o SDK existir. Esta branch não cria tabela, coluna nem migration de fornecedor.
- **Bot de sugestão de compra** usa três entradas já existentes: (1) a lista de compras (o que falta para cobrir o mínimo e as fichas), (2) este relatório (consumo esperado do período e furos de lançamento: "baixa a menos", "estoque negativo" avisam que o saldo real é incerto, então a sugestão pede contagem antes), (3) fornecedores por insumo (preço, embalagem, prazo). Sugestão = consumo esperado por dia x prazo de entrega + mínimo - saldo, arredondada à embalagem do fornecedor; o bot só propõe e o gerente confirma. Envio de pedido a fornecedor é mensagem em nome do cliente: sempre com confirmação.
