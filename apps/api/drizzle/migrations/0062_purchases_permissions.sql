-- Compras (módulo do SDK) ganha permissão própria `purchases`. Quem já mexe no financeiro (finance:write:
-- administrador e gerente no seed) recebe ler, lançar e aprovar pedidos (manage); excluir fornecedor
-- fica para quem administra cargos (users:manage). Caixa, cozinha, entregador, atendente e garçom ficam sem.
-- Idempotente: o seed roda o mesmo SQL.
INSERT INTO permissions (role_id, resource, action)
SELECT grant_row.role_id, grant_row.resource, grant_row.action
FROM (
  SELECT DISTINCT p.role_id, 'purchases' AS resource, a.action
  FROM permissions p CROSS JOIN (VALUES ('read'), ('write'), ('manage')) AS a(action)
  WHERE p.resource = 'finance' AND p.action = 'write'
  UNION
  SELECT DISTINCT p.role_id, 'purchases', a.action
  FROM permissions p CROSS JOIN (VALUES ('read'), ('write'), ('delete'), ('manage')) AS a(action)
  WHERE p.resource = 'users' AND p.action = 'manage'
) AS grant_row
WHERE NOT EXISTS (
  SELECT 1 FROM permissions existing
  WHERE existing.role_id = grant_row.role_id
    AND existing.resource = grant_row.resource
    AND existing.action = grant_row.action
);
