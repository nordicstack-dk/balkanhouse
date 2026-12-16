# Audit fixes — report (December 2026)

This report covers the fixes for the verified shortlist (`docs/audit-2026-12-shortlist.md`). They are on branch `claude/audit-fixes-755de7`, one commit per batch, and nothing has been pushed. The shortlist file is ticked per item, with a one-line note under each item that says what was done or what remains.

**Before you deploy this branch:** apply the schema changes listed below with `pnpm db:push` from an interactive terminal against the production database. The Vercel build now runs a read-only `db:check` first, and it **fails the build** until those columns and tables exist. The new code also reads the new order columns. Against today's production schema, order lookups fail with `column orders.payment_amount_dkk does not exist`; this was seen on the local check.

## How this was verified

- **Typecheck and lint.** `tsc --noEmit` and `eslint src tests scripts` pass after every batch.
- **Second round (batch 10).** Done at the owner's request: everything still open that needed no owner input. See batches 10a to 10d below.
- **Tests.** 190 spec cases in `tests/int/*.int.spec.ts` (new and existing) pass, 169 of them after batch 9. All of them use mocked Payload instances. Vitest cannot start in this worktree, so the spec files were run with a small Vitest-compatible shim under `tsx` and `node:assert`. The files are ordinary Vitest specs. The database-backed `tests/db/api.db.spec.ts` needs a real test database and was not run.
- **Builds and live checks.**
  - `next build` passed with push disabled, after batch 8b, after batch 9 and after batch 10.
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

### Batch 10a: unknown categories and the Romanian title (`435b457`)

Item 32 follow-up and the rest of item 23.

- **Unknown categories.** Same approach as item 32. The `/shop` page and its `loading.tsx` moved into `shop/(all)/`, and the category `loading.tsx` is gone, so no Suspense boundary sits above the category page. Checked with `next build` + `next start`: unknown categories answer 404 with `noindex` in ro and da; real categories, `/shop` and the offers page answer 200.
- **Romanian title on Products.**
  - `beforeValidate`: a Romanian save of a product that has no stored Romanian title fills it from English, then Danish. An explicitly blanked Romanian title is refused with a clear message on the field.
  - `afterChange`: a save under the en or da admin language copies that title into Romanian when Romanian is missing.
  - The import is skipped, because it already writes and repairs the Romanian title itself.
- **Verified:** 6 cases.

### Batch 10b: expiry cron test, test split and CI (`7d226f2`)

Rest of item 41.

- **Dependency injection.** `expirePaymentLinks` takes injected Payload, gateway and clock, and so does `cancelOrderPaymentSession` for the gateway. The new spec covers four cases:
  - links older than the expiry are cancelled after the session is withdrawn;
  - a charge that is paid at the gateway is recorded as paid;
  - a failing charge check skips the order until the next run;
  - a payment landing mid-cancel is never undone.
- **Unit and database tests split.**
  - `pnpm test:int` covers the unit specs in `tests/int`, with mocked Payload. It needs no database: `applyUnitTestEnv` forces `DATABASE_URL` to an unreachable placeholder and push off, whatever `.env` says. Anything that boots real Payload therefore fails to connect.
  - `pnpm test:db` covers `tests/db`; the anonymous-403 spec moved there. It and `pnpm test:e2e` still refuse without a separate `TEST_DATABASE_URL`, and now also refuse `none`.
- **CI.** `.github/workflows/ci.yml` runs on Node 22 with pnpm 9.15.9 and push off: typecheck, lint, then `pnpm test:int`. It is triggered on pushes to `main` and on pull requests.
  - A clean typecheck and `eslint .` were checked here without `next-env.d.ts` or `.next`.
  - The workflow itself has not run yet. Real Vitest also cannot start on this machine, even through a short-path junction (`ERR_PACKAGE_IMPORT_NOT_DEFINED` on Node 24). The specs were run through the `tsx` shim, so the first CI run is their first real Vitest run.

### Batch 10c: VAT, link expiry and free delivery (`06d4451`)

Item 28, parts that need no owner content.

