import { expect, request, type APIRequestContext } from '@playwright/test'

const base = 'http://localhost:3000'

/**
 * Admin changes made through the running dev server's REST API, signed in as a
 * throwaway e2e admin. Going through the server (not the database) matters:
 * Payload's hooks then clear the storefront caches, so the shop shows the
 * change at once, as it would for the owner.
 */
export async function adminApi(user: { email: string; password: string }) {
  const anon = await request.newContext({ baseURL: base })
  const login = await anon.post('/api/users/login', { data: user })
  expect(login.ok(), `e2e admin login: ${login.status()}`).toBeTruthy()
  const { token } = (await login.json()) as { token: string }
  await anon.dispose()
  // The token goes in a header: Payload accepts it without the browser-only
  // cookie and Origin checks.
  const api: APIRequestContext = await request.newContext({
    baseURL: base,
    extraHTTPHeaders: { Authorization: `JWT ${token}` },
  })

  async function ok<T>(res: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
    expect(res.ok(), `${what}: ${res.status()} ${await res.text()}`).toBeTruthy()
    return (await res.json()) as T
  }

  async function productBySku(sku: string): Promise<{ id: number; priceDkk: number }> {
    const found = await ok<{ docs: { id: number; priceDkk: number }[] }>(
      await api.get(`/api/products?where[sku][equals]=${encodeURIComponent(sku)}&depth=0`),
      `find ${sku}`,
    )
    expect(found.docs).toHaveLength(1)
    return found.docs[0]
  }

  return {
    getSettings: async () =>
      ok<Record<string, unknown>>(await api.get('/api/globals/settings?depth=0'), 'read settings'),
    updateSettings: async (data: Record<string, unknown>) =>
      ok(await api.post('/api/globals/settings', { data }), 'update settings'),
    setPrice: async (sku: string, priceDkk: number) => {
      const product = await productBySku(sku)
      return ok(await api.patch(`/api/products/${product.id}`, { data: { priceDkk } }), `price ${sku}`)
    },
    createPromotion: async (name: string, sku: string, percentOff: number) => {
      const product = await productBySku(sku)
      const day = 24 * 60 * 60 * 1000
      const created = await ok<{ doc: { id: number } }>(
        await api.post('/api/promotions', {
          data: {
            name,
            percentOff,
            startDate: new Date(Date.now() - day).toISOString(),
            endDate: new Date(Date.now() + day).toISOString(),
            products: [product.id],
          },
        }),
        'create promotion',
      )
      return created.doc.id
    },
    deletePromotion: async (id: number) => ok(await api.delete(`/api/promotions/${id}`), 'delete promotion'),
    orderByNumber: async (orderNumber: string) => {
      const found = await ok<{ docs: { id: number; status: string; totalDkk: number; shippingMethod: string }[] }>(
        await api.get(`/api/orders?where[orderNumber][equals]=${encodeURIComponent(orderNumber)}&depth=0`),
        'find order',
      )
      expect(found.docs).toHaveLength(1)
      return found.docs[0]
    },
    dispose: () => api.dispose(),
  }
}
