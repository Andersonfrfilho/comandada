import { afterEach, describe, expect, it } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import { accessTokens, resetAccessTokensForTesting } from '@/infra/auth/accessToken'
import { verifyAccessToken } from './authenticate'

const KEYS = ['JWT_SECRET', 'TOKEN_SIGNING_PRIVATE_KEY', 'TOKEN_SIGNING_KEY_ID', 'TOKEN_SIGNING_ALGORITHM'] as const
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]))

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
  resetAccessTokensForTesting()
})

const CLAIMS = {
  establishmentId: 'est-1',
  email: 'a@b.c',
  name: 'Ana',
  role: 'admin',
  permissions: [{ resource: 'orders', action: 'read' }],
}

describe('verifyAccessToken', () => {
  it('autentica o token EdDSA emitido pelo login', async () => {
    process.env.JWT_SECRET = 'segredo-hs256-de-teste-com-mais-de-32-bytes'
    process.env.TOKEN_SIGNING_PRIVATE_KEY = generateKeyPairSync('ed25519')
      .privateKey.export({ format: 'der', type: 'pkcs8' })
      .toString('base64')
    process.env.TOKEN_SIGNING_KEY_ID = 'k-test'
    resetAccessTokensForTesting()

    const token = await accessTokens().sign({ subject: 'user-1', claims: CLAIMS })
    expect(await verifyAccessToken(token)).toEqual({ id: 'user-1', ...CLAIMS })
  })

  it('recusa token sem as claims do painel', async () => {
    process.env.JWT_SECRET = 'segredo-hs256-de-teste-com-mais-de-32-bytes'
    resetAccessTokensForTesting()
    const token = await accessTokens().sign({ subject: 'user-1', claims: { establishmentId: 'est-1' } })
    await expect(verifyAccessToken(token)).rejects.toThrow()
  })
})
