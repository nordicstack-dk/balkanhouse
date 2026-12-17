import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Products for the storefront e2e tests, seeded into the test database (see
 * tests/helpers/test-env.ts). The SKU prefix is unique per run, so a cached
 * page from an earlier run can never stand in for this run's products.
 */
const prefix = `E2E-${randomBytes(4).toString('hex').toUpperCase()}`

export const shop = {
  shopperEmail: 'e2e-shopper@example.invalid',
  inStock: { sku: `${prefix}-ZACUSCA`, ro: 'Zacuscă de test', da: 'Test-zacuscă', en: 'Test zacusca', price: '25,50' },
  soldOut: { sku: `${prefix}-SOLDOUT`, ro: 'Magiun epuizat de test' },
  hidden: { sku: `${prefix}-HIDDEN`, ro: 'Produs ascuns de test' },
}

const runner = path.join(path.dirname(fileURLToPath(import.meta.url)), 'storefront-seed.run.ts')

// Payload runs in a tsx child process, for the same reason as seedUser.ts.
function run(action: 'seed' | 'cleanup'): void {
  const { NODE_OPTIONS: _drop, ...env } = process.env
  execFileSync(process.execPath, ['--import', 'tsx/esm', runner, action], {
    env: { ...env, NODE_OPTIONS: '--no-deprecation', E2E_SKU_PREFIX: prefix, E2E_SHOPPER_EMAIL: shop.shopperEmail },
    stdio: 'inherit',
  })
}

export function seedStorefront(): void {
  run('seed')
}

export function cleanupStorefront(): void {
  run('cleanup')
}