- **"inkl. moms".** "TVA inclus" (ro), "inkl. moms" (da) and "incl. VAT" (en) now appear next to the price on the product page, the cart subtotal, the checkout total, the confirmation-page total and the email totals.
- **VAT line.** The VAT contained in the total is 25 % of the net amount, i.e. one fifth of the total, rounded half up in integer øre (99.95 kr → 19.99 kr). It is shown on the confirmation page and the paid email.
- **Receipt details.** The paid email also shows the payment date and the seller (legal name, address, CVR) when filled in. The confirmation page shows legal name and CVR when filled in.
- **Link expiry.** The payment-link email says when the link expires. The date is computed from the same `PAYMENT_LINK_EXPIRY_HOURS` the cron uses (`src/lib/orders/payment-link-expiry.ts`), in Copenhagen time and in the customer's language.
- **Free delivery.** A new optional Settings field, "Free home delivery from (DKK)", is empty by default. One shared rule (`deliveryCostDkk`) is used by both checkout and `createOrder`. The threshold only has an effect together with a delivery price.
- **Verified:** VAT rounding, the paid-email receipt lines, the expiry date (48 h after 11:00 UTC is "18 December 2026 at 12:00"), and the threshold rule in both the pure function and `createOrder`.

### Batch 10d: customer data retention job (`46c1e6e`)

Rest of item 29.

- **Setting.** A new optional field, "Keep customer personal data for (months)", in a Privacy section of Site Settings. It is empty by default. While it is empty, the job returns at once and does no further reads or writes.
- **Behaviour when set.** The existing cron route runs `anonymiseInactiveCustomers` (`src/lib/privacy/anonymise-customers.ts`). For each person (by order email) whose last order is older than the period:
  - it blanks names, email (replaced by a unique `@anonymised.invalid` placeholder, since the field is required), phone, address and pickup notes on their orders and customer record;
  - it blanks the recipient on their order emails.
- **Safeguards.**
  - Orders are never deleted. Amounts, lines, status, dates, the order number and the internal notes stay.
  - People with an open order (awaiting confirmation or payment, or paid but not shipped) are skipped and counted.
  - Rows get `anonymisedAt`, so a second run changes nothing.
  - Counts are logged and returned in the cron response.
  - Customer records older than the period with no remaining orders are blanked too.
  - Old orders are scanned in id pages, and only anonymised people count toward the batch of 200. People who are skipped for good therefore cannot hold back the rest.
- **Verified:** 6 cases, against an in-memory Payload mock:
  - the empty field does nothing;
  - only the right people are blanked, while recent and open ones are kept;
  - no deletes happen;
  - a second run makes no writes;
  - paging reaches people behind skipped ones.

After batch 10 a production build of the whole branch passed again, and all **190** spec cases pass through the shim.

## Schema changes to apply (`pnpm db:push`, interactive)

| Where | Change | Batch |
|---|---|---|
| new collection `payment-events` | table `payment_events`: `event_id` (text, unique and indexed), `event_type`, `order_id` (relation to orders, nullable), `outcome`; plus the matching rels/locked-document entries Payload adds | 1 |
| `orders` | `payment_amount_dkk` (numeric), `payment_alert` (text) | 1 |
| `orders` | `anonymised_at` (timestamp) | 10d |
| `customers` | `anonymised_at` (timestamp) | 10d |
| `order_emails` | `resolved_at` (timestamp) | 5b |
| `settings` global | `legal_name`, `address_line`, `postal_code`, `city`, `cvr`, `delivery_price_dkk`, `pickup_address`, `pickup_hours` | 9 |
| `settings` global | `free_delivery_above_dkk` | 10c |
| `settings` global | `customer_data_retention_months` | 10d |

All of these are additive: no column is dropped or renamed, so drizzle should not ask about data loss. Run `pnpm db:check` afterwards; it should print OK.

Config-only changes need no schema change:

- `order-emails` is no longer hidden in the admin.
- New field validations: `priceDkk` 2 decimals, `cvr` 8 digits, the retention field a whole number of months.
- The Products hooks now require a Romanian title.
- If any existing product has a price with 3 decimals, it will need fixing the next time it is saved.

## Owner to-do at the end

Everything left on the shortlist needs your input or your accounts. Nothing below has been started.

1. **Apply the schema, then deploy.** Run `pnpm db:push` interactively against production with the changes listed above, then `pnpm db:check`. Until then, the Vercel build fails at `db:check`.
2. **Frisbii.** Check whether paid orders are `authorized` or `settled` in the dashboard. If they are only authorised, send `settle: true` or add a capture on paid → shipped; the code has a `TODO(owner decision)` in `createPaymentLink`. Make sure the webhook subscribes to `invoice_authorized`, `invoice_settled` and `invoice_cancelled`.
3. **Migrations (item 17).**
   - Baseline with `payload migrate:create` on an empty Neon branch, and mark it as applied on production.
   - From then on, one migration per change, run through `prodMigrations` or `payload migrate` before deploys.
   - Give preview deployments their own Neon branch.
