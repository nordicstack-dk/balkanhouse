import { test, expect, Page } from '@playwright/test'
import { login } from '../helpers/login'
import { seedTestUser, cleanupTestUser, testUser } from '../helpers/seedUser'

test.describe('Admin Panel', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()

    const context = await browser.newContext()
    page = await context.newPage()

    await login({ page, user: testUser })
  })

  test.afterAll(async () => {
    await cleanupTestUser()
  })

  test('can navigate to dashboard', async () => {
    await page.goto('http://localhost:3000/admin')
    await expect(page).toHaveURL('http://localhost:3000/admin')
    const dashboardArtifact = page.getByRole('heading', { name: 'Orders needing action' })
    await expect(dashboardArtifact).toBeVisible({ timeout: 30_000 })
  })

  test('can navigate to list view', async () => {
    await page.goto('http://localhost:3000/admin/collections/users')
    await expect(page).toHaveURL('http://localhost:3000/admin/collections/users')
    const listViewArtifact = page.locator('h1', { hasText: 'Admin users' }).first()
    await expect(listViewArtifact).toBeVisible({ timeout: 30_000 })
  })

  test('can navigate to edit view', async () => {
    await page.goto('http://localhost:3000/admin/collections/users/create')
    await expect(page).toHaveURL(/\/admin\/collections\/users\/[a-zA-Z0-9-_]+/)
    const editViewArtifact = page.locator('input[name="email"]')
    await expect(editViewArtifact).toBeVisible({ timeout: 30_000 })
  })
})

// Payload 3.86 renders custom admin views without its own auth check, so each
// view must redirect anonymous visitors itself. Guards that regression.
test.describe('Admin custom views without a session', () => {
  // On an empty users table Payload sends anonymous visitors to create-first-user instead.
  test('statistics redirects to the login page', async ({ browser }) => {
    const context = await browser.newContext()
    const page = await context.newPage()
    await page.goto('http://localhost:3000/admin/statistics')
    await expect(page).toHaveURL(/\/admin\/(login|create-first-user)/, { timeout: 30_000 })
    await context.close()
  })
})
