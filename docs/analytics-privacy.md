# Analytics — what we collect and why it needs no cookie banner

This is the compliance record for the statistics dashboard at `/admin/statistics`.
It doubles as the source for the public privacy notice and as the Article 30
record of processing. **If you change how the analytics work, change this file in
the same commit** — several of the claims below stop being true with a one-line
edit elsewhere.

---

## 1. The short version

Balkan House measures its own traffic with a first-party, cookieless pipeline
built into the shop. There is no Google Analytics, no Meta pixel, no third-party
script, and no advertising network. Nothing is written to the visitor's device,
so there is nothing to ask consent for.

| | |
|---|---|
| **Controller** | Balkan House (the shop operator) |
| **Processors** | Vercel (hosting), Neon (database, `eu-central-1` / Frankfurt) |
| **Third-party analytics** | None |
| **Cookies / localStorage set** | None |
| **Consent banner required** | No — see §4 |
| **Legal basis** | Art. 6(1)(f) GDPR, legitimate interests — see §5 |
| **Retention** | Raw events 90 days (`ANALYTICS_RETENTION_DAYS`); hashing salts 2 days |
| **Automated decision-making / profiling** | None |
| **Data used for advertising** | Never |

---

## 2. What is stored, per event

One row in `analytics-events` per page view, add-to-cart, or completed order:

| Field | Example | Why |
|---|---|---|
| `visitorHash` | `9f2c…` (32 hex) | Distinguish visitors *within one day* |
| `occurredAt` | timestamp | Time-series and session reconstruction |
| `type` | `pageview` | Which interaction |
| `path` | `/produs/BH-1234` | Which page — **locale prefix split off, query string discarded** |
| `pageType` | `product` | Grouping for the funnel |
| `locale` | `ro` | Which language the shop was used in |
| `product` | FK → products | "Hot products" |
| `durationMs` | `43210` | Visible time on the page |
| `referrerHost` | `google.com` | Where traffic comes from — **host only** |
| `country` | `DK` | Coarse geography |
| `deviceType` | `mobile` | Layout priorities |

### What is deliberately **not** stored

- **IP address.** Used only as hash input, inside the request, then discarded.
  It is never written to a column and never logged.
- **User-Agent string.** Bucketed to `mobile`/`tablet`/`desktop` and thrown away.
  The raw string is a strong fingerprinting vector.
- **Query strings.** Stripped before storage — this is where personal data
  leaks into analytics (`?order=…`, search terms, tokens pasted into URLs).
- **Full referrer URLs.** Only the host; a referring path can itself be personal.
- **City or region.** Country only.
- **Any link between a visitor and a customer, order, email or account.** The
  `order_placed` event carries no order number — only "a visit ended in a sale".

---

## 3. Why the visitor hash is not a persistent identifier

```
visitorHash = sha256(dailySalt + IP + userAgent + siteHost)   → first 128 bits
```

The salt is 32 random bytes, generated per UTC day, stored in `analytics-salts`,
and **deleted after two days** by the purge (§8).

That deletion is the entire privacy guarantee, and it is worth being precise
about what it buys:

- While the salt exists, someone holding the database *and* a suspect's IP could
  recompute the hash and confirm that person visited. This is why salts are
  access-denied in Payload and never exposed through the API.
- Once the salt is deleted, that is impossible for anyone — including us,
  including an attacker with a full database dump. The remaining rows are
  irreversibly anonymised with respect to the individual.
- Because tomorrow's salt is different, **the same person cannot be linked
  across two days**. There is no profile, no visitor history, no cohort.

This is the construction used by Plausible and Fathom, and it is what EU
supervisory authorities have in mind when they describe audience measurement
that does not require consent.

> ⚠️ **If salts stop being deleted, this section becomes false.** Old salts
> accumulating turns the hashes back into re-identifiable pseudonyms. This is
> why the deletion is wired to salt rotation itself (§8) rather than to anything
> a person has to remember to do.

---

## 4. Why there is no cookie banner

The consent obligation for analytics comes from **Article 5(3) of the ePrivacy
Directive** (implemented in Denmark by the *Cookiebekendtgørelsen*), not from the
GDPR. It is triggered by *storing information on, or gaining access to
information stored in, a user's terminal equipment*.

