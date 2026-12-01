# Access token em EdDSA (Ed25519)

O access token do painel, do app do garçom e do WebSocket sai de um lugar só:
`apps/api/src/infra/auth/accessToken.ts`, em cima do `@adatechnology/cryptography`. Até hoje ele era
HS256 com `JWT_SECRET`. A troca para EdDSA (Ed25519) é só de variável de ambiente, em passos, sem
derrubar ninguém logado.

O refresh token não muda: é aleatório e opaco, guardado como hash no Redis.

## Variáveis

| Variável                                                      | Para quê                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`                                                  | Segredo HS256 antigo. Em produção não há mais padrão `change-me`: sem ele e sem chave EdDSA, o login falha. |
| `TOKEN_SIGNING_PRIVATE_KEY`                                   | Chave privada Ed25519 em PKCS#8, DER em base64 (ou PEM). Vai junto de `TOKEN_SIGNING_KEY_ID`.      |
| `TOKEN_SIGNING_KEY_ID`                                        | O `kid` que vai no cabeçalho do token. Ex.: `nuvem-2026-12`.                                        |
| `TOKEN_SIGNING_ALGORITHM`                                     | `HS256` só no passo 1. Sem ela, emite EdDSA quando há chave.                                        |
| `TOKEN_ACCEPT_LEGACY_HS256`                                   | `false` no passo 3: recusa HS256.                                                                  |
| `TOKEN_VERIFICATION_PUBLIC_KEY` + `TOKEN_VERIFICATION_KEY_ID` | Chave pública anterior (SPKI, DER em base64 ou PEM), só durante uma rotação.                       |

Gerar a chave:

```bash
openssl genpkey -algorithm ed25519 -outform DER | base64 -w0
```

Com a chave EdDSA ligada e o HS256 ainda aceito, o `JWT_SECRET` precisa ter pelo menos 32 bytes (o
pacote recusa segredo curto). `openssl rand -hex 32` dá 64.

## Passos

| Passo | Variáveis                                                    | Emite  | Aceita         |
| ----- | ------------------------------------------------------------ | ------ | -------------- |
| 0     | só `JWT_SECRET` (hoje)                                        | HS256  | HS256          |
| 1     | + `TOKEN_SIGNING_PRIVATE_KEY`, `TOKEN_SIGNING_KEY_ID`, `TOKEN_SIGNING_ALGORITHM=HS256` | HS256 | HS256 e EdDSA |
| 2     | tira `TOKEN_SIGNING_ALGORITHM`                                | EdDSA  | HS256 e EdDSA  |
| 3     | `TOKEN_ACCEPT_LEGACY_HS256=false`, 15 min depois do passo 2   | EdDSA  | EdDSA          |
| 4     | apaga `JWT_SECRET` (e as variáveis do passo 3 ficam)          | EdDSA  | EdDSA          |

O passo 1 existe para quando há mais de uma instância validando o mesmo token: todas aprendem a
validar EdDSA antes de alguma passar a emitir. Com uma instância só, dá para ir direto ao passo 2.

Loja e nuvem têm sessões separadas (cada servidor emite e valida o próprio token), então cada um pode
ter a própria chave e migrar no seu tempo.

## Script

`scripts/ops/06-trocar-chave-do-token.sh` faz o passo 2 (ou uma rotação) sem a chave passar pela tela:
gera o par, grava as variáveis do serviço `api` do projeto `comandada` na Railway, espera o `GET /auth/me` aceitar um token da chave nova
e confere que o token antigo (HS256 ou a chave anterior) segue aceito. Se um dos dois falhar, as
variáveis voltam sozinhas. Precisa de `railway`, `curl` e `node`.

```bash
RAILWAY_ENVIRONMENT=staging bash scripts/ops/06-trocar-chave-do-token.sh
RAILWAY_ENVIRONMENT=staging bash scripts/ops/06-trocar-chave-do-token.sh --rollback
```

O ambiente `staging` desse projeto é o que recebe o deploy da `main`. Ambiente com `prod` no nome pede `CONFIRM_PRODUCTION=1`. Outro endereço da api: `API_URL=...`.

## Rotação

1. Gerar a chave nova.
2. Mover a pública da atual para `TOKEN_VERIFICATION_PUBLIC_KEY` (com o `kid` em
   `TOKEN_VERIFICATION_KEY_ID`) e pôr a nova em `TOKEN_SIGNING_PRIVATE_KEY`/`TOKEN_SIGNING_KEY_ID`.
3. Depois de 15 min, apagar as duas de verificação.

A pública sai da privada com:

```bash
echo "$TOKEN_SIGNING_PRIVATE_KEY" | base64 -d | openssl pkey -inform DER -pubout -outform DER | base64 -w0
```

## O que nunca autentica

Prova em `apps/api/src/infra/auth/accessToken.test.ts`: `alg: none`, HS256 com o `kid` da chave EdDSA
(confusão de algoritmo), EdDSA de outra chave com o mesmo `kid`, token vencido, HS256 depois do passo 3
e configuração incompleta (chave sem `kid`, chave que não é Ed25519, `TOKEN_SIGNING_ALGORITHM`
desconhecido). Nenhum erro de configuração carrega chave ou segredo.
