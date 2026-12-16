# Balkan House

E-shop foundation: [Payload CMS](https://payloadcms.com) v3 + [Next.js](https://nextjs.org) + [Neon](https://neon.tech) Postgres.

## Prerequisites

- Node.js 20.9+ (LTS recommended)
- [pnpm](https://pnpm.io) 9+ (`corepack enable` or `npm i -g pnpm`)

## Setup

1. Copy environment template:
   ```bash
   cp .env.example .env
   ```
   On Windows (PowerShell): `Copy-Item .env.example .env`

2. In **`.env`** (not `.env.example`), set:
   - `DATABASE_URL` — your Neon Postgres connection string (with `?sslmode=verify-full`). On Vercel use the **pooled** endpoint (host contains `-pooler`); see `.env.example`.
   - `PAYLOAD_SECRET` — a long random string (32+ characters)
   - `NEXT_PUBLIC_SERVER_URL` — `http://localhost:3000` for local dev

3. Install dependencies and start dev:
   ```bash
   pnpm install
   pnpm dev
   ```

4. Open [http://localhost:3000](http://localhost:3000) and create your first admin user at `/admin`.

## Database schema (no migrations yet)

The schema reaches the database only through Payload's development push. There
are no migration files yet.

- `pnpm db:check` — read-only. Fails (exit 1) if the database in `DATABASE_URL`
  lacks any table or column the code needs. Vercel runs it before every build
  (`vercel.json`), so a deploy whose schema was not applied fails the build
  instead of erroring at runtime.
- `pnpm db:push` — applies the schema to the database in `DATABASE_URL`. Run it
  deliberately from an interactive terminal (drizzle may ask about data loss or
  renames). It refuses to run on Vercel/CI, with `NODE_ENV=production` or with
  `PAYLOAD_DISABLE_DB_PUSH=true`, verifies every column afterwards and fails on
  a 10-minute timeout.
- Any `pnpm dev` without `PAYLOAD_DISABLE_DB_PUSH=true` also pushes the schema to
  the database in `.env`. Set it when `.env` points at production.

Recommended next step: move to `payload migrate:create` + `prodMigrations`, run
against production deliberately, with a Neon branch for previews (see
`docs/audit-2026-12-fix-report.md`).

Set a server-side query limit once on the database role (the pooler rejects it
as a connection option): `ALTER ROLE <app_role> SET statement_timeout = '8s';`

## Tests

Tests never use `DATABASE_URL` from `.env` (that is production). Put a
dedicated test database (a Neon branch or local Docker) in `test.env.local`
(git-ignored):

```
TEST_DATABASE_URL=postgresql://...
# optional: push the schema to the TEST database
TEST_DATABASE_PUSH=true
```

- `pnpm test:int` — unit specs (`tests/int`, mocked Payload). No database
  needed: the run points `DATABASE_URL` at an unreachable placeholder. CI
  (`.github/workflows/ci.yml`) runs typecheck, lint and these.
- `pnpm test:db` (`tests/db`) and `pnpm test:e2e` refuse to start without
  `TEST_DATABASE_URL`, or when it names the same database as `.env`. The e2e
  admin user gets a random password per run.

## Stack notes

- Database: `@payloadcms/db-postgres` (Neon-compatible)
- Locales: Romanian (default), Danish, English
- Collections: Users, Media
