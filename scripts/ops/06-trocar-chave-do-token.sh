#!/usr/bin/env bash
# Liga (ou roda) a chave Ed25519 do access token da api do ComandAdA, sem imprimir a chave.
# Passos e regras em docs/access-token-eddsa.md.
#
# Uso:
#   RAILWAY_ENVIRONMENT=<ambiente> bash scripts/ops/06-trocar-chave-do-token.sh
#   RAILWAY_ENVIRONMENT=<ambiente> bash scripts/ops/06-trocar-chave-do-token.sh --rollback
#
# - Gera um par Ed25519 e grava TOKEN_SIGNING_PRIVATE_KEY e TOKEN_SIGNING_KEY_ID na api (passo 2 da doc:
#   emite EdDSA e segue aceitando o HS256 de antes pelo JWT_SECRET, então ninguém é deslogado).
# - Se já há uma chave, ela vira a chave de verificação (TOKEN_VERIFICATION_*): os tokens dela seguem
#   valendo até vencer. A privada anterior fica em TOKEN_SIGNING_PRIVATE_KEY_PREVIOUS só para o --rollback.
# - Só dá a troca por feita quando GET /auth/me aceita um token assinado com a chave nova E um token
#   antigo (HS256 do JWT_SECRET ou a chave anterior). Se um dos dois falhar, as variáveis voltam sozinhas.
# - Ambiente com "prod" no nome pede CONFIRM_PRODUCTION=1.
#
# O token de teste é de 60 s, com sub "deploy-probe" e sem permissão nenhuma: o /auth/me só devolve o
# que está no próprio token, sem tocar no banco.
set -euo pipefail
source "$(dirname "$0")/_railway.sh"
require railway curl node mktemp

MODE="${1:-}"
API_URL="${API_URL:-https://api-comandada-yuyaki.up.railway.app}"
case "$MODE" in ""|--rollback) ;; *) die "Uso: RAILWAY_ENVIRONMENT=<ambiente> bash $0 [--rollback]" ;; esac
case "$RAILWAY_ENVIRONMENT" in
  *prod*) [ "${CONFIRM_PRODUCTION:-}" = "1" ] || die "Produção pede CONFIRM_PRODUCTION=1." ;;
esac

# A api que o painel usa mora no projeto "comandada" (serviço "api", ambiente "staging", deploy da main),
# não nos serviços comandada-* do quickcart que os outros scripts daqui apontam.
PROJECT_ID="${COMANDADA_RAILWAY_PROJECT_ID:-1e8dbe73-dddb-44b7-ac22-458c0dd01cee}"
service="${COMANDADA_RAILWAY_API_SERVICE:-api}"
workdir="$(railway_workdir "$PROJECT_ID")"
trap 'rm -rf "$workdir"' EXIT

# Lê as variáveis uma vez, sem imprimir. `variable NOME` devolve o valor (vazio se não existe).
VARIABLES_KV="$(railway_read_variables "$workdir" "$service")"
variable() { printf '%s\n' "$VARIABLES_KV" | sed -n "s/^$1=//p" | head -n1; }

CURRENT_PRIVATE_KEY="$(variable TOKEN_SIGNING_PRIVATE_KEY)"
CURRENT_KEY_ID="$(variable TOKEN_SIGNING_KEY_ID)"
PREVIOUS_PRIVATE_KEY="$(variable TOKEN_SIGNING_PRIVATE_KEY_PREVIOUS)"
PREVIOUS_KEY_ID="$(variable TOKEN_VERIFICATION_KEY_ID)"
LEGACY_SECRET="$(variable JWT_SECRET)"

# Uma chamada só e um deploy só: as variáveis mudam juntas.
setVariables() {
  local arguments=()
  for pair in "$@"; do arguments+=(--set "$pair"); done
  (cd "$workdir" && railway variables --service "$service" --environment "$RAILWAY_ENVIRONMENT" "${arguments[@]}" >/dev/null) \
    || die "Falha ao gravar as variáveis em $service."
}
deleteVariables() {
  for name in "$@"; do
    (cd "$workdir" && railway variable delete "$name" --service "$service" --environment "$RAILWAY_ENVIRONMENT" >/dev/null 2>&1) || true
  done
}

