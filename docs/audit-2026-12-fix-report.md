# Audit fixes — report (December 2026)

This report covers the fixes for the verified shortlist (`docs/audit-2026-12-shortlist.md`). They are on branch `claude/audit-fixes-755de7`, one commit per batch, and nothing has been pushed. The shortlist file is ticked per item, with a one-line note under each item that says what was done or what remains.

**Before you deploy this branch:** apply the schema changes listed below with `pnpm db:push` from an interactive terminal against the production database. The Vercel build now runs a read-only `db:check` first, and it **fails the build** until those columns and tables exist. The new code also reads the new order columns. Against today's production schema, order lookups fail with `column orders.payment_amount_dkk does not exist`; this was seen on the local check.

## How this was verified

- **Typecheck and lint.** `tsc --noEmit` and `eslint src tests scripts` pass after every batch.
- **Tests.** 169 spec cases in `tests/int/*.int.spec.ts` (new and existing) pass. All of them use mocked Payload instances. Vitest cannot start in this worktree, so the spec files were run with a small Vitest-compatible shim under `tsx` and `node:assert`. The files are ordinary Vitest specs. `api.int.spec.ts` needs a real test database and was not run.
- **Builds and live checks.**
  - `next build` passed with push disabled, both after batch 8b and over the finished branch.
  - Read-only checks used `curl` against `next dev` and `next start`, with `PAYLOAD_DISABLE_DB_PUSH=true`.
  - No browser was used on the storefront: a page visit fires the analytics beacon into the production database.
  - One browser tab did open briefly when the dev server started, and it was closed at once. The server log shows only `GET /ro` and no `POST /api/analytics/collect`.
- **Production database.** Nothing was written to it. No orders, customers, products or analytics rows were created, and no schema was pushed. The only database access was reads from page renders.
- **Schema check.** The new `db:check` was tested offline: Payload was initialised with no database connection and a mocked `information_schema`. It sees 32 tables and 250 columns, and it reports removed ones. Against an unreachable database it exits 1.

## Per batch

### Batch 1: payment webhook, gateway and return path (`c785c51`)

Items 1, 3 (amount compare), 5, 7, 14, 16 (webhook part) and 20.

- **Event mapping.** Exact names only: `invoice_authorized`/`invoice_settled` mean paid and `invoice_cancelled` means cancelled. `invoice_failed` changes nothing.
- **Gateway confirmation.** Every state change is confirmed server-to-server with `getCharge`, which now also returns the amount.
  - A cancel webhook can only close an `awaiting_payment` order whose session matches.
  - Paid and shipped orders are protected from cancellation.
  - A cancel event for a charge that is actually paid is applied as paid.
- **`paymentAlert`.** A new order field, counted in the attention panel. It is set when money arrives for an order that is cancelled or no longer awaiting payment, or when the charged amount differs from `paymentAmountDkk` or the total. The order is still marked paid.
- **Dedupe.** Events are deduplicated by `event_id` in a new `payment-events` collection. Events older than 4 days are ignored with a 200 response: Frisbii retries for 3 days, so there is deliberately no ±5-minute window.
- **Cancel-link and expiry cron.** Both check the charge first and record a payment instead of cancelling. The cancel-link update is conditional on the order still awaiting payment.
- **Confirmation page.**
  - The success view and the `order_placed` event appear only for an order that exists; otherwise the page shows "order not found".
  - The Payload client is created inside the 12 s race.
  - The verification is registered with `after()`, so the paid email is not frozen.
- **Verified:** 18 `applyPaymentWebhook` cases and 9 gateway cases (mapping, age, signature, øre conversion).

### Batch 2: order admin rules (`0fa2ccd`)

Items 2, 3 (lock), 4, 6 and 25.

- **Transition table (item 6).** `src/lib/orders/order-transitions.ts`, enforced in `beforeChange`. Server code passes `context.systemTransition`.
  - The operator may move: awaiting_confirmation → cancelled; awaiting_payment → paid; paid → shipped or cancelled; shipped → cancelled.
  - Payment-link moves happen only through the buttons.
  - Nothing leaves cancelled.
