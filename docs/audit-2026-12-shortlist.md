# Audit shortlist — independent second check (December 2026)

This is a second check of the 41 findings the owner picked from `docs/audit-2026-12.md`. The code checked is commit `ae53f57`, and `src/` is unchanged since the audited commit `e30aed0`. Every item was re-read against the current code. For each item the check looked for mitigations elsewhere, overstatement and wrong line numbers.

How it was done:

- Code was read for all 41 items. Two read-only helpers covered items 17–41, and every Confirmed verdict was spot-checked by hand.
- Frisbii's own docs were read for items 1 and 16 (`docs.frisbii.com/reference/event.md`, `charge.md`, `createchargesession.md`, `intro_webhooks.md`).
- The behavioural items were rerun on a local dev server (port 3200) with `PAYLOAD_DISABLE_DB_PUSH=true`, so the schema was never pushed. Checks used `curl` and the browser pane at 1280 px and 375 px.
- `/admin` was not used. No orders, products or customers were created.

One side effect, still open:

- A `curl` POST to `/api/analytics/collect` (item 13) stored **one `analytics_events` row** of type `order_placed`, path `/ro/checkout/confirmation`, on 2026-12-16 around 21:10 UTC.
- That collection allows nobody to delete through the API. Direct database access was refused to this session, so the row is **still in the database**. Either delete it by hand or let the 90-day analytics retention remove it.
- The same request also triggered the app's normal traffic-driven purge, which deleted one expired analytics salt. That is designed behaviour.

Verdict key: **Confirmed** = the claim holds as written. **Partly confirmed** = the core holds, but the location, mechanism or impact differs (see Evidence). **Not reproduced** / **Already fixed** = neither verdict was needed.

---

## A. Money and order integrity

- [x] 1. Failed card attempt cancels the order, a later successful payment is dropped, and a late cancel event can cancel a shipped order
  - **Fixed in batch 1**, exact event mapping (`invoice_failed` no longer cancels), every webhook confirmed with `getCharge`, webhook cancel only for `awaiting_payment` with a matching session, paid/shipped protected, a payment on a cancelled order sets `paymentAlert` (attention panel). Which events are subscribed in Frisbii is still for the owner to check.
  - **Verdict:** Confirmed.
  - **Severity:** High (keep).
  - **Evidence:**
    - `src/lib/payment/frisbii.ts:167-173` maps any event type containing `failed`, `expired`, `cancelled` or `canceled` to `cancelled`.
    - `src/lib/orders/apply-payment-webhook.ts:96` protects only `PAID` from cancellation. `SHIPPED` is not protected, so `shipped → cancelled` goes through and emails the customer.
    - `apply-payment-webhook.ts:100-102`: `paid` is refused unless the order is `awaiting_payment`, so a cancelled order returns `invalid_transition`. `flatpay/route.ts:66` then answers 200 and Frisbii never retries.
    - Frisbii docs, `event.md`, on `invoice_failed`: "A failed may later be authorized, settled, cancelled or fail again". `charge.md`: "If the charge is failed it can be retried with the same handle". `createchargesession.md`: "Multiple payments can be attempted for the same handle".
    - So a per-charge `invoice_failed` really is emitted, and the same charge can later be paid.
    - The docs do not say whether one declined attempt *inside* the hosted checkout window fails the charge before the customer retries.
    - `intro_webhooks.md` says a new account has only `invoice_authorized` and `customer_payment_method_added` enabled by default. Whether this item can trigger in production depends on which events the shop subscribed (see the owner-input list).
  - **How verified:** code + Frisbii docs.
  - **Fix:**
    - Map only `invoice_cancelled` (and, if used, session-expiry events) to cancelled. Treat `invoice_failed` as `pending` and log it.
    - Protect `SHIPPED` as well as `PAID` from cancellation.
    - When a `paid` event arrives for a `cancelled` order whose `paymentReference` matches, apply it, or at least log at error level and show it in the admin attention panel.
    - Restrict webhook cancellation to `awaiting_payment` with a matching `paymentReference`. That also covers most of item 7.
    - Same files as items 5, 7 and 16 (batch 1).
    - Needs the owner to say which Frisbii webhook events are subscribed.

- [x] 2. Manual "Paid" in admin leaves the Frisbii link live and `paidAt` empty
  - **Fixed in batch 2**, a manual awaiting_payment → paid sets `paidAt`; after commit the Frisbii session is withdrawn unless `getCharge` shows the customer also paid online (then kept, and `paymentAlert` flags a possible double payment).
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `paidAt` is written in exactly one place, `apply-payment-webhook.ts:129` (grep over `src`). The `Orders.ts` hooks (`beforeChange` around line 493, `afterChange` 536-594) never set it.
    - `afterChange` only sends the email (`Orders.ts:566-592`) and never calls `cancelOrderPaymentSession`.
    - The audit's browser repro (`paidAt: null`, link still open) matches the code.
  - **How verified:** code. The audit had verified it in the browser; it was not re-run, because no admin sign-in was used.
  - **Fix:**
    - In `beforeChange`, on `awaiting_payment → paid` without the webhook context, set `paidAt`.
    - Cancel the gateway session with `cancelOrderPaymentSession`, but only after `getChargeState` shows the charge is not already authorised or settled. If it is, keep the session and log it.
    - Cancel the session after commit (`runAfterResponse`), or in the transition handler from item 6, rather than inside the transaction.
    - Depends on item 6 (transition table) and touches the same `Orders.ts` hook (batch 2).

- [x] 3. Totals stay editable while a payment link is live, and the charged amount is never compared with the order
  - **Fixed in batches 1 and 2**, totals lock while a link is live (`awaiting_payment` with a session); `paymentAmountDkk` is stored at link creation and compared with the charged amount (mismatch → `paymentAlert`, order still paid).
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `src/lib/orders/order-financial-lock.ts:7-11` locks only `paid`, `shipped` and `cancelled`.
    - `send-payment-link.ts:100-106` fixes the Frisbii amount at link creation.
    - Neither `apply-payment-webhook.ts` nor `verify-payment-return.ts:72-80` reads an amount: `getChargeState` returns only `state` (`frisbii.ts:332-333`).
  - **How verified:** code.
  - **Fix:**
    - Treat `awaiting_payment` with a `paymentReference` as financially locked; the operator uses "Cancel payment link" first.
    - Store the amount sent (`paymentAmountDkk`).
    - Have `getChargeState` also return `amount` (Frisbii charge object) and compare it with the order on settle. On a mismatch, flag the order rather than refusing it.
    - Batch 2 for the lock; the amount compare goes with batch 1 (`frisbii.ts`).

- [x] 4. "Send payment link" double click creates two gateway sessions and two emails
  - **Fixed in batch 2**, the order is claimed with a conditional update before the gateway call (loser gets 409); a gateway failure releases the claim and answers 502.
  - **Verdict:** Partly confirmed.
  - **Severity:** Medium → **Low**. The admin button already prevents a same-tab double click; what remains is two tabs or two admins at once.
  - **Evidence:**
    - The server is find-then-update with no conditional claim: status check at `send-payment-link.ts:57`, gateway call at `:100`, unconditional update at `:114-124`.
    - `SendPaymentLinkButton.tsx:21,75` sets `loading` before `fetch` and renders `disabled={!canSend || loading}`. React flushes state between discrete click events, so the second click of a double click hits a disabled button.
    - Gateway errors throw out of `sendPaymentLink` and become a bare 500.
  - **How verified:** code.
  - **Fix:**
    - Before calling the gateway, claim the order with a conditional update (`where: { id, status: awaiting_confirmation }` → an interim marker such as `paymentLinkSentAt`). Abort if no row matched.
    - On gateway failure, release the claim and return 502.
    - Batch 2.