4. **Abuse controls (item 13).** Vercel Firewall rate limits on the checkout action route, `/api/analytics/collect` and `/*/checkout/confirmation`; Cloudflare Turnstile on checkout (site key); optionally a per-recipient order-email throttle.
5. **CSP and HSTS (item 15).** Once the console shows no report-only violations on production, switch the CSP header to enforcing. Confirm platform HSTS with `curl -sI https://<prod-domain>/ro`.
6. **Test database (items 18, 41).** Provide a Neon branch or a local Docker database as `TEST_DATABASE_URL` in `test.env.local` (and as a CI secret). Then `pnpm test:db` and `pnpm test:e2e` can run, and can be added to the workflow. Watch the first CI run of `pnpm test:int` after pushing.
7. **Company and contact data (item 26).** Fill in legal name, address and CVR in Site Settings, and a real phone number; `+45 00 00 00 00` is still the default and the message fallback.
8. **Terms, withdrawal and complaints (item 27).** Write the text, with a Danish review; it then needs a page and links.
9. **Shipping and pickup (item 28).** Fill in the delivery price, optional free-delivery threshold, pickup address and hours. Review the new VAT, receipt and expiry wording.
10. **Privacy (item 29).** Write the Art. 13 text for orders and customers, and the controller details. Choose the retention period and fill in "Keep customer personal data for (months)"; until then nothing is anonymised. Orders are kept regardless, as the 5-year bookkeeping rule requires.
11. **Icon (item 38).** Replace the placeholder `icon.svg` and `favicon.ico` with your artwork.
12. **Deferred items.** Pant (item 39) and admin roles (item 40).
13. **After deploying.** Check `curl -sI https://<prod-domain>/ro/produs/DOES-NOT-EXIST` and an unknown `/ro/shop/<slug>`: both should answer 404.
14. **Database leftover.** The stray `order_placed` analytics row from the earlier verification is still there. Delete it, or let the 90-day retention remove it.

## Browser check without production writes

The items that had only been checked by markup were finally seen in the browser pane, at 375 × 812 and 1280 × 800. This ran against a dev server with `PAYLOAD_DISABLE_DB_PUSH=true` and the new `ANALYTICS_INGEST_DISABLED=true`.

**The analytics switch (`8b229ad`).** It is kept as a permanent option for local runs, documented in `.env.example`. The collect route answers 204 before any database work: no event row, no daily salt, no purge. The server log showed the beacons arriving and being dropped, with no purge or salt activity. No order was submitted; the cart lived in the browser's localStorage only.

**What was checked:**
- **375 px, item 36.** No horizontal overflow. The header nav fits, with Contact ending at 365 px (it was clipped at 393). Categories are a chip row. The first product card starts at y = 374 (it was 658).
- **1280 px.** The header and the category sidebar look as before.
- **Cart and checkout.** "TVA inclus" shows next to the cart subtotal and the checkout total. The cart button reads "Continuă spre finalizare". With today's empty production Settings, checkout shows no delivery line and the submit button is enabled.
- **Delivery and pickup preview.** Settings-dependent states were viewed through a temporary local preview page that was never committed. It used a 39 kr delivery price, a 400 kr threshold, and a pickup address and hours. The pickup details show under pickup. The delivery option shows "39,00 kr." and "Gratuit de la 400,00 kr.". The summary breaks down subtotal, delivery and total: 89,92 + 39,00 = 128,92; at 389,64 kr delivery is still charged.
- **Price-updated notice.** Viewed at 375 px in ro and da.

**Two small display bugs found and fixed:**
- **`334dc89`** Over the free-delivery threshold, the summary silently dropped the delivery line. It now shows "Livrare: Gratuit / Gratis / Free".
- **This commit:**
  - The "price updated" notice read "123,45 kr.." with a double period; the sentence now ends "(TVA inclus)" / "(inkl. moms)" / "(incl. VAT)".
  - The desktop gold marker on the active category chip is hidden below `md`, where it sat at the chip edge.

## Not done, or follow-ups noticed

- **Not seen in a browser:** the confirmation page VAT line and seller line. They need an existing order, and creating one would write to production. The VAT math and the paid-email lines are covered by tests.
