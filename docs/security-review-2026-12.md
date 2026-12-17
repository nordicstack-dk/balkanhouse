# Production security review — December 2026

Branch `claude/production-security-review-9704ec`. It builds on the earlier audit-fix branch `claude/audit-fixes-755de7` (commit `201d5e5`), so merging this branch brings both. Nothing has been pushed or deployed. Nothing touched production: every test, build and agent used a local Postgres and a `.env` with no live keys.

## Read this first: before you deploy

1. **Check production for a seeded admin.** If `pnpm seed:admin` was ever run with the production `.env`, an account `admin@balkanhouse.local` exists with a trivial password. Delete it if present and look over the other admin accounts. The script is now rewritten and cannot do this again.
2. **Apply the schema** with the interactive `pnpm db:push` against production, then `pnpm db:check`, then `pnpm setup:search` (the push drops the search index, which this recreates; search works without it, only slower). Besides the audit-fix columns listed in `docs/audit-2026-12-fix-report.md`, Payload 3.97 adds:
   - `users.reset_password_requested_at` (timestamptz, nullable);
   - btree indexes `*_locales_parent_id_idx` on `about_locales`, `categories_locales`, `contact_locales`, `faq_locales`, `products_locales`.
   All additive. Until applied, the Vercel build stops at `db:check`, which is safe.
3. **Vercel settings.**
   - Node.js version **22.x or 24.x** (Payload 3.97 requires `^22.23.5 || ^24.22.3`).
   - `PAYLOAD_SECRET` must be at least 32 random characters in Production and Preview, and not the `.env.example` placeholder. The build now fails otherwise. Changing it logs every admin out.
   - `NEXT_PUBLIC_SERVER_URL` must be set (Production and Preview, build and runtime) to the domain you use for the admin. The admin only accepts its cookie from that host, its www/non-www twin and the Vercel-provided URLs.
   - **Vercel BotID on checkout** needs two project settings, both on by default: OIDC (Settings → Security) and "Automatically expose System Environment Variables". Optionally turn on BotID Deep Analysis under Firewall → Rules (paid feature). After deploying, place one test order to confirm checkout still works; if real customers are ever refused, set `BOTID_DISABLED=1` and redeploy.
   - Optional: `BLOB_PUBLIC_HOST` set to your Blob store host (the host part of any product image URL, like `abcd1234.public.blob.vercel-storage.com`). Product images and the CSP then accept only your store instead of every Vercel Blob store. If it is unset, images still work as before.

## What was found

Four specialists audited in parallel: access control, input handling, dependencies and secrets, and a live pentest against the app running locally. An independent reviewer then checked the merged fixes. Reports are kept outside the repo; findings are summarised here.

| Severity | Finding | Status |
|---|---|---|
| Critical | Payload 3.86 SQL injection (GHSA-v49j-62m6-pgrr), reachable anonymously through the public `/api/media` filters | Fixed: Payload 3.97.0 |
| High | Next.js 15.3.9 end of line, 35 advisories incl. unauthenticated Server Action and RSC DoS | Fixed: Next 16.5.2 |
| High | `scripts/seed-admin.ts` created or reset a fixed admin with a hard-coded trivial password against the `.env` database | Fixed: rewritten with guards |
| Medium | Checkout name/address fields allowed links and phone numbers in the shop's branded "order received" email to any address | Fixed (second iteration after review) |
| Medium | Shop search `?q=` unbounded (DB load) and a repeated `q` gave 500 | Fixed |
| Medium | SheetJS `xlsx` 0.18.5 (prototype pollution, ReDoS) in the admin import | Fixed: vendored official 0.20.3 |
| Medium | sharp 0.34.2 bundled vulnerable image libraries | Fixed: 0.35.6 |
| Medium | Media accepted any file type and size | Fixed: jpeg/png/webp/avif/gif, 10 MB |
| Medium | Vulnerable transitive packages | Fixed with pnpm overrides |
| Low | Confirmation page echoed attacker text via a repeated `?order=` | Fixed |
| Low | Order numbers used `Math.random` | Fixed: `crypto.randomInt`, same format |
| Low | Admin password minimum was 3 characters; lockout 5 tries / 10 min | Fixed: 12 characters; 10 tries / 5 min |
| Low | No Payload CSRF allowlist: admin cookie accepted from any origin | Fixed |
| Low | Access control implicit on most collections, tested on 2 of 11 | Fixed: explicit on all, full test matrix |
| Low | Weak `PAYLOAD_SECRET` not detected | Fixed: fails the build and the server start |
| Low | Admin API routes returned raw error messages | Fixed: generic message plus error id |
| Low | Anyone could forge "order placed" statistics | Fixed: recorded server-side at order creation |
| Low | Webhook dedupe used an unsigned field; null body gave 500 | Fixed |
| Low | `.gitignore`, Docker and CI hygiene | Fixed |
| Low | Image optimiser and CSP allowed every Vercel Blob store (open image proxy) | Fixed in follow-up: `BLOB_PUBLIC_HOST` pins your store |
| Low | Build-script policy had placeholder values; npm-only `.npmrc`; CI had no dependency audit | Fixed in follow-up: explicit booleans, `.npmrc` removed, CI fails on critical advisories |
| Info | Admin panel logged the customer payment link to the browser console | Fixed in follow-up |

