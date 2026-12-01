import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto'
import { SignJWT, decodeProtectedHeader, jwtVerify } from 'jose'
import {
  createTokenSigner,
  createTokenVerifier,
  type TokenSigner,
  type TokenVerificationKey,
  type TokenVerifier,
} from '@adatechnology/cryptography'

/**
 * Access token do painel, do garçom e do WebSocket. Um lugar só para emitir e validar.
 *
 * Migração HS256 → EdDSA (Ed25519), em passos, só por variável de ambiente:
 *
 * 0. Hoje: só `JWT_SECRET`. Emite e valida HS256, como sempre foi.
 * 1. `TOKEN_SIGNING_PRIVATE_KEY` + `TOKEN_SIGNING_KEY_ID` + `TOKEN_SIGNING_ALGORITHM=HS256`: valida
 *    EdDSA e HS256, ainda emite HS256. Serve para toda instância (nuvem e loja) aprender a validar
 *    antes de alguma passar a emitir.
 * 2. Sem `TOKEN_SIGNING_ALGORITHM` (ou `EdDSA`): emite EdDSA com `kid`, ainda aceita o HS256 antigo.
 * 3. Depois de 15 min (o maior access token vence): `TOKEN_ACCEPT_LEGACY_HS256=false`. HS256 é recusado.
 *
 * Rotação: a chave anterior vai em `TOKEN_VERIFICATION_PUBLIC_KEY` + `TOKEN_VERIFICATION_KEY_ID`.
 */

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60

const LEGACY_KEY_ID = 'legacy-hs256'
const DEVELOPMENT_FALLBACK_SECRET = 'change-me'

export interface AccessTokenEnvironment {
  readonly NODE_ENV?: string | undefined
  readonly JWT_SECRET?: string | undefined
  readonly TOKEN_SIGNING_PRIVATE_KEY?: string | undefined
  readonly TOKEN_SIGNING_KEY_ID?: string | undefined
  readonly TOKEN_SIGNING_ALGORITHM?: string | undefined
  readonly TOKEN_VERIFICATION_PUBLIC_KEY?: string | undefined
  readonly TOKEN_VERIFICATION_KEY_ID?: string | undefined
  readonly TOKEN_ACCEPT_LEGACY_HS256?: string | undefined
}

export interface AccessTokenInput {
  readonly subject: string
  readonly claims: Readonly<Record<string, unknown>>
  readonly expiresInSeconds?: number
}

export interface VerifiedAccessToken {
  readonly subject: string
  readonly algorithm: 'EdDSA' | 'HS256'
  readonly claims: Readonly<Record<string, unknown>>
}

export interface AccessTokenService {
  readonly signingAlgorithm: 'EdDSA' | 'HS256'
  readonly sign: (input: AccessTokenInput) => Promise<string>
  /** `null` para qualquer token que não deve autenticar. Nunca lança por causa do token. */
  readonly verify: (token: string) => Promise<VerifiedAccessToken | null>
}

export class AccessTokenConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AccessTokenConfigurationError'
  }
}

function present(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

/** PEM, ou o DER em base64 (o formato que cabe numa variável do Railway). */
function readPrivateKey(value: string): KeyObject {
  try {
    if (value.includes('-----BEGIN')) return createPrivateKey(value.replace(/\\n/g, '\n'))
    return createPrivateKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'pkcs8' })
  } catch {
    throw new AccessTokenConfigurationError('TOKEN_SIGNING_PRIVATE_KEY is not a PKCS#8 key')
  }
}

function publicKeyDerBase64(privateKey: KeyObject): string {
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new AccessTokenConfigurationError('TOKEN_SIGNING_PRIVATE_KEY is not an Ed25519 key')
  }
  return createPublicKey(privateKey.export({ format: 'pem', type: 'pkcs8' })).export({ format: 'der', type: 'spki' }).toString('base64')
}

function resolveLegacySecret(environment: AccessTokenEnvironment): string | undefined {
  const secret = present(environment.JWT_SECRET)
  if (secret) return secret
  return environment.NODE_ENV === 'production' ? undefined : DEVELOPMENT_FALLBACK_SECRET
}

function resolveSigningAlgorithm(environment: AccessTokenEnvironment, hasSigningKey: boolean): 'EdDSA' | 'HS256' {
  const configured = present(environment.TOKEN_SIGNING_ALGORITHM)
  if (configured === undefined) return hasSigningKey ? 'EdDSA' : 'HS256'
  if (configured === 'EdDSA' || configured === 'HS256') return configured
  throw new AccessTokenConfigurationError('TOKEN_SIGNING_ALGORITHM must be EdDSA or HS256')
}

async function signLegacy(secret: Uint8Array, input: AccessTokenInput): Promise<string> {
  return new SignJWT({ ...input.claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(input.subject)
    .setIssuedAt()
    .setExpirationTime(`${input.expiresInSeconds ?? ACCESS_TOKEN_TTL_SECONDS}s`)
    .sign(secret)
}

/** Passo 0: o comportamento de antes, byte a byte. */
function createLegacyOnlyService(secret: string): AccessTokenService {
  const key = new TextEncoder().encode(secret)
  return {
    signingAlgorithm: 'HS256',
    sign: (input) => signLegacy(key, input),
    verify: async (token) => {
      try {
        const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] })
        if (typeof payload.sub !== 'string') return null
        return { subject: payload.sub, algorithm: 'HS256', claims: payload }
      } catch {
        return null
      }
    },
  }
}