- [x] 5. Cancel-link is not conditional on `awaiting_payment`, and neither cancel-link nor the expiry cron checks the gateway charge state
  - **Fixed in batch 1**, cancel-link and the expiry cron call `getCharge` first and record a payment instead of cancelling; cancel-link updates only while `awaiting_payment` (409 otherwise).
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `cancel-payment-link.ts:85` checks the status on a read, then `:104-113` updates by id only.
    - `expire-payment-links.ts:105-118` *is* conditional. But neither path calls `getChargeState` before `cancelOrderPaymentSession`: `cancel-payment-link.ts:94`, `expire-payment-links.ts:92`.
    - A paid order whose webhook was missed, and whose customer never returned to the confirmation page, is cancelled by the cron and the customer gets a cancellation email.
  - **How verified:** code.
  - **Fix:**
    - Both paths call `getChargeState(orderHandleFromId(id))` first. If it is authorised or settled, apply `paid` via `applyPaymentWebhook` instead of cancelling.
    - In `cancelPaymentLink`, add `status: { equals: awaiting_payment }` to the update's `where`.
    - Batch 1.

- [x] 6. Order status is a free select with no transition rules, and the financial lock is silent
  - **Fixed in batch 2**, transition table in `beforeChange` (`src/lib/orders/order-transitions.ts`), server paths pass `context.systemTransition`; field-level `access.update` removed so the lock throws a visible `ValidationError` instead of dropping the change. Payload has no conditional `admin.readOnly`, so the fields are not greyed out; a sidebar description says they are locked.
  - **Verdict:** Partly confirmed. Both defects are real, but the "silent" part is mis-located.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `Orders.ts:86-99` is a plain `select` with no transition validation anywhere (grep).
    - The silence does **not** come from `order-financial-lock.ts:156`. That function *throws* a `ValidationError` at `:165`.
    - The silence comes from the field-level `access: orderFinancialFieldAccess` (`Orders.ts:150-212, 421-460`). Payload drops a field the user may not update *before* hooks run, so the assert never sees the change and the request returns 200 with the old value.
    - The assert is effectively dead code for admin edits.
    - The escape route holds: save `shipped → awaiting_confirmation` (allowed, since status is not a financial field), then edit totals in a second save.
  - **How verified:** code. The audit had verified the 200 response in the browser.
  - **Fix:**
    - Add a transition table in `beforeChange`, for example: `awaiting_confirmation → awaiting_payment` only via the endpoint; `awaiting_payment → paid | cancelled | awaiting_confirmation` (cancel-link); `paid → shipped | cancelled`; `shipped → cancelled`; nothing out of `cancelled`. Reject everything else with a `ValidationError`.
    - Pass a `context` flag from webhook, cron and endpoint calls so system transitions are allowed.
    - To make the lock visible, remove the field-level `access.update` and rely on the `beforeChange` assert, which throws. Also set `admin.readOnly` with a condition so the form shows the fields as locked.
    - Batch 2.

- [x] 7. Webhook event ids are not deduplicated
  - **Fixed in batch 1**, new `payment-events` collection with a unique `eventId`; a processed event id answers 200 without reprocessing; recorded only after success.
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep). It drops to Low once item 1's fix restricts cancellation.
  - **Evidence:**
    - `flatpay/route.ts:25,32` logs `event_id`. `frisbii.ts:301` returns it as `eventId`. `apply-payment-webhook.ts` never reads it.
    - Frisbii `intro_webhooks.md`: "we recommend to store the id when a webhook has been processed", with retries for three days and FIFO ordering "only guaranteed if webhooks does not fail". Late, out-of-order `failed` or `cancelled` events are therefore expected.
  - **How verified:** code + Frisbii docs.
  - **Fix:**
    - Store processed event ids, for example a small `payment-events` collection with a unique `eventId`, or a unique column, and answer 200 on a duplicate.
    - With item 1's fix in place, this is defence in depth.
    - Batch 1.

- [x] 8. Promotions are inconsistent across pages and do not expire on time; first match wins with no sort; `dayOnly` date handling
  - **Fixed in batch 4**, promotions are compared as Copenhagen calendar days (fixes the noon-saved `dayOnly` dates, existing rows included); the cache holds current and upcoming promotions with no 50 limit and a stable sort, and "active" is decided per request, so start and end are on time; the highest `percentOff` wins; admin texts corrected. Page HTML still has its 60 s ISR window.
  - **Verdict:** Confirmed, with a sharper date finding.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `storefront.ts:19` sets a 300 s TTL. `getActivePromotions` (`storefront.ts:285-310`) filters by `now` at cache-fill time, with `limit: 50` and no `sort`.
    - `promotions.ts:16-24` returns the first promotion that contains the product.
    - All pages share one cache key, so the cross-page mismatch the audit saw comes from ISR page HTML of different ages (60 s ISR over a 300 s data cache), not from separate caches.
    - Nothing revalidates at a promotion boundary.
    - `createOrder` prices from the same cache (`create-order.ts:79`).
    - Date detail: Payload's `dayOnly` picker stores the chosen day at **12:00** (`@payloadcms/ui` `DatePicker.js:67`, `setHours(12 - tzOffset)`). The admin text "Last day … (inclusive)" (`Promotions.ts:58`, also `:21`) is wrong: a promotion ends at noon on its last day and starts at noon on its first.
  - **How verified:** code. The cross-page mismatch was the audit's browser evidence and was not re-observed.
  - **Fix:**
    - On read, normalise `startDate` to the start of the day and `endDate` to the end of the day in `Europe/Copenhagen`. Alternatively normalise in a `beforeChange` hook on save, which also fixes existing rows when they are next saved.
    - Choose the promotion deterministically: highest `percentOff`.
    - Add `sort` and drop the 50 limit (or page through).
    - Lower the promotions TTL to 60 s, or compute "active" outside the cache: cache all promotions with their dates, then filter by `now` per request.
    - Keep `createOrder` on the per-request filter.
    - Batch 4.

- [x] 9. The customer never sees the authoritative total before the payment email, and the confirmation page shows no amount
  - **Fixed in batch 3**, `createOrder` returns `totalDkk` and the line items; the form shows a "price updated: X kr" notice before redirecting when it differs from the cart; the confirmation page shows the total and the masked email for an existing order.
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `CartView.tsx:81` and `CheckoutForm.tsx:384,404-407` compute prices from the localStorage snapshot.
    - `createOrder` returns only `{ok, orderNumber, orderId}` (`create-order.ts:331`).
    - `CheckoutForm.tsx:134` navigates with the order number only.
    - The confirmation page (`confirmation/page.tsx:54-96`) renders the number and no amount. Re-checked in the browser with `?order=VERIFY-FAKE-1`.
  - **How verified:** both.
  - **Fix:**
    - Return `totalDkk` and the line items from `createOrder`.
    - If they differ from what the cart showed, show a notice ("price updated: X kr") before redirecting.
    - Have the confirmation page look up the order by number and show the total and the email it was sent to, only when the order exists (see item 14).
    - Batch 3. The confirmation-page part comes after batch 1, which also edits that page.

- [x] 10. Float DKK rounding is off by 1 øre on half-øre cases, and 3-decimal prices are accepted
  - **Fixed in batches 4 and 6**, integer-øre math in batch 4; batch 6 rejects more than 2 decimals on `priceDkk` (field `validate`, float noise rounded in `beforeValidate`, admin step 0.01) and in the import with the row number.
  - **Verdict:** Confirmed.
  - **Severity:** Low (keep).
  - **Evidence:**
    - `pricing.ts:11` and `order-totals.ts:10` use `Math.round(x*100)/100`.
    - Executed: `1.15` at 10 % → `1.03` (true value 1.035); `10.075` → `10.07`; `1.005` → `1`.
    - `Products.ts` `priceDkk` has no step or precision validation. The audit saved 12.345 in the browser.
  - **How verified:** code + executed arithmetic.
  - **Fix:**
    - Compute in integer øre: `Math.round(Math.round(price*100) * (100 - pct) / 100)`. Do the same for line totals.
    - Validate and round `priceDkk` to 2 decimals on save.
    - Batch 4 for `pricing.ts` and `order-totals.ts`. The `Products.ts` validation goes in batch 6 to avoid a collision.

## B. Security

- [x] 11. Anonymous checkout overwrites an existing customer found by email
  - **Fixed in batch 3**, an existing customer found by email is never overwritten: only blank fields are filled, the newsletter flag can only be set to true, the first consent time is kept (`customerFillInUpdate`).
  - **Verdict:** Confirmed.
  - **Severity:** High (keep).
  - **Evidence:** `create-order.ts:132-152` finds by email and `payload.update`s name, phone, `newsletterOptIn` (including to `false`), `privacyConsentAt`, and address when one is given. No ownership check exists.
  - **How verified:** code.
  - **Fix:**
    - On an existing customer, never overwrite.
    - Only fill blank fields, and only ever *set* `newsletterOptIn` to true.
    - Keep `privacyConsentAt` as first consent (or add `lastConsentAt`).
    - The order keeps its own snapshot, so nothing is lost.
    - Batch 3.

