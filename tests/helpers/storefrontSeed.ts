import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const runner = path.join(path.dirname(fileURLToPath(import.meta.url)), 'storefront-seed.run.ts')

/**
 * Products for one e2e spec, seeded into the test database (see
 * tests/helpers/test-env.ts). Each call gets its own SKU prefix and shopper
 * email, so specs running in parallel workers never clean up each other's
 * products or orders, and a cached page from an earlier run can never stand in
 * for this run's products.
 */
export function createShop(options: { scrollList?: boolean } = {}) {
  const id = randomBytes(4).toString('hex').toUpperCase()
  const prefix = `E2E-${id}`
  const shopperEmail = `e2e-shopper-${id.toLowerCase()}@example.invalid`

  // Payload runs in a tsx child process, for the same reason as seedUser.ts.
  function run(action: 'seed' | 'cleanup'): void {
    const { NODE_OPTIONS: _drop, ...env } = process.env
    execFileSync(process.execPath, ['--import', 'tsx/esm', runner, action], {
      env: {
        ...env,
        NODE_OPTIONS: '--no-deprecation',
        TSX_DISABLE_CACHE: '1',
        E2E_SKU_PREFIX: prefix,
        E2E_SHOPPER_EMAIL: shopperEmail,
        E2E_SCROLL_LIST: options.scrollList ? '1' : '',
      },
      stdio: 'inherit',
    })
  }

  return {
    shopperEmail,
    maskedEmail: `e***@example.invalid`,
    inStock: { sku: `${prefix}-ZACUSCA`, ro: 'Zacuscă de test', da: 'Test-zacuscă', en: 'Test zacusca', priceDkk: 25.5 },
    soldOut: { sku: `${prefix}-SOLDOUT`, ro: 'Magiun epuizat de test' },
    hidden: { sku: `${prefix}-HIDDEN`, ro: 'Produs ascuns de test' },
    /**
     * With `scrollList`: a category of its own holding more products than one
     * page of the shop, for the endless-scroll spec. Keep in step with
     * storefront-seed.run.ts.
     */
    scrollList: { slug: `${prefix.toLowerCase()}-derulare`, count: 30 },
    seed: () => run('seed'),
    cleanup: () => run('cleanup'),
  }
}

export type Shop = ReturnType<typeof createShop>
