import dotenv from 'dotenv'
import path from 'path'
import { fileURLToPath } from 'url'

import {
  MIN_SEED_ADMIN_PASSWORD_LENGTH,
  PRODUCTION_OVERRIDE_FLAG,
  describeDatabase,
  parseSeedAdminArgs,
  seedAdminInputProblem,
  seedAdminRefusal,
} from './lib/seed-admin-guard'

/**
 * Create ONE new admin user (audit SUPPLY-8).
 *
 *   SEED_ADMIN_PASSWORD='<at least 16 chars>' pnpm seed:admin --email you@example.com
 *
 * - Email from --email or SEED_ADMIN_EMAIL; password from SEED_ADMIN_PASSWORD
 *   (preferred) or --password (lands in shell history). Nothing is hard-coded.
 * - The password must be at least 16 characters, and it is never printed.
 * - It never changes an existing user: if the email exists it stops. Reset a
 *   forgotten password from the admin (another admin) instead.
 * - It refuses to run with NODE_ENV=production, on Vercel, in CI, or when
 *   DATABASE_URL is not a local database, unless --i-know-this-is-production
 *   is passed. All checks run before anything connects to the database.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(__dirname, '../.env') })

function refuse(reason: string): never {
  console.error(`[seed-admin] refusing to run: ${reason}`)
  process.exit(1)
}

async function main(): Promise<void> {
  const args = parseSeedAdminArgs(process.argv.slice(2), process.env)
  if (args.help) {
    console.log(
      'Usage: SEED_ADMIN_PASSWORD=<min 16 chars> pnpm seed:admin --email <address> ' +
        `[${PRODUCTION_OVERRIDE_FLAG}]`,
    )
    process.exit(0)
  }
  if (args.unknown.length) refuse(`unknown argument(s): ${args.unknown.join(' ')}`)

  const refusal = seedAdminRefusal(process.env, args.allowProduction)
  if (refusal) refuse(refusal)

  const problem = seedAdminInputProblem(args.email, args.password)
  if (problem) refuse(problem)
  const email = args.email as string
  const password = args.password as string

  if (args.passwordFromArgv) {
    console.warn('[seed-admin] note: --password is visible in shell history; prefer SEED_ADMIN_PASSWORD.')
  }
  if (args.allowProduction) {
    console.warn(`[seed-admin] ${PRODUCTION_OVERRIDE_FLAG} given: safety checks skipped.`)
  }
  console.log(`[seed-admin] creating admin ${email} in ${describeDatabase(process.env.DATABASE_URL)} ...`)

  // Never change a schema from here.
  process.env.PAYLOAD_DISABLE_DB_PUSH = 'true'
  const { getPayloadClient } = await import('../src/lib/payload')
  const payload = await getPayloadClient()

  const existing = await payload.find({
    collection: 'users',
    where: { email: { equals: email } },
    limit: 1,
    depth: 0,
  })
  if (existing.docs.length > 0) {
    refuse(`a user with email ${email} already exists. This script never changes existing users.`)
  }

  await payload.create({ collection: 'users', data: { email, password } })
  console.log(
    `[seed-admin] admin created: ${email} (password: the one you supplied, min ${MIN_SEED_ADMIN_PASSWORD_LENGTH} characters; not shown).`,
  )
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    // Payload validation errors carry no secret; never log the input itself.
    console.error('[seed-admin] failed:', error instanceof Error ? error.message : error)
    process.exit(1)
  })
