import { accessTokens } from '@/infra/auth/accessToken'
import type { Middleware } from '../router'
import { UnauthorizedError } from '@/shared/errors/AppError'
import type { AuthenticatedUser } from '@/shared/types'

interface AuthPayload {
  establishmentId: string
  email: string
  name: string
  role: string
  permissions: Array<{ resource: string; action: string }>
}

function isAuthPayload(claims: Readonly<Record<string, unknown>>): claims is AuthPayload & Record<string, unknown> {
  return (
    typeof claims['establishmentId'] === 'string' &&
    typeof claims['email'] === 'string' &&
    typeof claims['role'] === 'string' &&
    Array.isArray(claims['permissions'])
  )
}

export async function verifyAccessToken(token: string): Promise<AuthenticatedUser> {
  const verified = await accessTokens().verify(token)
  if (!verified || !isAuthPayload(verified.claims)) {
    throw new UnauthorizedError('invalid_token')
  }
  const payload = verified.claims

  return {
    id: verified.subject,
    establishmentId: payload.establishmentId,
    email: payload.email,
    name: payload.name,
    role: payload.role,
    permissions: payload.permissions,
  }
}

export const authenticate: Middleware = async (request, response, next) => {
  const authHeader = request.headers['authorization']
  if (!authHeader?.startsWith('Bearer ')) {
    throw new UnauthorizedError('missing_token')
  }

  const user = await verifyAccessToken(authHeader.slice(7))

  request.user = user
  request.establishmentId = user.establishmentId

  await next()
}
