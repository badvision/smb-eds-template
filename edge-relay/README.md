# Edge Relay

Shared, provider-hosted **Cloudflare Worker** for the EDS template. It is the
single write/action endpoint that the `smart-form` and `interactive-tool`
blocks (from *any* EDS site in the portfolio) POST to when a visitor submits a
form or a tool result. It verifies the submission, logs the lead, and routes
delivery — safely, as a multi-tenant shared endpoint.

## What it does (per `POST /submit`)

1. **Resolves the destination server-side** (anti-open-relay, see below).
2. **Verifies Turnstile** when `TURNSTILE_SECRET_KEY` is set (skipped in dev mode).
3. **Logs the lead** to D1 (`leads` table, prepared statement).
4. **Routes delivery**: the block's bound `webhookUrl` first (a `webhookUrl` that
   points at the relay itself is the runbook §4 per-form relay target — the lead is
   logged only, never re-POSTed), else a Resend email to the block's bound
   `notifyEmail`, else the D1 row only.

## `/submit` request/response contract

This matches exactly what the `smart-form` block sends.

**Request** — `POST https://<worker>.workers.dev/submit` (also accepts `POST /`)

```json
{
  "wiringUrl": "https://main--clinic--yourorg.aem.live/config/wiring.json",
  "blockId": "smart-form#1",
  "data": { "name": "Jane Doe", "phone": "555-0100", "provider_name": "Dr. Smith" },
  "turnstileToken": "<cf-turnstile-response-token>",
  "site": "clinic"
}
```

| Field | Meaning |
|---|---|
| `wiringUrl` | **Required.** The site's own same-origin published wiring.json (`https://…/config/wiring.json`). The relay validates it is an EDS host: `https:` protocol, hostname ending in `.aem.live` or `.aem.page`, path `/config/wiring.json` — else `400 invalid wiringUrl`. |
| `blockId` | **Required.** The block instance id (e.g. `smart-form#1`); used to look up the binding row in that wiring.json. |
| `data` | The submitted field values, nested under `data` (object of the form's fields). |
| `turnstileToken` | Optional. Cloudflare Turnstile response token from the embedded widget (present when Turnstile is used). |
| `site` | Optional, for logging/D1. The relay derives it from the `wiringUrl` hostname (strips `{ref}--` and `--{org}`) when absent. |
| `email` | The visitor's own email — **accepted but ignored by the relay** (anti-open-relay). |

**Responses**

| Status | Body | When |
|---|---|---|
| `200` | `{ "ok": true, "id": 42, "routed": "d1\|d1+email\|d1+webhook", "confirmationMessage": "…" }` | Success. `routed` reports which path delivered the lead (`d1` = logged only). `confirmationMessage` (when the site bound one in wiring.json) is passed through so `smart-form` can render its inline confirmation. |
| `400` | `{ "ok": false, "error": "missing wiringUrl or blockId" }` (or `invalid wiringUrl`, `invalid json body`) | Malformed/missing request fields, or a `wiringUrl` that is not a published EDS `wiring.json` URL. |
| `403` | `{ "ok": false, "error": "unauthorized destination" }` | Site's wiring.json unreachable, or no binding row for `blockId`, or the row has neither `notifyEmail` nor `webhookUrl`. |
| `403` | `{ "ok": false, "error": "turnstile failed" }` | Turnstile verification failed (or token missing while a secret is configured). |
| `405` | `{ "ok": false, "error": "method not allowed (POST /submit)" }` | Non-POST or unknown path. |
| `413` | `{ "ok": false, "error": "body too large" }` | Body > 1 MB. |
| `500` | `{ "ok": false, "error": "failed to log lead: …" }` | D1 insert failure / missing `LEADS_DB` binding. |
| `502` | `{ "ok": false, "error": "webhook delivery failed …" }` (or `email delivery failed …`) | The bound webhook / Resend call returned non-2xx. |

All responses carry `Access-Control-Allow-Origin: *` and `OPTIONS /submit` answers
the CORS preflight (204), so the browser `smart-form` block can POST here
cross-origin (site origin → `workers.dev`).

## Anti-open-relay design (load-bearing)

A shared relay must never let a caller choose where a lead is delivered. If
the relay trusted the client payload, a spammer could POST `{ email:
"victim@anywhere.com" }` (or a webhook pointing at their own server) and turn
the provider's endpoint into an open relay / exfiltration channel.

Instead:

- The relay **ignores the request body's `email` entirely**.
- It validates the request's `wiringUrl` is a published EDS host URL
  (`https:`, hostname ending in `.aem.live` or `.aem.page`, path
  `/config/wiring.json`) and fetches **that** wiring.json (the standard
  Helix multi-sheet envelope with a `bindings` sheet) **server-side**.
- It finds the binding row whose `blockId` matches and uses **that row's**
  `notifyEmail` / `webhookUrl` as the destination. A submission is authorized
  only if the *site itself* bound a destination to that block.
- Anything else — unfetchable site, missing row, row with no destination —
  fails closed with `403 unauthorized destination`.

This is what makes the relay safe to share across the whole EDS tenant
portfolio (plan, Open Question #1 / Gate 2 *Production Leak Immunity*).
Turnstile (when a secret is set) adds bot resistance on top of the destination
guarantee.

## Files

| File | Purpose |
|---|---|
| `index.js` | The Worker (ES module, `export default { fetch }`). |
| `wrangler.toml` | Worker config: D1 binding + secret notes. |
| `schema.sql` | D1 schema for the `leads` table. |

## Deploy (run as a human, with `wrangler` and credentials)

```bash
cd smb-eds-template/edge-relay

# 1. Authenticate
npx wrangler login

# 2. Create the D1 database (note the emitted database_id)
npx wrangler d1 create leads-db
#    → paste the database_id into wrangler.toml ([[d1_databases]].database_id)

# 3. Apply the schema
npx wrangler d1 execute leads-db --file schema.sql

# 4. Set secrets (never in the repo)
npx wrangler secret put RESEND_API_KEY          # e.g. re_xxx
npx wrangler secret put RESEND_FROM             # e.g. "EDS Relay <noreply@yourdomain.com>"
npx wrangler secret put TURNSTILE_SECRET_KEY    # from the Turnstile dashboard

# 5. Deploy
npx wrangler deploy
```

The resulting Worker URL (e.g. `https://edge-relay.<account>.workers.dev`) is
what the template's `smart-form` block uses as its **relay target**. Point the
`smart-form` block's relay/webhook config at that URL; the block then only
needs to supply `wiringUrl`, `blockId`, `data`, and the Turnstile token — the
relay decides where the lead goes.

## Capacity (non-SLA)

Free/low-cost tiers: Workers 100K req/day, D1 100K writes/day, Turnstile,
Resend 3K emails/mo. These are **scoped capacity, not an SLA** (plan,
*Non-SLA Capacity Honesty*).
