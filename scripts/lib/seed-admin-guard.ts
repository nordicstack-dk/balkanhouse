/**
 * Guards for scripts/seed-admin.ts (audit SUPPLY-8). Pure functions so the
 * rules are unit-tested (tests/int/seed-admin-guard.int.spec.ts) without a
 * database. Mirrors the refusal style of scripts/db-push.ts.
 */

export const PRODUCTION_OVERRIDE_FLAG = '--i-know-this-is-production'
export const MIN_SEED_ADMIN_PASSWORD_LENGTH = 16

const LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export type SeedAdminArgs = {
  email?: string
  password?: string
  /** The password came from argv (visible in shell history / process list). */
  passwordFromArgv: boolean
  allowProduction: boolean
  help: boolean
  unknown: string[]
}

type Env = Record<string, string | undefined>

/**
 * `--email <e>` / `--email=<e>`, `--password <p>` / `--password=<p>`, the
 * override flag and `--help`. SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD from the
 * environment are used when the argument is absent; the environment is the
 * preferred way to pass the password.
 */
export function parseSeedAdminArgs(argv: string[], env: Env): SeedAdminArgs {
  const result: SeedAdminArgs = {
    passwordFromArgv: false,
    allowProduction: false,
    help: false,
    unknown: [],
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const [name, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined]
    const value = () => (inline !== undefined ? inline : argv[++i])
    if (name === '--email') result.email = value()
    else if (name === '--password') {
      result.password = value()
      result.passwordFromArgv = true
    } else if (arg === PRODUCTION_OVERRIDE_FLAG) result.allowProduction = true
    else if (arg === '--help' || arg === '-h') result.help = true
    else result.unknown.push(arg)
  }
  result.email = (result.email ?? env.SEED_ADMIN_EMAIL)?.trim() || undefined
  if (result.password === undefined) result.password = env.SEED_ADMIN_PASSWORD || undefined
  return result
}

function databaseHost(url: string | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}

/**
 * Why the script must not run here, or null. Without the override flag it
 * refuses on NODE_ENV=production, on Vercel, in CI, and for any DATABASE_URL
 * that is not on this machine (localhost / 127.0.0.1 / ::1).
 */
export function seedAdminRefusal(env: Env, allowProduction: boolean): string | null {
  if (!env.DATABASE_URL) return 'DATABASE_URL is not set.'
  if (!env.PAYLOAD_SECRET) return 'PAYLOAD_SECRET is not set.'
  if (allowProduction) return null
  const override = ` Pass ${PRODUCTION_OVERRIDE_FLAG} only if you really mean to create an admin there.`
  if (env.NODE_ENV === 'production') return `NODE_ENV=production.${override}`
  if (env.VERCEL) return `running on Vercel.${override}`
  if (env.CI) return `running in CI.${override}`
  const host = databaseHost(env.DATABASE_URL)
  if (!host) return `DATABASE_URL is not a valid URL.${override}`
  if (!LOCAL_DB_HOSTS.has(host)) {
    return `DATABASE_URL points at ${host}, not a local database.${override}`
  }
  return null
}

/** Problems with the requested credentials, or null. Never echoes the password. */
export function seedAdminInputProblem(email: string | undefined, password: string | undefined): string | null {
  if (!email) return 'No email: pass --email <address> or set SEED_ADMIN_EMAIL.'
  if (!EMAIL_PATTERN.test(email)) return 'The email address is not valid.'
  if (!password) return 'No password: set SEED_ADMIN_PASSWORD (preferred) or pass --password.'
  if (password.length < MIN_SEED_ADMIN_PASSWORD_LENGTH) {
    return `The password must be at least ${MIN_SEED_ADMIN_PASSWORD_LENGTH} characters.`
  }
  return null
}

/** Host of a database URL for log output, without user, password or query. */
export function describeDatabase(url: string | undefined): string {
  return databaseHost(url) ?? '(unparseable DATABASE_URL)'
}