- [x] 12. No input limits at checkout
  - **Fixed in batch 3**, `validateCheckoutInput` checks shape and sizes before any string call (`invalid_input`), quantities are integers 1–99, at most 50 products, duplicates merged, names ≤ 100 and address/notes ≤ 500 characters, catalogue title always used; the cart clamps to 99 too.
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `create-order.ts:96` uses `Math.max(1, Math.floor(Number(q)||1))`, with no upper bound.
    - `:103` uses `productName: item.title || product.title`, so the client title wins.
    - `:171-210` calls `.trim()` on unvalidated input outside the `try` at `:220`. For example `address: {}` with `shippingMethod: delivery` throws on `customer.address?.street.trim()` at `:208`.
    - Item count, duplicate products and string lengths are not checked anywhere.
  - **How verified:** code.
  - **Fix:**
    - Validate the input shape first (zod or a hand check) and return `{ok:false, error:'invalid_input'}`.
    - Require `Number.isInteger(q) && 1 ≤ q ≤ 99`.
    - Allow at most 50 items and merge duplicate `productId`s.
    - Always use `product.title`.
    - Cap names at 100 characters and address and notes at 500.
    - Add a matching `max` on the cart input (`CartView.tsx`).
    - Batch 3.

- [ ] 13. No rate limiting on the checkout server action, the confirmation page or `/api/analytics/collect`
  - **Partly fixed in batch 7** (in-code part): the analytics limiter is keyed on a per-process hash of the IP only (no UA), and both in-memory maps are capped (10 000 rate keys, 2 000 SKU entries, oldest evicted). Remaining for the owner: Vercel Firewall rate-limit rules (checkout action, `/api/analytics/collect`, `/*/checkout/confirmation`), Cloudflare Turnstile on checkout (needs a site key), and a per-recipient order-email throttle (not done: it would also hold back a legitimate second order).
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `actions/checkout.ts:10-16` passes straight to `createOrder`, with no limiter in `src` (grep).
    - `ingest.ts:65-82` holds a per-instance in-memory map keyed on the visitor hash (salt, IP and UA). Its own comment says "not a security boundary".
    - Re-verified: a `curl` POST with a made-up UA got **204 and stored the event** (see the side-effect note at the top).
  - **How verified:** both.
  - **Fix:**
    - Add Vercel Firewall rate-limit rules on `POST` to the checkout page's action route, `/api/analytics/collect` and `/*/checkout/confirmation`.
    - Add Cloudflare Turnstile on checkout.
    - Throttle order-received emails per recipient (for example one per 10 minutes).
    - Key the in-app limiter on IP only, not IP+UA.
    - Needs the owner's Vercel plan and Firewall access, plus a Turnstile site key. Batch 7.

- [x] 14. Confirmation page renders success and fires `order_placed` for any `?order=` value
  - **Fixed in batch 1**, success view and `order_placed` only for an order that exists; otherwise "order not found" without echoing the value. Rate limiting stays with item 13.
  - **Verdict:** Confirmed.
  - **Severity:** Medium → **Low**. It leaks no data. The impact is fake funnel conversions and one database read per hit; Frisbii is called only for real `awaiting_payment` orders.
  - **Evidence:**
    - `confirmation/page.tsx:58` renders `OrderPlacedTracker` whenever `orderNumber` is truthy. The success view (`:61-80`) is unconditional.
    - Browser: `/ro/checkout/confirmation?order=VERIFY-FAKE-1` returned 200 with the check mark and the fake number echoed.
  - **How verified:** both.
  - **Fix:**
    - Render success and the tracker only when the order exists (`verification.order`). Otherwise show "order not found" without echoing the value.
    - The rate limit comes with item 13.
    - Batch 1 (same file as item 20).