# Assina um access token de 60 s (sub "deploy-probe") com a chave dada. Entrada pelo stdin, nunca por argumento.
mintProbeToken() {
  printf '%s\n%s\n%s' "$1" "$2" "$3" | node --input-type=commonjs -e "
    const crypto = require('node:crypto')
    let input = ''
    process.stdin.on('data', (chunk) => { input += chunk })
    process.stdin.on('end', () => {
      const [algorithm, keyId, secret] = input.split('\n')
      const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
      const now = Math.floor(Date.now() / 1000)
      const header = algorithm === 'HS256' ? { alg: 'HS256' } : { alg: 'EdDSA', kid: keyId, typ: 'JWT' }
      const payload = {
        sub: 'deploy-probe', establishmentId: 'deploy-probe', email: 'deploy-probe@invalid', name: 'deploy-probe',
        role: 'deploy-probe', permissions: [], iat: now, exp: now + 60,
      }
      const signingInput = encode(header) + '.' + encode(payload)
      const signature = algorithm === 'HS256'
        ? crypto.createHmac('sha256', secret).update(signingInput).digest()
        : crypto.sign(null, Buffer.from(signingInput), crypto.createPrivateKey({ key: Buffer.from(secret, 'base64'), format: 'der', type: 'pkcs8' }))
      process.stdout.write(signingInput + '.' + signature.toString('base64url'))
    })
  "
}

probeStatus() {
  curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H "Authorization: Bearer $1" "$API_URL/auth/me" 2>/dev/null || true
}

waitForHealth() {
  info "Aguardando $service voltar saudável..."
  sleep 30
  for attempt in $(seq 1 30); do
    curl -sf "$API_URL/health" >/dev/null 2>&1 && return 0
    echo "    ($attempt/30)"
    sleep 5
  done
  return 1
}

# O /health responde 200 mesmo com a Railway segurando o deploy velho: a prova de que a versão nova
# está no ar é a api aceitar o token da chave nova.
waitForNewKey() {
  info "Aguardando a api aceitar um token EdDSA (kid $1)..."
  sleep 30
  for attempt in $(seq 1 40); do
    local status
    status="$(probeStatus "$(mintProbeToken EdDSA "$1" "$2")")"
    if [ "$status" = "200" ]; then ok "Token EdDSA aceito (a versão nova está no ar)."; return 0; fi
    echo "    ($attempt/40) status $status"
    sleep 6
  done
  return 1
}

checkOldTokens() {
  local status
  if [ -n "$CURRENT_PRIVATE_KEY" ]; then
    status="$(probeStatus "$(mintProbeToken EdDSA "$CURRENT_KEY_ID" "$CURRENT_PRIVATE_KEY")")"
    echo "  token da chave anterior (kid $CURRENT_KEY_ID): status $status"
  else
    [ -n "$LEGACY_SECRET" ] || { echo "  (sem JWT_SECRET: não há HS256 antigo para conferir)"; return 0; }
    status="$(probeStatus "$(mintProbeToken HS256 '' "$LEGACY_SECRET")")"
    echo "  token HS256 antigo (JWT_SECRET): status $status"
  fi
  [ "$status" = "200" ]
}

restoreState() {
  local privateKey="$1" keyId="$2"
  deleteVariables TOKEN_VERIFICATION_PUBLIC_KEY TOKEN_VERIFICATION_KEY_ID TOKEN_SIGNING_PRIVATE_KEY_PREVIOUS
  if [ -n "$privateKey" ]; then
    setVariables "TOKEN_SIGNING_PRIVATE_KEY=$privateKey" "TOKEN_SIGNING_KEY_ID=$keyId"
  else
    deleteVariables TOKEN_SIGNING_PRIVATE_KEY TOKEN_SIGNING_KEY_ID
    railway_redeploy "$workdir" "$service"
  fi
}