- **Visible lock.** The field-level `access.update` was removed, so the lock throws a visible `ValidationError` instead of silently dropping the change. The lock also covers `awaiting_payment` while a session is live. Payload has no conditional `readOnly`, so the fields are not greyed out; a sidebar note says they are locked.
- **Manual "paid" (item 2).** Sets `paidAt`. After commit it withdraws the Frisbii session, unless the charge is also paid online; in that case it keeps the session and sets `paymentAlert` for a possible double payment.
- **Send payment link (item 4).** Claims the order with a conditional update; a second request gets 409. A gateway failure releases the claim and answers 502. The amount sent is stored in `paymentAmountDkk`.
- **Payment-tab buttons (item 25).** All three reset the form with the returned document.
- **Verified:** transition table, the lock while a link is live, and the claim, 409 and 502 paths.

### Batch 3: checkout hardening (`1958664`)

Items 11, 12, 9 and 37.

- **Input validation (item 12).** `validateCheckoutInput` runs before any string method. A bad request gets `invalid_input`.
  - Quantities are integers 1–99; at most 50 products; duplicate products are merged.
  - Names up to 100 characters, address and notes up to 500.
  - The catalogue title is always used. The cart clamps quantities to 99.
- **Existing customers (item 11).** Never overwritten. Only blank fields are filled, the newsletter flag can only be switched on, and the first consent time is kept.
- **Authoritative total (item 9).**
  - `createOrder` returns the total and the lines.
  - The form shows a "price updated" notice when the total differs from the cart.
  - The confirmation page shows the total and the masked email.
- **Checkout wording (item 37).** The submit button is no longer disabled while consent is unticked; native `required` handles it instead. The cart button reads "Continuă spre finalizare" (ro), "Gå til checkout" (da) and "Continue to checkout" (en).
- **Verified:** 13 cases.

### Batch 4: promotions and money math (`a3c40ff`)

Items 8 and 10 (math).

- **Promotion dates.** Active days are Copenhagen calendar days. This fixes the noon-stored `dayOnly` dates, existing rows included.
- **Cache.** It holds current and upcoming promotions, with no limit of 50 and a stable sort. Whether a promotion is active is decided per request.
- **Choice.** The highest `percentOff` wins.
- **Money math.** The promotional price, line totals, order totals and the cart subtotal are computed in integer øre.
- **Verified:** rounding cases (1.15 kr at 10 % → 1.04 kr); the start and end of a day, including summer time; selection of the highest discount.

### Batch 5a: build, database and test safety (`c59610a`)

Items 17 (partly), 18, 21 and 16 (boot part).

- **Vercel build (item 17).** `vercel.json` now runs `pnpm db:check && pnpm run build`. `db:check` is read-only and checks the whole drizzle schema.
- **`db:push` (item 17).**
  - It refuses on Vercel/CI, under `NODE_ENV=production`, when push is disabled, or without a TTY.
  - It verifies every column afterwards.
  - It exits 1 on a 10-minute timeout.
- **Test database (item 18).** Vitest and Playwright refuse to run without `TEST_DATABASE_URL` (in the git-ignored `test.env.local`), or when it names the `.env` database.
  - Push is off unless `TEST_DATABASE_PUSH=true`.
  - The e2e admin gets a random password on each run.
  - The smoke test is replaced by anonymous-403 checks.
- **Timeouts and error pages (item 21).** A client-side query timeout of 8 s (`DB_QUERY_TIMEOUT_MS`), plus `[locale]/error.tsx` and an app-root `global-error.tsx`. The pooler URL and the role-level `statement_timeout` are documented.
- **Boot checks (item 16).** The app throws on Vercel without the Blob token. The Resend test sender only logs a warning, as you decided.

### Batch 5b: email reliability (`62dfde7`)

Item 19.

