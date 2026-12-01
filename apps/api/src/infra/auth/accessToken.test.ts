import { describe, expect, it } from 'bun:test'
import { createPrivateKey, generateKeyPairSync } from 'node:crypto'
import { SignJWT, decodeProtectedHeader } from 'jose'
import { AccessTokenConfigurationError, createAccessTokenService, type AccessTokenEnvironment } from './accessToken'

const SECRET = 'segredo-hs256-de-teste-com-mais-de-32-bytes'
const CLAIMS = {
  establishmentId: 'est-1',
  email: 'a@b.c',
  name: 'Ana',
  role: 'admin',
  permissions: [{ resource: 'orders', action: 'read' }],
}

function ed25519(): { privateKey: string; publicKey: string } {
  const pair = generateKeyPairSync('ed25519')
  return {
    privateKey: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  }
}

const KEY = ed25519()
const OTHER_KEY = ed25519()

const STEP0: AccessTokenEnvironment = { JWT_SECRET: SECRET }
const STEP1: AccessTokenEnvironment = {
  JWT_SECRET: SECRET,
  TOKEN_SIGNING_PRIVATE_KEY: KEY.privateKey,
  TOKEN_SIGNING_KEY_ID: 'k-2026-12',
  TOKEN_SIGNING_ALGORITHM: 'HS256',
}
const STEP2: AccessTokenEnvironment = { ...STEP1, TOKEN_SIGNING_ALGORITHM: undefined }
const STEP3: AccessTokenEnvironment = { ...STEP2, TOKEN_ACCEPT_LEGACY_HS256: 'false' }

const sign = (environment: AccessTokenEnvironment) =>
  createAccessTokenService(environment).sign({ subject: 'user-1', claims: CLAIMS })
const verify = (environment: AccessTokenEnvironment, token: string) =>
  createAccessTokenService(environment).verify(token)

describe('access token: migração HS256 → EdDSA', () => {
  it('passo 0 emite HS256 sem kid e valida o próprio token', async () => {
    const token = await sign(STEP0)
    expect(decodeProtectedHeader(token)).toEqual({ alg: 'HS256' })
    const verified = await verify(STEP0, token)
    expect(verified?.subject).toBe('user-1')
    expect(verified?.claims['establishmentId']).toBe('est-1')
    expect(verified?.claims['permissions']).toEqual(CLAIMS.permissions)
  })

  it('passo 1 ainda emite HS256, mas já valida EdDSA', async () => {
    const legacy = await sign(STEP1)
    expect(decodeProtectedHeader(legacy).alg).toBe('HS256')
    const eddsa = await sign(STEP2)
    expect((await verify(STEP1, eddsa))?.algorithm).toBe('EdDSA')
    expect((await verify(STEP0, eddsa))).toBeNull()
  })

  it('passo 2 emite EdDSA com kid e aceita o HS256 de quem logou antes', async () => {
    const token = await sign(STEP2)
    expect(decodeProtectedHeader(token)).toMatchObject({ alg: 'EdDSA', kid: 'k-2026-12' })
    expect((await verify(STEP2, token))?.claims['role']).toBe('admin')
    expect((await verify(STEP2, await sign(STEP0)))?.algorithm).toBe('HS256')
  })

  it('passo 3 recusa o HS256 e segue aceitando EdDSA', async () => {
    expect(await verify(STEP3, await sign(STEP0))).toBeNull()
    expect((await verify(STEP3, await sign(STEP3)))?.algorithm).toBe('EdDSA')
  })

  it('rotação: a chave anterior continua valendo pela variável de verificação', async () => {
    const old = await sign({ ...STEP3, TOKEN_SIGNING_PRIVATE_KEY: OTHER_KEY.privateKey, TOKEN_SIGNING_KEY_ID: 'k-old' })
    expect(await verify(STEP3, old)).toBeNull()
    const rotated = { ...STEP3, TOKEN_VERIFICATION_PUBLIC_KEY: OTHER_KEY.publicKey, TOKEN_VERIFICATION_KEY_ID: 'k-old' }
    expect((await verify(rotated, old))?.subject).toBe('user-1')
  })
})