This pipeline does neither:

- no cookies are set;
- no `localStorage`, `sessionStorage` or IndexedDB is written **by the analytics**;
- no device fingerprint is read or assembled — the IP and User-Agent arrive in the
  HTTP request that the visitor's browser sends anyway, are used transiently, and
  are not read back from the device;
- the per-pageview `viewId` lives in a React ref in page memory and disappears on
  reload.

Because Article 5(3) is not engaged, consent is not required, and the shop stays
banner-free. Guidance from the EDPB (Opinion 5/2019 on the interplay of ePrivacy
and GDPR) and the exemption criteria published by CNIL for *mesure d'audience*
point the same way: first-party, aggregate-only, no cross-site tracking, no data
sharing, strictly limited retention.

**The cart's `localStorage`** is a separate matter and remains lawful without
consent: it stores what the shopper put in their basket, which is *strictly
necessary* to provide the service they explicitly requested (the Art. 5(3)
exemption). It is not analytics and is never read by this pipeline.

### The line not to cross

Any of the following would create a consent obligation and a banner:

- setting a cookie or writing to browser storage for measurement;
- making the visitor id survive more than 24 hours;
- adding any third-party script, tag manager, pixel or embedded map/video that
  sets its own cookies;
- joining analytics rows to customer, order or email records;
- using the data for advertising, retargeting or lookalike audiences.

---

## 5. Legal basis and the balancing test

Pseudonymous data is still personal data while it can be linked to an
individual, so the processing is run under **Art. 6(1)(f) — legitimate
interests**, with the balancing test recorded here:

- **Legitimate interest.** Knowing which products and pages customers look at,
  and where the checkout loses them, is a core operating need for a shop. Without
  it the catalogue and the checkout can only be changed on guesswork.
- **Necessity.** The processing is the minimum that answers those questions:
  aggregate counts, no identifiers that persist beyond a day, no third parties,
  no profiles. A less intrusive method (e.g. server log analysis) would store
  *more* — raw IPs — not less.
- **Balance.** The impact on the visitor is close to nil: nothing is stored on
  their device, they cannot be singled out after 48 hours, they are not profiled,
  targeted or shared. Against that, a reasonable customer would expect a shop to
  know which of its pages are popular. Opt-out signals (`Sec-GPC`, `DNT`) are
  honoured anyway, before any hashing takes place.

Legitimate interest is **not** used for anything else here: order and customer
data are processed on the contract basis, marketing email on consent.

---

## 6. Data subject rights

Visitors have the usual rights. Two practical notes, both honest rather than
convenient:

- **Access / erasure of analytics rows is normally impossible, and that is the
  point.** We cannot connect a person to their rows without their IP *and* the
  day's salt, and the salt is gone after two days. This is **Article 11** — a
  controller not in a position to identify a data subject is not required to
  acquire extra data solely to comply. Do not offer to "look someone up" in the
  analytics; doing so would mean building the re-identification capability this
  design removes.
- **Objection is honoured automatically.** Enable Global Privacy Control, or
  `DNT`, and the browser sends nothing; the server also drops such requests
  before hashing. No account or request is needed.
- **Order-based metrics are different.** The "do customers come back" panel reads
  the orders table, which *is* identifiable and is covered by the shop's existing
  customer-data handling, retention and erasure procedures.

---

## 7. The other EU digital rules, briefly

- **ePrivacy Directive (the "cookie law")** — the binding one here; §4 covers it.
- **GDPR** — §2, §5, §6. Storage limitation is enforced in code by the purge
  (§8); data minimisation by `src/lib/analytics/request.ts`.
- **Digital Services Act (DSA)** — Balkan House is a trader's own shop, not an
  intermediary platform, so the bulk of the DSA does not apply. Two provisions
  are worth respecting regardless, and this design already does: **no dark
  patterns** (Art. 25) — the analytics have no UI to manipulate, and there is no
  fake-urgency or pre-ticked anything; and **no profiling-based advertising**,
  including the absolute ban on profiling minors (Art. 28) — nothing here
  profiles, and none of it feeds advertising.