- **Failed rows.** Every unsuccessful send writes a `failed` row in `order-emails`, including when the address is missing.
- **Attention panel.** Counts unresolved failed or bounced emails.
- **Resend.** The Email activity tab has a "Resend" button (`POST /api/orders/:id/resend-email`) that marks the old row resolved. Order emails are now listed in the admin nav.
- **Logs.** Addresses are masked in every log line.
- **Reply-to.** `RESEND_REPLY_TO`, otherwise the Settings support email, and only when one is set.
- **Verified:** failure rows, reply-to and masked logs, against a stubbed Resend API.

### Batch 6: product import (`178044f`)

Items 22, 23, 24 and 10 (validation).

- **Blank cells (item 22).** A blank unit, stock status or allergens cell leaves an existing product unchanged; the defaults apply only to new products. The CLI dry run shows old → new values.
- **Row errors (item 23).**
  - Each row is written on its own. A failed row comes back as `{row, sku, error}` with HTTP 422, and the import panel lists it.
  - A missing Romanian title is repaired from the other languages.
  - Problems in the file itself answer 422, not 500.
- **CSV (item 24).** `.csv` files go through SheetJS. Quotes, a byte-order mark, `;` separators and diacritics are handled.
- **Prices (item 10).** `priceDkk` allows at most 2 decimals, both in the admin and in the import.
- **Verified:** 11 cases.

### Batch 7: headers and abuse controls (`f0b8c7f`)

Items 15 and 13 (in-code part).

- **Headers.** nosniff, Referrer-Policy, `X-Frame-Options: SAMEORIGIN`, HSTS (1 year, no `includeSubDomains`), Permissions-Policy and a **report-only** CSP. `X-Powered-By` is removed. All of this was checked with `curl` on the dev server.
- **Admin cookie.** `Secure` in production, with `SameSite=Lax`.
- **Analytics limiter.** Keyed on a per-process hash of the IP only, no longer on the User-Agent. Both in-memory caches are capped.

### Batch 8a: document shell and SEO (`9ce1b87`)

Items 31, 32, 34, 38 and the skip link from 35.

- **robots.txt and sitemap.xml (item 31).** Both answer 200. The sitemap lists categories under their per-language slugs and the published products.
- **Metadata (item 31).** Per-page titles, canonical URLs and hreflang alternates, plus Product JSON-LD.
- **`<html lang>` (item 34).** Set from the route; checked for ro and da.
- **Unknown products (item 32).** They answer **404 with `noindex` under `next start`** (production mode, locally). Production itself is still to be checked after deploy.
- **Icons (item 38).** A placeholder `icon.svg` and `favicon.ico` in the brand burgundy.

### Batch 8b: components, performance and accessibility (`883cf12`)

Items 33, 35 and 36.

- **Page weight (item 33).** Slim props for the cart button and the category navigation, and 3 fewer `'use client'` files. Under `next start`, `/ro/shop` is **205 KB** and `/ro` is 64 KB. The 509 KB in the audit was measured on a dev server, which adds debugging data.
- **Accessibility (item 35).**
  - The warning colour is now 5.2:1 on paper and 4.7:1 on cream; the footer labels are 5.4:1.
  - The card image link is hidden from screen readers and the tab order.
  - Card titles are `<h3>` headings.
  - The search box has a real label.
- **375 px layout (item 36).** The mobile header nav wraps instead of scrolling, and the categories are a row of chips. This was checked by markup only, not in a 375 px browser.

### Batch 9: code parts that need no owner content (`7cfb025`)

Items 30, 29 (code), 26 and 28 (fields).

- **Allergens (item 30).** Names are translated into ro, da and en.
- **Privacy, code parts (item 29).**
  - The salt purge uses `<=`, matching the 48 h promise.
  - The existing cron route now also runs the analytics purge.
  - The cookie paragraph now names the basket and the `NEXT_LOCALE` cookie.
- **Settings fields (items 26, 28).** New empty fields: legal name, address, CVR, home-delivery price, pickup address and pickup hours. The footer, contact page, checkout and order emails show each one only when it is filled in.
- **Delivery price (decision I made).** When a delivery price is filled in, `createOrder` also **adds it to delivery orders**, and checkout shows a subtotal/delivery/total breakdown. Showing a price that is not charged would have been worse. Leave the field empty to keep today's behaviour (0 kr, cost communicated at confirmation).

