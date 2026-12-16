/**
 * Child process for tests/helpers/seedUser.ts: creates or deletes the e2e
 * admin in the test database. Refuses unless the test-database guard ran in the
 * parent (REAL_DATABASE_URL_BEFORE_TESTS is set) and DATABASE_URL differs from it.
 */
import { getPayload } from 'payload'

const action = process.argv[2]
const email = process.env.E2E_USER_EMAIL
const password = process.env.E2E_USER_PASSWORD
const db = process.env.DATABASE_URL

if (!email || (action === 'seed' && !password)) throw new Error('seed-user: missing E2E_USER_* env')
if (process.env.REAL_DATABASE_URL_BEFORE_TESTS === undefined || db === process.env.REAL_DATABASE_URL_BEFORE_TESTS) {
  throw new Error('seed-user: refusing to run outside the test-database guard')
}

const { default: config } = await import('../../src/payload.config.js')
const payload = await getPayload({ config })
await payload.delete({ collection: 'users', where: { email: { equals: email } } })
if (action === 'seed') {
  await payload.create({ collection: 'users', data: { email, password: password! } })
}
process.exit(0)