- **Data Act** — concerns connected products and cloud switching; not applicable.
- **Digital Markets Act** — gatekeepers only; not applicable.
- **European Accessibility Act** (in force June 2025, and it *does* cover
  e-commerce) — relevant to the dashboard as a piece of UI. Every chart on the
  dashboard is backed by a table view, no information is conveyed by colour
  alone, and the chart palette is validated for contrast and colour-vision
  deficiency rather than eyeballed.

---

## 8. Operating it

### Environment

| Variable | Default | Purpose |
|---|---|---|
| `ANALYTICS_RETENTION_DAYS` | `90` | Raw event retention. Clamped to 1–365. |

**No external scheduler and no new secret is needed.** This is deliberate: the
retention rule is a compliance control, and one that depends on a third-party
cron account staying configured is one failed renewal away from quietly lapsing.

### How the purge runs

Two triggers, and only the first one matters for compliance:

**1. Automatically, on salt rotation.** The first visitor of a new UTC day mints
that day's salt, and minting it is what drops the older ones — the two events are
the same code path (`lib/analytics/visitor-hash.ts`), so they cannot drift apart.
The same pass clears events past the retention window. It runs at most once a
day, after the response, so no visitor ever waits on a `DELETE`.

Self-scheduling this way has one honest limitation: **if the shop gets no traffic
at all, the purge does not run either.** Nothing new is being collected in that
case, but already-expired rows sit until the next visit or the next manual purge.
For a live shop this is a non-issue; for one that is offline for months, press the
button when it comes back.

**2. Manually, from the dashboard.** The *Data retention* panel at the bottom of
`/admin/statistics` shows how many events are stored, the oldest one, how many are
past the window, and how many hashing secrets are held. The button deletes exactly
those, behind a confirmation, and reports what it removed. It is backed by
`POST /api/admin/purge-analytics`, which requires a signed-in admin.

The button can only ever delete data that is already past its retention window, so
a mistaken click cannot destroy live analytics.

### Data residency — one thing to check

The database is Neon in `eu-central-1` (Frankfurt), so **stored** analytics data
stays in the EU. Vercel serverless functions, however, run in the project's
configured region, which defaults to `iad1` (Washington DC) unless set. That
would mean the hashing step — the only moment an IP is in memory — happens in the
US, a transfer that needs a documented basis even though nothing is stored there.

To keep the whole path in the EU, pin the region in `vercel.json`:

```json
{ "regions": ["fra1"] }
```

This is a deployment decision with latency implications for the whole site, so it
is called out here rather than applied silently. Check the project's current
region in Vercel → Settings → Functions before deciding.

---

## 9. Where the code lives

| Concern | File |
|---|---|
| Vocabulary, retention policy, session gap | `src/lib/analytics/contracts.ts` |
| Salt rotation and hashing | `src/lib/analytics/visitor-hash.ts` |
| Data minimisation (what is thrown away) | `src/lib/analytics/request.ts` |
| Validation, bot/opt-out filtering, writes | `src/lib/analytics/ingest.ts` |
| Browser beacon (stores nothing on device) | `src/lib/analytics/client.ts`, `src/components/analytics/` |
| Dashboard queries | `src/lib/analytics/queries.ts` |
| Retention enforcement | `src/lib/analytics/purge.ts` (auto on salt rotation + dashboard button) |
| Storage schema | `src/collections/AnalyticsEvents.ts`, `src/collections/AnalyticsSalts.ts` |
| Public notice | `/[locale]/confidentialitate` |
| Tests for the minimisation rules | `tests/int/analytics-request.int.spec.ts` |

---

## 10. A trap worth knowing about

Payload does **not** apply its admin auth redirect to custom admin views. Its
`isCustomAdminView` helper exempts every route registered under
`admin.components.views` — the docstring says it only matches views marked
`public: true`, but the implementation ignores any such flag and matches on path
alone.

The practical effect: a custom view is served to anonymous visitors unless it
checks for itself. `StatisticsView` therefore verifies `req.user` and
`permissions.canAccessAdmin` and redirects to the login page before rendering
anything.

**Any future custom admin view in this project needs the same guard.** Verify it
the same way it was verified here: load the route in a browser with no session
and confirm you land on `/admin/login`, rather than assuming the panel is behind
a login because the rest of it is.