- [x] 15. No security headers, and the admin cookie is not `Secure`
  - **Fixed in batch 7**, `headers()` in `next.config.ts` adds nosniff, Referrer-Policy, `X-Frame-Options: SAMEORIGIN`, HSTS (1 year, no includeSubDomains), Permissions-Policy and a report-only CSP; `poweredByHeader: false` drops `X-Powered-By`; the admin cookie is `Secure` in production (`SameSite=Lax`). Platform HSTS on the production domain still to be checked by the owner; enforce the CSP once the console is clean.
  - **Verdict:** Confirmed for the app. Platform headers could not be checked locally.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `next.config.ts` has no `headers()`. `vercel.json` has only `buildCommand`.
    - `Users.ts:14-19` sets only `tokenExpiration`. Payload's default is `cookies.secure: false` (`payload/dist/collections/config/defaults.js:121,134`).
    - `curl -sI localhost:3200/ro` shows no CSP, HSTS, XFO, Referrer-Policy or nosniff, and shows `X-Powered-By: Next.js, Payload`.
    - Vercel may add HSTS itself on production domains, which a dev server cannot show. Check `curl -sI https://<prod-domain>/ro`.
  - **How verified:** both.
  - **Fix:**
    - Set `auth.cookies.secure: process.env.NODE_ENV === 'production'`.
    - Add `headers()` in `next.config.ts`: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY` (or `frame-ancestors 'none'`), HSTS, `Permissions-Policy`.
    - Start CSP as `Content-Security-Policy-Report-Only`. Payload admin and next/font need `'unsafe-inline'` styles, and the Frisbii redirect and Blob images need to be allowed.
    - Set `poweredByHeader: false`.
    - Batch 7.

- [x] 16. Webhook `paid` is not confirmed with `getChargeState` or the amount, and there is no timestamp tolerance; no boot-time failure when `RESEND_FROM_EMAIL` or `BLOB_READ_WRITE_TOKEN` is missing
  - **Fixed in batches 1 and 5a**, webhook part in batch 1; batch 5a throws at boot on Vercel without `BLOB_READ_WRITE_TOKEN` and only warns in production about the Resend test sender (owner decision; turn it into a throw once a verified sender exists).
  - **Verdict:** Partly confirmed. The webhook part is confirmed. The boot-check part is confirmed in code, but its proposed fix **conflicts with the owner's decision on Resend**.
  - **Severity:** Low for the webhook part (it needs a captured signed event). Medium for the Blob part.
  - **Evidence:**
    - `frisbii.ts:100-102` HMACs `timestamp+id`, the scheme Frisbii documents. `intro_webhooks.md` itself warns "Replay attacks would still be possible".
    - `frisbii.ts:126-134` has no timestamp tolerance. `handleWebhook` trusts `event_type` and `invoice` from the unsigned body.
    - `verify-payment-return.ts:72` uses `getChargeState`; the webhook path does not.
    - `resend.ts:19` falls back to `onboarding@resend.dev`. `payload.config.ts:115-116` sets `enabled: Boolean(BLOB_READ_WRITE_TOKEN)` with no production check.
  - **How verified:** code + Frisbii docs.
  - **Fix:**
    - On a webhook `paid`, call `getChargeState(orderHandleFromId(order.id))` and apply only if it is authorised or settled. Compare the amount (item 3).
    - Reject events whose `timestamp` is more than about 3 days old. Frisbii retries for 3 days, so a ±5-minute window as the audit proposed **would drop legitimate retries**.
    - Throw at boot in production when `BLOB_READ_WRITE_TOKEN` is missing.
    - Do **not** throw on `RESEND_FROM_EMAIL` now: the owner deliberately runs the Resend test sender in production, and a throw would take the site down. Log a startup warning instead, and turn it into a throw when the verified sender is configured.
    - Batch 1 for the webhook part, batch 5a for the boot checks.

## C. Operations

- [ ] 17. Schema push on every Vercel build; a destructive push exits 0 and the build continues; no migrations
  - **Partly fixed in batch 5a**: Vercel now runs `pnpm db:check && pnpm run build`; `db:check` is read-only and fails the build when any table or column the config needs is missing (checked against the whole drizzle schema, not a hand list). `db:push` refuses on Vercel/CI, under `NODE_ENV=production`, with push disabled or without a TTY, verifies every column afterwards and exits 1 on a 10-minute timeout. Remaining (owner agreement): move to `payload migrate:create` + `prodMigrations` and a Neon branch for previews.
  - **Verdict:** Partly confirmed. The risk is real, but the mechanism differs from the report, and whether the push runs on Vercel at all depends on `NODE_ENV` during the build.
  - **Severity:** High (keep, pending the build-log check).
  - **Evidence:**
    - `vercel.json:3` runs `pnpm db:push && pnpm run build`. `scripts/db-push.ts:12-14` awaits Payload init, then logs "done" and calls `process.exit(0)`.
    - `payload.config.ts:106` sets `push` unless `PAYLOAD_DISABLE_DB_PUSH=true`. No `migrations` directory exists.
    - Missed by the audit: `@payloadcms/db-postgres/dist/connect.js:110` pushes **only when `NODE_ENV !== 'production'`**. If the Vercel build shell has `NODE_ENV=production`, `db:push` is a silent no-op that still prints "done". That fits the project note that the schema reaches Neon only through the dev-server boot.
    - If it does run: `@payloadcms/drizzle/dist/utilities/pushDevSchema.js:45-59` prompts on warnings and calls `process.exit(0)` only on cancel or an explicit "no".
    - With no TTY the `prompts` promise never settles (no EOF handler). The step either hangs until the build times out, or exits 0 when the event loop drains. In the second case "done" is never logged and `next build` proceeds against the old schema.
    - drizzle-kit's rename-or-create column prompt (`promptColumnsConflicts`) hangs the same way.
  - **How verified:** code (installed node_modules source).
  - **Fix:**
    - Make `db-push.ts` refuse to run on Vercel, or at least wrap it in a timeout that exits **non-zero**. It must also assert `REQUIRED_COLUMNS` the way `scripts/sync-dev-schema.ts:14` does.
    - Change `buildCommand` to plain `pnpm run build`.
    - Move to `payload migrate:create` plus `prodMigrations` in the adapter, run against production deliberately. Give previews a Neon branch.
    - Needs the owner to check one Vercel build log for "[db-push] done" or drizzle's "Pulling schema", and to decide on Neon branches for previews. Batch 5a.

- [x] 18. Tests write a known-password admin to whatever database `.env` points at, with push enabled
  - **Fixed in batch 5a**, Vitest and Playwright load `tests/helpers/test-env.ts`, which refuses to run without `TEST_DATABASE_URL` (in git-ignored `test.env.local`) or when it names the `.env` database; push is off unless `TEST_DATABASE_PUSH=true`; the e2e admin gets a random password per run; the smoke test is replaced by anonymous-403 checks on orders and customers. The owner still has to provide the test database.
  - **Verdict:** Confirmed, slightly overstated.
  - **Severity:** High (keep). The default `.env` points at the real database.
  - **Evidence:**
    - `vitest.setup.ts:4` and `playwright.config.ts:7` import `dotenv/config`. `test.env` holds only `NODE_OPTIONS` and nothing loads it.
    - `tests/helpers/seedUser.ts:4-7` hard-codes `dev@payloadcms.com` / `test` and deletes, then creates it (`:16-29`).
    - It is used by e2e (`tests/e2e/admin.e2e.spec.ts:9`), which removes it in `afterAll`. The admin therefore exists for the length of a run, and permanently if the run crashes.
    - `tests/int/api.int.spec.ts:11` boots Payload, and with `NODE_ENV=test` push is active. Playwright's `webServer` runs `pnpm dev`, which also pushes.
  - **How verified:** code only, as instructed.
  - **Fix:**
    - Load a dedicated `test.env` holding a `DATABASE_URL` for a Neon branch or local Docker. Refuse to start when it equals the production host.
    - Generate a random password per run.
    - Set `PAYLOAD_DISABLE_DB_PUSH` deliberately per suite.
    - Delete the `toBeDefined()` smoke test.
    - Needs the owner to provide a test database. Batch 5a.

- [x] 19. Email failures are invisible: no failed row, no retry, no admin signal; raw addresses logged; no `replyTo`
  - **Fixed in batch 5b**, every non-ok send (not configured, missing address, Resend error, exception) writes a `failed` `order-emails` row with the error; the attention panel counts unresolved failed or bounced rows; the Email activity tab has a "Resend" button (`POST /api/orders/:id/resend-email`) that stamps `resolvedAt`; addresses are masked in all log lines; `replyTo` comes from `RESEND_REPLY_TO` or the Settings support email, only when one is set. Order emails are now listed in the admin nav so the panel can link to them.
  - **Verdict:** Partly confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `send-order-email.ts:71-73` handles a missing key, `:92-94` a Resend error and `:102-105` a throw. All return `{ok:false}` without a row. Only success writes one (`:99`, with `status: SENT` hard-coded at `:54`). `EMAIL_STATUS.FAILED` exists (`enums.ts:151`) but nothing writes it.
    - Raw `to` is logged at `:72, 76, 93, 97, 103`.
    - There is no `replyTo` (`:79-90`).
    - `admin-attention.ts:9-20` has no email bucket.
    - Mitigation missed by the audit: a failed **payment-link** email *is* shown to the admin as an error toast (`send-payment-link.ts:141-142` → `SendPaymentLinkButton.tsx:49-54`). Bounces after acceptance appear in the Email activity tab through the Resend webhook. The order-received, paid, shipped and cancelled failures stay invisible.
  - **How verified:** code.
  - **Fix:**
    - Write a `failed` row with the error on every non-ok outcome.
    - Count failed rows in the attention panel, and add a "Resend" action in the Email activity tab.
    - Use `maskEmail(to)` in the five log lines.
    - Add `replyTo` with the Settings contact email. It works even with the test sender.
    - Batch 5b.

- [x] 20. The paid email on the return path can be frozen after the 12 s race
  - **Fixed in batch 1**, the confirmation page gets the Payload client inside the 12 s race and registers the whole verification (including the paid email) with `after()`, so the platform keeps it alive after the response.
  - **Verdict:** Confirmed.
  - **Severity:** Medium → **Low**. It needs commit and send to straddle a 12 s or 20 s boundary. A slow DB or Frisbii call before the send also triggers it.
  - **Evidence:**
    - `confirmation/page.tsx:39` awaits `getPayloadClient()` outside the race. `:40-43` races `verifyPaymentOnReturn` against a 12 s timeout, and the loser keeps running. `:17` sets `maxDuration = 20`.
    - The chain runs through `apply-payment-webhook.ts:113-136` (commit) to `:152` (awaited `notify`).
    - A later webhook gets `already_applied` (`:139-141`) and sends nothing.
  - **How verified:** code.
  - **Fix:**
    - In `applyPaymentWebhook`, send the email through `runAfterResponse` (`src/lib/after-response.ts`). Fall back to awaiting it when there is no request scope (webhook route or cron).
    - Better still, set a `paidEmailPending` marker in the same update and have the cron sweep unsent markers.
    - Move `getPayloadClient()` inside the race.
    - Batch 1.

- [x] 21. No `statement_timeout` or query timeouts on the pool, and no `error.tsx` or `global-error.tsx`
  - **Fixed in batch 5a**, pool `query_timeout: 8000` (env `DB_QUERY_TIMEOUT_MS`, off during `db:push`); `[locale]/error.tsx` and `src/app/global-error.tsx` (Next only honours it at the app root, not under `(frontend)`); pooler URL and `ALTER ROLE … statement_timeout` documented in README and `.env.example`.
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `payload.config.ts:98-105` sets only `max`, `idleTimeoutMillis` and `connectionTimeoutMillis`. No timeout of any other kind appears in the repo.
    - The pooler check is a `console.warn` (`payload.config.ts:42-44`).
    - The only error or not-found file under `src/app` is the Payload admin `not-found.tsx`. There is no monitoring dependency.
  - **How verified:** code.
  - **Fix:**
    - Add pg's client-side `query_timeout: 8000` in `pool`.
    - **Caution:** a `statement_timeout` startup option may be rejected by Neon's PgBouncer `-pooler` endpoint, so set it with `ALTER ROLE … SET statement_timeout = '8s'` instead.
    - Add `src/app/(frontend)/[locale]/error.tsx` and `src/app/(frontend)/global-error.tsx`.
    - Document the `-pooler` URL in the README and `.env.example`.
    - Batch 5a.

## D. Import and admin

- [x] 22. Import blanks overwrite `unit`, `stock_status` and `allergens` for existing SKUs
  - **Fixed in batch 6**, blank `unit`, `stock_status` and `allergens` parse to undefined and leave an existing product alone (defaults only for new rows; `none` still clears allergens); the dry run lists old → new per existing SKU (CLI output).
  - **Verdict:** Confirmed. The line numbers are off by one.
  - **Severity:** High (keep). A price-only sheet hides the whole published catalogue.
  - **Evidence:**
    - `import-products.ts:326`: blank unit → `piece`. `:367`: blank status → `hidden`. `:370`: blank allergens → `[]`.
    - The update path writes them unconditionally at **731-733** (`unit`, `stockStatus`, `allergens`). Weight, keyword and category are conditional (`:735-739`).
  - **How verified:** code. The audit had reproduced it in the browser.
  - **Fix:**
    - Parse to `undefined` when a cell is blank, and on update spread only defined values. Keep the current defaults for *new* rows.
    - `ALLERGEN_NONE` already exists (`:231`) as the explicit "clear" token.
    - In the dry run, show old → new for existing SKUs (`:606-625`).
    - Batch 6.

- [x] 23. A product saved under the `en` admin locale breaks later default-locale writes and the import, with a 500 and no row number
  - **Fixed in batch 6**, each row is written in its own try/catch; failures come back as `{row, sku, error}` with HTTP 422 while the rest of the chunk is written, and the panel lists them; a missing Romanian title is repaired from the other locales on update; file-level errors (bad cell, duplicate SKU) answer 422 with the row number instead of 500. Batch 10a added the Products hooks: a Romanian write without a stored Romanian title is repaired from en/da, an explicitly blanked one is refused with a clear message, and an en/da save copies its title into Romanian when Romanian is missing.
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `Products.ts:145-148`: title is `required` and `localized`. Fallback does not satisfy `required` on a `ro` write.
    - The import update (`import-products.ts:745-755`) writes `locale: 'ro'` and sets the title only if one is present.
    - `api/admin/import-products/route.ts:74-77` turns every error into a 500 with the raw message. The panel shows only the chunk offset.
  - **How verified:** code. The audit had reproduced it in the browser; it was not re-run.
  - **Fix:**
    - Wrap each row's write in try/catch and return `{row, sku, error}` as 400 or 422, continuing with or reporting the rest.
    - When the `ro` title is missing on update, copy it from the existing doc's fallback title.
    - Optionally validate in `Products` `beforeValidate` that a `ro` title exists.
    - Batch 6.

- [x] 24. CSV parsed with `line.split(',')`
  - **Fixed in batch 6**, `.csv` goes through SheetJS (UTF-8 decoded, BOM dropped, quotes and `;` separators handled, cells kept as text).
  - **Verdict:** Confirmed.
  - **Severity:** Medium → **Low**. Only `.csv` uploads use this path; the xlsx template goes through SheetJS.
  - **Evidence:**
    - `import-products.ts:445` splits the header and `:448` splits values with no quote handling.
    - `.csv` → `parseCsvRows` (`:491-492`). `.xlsx` → SheetJS (`:495-496`).
  - **How verified:** code.
  - **Fix:** Parse CSV with `xlsx.read(buffer, {type:'buffer'})`; SheetJS handles quotes and `;` separators. Batch 6.

- [x] 25. The admin form stays stale after "Send payment link"
  - **Fixed in batch 2**, all three Payment-tab buttons call `useForm().reset(doc)` after success.
  - **Verdict:** Confirmed.
  - **Severity:** Medium → **Low**. The audit's own test showed that a Save from the stale form did not revert the server state, so the risk is confusion, not corruption.
  - **Evidence:** `SendPaymentLinkButton.tsx:45-47` only calls `setData(body.order)`, which updates document info. It does not update form fields, and there is no `router.refresh()`. The cancel buttons behave the same way.
  - **How verified:** code.
  - **Fix:** After success, call `useForm().reset(...)` with the returned doc, or `router.refresh()`, in all three buttons. Batch 2.

## E. Legal (Danish shop)

- [ ] 26. No legal name, address or CVR anywhere, and the footer phone is a placeholder
  - **Partly fixed in batch 9** (code only): Settings has empty optional fields for legal name, street, postal code, city and CVR (8-digit check); the footer, the contact page and the order-email footer show them only when filled in. Remaining (owner): the real values, and a real phone number (the `+45 00 00 00 00` default and message placeholder were left as they are; no company data was invented).
  - **Verdict:** Confirmed.
  - **Severity:** High (keep).
  - **Evidence:**
    - `src/globals/Settings.ts:15-32` holds only `email` and `phone` (default `+45 00 00 00 00`).
    - `src/messages/*.json` has `contact.phoneValue` `"+45 00 00 00 00"`.
    - There is no CVR, legal name or address in code or messages.
    - The contact page renders a CMS rich-text body (`contact/page.tsx:56`), which could hold an address in the database. The audit's browser pass found none.
  - **How verified:** code (with the audit's browser pass).
  - **Fix:**
    - Add `legalName`, `addressLine`, `postalCode`, `city`, `cvr` and a real phone to Settings.
    - Render them in the footer, on the contact page and in the email footer (item 28).
    - **Needs the owner:** legal name, address, CVR and phone. Batch 9.

- [ ] 27. No terms, withdrawal right (fortrydelsesret) or returns and complaints page
  - **Verdict:** Confirmed.
  - **Severity:** High (keep).
  - **Evidence:**
    - The routes under `[locale]` are checkout, confidentialitate, contact, cos, despre, faq, produs and shop.
    - Messages contain no terms, vilkår, fortrydelse, retur or reklamation text.
    - The footer (`Footer.tsx:20-28`) has no terms link.
  - **How verified:** code.
  - **Fix:**
    - Add a localised terms page (a Payload global for the text, like FAQ) covering withdrawal with the standard form and the perishables exemption, complaints, delivery and payment.
    - Link it from the footer and checkout, and reference it next to the consent checkbox.
    - **Needs the owner:** the terms text, ideally reviewed by a Danish adviser. Batch 9.

- [ ] 28. Delivery cost not shown before the order; no "incl. moms"; the paid email is not a receipt; pickup emails lack address and hours; the link email lacks an expiry
  - **Partly fixed in batch 9**: optional Settings fields for a flat home-delivery price and the pickup address and hours; checkout shows the price (and a subtotal/delivery/total breakdown) and the pickup details, `createOrder` adds the price to delivery orders only (0 kr when unset, as before), and pickup emails include address and hours, all only when filled in. Batch 10c: "inkl. moms" / "TVA inclus" / "incl. VAT" next to prices and totals on the product page, cart, checkout and confirmation page and on email totals; the confirmation page and the paid email show the VAT contained (25 %, integer øre), and the paid email the payment date and the seller (legal name, address, CVR) when filled in; the payment-link email states its expiry from the same `PAYMENT_LINK_EXPIRY_HOURS` the cron uses; an optional, empty "free home delivery from (DKK)" Settings field honoured by checkout and `createOrder`. Remaining (owner): the actual prices and thresholds, company data.
  - **Verdict:** Confirmed.
  - **Severity:** High (keep).
  - **Evidence:**
    - `create-order.ts:227` sets `shippingCostDkk = 0`. FAQ message `a3` (`ro.json:134`) says the cost is "communicated at confirmation"; the FAQ global in the database may override it.
    - VAT appears only as admin help text (`Products.ts:160`).
    - The email templates carry no CVR, address, VAT line, pickup address or hours, or expiry. Pickup copy is at `messages.ts:103,111,167,223`.
    - "Reply to this email" (`messages.ts:118,174,230`) has no `replyTo` behind it (item 19).
  - **How verified:** code (with the audit's inbox check).
  - **Fix:**
    - Add a shipping rule in Settings (flat fee and free-above threshold, or a table) used by cart, checkout and `createOrder`.
    - Show "Alle priser er inkl. moms" near prices and totals.
    - Add a VAT line (total × 0.2), CVR, date and legal name to the paid email.
    - Add the pickup address and hours from Settings to the pickup variants, and the expiry date (`paymentLinkSentAt` + expiry hours) to the link email.
    - **Needs the owner:** shipping prices or rules, pickup address and opening hours. Depends on item 26 (legal fields).
    - Batch 9; the shipping rule touches `create-order.ts`, so sequence it after batch 3.

- [ ] 29. Privacy page lacks GDPR Art. 13 items for orders and customers; no retention; the cookie text is wrong; salt retention is about 72 h against a promised 48 h, and the purge is traffic-triggered
  - **Partly fixed in batch 9** (code parts): salt purge uses `day <= cutoff` (salt gone within 48 h of its day, matching the promise; the status query too); the existing cron route also runs `purgeAnalytics`, so retention no longer depends on traffic; the cookie paragraph now names the basket in local storage and the `NEXT_LOCALE` language cookie (ro/da/en). Batch 10d: anonymisation job (`src/lib/privacy/anonymise-customers.ts`) run by the same cron, only when the new, empty-by-default Settings field "Keep customer personal data for (months)" is filled in: once a person's last order is older than the period (and none is open) it blanks names, email, phone, address and pickup notes on their orders and customer record and the recipient on their order emails, stamps `anonymisedAt`, never deletes orders, is idempotent and logs counts. Remaining (owner): the Art. 13 text, the retention period itself, controller details.
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - The privacy message keys cover analytics only.
    - There is no retention or anonymisation code outside analytics.
    - `cookiesBody` (`ro.json:172`) says the cart is the only thing stored, while `NEXT_LOCALE` is set: seen again in `curl -sI` as `set-cookie: NEXT_LOCALE=ro; Path=/; SameSite=lax`.
    - `purge.ts:46` sets `SALT_RETENTION_DAYS = 2` and `:89` deletes `WHERE day < $1`, run once a day on the first visit. The dev log showed `saltCutoff: "2026-12-14"` on 2026-12-16, so the 14th's salt survives into the 17th.
    - The promise of 48 h is at `ro.json:170` and `docs/analytics-privacy.md:26,72`. No cron calls the purge.
  - **How verified:** both.
  - **Fix:**
    - Extend the privacy page with controller identity and address, legal basis, recipients (Resend, Frisbii, Vercel, Neon) and transfer basis, and retention.
    - Add a cron step that anonymises customer and order PII after the chosen period.
    - Correct the cookie text.
    - Change `<` to `<=` (or set retention to 1) and call the purge from the existing cron route.
    - **Needs the owner:** the retention period (bookkeeping law requires 5 years for orders) and controller details (item 26).
    - Batch 9; the cron call touches `src/app/api/cron/*`, which batch 1 does not edit.

- [x] 30. Allergen labels are English on every locale
  - **Fixed in batch 9**, `AllergenList` uses `allergens.<code>` message keys translated in ro/da/en (EU Annex II names); admin labels unchanged.
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep; legal for Danish food sales).
  - **Evidence:** `enums.ts:73-88` labels are English. `AllergenList.tsx:4-6,17-19` renders `ALLERGEN_EU_OPTIONS.label` without translation, used at `produs/[slug]/page.tsx:134`.
  - **How verified:** code.
  - **Fix:** Add `allergens.<value>` keys in `src/messages/{ro,da,en}.json` and use `useTranslations` in `AllergenList`. Leave the admin labels alone. Batch 9.

## F. SEO, performance, accessibility

- [x] 31. No robots.txt, sitemap, canonical, per-page titles or product JSON-LD
  - **Fixed in batch 8a**, middleware no longer matches robots/sitemap/favicon; `src/app/robots.ts` and `sitemap.ts` (static pages, categories with per-language slugs, published products × locales); `generateMetadata` with title, canonical and hreflang on home, shop, offers, category and product pages; Product JSON-LD on the product page. Checked on a dev server: both files 200, canonical and alternates present.
  - **Verdict:** Confirmed.
  - **Severity:** High (SEO; keep).
  - **Evidence:**
    - Re-verified: `/robots.txt` and `/sitemap.xml` return 404, and `/ro` has `<title>Balkan House — Produse românești în Danemarca</title>`, shared by all pages, with no canonical.
    - `generateMetadata` exists only in `[locale]/layout.tsx:24-32`.
    - Missed by the audit: `middleware.ts:29` matches `robots.txt|sitemap.xml` and `:15-17` answers 404. Adding `app/robots.ts` alone **would still 404**; the middleware must exempt them.
  - **How verified:** both.
  - **Fix:**
    - Remove robots and sitemap from the matcher and the `ROOT_STATIC_FILE` rule.
    - Add `app/robots.ts` and `app/sitemap.ts` (published products × locales).
    - Add `generateMetadata` with `alternates.canonical` and `languages` on the product, category, shop, offers and home pages.
    - Add `Product` JSON-LD on the product page.
    - Batch 8a.

- [x] 32. Unknown product URLs return HTTP 200 with a client-side 404
  - **Fixed in batch 8a** (reproduced and re-checked on the dev server only): `produs/[slug]/loading.tsx` removed and the home `loading.tsx` moved into `[locale]/(home)/`, so no Suspense boundary sits above the product page; `/ro/produs/DOES-NOT-EXIST-XYZ` now answers 404 in dev. Production still to be confirmed with `curl` after deploy. Batch 10a: unknown **category** URLs fixed the same way (`/shop` page and its loading moved into `shop/(all)/`, the category `loading.tsx` removed); checked with `next start`: 404 with `noindex`, real categories 200.
  - **Verdict:** Partly confirmed. Reproduced on the dev server; the production behaviour is unverified and the proposed fix is incomplete.
  - **Severity:** Medium → **Low/Medium**.
  - **Evidence:**
    - `curl /ro/produs/DOES-NOT-EXIST-XYZ` returned **200** with `NEXT_HTTP_ERROR_FALLBACK;404` in the stream.
    - `produs/[slug]/page.tsx:48` calls `notFound()` after awaits, inside the Suspense boundary from `loading.tsx`.
    - The route is ISR (`:31-34`), and a production on-demand render may differ from dev.
    - Next streams a `noindex` meta in this case. That was not checked here, so the audit's claim that removed products "never drop out" may be overstated.
    - There is a *second* boundary at `[locale]/loading.tsx`, so deleting only `produs/[slug]/loading.tsx` would not fix it.
  - **How verified:** both (dev only).
  - **Fix:**
    - First, `curl` the production URL to confirm.
    - If it reproduces, remove `produs/[slug]/loading.tsx` and move `[locale]/loading.tsx` into a home-only route group (`[locale]/(home)/`), so no Suspense boundary sits above the product page. Then confirm with `next build && next start`.
    - Batch 8a.

- [x] 33. `/ro/shop` HTML is about 492 KB because cards pass the whole Product doc to `AddToCartButton`; needless `'use client'` on Footer, Hero and FeaturedCategories
  - **Fixed in batch 8b**, `AddToCartButton` takes a slim `toCartProduct()` snapshot (id, sku, title, price, unit, stock, server-computed `imageUrl`); `CategoryNav`/`ShopHeading` get `{id, slug, name}` only; `'use client'` dropped from Footer, Hero and FeaturedCategories. Size checked with a production build (see the fix report).
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - Re-measured: `/ro/shop` returned **509 644 bytes**, `/ro` 80 322.
    - `ProductCard.tsx:91` and `produs/[slug]/page.tsx:116` pass the full `product`. `AddToCartButton` uses only `id`, `sku`, `title`, `priceDkk`, `unit`, `stockStatus` and the image URL.
    - `Footer`, `Hero` and `FeaturedCategories` use no state, effects, handlers or browser APIs.
    - Also missed by the audit: `CategoryNav` and `ShopHeading` receive the full `Category[]` with media (`shop/layout.tsx:83,92`).
  - **How verified:** both.
  - **Fix:**
    - Pass `{id, sku, title, priceDkk, unit, stockStatus, imageUrl}`, computing `imageUrl` on the server. That also removes the client read of `BLOB_ACCESS`.
    - Drop the three `'use client'` directives.
    - Slim the category props.
    - Batch 8b; the product page line 116 is also edited in batch 8a, so do 8b after 8a.

- [x] 34. `<html>` has no `lang`
  - **Fixed in batch 8a**, `[locale]/layout.tsx` is now the storefront root layout and renders `<html lang={locale}>` from the route parameter (no `getLocale()`, ISR kept); `(frontend)/layout.tsx` removed. Checked: `lang="ro"` and `lang="da"`.
  - **Verdict:** Confirmed.
  - **Severity:** High (WCAG 3.1.1; keep).
  - **Evidence:** `(frontend)/layout.tsx:26` renders `<html className=…>`. In the browser, `document.documentElement.lang === ""` on `/ro/shop`.
  - **How verified:** both.
  - **Fix:**
    - Move `<html lang={locale}>` and `<body>` (fonts, globals) into `[locale]/layout.tsx`, and make `(frontend)/layout.tsx` pass-through.
    - Do not call `getLocale()` in the root layout: that reads headers and makes the ISR pages dynamic.
    - Batch 8a.

- [x] 35. Contrast failures, image links named only by the stock badge, search input named only by its placeholder, no card headings, no skip link
  - **Fixed in batches 8a and 8b**, skip link (8a); warning colour `#8a6508` (5.2:1 on paper, 4.7:1 on cream); footer labels use gold-light (5.4:1 on the forest footer); the card image link is `aria-hidden` and out of the tab order since the title link follows; card titles are `<h3>`; the search box has a visually hidden `<label>`.
  - **Verdict:** Confirmed, with corrections.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - Warning `#b8860b` (`theme.css:20`) on paper is 3.18:1, and on cream (the product-page badge) **2.88:1**, worse than reported.
    - The footer is a gradient. gold/85 measures 3.33:1 at the top and 4.43:1 at the bottom; the copyright, at the bottom, measures about 4.7:1 and likely passes. The audit overstated the copyright.
    - Browser accessibility tree on `/ro/shop`: `link → generic "În stoc"` for every card without a photo, and `textbox "Caută produse..."` named only by its placeholder.
    - There is no skip link, `<main>` (`[locale]/layout.tsx:57`) has no id, and the card title is a plain link (`ProductCard.tsx:66-71`).
  - **How verified:** both.
  - **Fix:**
    - Set the warning colour to about `#8a6508` (5.2:1 on paper).
    - Raise the footer label opacity.
    - Add `aria-label={title}` to the image link, or `aria-hidden` plus `tabIndex={-1}`, since the title link follows.
    - Add a visually hidden `<label>` to the search box.
    - Wrap the title link in `<h2>` (or `h3`).
    - Add a skip link to `<main id="main">` in batch 8a's layout.
    - Batch 8b; the skip link goes in 8a.

- [x] 36. At 375 px the header nav scrolls with Contact clipped, and the category list pushes products below the fold
  - **Fixed in batch 8b**, the mobile header nav wraps instead of scrolling (no clipped link at 375 px); below `md` the category list is one horizontal scrollable chip row in a labelled `<nav>`. Not re-measured in a 375 px browser (a browser visit would fire the analytics beacon into production); checked by markup only.
  - **Verdict:** Partly confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - Browser at 375×812: the mobile nav has `scrollWidth` 409 against 375 px, and Contact's right edge is at 393 px, so it is clipped (`Header.tsx:54`).
    - The first product card starts at y = 658 of 812, so its top is visible. "No product visible without scrolling" is slightly overstated, but the eight-row category list (`CategoryNav.tsx:40-41`, `shop/layout.tsx:52`) still takes most of the first screen.
  - **How verified:** both.
  - **Fix:**
    - Let the nav wrap, or use a menu button below `md`.
    - Show categories as a horizontal chip row or a `<select>` below `md`.
    - Batch 8b.

- [x] 37. Checkout submit is disabled with no explanation until consent is ticked; the cart button says "Trimite comanda" but only navigates
  - **Fixed in batch 3**, the submit button is no longer disabled until consent (native `required` points at the box); `cart.submitOrder` now reads "Continuă spre finalizare" / "Gå til checkout" / "Continue to checkout".
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - `CheckoutForm.tsx:370` sets `disabled={submitting || !privacyConsent}`. The checkbox already has `required` (`:340`), a `*` marker (`:345`) and a server error key (`:121`).
    - `CartView.tsx:171-176` is a link labelled `cart.submitOrder` = "Trimite comanda" (`src/messages/ro.json`).
  - **How verified:** code (with the audit's browser pass).
  - **Fix:**
    - Drop `|| !privacyConsent`, so native `required` validation points at the box.
    - Rename `cart.submitOrder` to "Continuă spre finalizare" (and the `da`/`en` equivalents).
    - Batch 3.

- [x] 38. `/favicon.ico` returns 404 from the middleware, and there is no icon file
  - **Fixed in batch 8a**, placeholder `src/app/icon.svg` and a 16/32/48 px `favicon.ico` generated from it (WovenMark in cream on burgundy `#6b1d2a`); middleware no longer intercepts `/favicon.ico`. Replace with the owner's artwork when available.
  - **Verdict:** Confirmed.
  - **Severity:** Low (keep).
  - **Evidence:**
    - Re-verified: `curl /favicon.ico` returns 404.
    - `middleware.ts:28` matches it and `:10,15-17` returns 404. There is no `icon.*` or `favicon.*` in `src/app` or `public/`.
    - Middleware runs before `public/`, so a file alone would not fix it.
  - **How verified:** both.
  - **Fix:**
    - Add `src/app/icon.png` (or `favicon.ico`).
    - Remove `/favicon.ico` from the matcher and exempt it in `ROOT_STATIC_FILE`.
    - Needs the owner to supply the icon artwork, or use the existing `WovenMark`.
    - Batch 8a.

## G. Deferred (brief check)

- [ ] 39. Pant deposit not modelled; `priceDkk` is ex-pant
  - **Verdict:** Confirmed.
  - **Severity:** Low (keep, deferred).
  - **Evidence:** A case-insensitive grep for `pant` or `deposit` in `src` returns nothing.
  - **How verified:** code.
  - **Fix:**
    - Add a `pantDkk` (or category A/B/C) field on Products.
    - Show it separately on the card and product page.
    - Add a pant line in cart, checkout, `createOrder` totals and emails.
    - **Needs the owner:** which products carry which pant class.
    - Touches most of batches 3, 4, 8b and 9, so do it last.

- [ ] 40. No admin roles
  - **Verdict:** Confirmed.
  - **Severity:** Low (keep, while there is one operator).
  - **Evidence:**
    - `Users.ts:3-25` has no `access` and no fields. There is no `src/access/`.
    - All four `/api/admin/*` routes check only `if (!user)`: `export-products:15`, `import-products:29`, `purge-analytics:27`, `sync-blob-media:12`.
  - **How verified:** code.
  - **Fix:**
    - Add a `role` field (`owner` | `staff`) and access functions.
    - Restrict user management and the admin routes to `owner`.
    - Do it before a second account is created. Touches `Users.ts`, which batch 7 also edits, so sequence after it.

- [x] 41. No unit tests for `createOrder`, webhook mapping, the cron, or a 403 regression on `/api/orders`; no CI
  - **Partly addressed alongside batches 1–9**: new spec files for the webhook mapping and apply logic, the transition table, the payment-link claim, `createOrder` (limits, no-overwrite, delivery price), email failure rows, import, promotions/money, the analytics limiter and the test-DB guard; `api.int.spec.ts` now checks anonymous 403s. They were executed here with a small Vitest-compatible shim under `tsx` (Vitest cannot start in this worktree). Batch 10b: `expirePaymentLinks` takes injected Payload, gateway and clock and has its own spec; `.github/workflows/ci.yml` runs typecheck, lint and the unit specs on Node 22. The unit config needs no database (DATABASE_URL forced to an unreachable placeholder); `pnpm test:db` (the 403 spec, moved to `tests/db`) and e2e still refuse without `TEST_DATABASE_URL`. The CI run itself is unverified until pushed: real Vitest cannot start on this machine.
  - **Verdict:** Confirmed.
  - **Severity:** Medium (keep).
  - **Evidence:**
    - There is no `.github/`.
    - The tests present are `order-totals`, `pricing`, `product-visibility`, `order-financial-lock` (helpers only), `analytics-*`, `import-allergens`, `apply-payment-webhook` (stubbed), `apply-email-webhook` (helpers), `api.int` (smoke) and e2e for home and admin login.
    - Nothing references `createOrder`, `expirePaymentLinks` or `/api/orders`.
    - `resolveWebhookStatus` and `verifyWebhookSignature` are not exported (`frisbii.ts:115,157`), so tests must go through `handleWebhook` or export them.
  - **How verified:** code.
  - **Fix:**
    - Write tests alongside batches 1–3, not in one go at the end: mocked-Payload tests for `createOrder` (item 12 limits, item 11 no-overwrite), for `handleWebhook` mapping (item 1) and for the transition table (item 6).
    - Add a 403 test for anonymous `/api/orders` and `/api/customers`.
    - Add a GitHub Actions workflow for lint, typecheck and `test:int` against a test database, after item 18.
    - Note: Vitest cannot start inside `.claude/worktrees` on this machine (path length), so run the tests from a short path.

---

## New observation outside the shortlist

- **Payments may only be authorised, never captured.**
  - `createPaymentLink` (`frisbii.ts:197-209`) does not send `settle`. Frisbii's `createchargesession.md` says `settle` defaults to `false`, and "if not settled immediately an authorization will be performed which can be settled later. Normally this have to be done within 7 days".
  - The code treats `authorized` as paid (`frisbii.ts:37`) and never captures.
  - Unless the owner captures each payment in the Frisbii dashboard, or the account auto-captures, authorisations expire and the money is never collected. An expired authorisation may also arrive as `invoice_cancelled`, which (item 1) would cancel a shipped order.
  - **Owner check:** in the Frisbii dashboard, are paid orders in state `settled` or `authorized`?
  - **Fix if authorised only:** send `settle: true` on the charge session (goods are shipped within days), or add a "capture" step on `paid → shipped`. Batch 1.

---

## Suggested fix order

Batches are grouped so that two batches never edit the same file, except where a sequencing note says otherwise. `src/messages/{ro,da,en}.json` is touched by batches 3, 8b and 9: each adds or renames distinct keys, so run them one after another, not in parallel.

1. **Batch 1: payment webhook, gateway and return path.** Items 1, 5, 7, 14, 16 (webhook part), 20, the amount compare from item 3, and the settle observation.
   - Files:
     - `src/lib/payment/frisbii.ts`, `src/lib/payment/types.ts`
     - `src/lib/orders/apply-payment-webhook.ts`, `src/app/api/webhooks/flatpay/route.ts`
     - `src/lib/orders/cancel-payment-link.ts`, `src/lib/orders/expire-payment-links.ts`
     - `src/lib/orders/verify-payment-return.ts`, `src/app/(frontend)/[locale]/checkout/confirmation/page.tsx`
     - a new collection or column for event ids (registered in `payload.config.ts`, collections list only)
     - tests for the webhook mapping
2. **Batch 2: order admin rules.** Items 2, 3 (lock), 4, 6, 25.
   - Files: `src/collections/Orders.ts`, `src/lib/orders/order-financial-lock.ts`, `src/lib/orders/send-payment-link.ts`, `src/collections/endpoints/*`, `src/components/admin/SendPaymentLinkButton.tsx` and the two cancel buttons, `tests/int/order-financial-lock*`.
   - Can run in parallel with batch 1. Item 2 only *imports* `cancelOrderPaymentSession`.
3. **Batch 3: checkout hardening.** Items 11, 12, 9 (action and form part), 37.
   - Files: `src/lib/orders/create-order.ts`, `src/app/(frontend)/actions/checkout.ts`, `src/components/checkout/CheckoutForm.tsx`, `src/components/cart/CartView.tsx`, messages (`cart.submitOrder`), tests for `createOrder`.
   - Item 9's confirmation-page part follows batch 1.
4. **Batch 4: promotions and money math.** Items 8, 10 (math).
   - Files: `src/lib/storefront.ts` (promotions function only), `src/lib/promotions.ts`, `src/collections/Promotions.ts`, `src/lib/pricing.ts`, `src/lib/orders/order-totals.ts`, matching tests.
   - Leave `create-order.ts` alone: it already prices per request from `getActivePromotions`.
5. **Batch 5a: build, database and test safety.** Items 17, 18, 21, 16 (Blob boot check; Resend as a warning only).
   - Files: `vercel.json`, `scripts/db-push.ts`, `src/payload.config.ts` (pool and Blob block), `vitest.setup.ts`, `playwright.config.ts`, `test.env`, `tests/helpers/seedUser.ts`, `tests/int/api.int.spec.ts`, new `error.tsx` and `global-error.tsx`, `README.md`, `.env.example`.
6. **Batch 5b: email reliability.** Item 19.
   - Files: `src/lib/email/send-order-email.ts`, `src/lib/orders/admin-attention.ts`, the admin attention component, `src/components/admin/OrderEmailActivity.tsx`.
7. **Batch 6: import.** Items 22, 23, 24, and 10's price validation.
   - Files: `src/lib/import-products.ts`, `src/app/api/admin/import-products/route.ts`, `src/components/admin/ProductImportPanel.tsx`, `src/collections/Products.ts`.
8. **Batch 7: headers and abuse controls.** Items 15, 13.
   - Files: `next.config.ts`, `src/collections/Users.ts`, `src/lib/analytics/ingest.ts`, plus a Turnstile widget in `CheckoutForm.tsx` and a check in `create-order.ts`. That last part collides with batch 3, so do it after batch 3.
   - Vercel Firewall rules are dashboard work for the owner.
9. **Batch 8a: document shell and SEO.** Items 31, 32, 34, 38, and the skip link from item 35.
   - Files: `src/middleware.ts`, `src/app/(frontend)/layout.tsx`, `src/app/(frontend)/[locale]/layout.tsx`, the `loading.tsx` files, new `robots.ts`, `sitemap.ts` and `icon.png`, `generateMetadata` in the page files, a sitemap helper in `storefront.ts`.
   - The `storefront.ts` change collides with batch 4, so do it after batch 4.
10. **Batch 8b: components, performance and accessibility.** Items 33, 35 (rest), 36.
    - Files: `ProductCard.tsx`, `AddToCartButton.tsx`, `Footer.tsx`, `Hero.tsx`, `FeaturedCategories.tsx`, `SearchBar.tsx`, `Header.tsx`, `CategoryNav.tsx`, `ShopHeading.tsx`, `shop/layout.tsx`, `theme.css`, `produs/[slug]/page.tsx` line 116.
    - After 8a.
11. **Batch 9: legal and content.** Items 26, 27, 28, 29, 30. Blocked on owner input.
    - Files: `src/globals/Settings.ts`, `Footer.tsx` (after 8b), `contact/page.tsx`, a new terms page and global, `src/lib/email/templates/*`, the privacy page and messages, `src/lib/analytics/purge.ts`, `src/app/api/cron/*`, `AllergenList.tsx`.
    - The shipping rule in `create-order.ts` and the cart and checkout comes after batch 3.
12. **Later:** item 40 (after batch 7), item 39 (last), item 41 (grows with each batch; CI after batch 5a).

Batches 1, 2, 4, 5a, 5b and 6 can be worked on and reviewed independently of one another.

## Needs owner input before fixing

- **Item 1 and the settle observation:**
  - Which Frisbii webhook events are subscribed (is `invoice_failed` or `invoice_cancelled` on?).
  - Whether paid orders sit at `authorized` or `settled` in the Frisbii dashboard.
- **Item 13:** Vercel plan and Firewall access; a Cloudflare Turnstile site key, if wanted.
- **Item 15:** the production domain, to confirm platform headers, and the external domains the CSP must allow.
- **Item 17:**
  - One Vercel build log: does "[db-push] done" or drizzle's "Pulling schema" appear?
  - Agreement to move to migrations, and a Neon branch for previews.
- **Item 18:** a separate test database (Neon branch or local Docker).
- **Item 26:** legal name, address, CVR and a real phone number.
- **Item 27:** terms, withdrawal and complaints text (Danish review advised).
- **Item 28:** shipping prices and rules (minimum order, free-above), pickup address and opening hours, payment-link expiry wording.
- **Item 29:** retention periods for orders and customers, the processor list, controller details.
- **Item 38:** icon artwork.
- **Item 39:** pant class per product.
- **Item 40:** whether a second admin is planned (sets the priority).
- **Side effect:** the stray `order_placed` analytics row this check created. Delete it, or let the 90-day retention remove it.