Confirmed fine by live testing and code reading: anonymous REST is refused everywhere except the media list, GraphQL is off, checkout ignores client prices and hidden products, both webhooks and the cron job refuse missing or wrong secrets in production, no Host-header injection, no CORS reflection, secure cookie flags, and the git history contains no committed secrets.

## Verification of the final branch

All run on the merged branch in a short-path worktree against local Postgres:

| Check | Result |
|---|---|
| Typecheck | passes |
| Lint | 0 errors, 4 warnings (new React Compiler rules on existing admin and cart components) |
| Unit tests | 437 / 437 after the follow-ups (192 before this review) |
| Database tests | 24 / 24 (2 before) |
| End-to-end tests | 19 / 19 after the follow-ups (could not run at all before) |
| Production build | passes |
| `pnpm audit --prod` | 3 advisories (153 before, 8 critical) |

Before the second round of fixes, a local production server was also smoke-tested: pages, 404s, security headers, anonymous 403s, the password policy, the cross-origin cookie refusal, and PNG accepted / SVG refused.

The end-to-end suite needed repairs to run at all: the database guard refused Playwright workers, the admin seed could not import the Payload config inside Playwright, and selectors came from the Payload template. It also gained a check that the Statistics view stays closed without a session. Set `PLAYWRIGHT_CHANNEL=chrome` on machines where Playwright's own Chromium does not start.

A follow-up added `tests/e2e/storefront.e2e.spec.ts`: nine customer flows in a real browser against products seeded per run (and removed afterwards) in the test database. They cover the language redirect, search (diacritics, hidden products), sold-out and hidden product pages, the language switcher, the cart across a reload, a checkout refused for a link in the name, a full pickup order through to the confirmation page with the masked email, and the confirmation page refusing unknown or malformed order numbers. A second follow-up added `tests/e2e/orders.e2e.spec.ts`: home delivery with the delivery price, free delivery above the threshold, a promotion lowering the price in the shop and the order, a price changed while in the cart (charged at the new price, customer told), and the owner sending a payment link in the admin through to the customer paying and the order turning paid. Payments go to a local stand-in for the Frisbii API (`tests/helpers/frisbii-mock.mjs`, port 3999); `playwright.config.ts` points the dev server at it with a dummy key and blanks the Resend key, so e2e runs never reach Frisbii or send email. Settings and promotions are changed through the app's REST API as a throwaway admin so the storefront caches clear, and are restored afterwards. The whole e2e suite (19 tests) passed three runs in a row and left the test database clean.

## Remaining risks and decisions for you

- **Remaining advisories.** happy-dom (2 high) sits behind Lexical's HTML-to-rich-text conversion, which the app never calls; the fix needs a major Lexical does not accept yet. esbuild (moderate) is dev-only under drizzle-kit. The vendored SheetJS is invisible to `pnpm audit`, so watch its advisories by hand.
- **Needs WAF rules (your Vercel account):**
  - per-IP rate limit on `POST /api/users/login`, `/api/users/forgot-password`, `/api/users/reset-password` (lockout can still be abused to keep the owner out);
  - per-IP rate limit on the checkout Server Action, `/api/analytics/collect` and `/*/checkout/confirmation`.
- **Checkout validation choices.** Names reject digits, `@`, links, `&` and brackets. Street and city reject links, `:` and runs of 8+ digits. A text with no link and no digits can still pass. Vercel BotID now refuses automated checkouts (follow-up); a per-recipient email limit would close the rest. BotID cannot be tested off Vercel: locally the check is skipped, and if BotID itself errors the order goes through and the error is logged.
- **Lockout values** of 10 attempts / 5 minutes need your OK.
- **Media list** stays public (`/api/media`), as before.
- **Preview deployments.** Give them their own Neon branch and secrets, and keep Deployment Protection on; an empty preview database lets anyone register the first admin.
- **Dockerfile / docker-compose** were modernised (Node 24, non-root, Postgres) but are not used on Vercel; keep or delete them. The Dockerfile also needs `output: 'standalone'` in `next.config.ts` if you ever self-host.
- **`AGENTS.md`.** Next 16's dev server writes this file into the project by itself. It was not committed; decide whether to commit or ignore it.
- **Admin password reset email** never arrives because Payload has no email adapter configured; it needs the verified Resend sender.
- **`middleware.ts` → `proxy.ts`** is done (follow-up): same locale routing, now on the Node.js runtime. Checked with a build, a production smoke test of the locale redirects and the e2e suite.

## How to rerun the suites locally

The main `.env` is production, so tests refuse it. A setup that works on this machine without Docker:

- `node C:\bhpg\start.mjs` starts a local Postgres (`embedded-postgres`) on port 54329. Test databases must be UTF-8; on Windows the cluster default is WIN1252, which cannot store Romanian letters, so the script creates them as UTF-8.
- Copy `C:\bhpg\test.env.local` into the checkout; it points `TEST_DATABASE_URL` at that database.
- Run Vitest from a short path such as `C:\bhqa`; it does not start under `.claude\worktrees` because of Windows path length.
- For e2e, put `C:\bhpg\bin` (a pnpm shim) on PATH and set `PLAYWRIGHT_CHANNEL=chrome`.