if [ "$MODE" = "--rollback" ]; then
  [ -n "$CURRENT_PRIVATE_KEY" ] || { ok "Nada a desfazer: $RAILWAY_ENVIRONMENT já está em HS256."; exit 0; }
  if [ -n "$PREVIOUS_PRIVATE_KEY" ]; then
    info "Desfazendo em $RAILWAY_ENVIRONMENT: volta a assinar com a chave anterior ($PREVIOUS_KEY_ID)."
  else
    info "Desfazendo em $RAILWAY_ENVIRONMENT: sem chave anterior, volta ao HS256 do JWT_SECRET."
  fi
  restoreState "$PREVIOUS_PRIVATE_KEY" "$PREVIOUS_KEY_ID"
  waitForHealth && ok "Desfeito; a api está saudável." || die "A api não respondeu em $API_URL/health."
  exit 0
fi

# Com a chave EdDSA ligada e o HS256 aceito, o pacote recusa JWT_SECRET curto: confere antes de mexer.
if [ -z "$CURRENT_PRIVATE_KEY" ] && [ -n "$LEGACY_SECRET" ] && [ "${#LEGACY_SECRET}" -lt 32 ]; then
  die "O JWT_SECRET da api tem menos de 32 caracteres. Troque-o antes (openssl rand -hex 32); a troca desloga todo mundo uma vez."
fi

GENERATED="$(node --input-type=commonjs -e "
  const { generateKeyPairSync } = require('node:crypto')
  const keyId = 'ed-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
  const privateKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
  process.stdout.write(keyId + ' ' + privateKey)
")"
read -r NEW_KEY_ID NEW_PRIVATE_KEY <<< "$GENERATED"
[ -n "$NEW_PRIVATE_KEY" ] || die "A geração do par falhou."
info "Trocando a chave do access token em $RAILWAY_ENVIRONMENT"
echo "  nova: EdDSA, kid $NEW_KEY_ID (privada com ${#NEW_PRIVATE_KEY} caracteres)"

VARIABLES=("TOKEN_SIGNING_PRIVATE_KEY=$NEW_PRIVATE_KEY" "TOKEN_SIGNING_KEY_ID=$NEW_KEY_ID")
if [ -n "$CURRENT_PRIVATE_KEY" ]; then
  CURRENT_PUBLIC_KEY="$(printf '%s' "$CURRENT_PRIVATE_KEY" | node --input-type=commonjs -e "
    const { createPrivateKey, createPublicKey } = require('node:crypto')
    let input = ''
    process.stdin.on('data', (chunk) => { input += chunk })
    process.stdin.on('end', () => {
      const key = createPrivateKey({ key: Buffer.from(input.trim(), 'base64'), format: 'der', type: 'pkcs8' })
      process.stdout.write(createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64'))
    })
  ")"
  echo "  anterior: kid $CURRENT_KEY_ID vira chave de verificação"
  VARIABLES+=(
    "TOKEN_VERIFICATION_PUBLIC_KEY=$CURRENT_PUBLIC_KEY"
    "TOKEN_VERIFICATION_KEY_ID=$CURRENT_KEY_ID"
    "TOKEN_SIGNING_PRIVATE_KEY_PREVIOUS=$CURRENT_PRIVATE_KEY"
  )
else
  echo "  sem chave anterior: os tokens HS256 de antes seguem valendo pelo JWT_SECRET"
fi
# A doc fala de TOKEN_SIGNING_ALGORITHM=HS256 só no passo 1 (várias instâncias); aqui é o passo 2.
[ -z "$(variable TOKEN_SIGNING_ALGORITHM)" ] || deleteVariables TOKEN_SIGNING_ALGORITHM

setVariables "${VARIABLES[@]}"

if waitForNewKey "$NEW_KEY_ID" "$NEW_PRIVATE_KEY" && checkOldTokens; then
  echo ""
  ok "$RAILWAY_ENVIRONMENT assina com EdDSA (kid $NEW_KEY_ID) e os tokens de antes seguem valendo."
  echo "  Falta o teste pela tela: entrar no painel, recarregar e abrir o app do garçom (WebSocket)."
  echo "  Depois de 15 min, o passo 3 da doc (TOKEN_ACCEPT_LEGACY_HS256=false) fecha o HS256."
else
  echo "✗ A api não aceitou o token novo ou recusou os de antes. Voltando as variáveis..." >&2
  restoreState "$CURRENT_PRIVATE_KEY" "$CURRENT_KEY_ID"
  waitForHealth || true
  exit 1
fi