describe('access token: o que nunca autentica', () => {
  it('EdDSA assinado por outra chave com o mesmo kid', async () => {
    const forged = await sign({ ...STEP2, TOKEN_SIGNING_PRIVATE_KEY: OTHER_KEY.privateKey })
    expect(await verify(STEP2, forged)).toBeNull()
  })

  it('HS256 com o kid da chave EdDSA (confusão de algoritmo)', async () => {
    const forged = await new SignJWT({ ...CLAIMS })
      .setProtectedHeader({ alg: 'HS256', kid: 'k-2026-12' })
      .setSubject('user-1')
      .setExpirationTime('5m')
      .sign(Buffer.from(KEY.publicKey, 'base64'))
    expect(await verify(STEP2, forged)).toBeNull()
  })

  it('alg none, lixo e token vencido', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')
    const body = Buffer.from(JSON.stringify({ sub: 'user-1', exp: 9_999_999_999 })).toString('base64url')
    expect(await verify(STEP2, `${header}.${body}.`)).toBeNull()
    expect(await verify(STEP2, 'nao-e-um-token')).toBeNull()
    const expiredEdDsa = await new SignJWT({ ...CLAIMS })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'k-2026-12' })
      .setSubject('user-1')
      .setExpirationTime(Math.floor(Date.now() / 1000) - 120)
      .sign(createPrivateKey({ key: Buffer.from(KEY.privateKey, 'base64'), format: 'der', type: 'pkcs8' }))
    expect(await verify(STEP2, expiredEdDsa)).toBeNull()
    const expiredLegacy = await createAccessTokenService(STEP0).sign({ subject: 'user-1', claims: CLAIMS, expiresInSeconds: -120 })
    expect(await verify(STEP0, expiredLegacy)).toBeNull()
    expect(await verify(STEP2, expiredLegacy)).toBeNull()
  })

  it('HS256 com outro segredo', async () => {
    const token = await sign({ JWT_SECRET: 'outro-segredo-com-mais-de-32-bytes-aqui' })
    expect(await verify(STEP0, token)).toBeNull()
    expect(await verify(STEP2, token)).toBeNull()
  })
})

describe('access token: configuração', () => {
  it('em produção não existe segredo padrão', () => {
    expect(() => createAccessTokenService({ NODE_ENV: 'production' })).toThrow(AccessTokenConfigurationError)
  })

  it('em produção só com EdDSA basta a chave', async () => {
    const environment = { NODE_ENV: 'production', TOKEN_SIGNING_PRIVATE_KEY: KEY.privateKey, TOKEN_SIGNING_KEY_ID: 'k-1' }
    expect((await verify(environment, await sign(environment)))?.algorithm).toBe('EdDSA')
  })

  it('fora de produção o segredo padrão segue valendo', async () => {
    expect((await verify({}, await sign({})))?.subject).toBe('user-1')
  })

  it('chave e kid andam juntos', () => {
    expect(() => createAccessTokenService({ ...STEP0, TOKEN_SIGNING_PRIVATE_KEY: KEY.privateKey })).toThrow(
      AccessTokenConfigurationError,
    )
    expect(() => createAccessTokenService({ ...STEP0, TOKEN_SIGNING_KEY_ID: 'k' })).toThrow(AccessTokenConfigurationError)
  })

  it('EdDSA sem chave, HS256 sem segredo e algoritmo desconhecido', () => {
    expect(() => createAccessTokenService({ ...STEP0, TOKEN_SIGNING_ALGORITHM: 'EdDSA' })).toThrow(AccessTokenConfigurationError)
    expect(() => createAccessTokenService({ ...STEP1, TOKEN_ACCEPT_LEGACY_HS256: 'false' })).toThrow(AccessTokenConfigurationError)
    expect(() => createAccessTokenService({ ...STEP2, TOKEN_SIGNING_ALGORITHM: 'RS256' })).toThrow(AccessTokenConfigurationError)
  })

  it('chave que não é Ed25519 é recusada sem vazar a chave', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
    try {
      createAccessTokenService({ ...STEP2, TOKEN_SIGNING_PRIVATE_KEY: rsa })
      throw new Error('deveria recusar')
    } catch (error) {
      expect(error).toBeInstanceOf(AccessTokenConfigurationError)
      expect(String((error as Error).message)).not.toContain(rsa.slice(0, 40))
    }
  })

  it('segredo HS256 curto é recusado quando a chave EdDSA entra', () => {
    expect(() => createAccessTokenService({ ...STEP2, JWT_SECRET: 'curto' })).toThrow(AccessTokenConfigurationError)
  })

  it('aceita a chave em PEM, inclusive com \\n literal de variável de ambiente', async () => {
    const pem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    const environment = { ...STEP3, TOKEN_SIGNING_PRIVATE_KEY: pem.replace(/\n/g, '\\n') }
    expect((await verify(environment, await sign(environment)))?.algorithm).toBe('EdDSA')
  })
})