function headerAlgorithm(token: string): string | undefined {
  try {
    return decodeProtectedHeader(token).alg
  } catch {
    return undefined
  }
}

export function createAccessTokenService(environment: AccessTokenEnvironment): AccessTokenService {
  const privateKeyText = present(environment.TOKEN_SIGNING_PRIVATE_KEY)
  const signingKeyId = present(environment.TOKEN_SIGNING_KEY_ID)
  if (Boolean(privateKeyText) !== Boolean(signingKeyId)) {
    throw new AccessTokenConfigurationError('TOKEN_SIGNING_PRIVATE_KEY and TOKEN_SIGNING_KEY_ID go together')
  }
  const legacySecret = resolveLegacySecret(environment)
  const signingAlgorithm = resolveSigningAlgorithm(environment, Boolean(privateKeyText))
  const acceptLegacy = present(environment.TOKEN_ACCEPT_LEGACY_HS256) !== 'false' && legacySecret !== undefined

  if (signingAlgorithm === 'HS256' && !acceptLegacy) {
    throw new AccessTokenConfigurationError('signing HS256 needs JWT_SECRET and TOKEN_ACCEPT_LEGACY_HS256 not false')
  }
  if (!privateKeyText || !signingKeyId) {
    if (signingAlgorithm === 'EdDSA') {
      throw new AccessTokenConfigurationError('TOKEN_SIGNING_ALGORITHM=EdDSA needs TOKEN_SIGNING_PRIVATE_KEY')
    }
    return createLegacyOnlyService(legacySecret as string)
  }
  if (signingKeyId === LEGACY_KEY_ID) {
    throw new AccessTokenConfigurationError(`TOKEN_SIGNING_KEY_ID cannot be ${LEGACY_KEY_ID}`)
  }

  const privateKey = readPrivateKey(privateKeyText)
  const keys: Record<string, TokenVerificationKey> = {
    [signingKeyId]: { algorithm: 'EdDSA', publicKey: publicKeyDerBase64(privateKey) },
  }
  const previousKeyId = present(environment.TOKEN_VERIFICATION_KEY_ID)
  const previousPublicKey = present(environment.TOKEN_VERIFICATION_PUBLIC_KEY)
  if (Boolean(previousKeyId) !== Boolean(previousPublicKey)) {
    throw new AccessTokenConfigurationError('TOKEN_VERIFICATION_PUBLIC_KEY and TOKEN_VERIFICATION_KEY_ID go together')
  }
  if (previousKeyId && previousPublicKey && previousKeyId !== signingKeyId) {
    keys[previousKeyId] = { algorithm: 'EdDSA', publicKey: previousPublicKey.replace(/\\n/g, '\n') }
  }
  if (acceptLegacy) keys[LEGACY_KEY_ID] = { algorithm: 'HS256', secret: legacySecret as string }

  let verifier: TokenVerifier
  let signer: TokenSigner | undefined
  try {
    verifier = createTokenVerifier({
      algorithms: acceptLegacy ? ['EdDSA', 'HS256'] : ['EdDSA'],
      keys,
      ...(acceptLegacy ? { keyIdForTokensWithoutKeyId: LEGACY_KEY_ID } : {}),
    })
    if (signingAlgorithm === 'EdDSA') {
      signer = createTokenSigner({ algorithm: 'EdDSA', keyId: signingKeyId, privateKey: privateKeyText.replace(/\\n/g, '\n') })
    }
  } catch (error) {
    // A mensagem do pacote nunca traz chave nem segredo (ex.: "HS256 secret must have at least 32 bytes").
    throw new AccessTokenConfigurationError(error instanceof Error ? error.message : 'invalid token configuration')
  }

  const legacyKey = legacySecret === undefined ? undefined : new TextEncoder().encode(legacySecret)

  return {
    signingAlgorithm,
    sign: async (input) => {
      if (signer) {
        const signed = await signer.sign({
          subject: input.subject,
          claims: input.claims,
          expiresInSeconds: input.expiresInSeconds ?? ACCESS_TOKEN_TTL_SECONDS,
        })
        return signed.token
      }
      // HS256 sem kid: é o formato que a validação mapeia para a chave antiga.
      return signLegacy(legacyKey as Uint8Array, input)
    },
    verify: async (token) => {
      // O HS256 antigo não tem kid; um HS256 com kid não foi emitido por nós.
      const algorithm = headerAlgorithm(token)
      if (algorithm !== 'EdDSA' && algorithm !== 'HS256') return null
      const result = await verifier.verify(token)
      if (result.status !== 'authenticated') return null
      const { algorithm: verifiedAlgorithm } = result.token
      if (verifiedAlgorithm !== 'EdDSA' && verifiedAlgorithm !== 'HS256') return null
      return { subject: result.token.subject, algorithm: verifiedAlgorithm, claims: result.token.claims }
    },
  }
}

let defaultService: AccessTokenService | undefined

/** O serviço do processo, montado do `process.env` na primeira vez que é usado. */
export function accessTokens(): AccessTokenService {
  defaultService ??= createAccessTokenService(process.env)
  return defaultService
}

/** Para teste: força remontar do `process.env`. */
export function resetAccessTokensForTesting(): void {
  defaultService = undefined
}