## Schema changes to apply (`pnpm db:push`, interactive)

| Where | Change |
|---|---|
| new collection `payment-events` | table `payment_events`: `event_id` (text, unique and indexed), `event_type`, `order_id` (relation to orders, nullable), `outcome`; plus the matching rels/locked-document entries Payload adds |
| `orders` | `payment_amount_dkk` (numeric), `payment_alert` (text) |
| `order_emails` | `resolved_at` (timestamp) |
| `settings` global | `legal_name`, `address_line`, `postal_code`, `city`, `cvr`, `delivery_price_dkk`, `pickup_address`, `pickup_hours` |

All of these are additive: no column is dropped or renamed, so drizzle should not ask about data loss. Run `pnpm db:check` afterwards; it should print OK.

Config-only changes need no schema change:

- `order-emails` is no longer hidden in the admin.
- There are new field validations: `priceDkk` 2 decimals, `cvr` 8 digits.
- If any existing product has a price with 3 decimals, it will need fixing the next time it is saved.

## Waiting on you

1. **Frisbii `settle`.** It is unchanged. A `TODO(owner decision)` sits in `createPaymentLink` (`src/lib/payment/frisbii.ts`). Check in the Frisbii dashboard whether paid orders are `authorized` or `settled`.
   - If they are only authorised, either send `settle: true` or add a capture step on paid → shipped.
   - Authorisations expire after about 7 days.
   - Also check which webhook events are subscribed. You need `invoice_authorized`, `invoice_settled` and `invoice_cancelled`.
2. **Migrations (item 17).** The recommended path:
   - Run `payload migrate:create` once against an empty Neon branch to capture today's schema as a baseline.
   - Mark it as applied on production.
   - From then on, create a migration per schema change and set `prodMigrations` in the Postgres adapter, or run `payload migrate` deliberately before a deploy.
   - Give preview deployments their own Neon branch, so previews never run against production.
   - Until then, `db:check` blocks deploys whose schema was not pushed.
3. **Abuse controls (item 13).** In-code parts are done. Still yours:
   - Vercel Firewall rate-limit rules on POST to the checkout page's action route, on `/api/analytics/collect` and on `/*/checkout/confirmation`.
   - Cloudflare Turnstile on checkout, which needs a site key.
   - Optionally, a per-recipient throttle for order emails. I did not add one, because it would also hold back a legitimate second order.
4. **CSP (item 15).** Watch the browser console on production for report-only violations, then switch the header to an enforcing `Content-Security-Policy`. Also confirm platform HSTS with `curl -sI https://<prod-domain>/ro`.
5. **Test database (item 18).** Provide a Neon branch or a local Docker database in `test.env.local`. A CI workflow (item 41) can follow once it exists.
6. **Legal content (items 26–29), still needed:**
   - Legal name, address, CVR and a real phone number. The `+45 00 00 00 00` placeholder is still the default.
   - Terms, withdrawal and complaints text, with a Danish review.
   - Shipping rules beyond a flat delivery price, such as free above a threshold.
   - "incl. moms" wording, a VAT line and receipt details in the paid email, and the link-expiry wording.
   - GDPR Art. 13 text for orders and customers, retention periods for orders and customers, and the anonymisation job.
   - No legal text or company data was written by me.
7. **Icon (item 38).** The current icon is a placeholder; replace it with your artwork.
8. **After deploying:** `curl -sI https://<prod-domain>/ro/produs/DOES-NOT-EXIST` should answer 404 (item 32).
9. **Still in the database from the earlier verification:** one stray `order_placed` analytics row. Delete it, or let the 90-day retention remove it.

## Not done, or follow-ups noticed

- **Out of scope as agreed:** item 39 (pant) and item 40 (admin roles).
- **Unknown category URLs** still answer 200 with a client-side 404: the shop layout has its own `loading.tsx`. Only product URLs were in item 32.
- **Test gaps (item 41):** `expirePaymentLinks` has no test yet, because it needs dependency injection.
- **Optional check not added:** a Products `beforeValidate` check that a Romanian title exists (item 23). The import repairs missing titles instead.
