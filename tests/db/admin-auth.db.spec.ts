import { randomBytes } from 'node:crypto'

import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Database-backed (pnpm test:db). Admin authentication hardening through real
// Payload operations: password policy on create / change / reset (AUTHZ-3).

let payload: Payload
const tag = randomBytes(4).toString('hex')
const email = `admin-auth-${tag}@example.invalid`
const goodPassword = () => randomBytes(24).toString('base64url')
const validation = { name: 'ValidationError' }

beforeAll(async () => {
  payload = await getPayload({ config: await config })
})

afterAll(async () => {
  await payload?.delete({ collection: 'users', where: { email: { like: `admin-auth-${tag}` } } })
})

describe('admin password policy', () => {
  it('refuses to create an admin with a short password', async () => {
    await expect(
      payload.create({
        collection: 'users',
        data: { email: `admin-auth-${tag}-short@example.invalid`, password: 'elevenchars' },
      }),
    ).rejects.toMatchObject(validation)
  })

  it('creates an admin with a 12+ character password', async () => {
    const doc = await payload.create({ collection: 'users', data: { email, password: goodPassword() } })
    expect(doc.email).toBe(email)
  })

  it('refuses a short password on change', async () => {
    await expect(
      payload.update({ collection: 'users', where: { email: { equals: email } }, data: { password: 'short' } }),
    ).rejects.toMatchObject(validation)
    const [user] = (await payload.find({ collection: 'users', where: { email: { equals: email } } })).docs
    await expect(
      payload.update({ collection: 'users', id: user.id, data: { password: 'short' } }),
    ).rejects.toMatchObject(validation)
  })

  it('refuses a short password on reset and keeps the reset token usable', async () => {
    const token = await payload.forgotPassword({
      collection: 'users',
      data: { email },
      disableEmail: true,
    })
    expect(token).toBeTruthy()
    await expect(
      payload.resetPassword({
        collection: 'users',
        data: { token: String(token), password: 'short' },
        overrideAccess: true,
      }),
    ).rejects.toMatchObject(validation)

    const next = goodPassword()
    const result = await payload.resetPassword({
      collection: 'users',
      data: { token: String(token), password: next },
      overrideAccess: true,
    })
    expect(result.user).toBeTruthy()
    const login = await payload.login({ collection: 'users', data: { email, password: next } })
    expect(login.token).toBeTruthy()
  })
})

// Cookie auth is bound to the allowed origins (AUTHZ-4 / SUPPLY-7).
describe('csrf allowlist for the admin session cookie', () => {
  let cookie: string
  const cookieEmail = `admin-auth-${tag}-csrf@example.invalid`

  beforeAll(async () => {
    const password = goodPassword()
    await payload.create({ collection: 'users', data: { email: cookieEmail, password } })
    const { token } = await payload.login({ collection: 'users', data: { email: cookieEmail, password } })
    cookie = `${payload.config.cookiePrefix}-token=${token}`
  })

  const authAs = (extra: Record<string, string>) =>
    payload.auth({ headers: new Headers({ cookie, ...extra }) })

  it('is configured with the server URL', () => {
    expect(payload.config.csrf).toContain('http://localhost:3000')
  })

  it('returns the user for the server origin', async () => {
    const { user } = await authAs({ origin: payload.config.csrf[0] })
    expect(user?.email).toBe(cookieEmail)
  })

  it('returns no user for a foreign origin', async () => {
    const { user } = await authAs({ origin: 'https://evil.example' })
    expect(user).toBeNull()
  })

  it('without an Origin, accepts same-origin browser requests and refuses cross-site ones', async () => {
    expect((await authAs({ 'sec-fetch-site': 'same-origin' })).user?.email).toBe(cookieEmail)
    expect((await authAs({ 'sec-fetch-site': 'cross-site' })).user).toBeNull()
  })

  it('still accepts the token as an Authorization header (non-browser clients)', async () => {
    const token = cookie.split('=')[1]
    const { user } = await payload.auth({
      headers: new Headers({ authorization: `JWT ${token}`, origin: 'https://evil.example' }),
    })
    expect(user?.email).toBe(cookieEmail)
  })
})
