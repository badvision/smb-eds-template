# AGENTS.md — operating manual for `smb-eds-template`

How to use, configure, and extend this EDS + Document Authoring template — written for a human operator or a coding agent working this repo. Facts below were read from the code, not guessed; where something is a human gate (credentials, installs), it is called out explicitly.

---

## 1. What this repo is

- **`smb-eds-template`** — a Day-0 code template for building **data-driven EDS (Edge Delivery Services) sites for SMBs**: clinic/professional directories, service finders, document hubs, interactive calculators. GitHub: **`badvision/smb-eds-template`**.
- **Live preview:** `https://main--smb-eds-template--badvision.aem.page` (EDS preview hosts are `.aem.page`, not `.hlx.page`). Published site (once opted in) would be `.aem.live`.
- Ships a **dynamic block kit** (`search-filter`, `records-list`, `smart-form`, `doc-library`, `interactive-tool`, `consent-embed`), a ~3 KB reactive runtime (`scripts/block-bus.js`), client-side block instantiation from `content/config/wiring.json`, and a browser-based **Visual Wiring Studio** (Sidekick v7 plugins) so a non-technical site owner can bind DA Sheets to blocks and connect blocks to each other without touching Git.
- **Day-0 vs Day-1:** this repo is provisioned once (push to GitHub → connect via AEM Code Sync → DA workspace). After that, pages, data sheets, and block wiring are authored in the browser in `da.live` — zero Git commits (the "Zero-Git" acceptance test in `docs/day1-acceptance-runbook.md` §5).
- Companion docs: `README.md` (overview + file layout), `docs/day1-acceptance-runbook.md` (onboarding + acceptance checklist + the content-404 troubleshooting), `docs/sidekick-config.md` (Sidekick plugin records + hlx5/hlx6 endpoint contracts), `edge-relay/README.md` (form-delivery Worker).

### Commit history shape (`git log --oneline`, oldest → newest)

`scaffold` → `Phase A: reactive core + Sidekick Visual Wiring Studio` → `Phase B+C: dynamic blocks (P1/P3/P5/P7) + shared Edge Relay` → runbook docs → Code Sync resync nudges → `instantiateFromWiring` (client-side instantiation, option #2) → EDS appear-bootstrap fix → design-system rewrite (`styles/blocks.css`) → config-driven smart-form fields → floating **Wire Blocks** control. Current tip: `426b6da feat(wiring): floating Wire Blocks control…`.

---

## 2. Block inventory

Every block module exports:

- `wiringPorts = { inputs: [...], outputs: [...] }` — its typed port manifest.
- `decorate(block, id)` — async; registers with `window.hlx.blockBus`, then renders from its binding row (via `bus.onBinding`) and reacts to input ports (via `bus.on`).

Block instance ids are `<block-name>-<n>` (1-based); `decorate` stamps `data-wiring-block-id` through the bus registration. Per-block CSS lives in **`styles/blocks.css`**, not the block's own `.css` file — wiring-instantiated blocks import only the JS module, so per-block CSS is never auto-loaded (this is documented at the top of `styles/blocks.css`).

### `search-filter` (P2)

- **What:** keyword search box + auto-derived facet pill groups from a data sheet; the page's **state owner**.
- **Ports:** emits `filterState` `{ q, facets: {col: [values]}, sort }` · consumes nothing.
- **Binding config:** `dataSource` (sheet JSON, rows used to derive facet values), `facetColumns` (comma-separated sheet columns → one `<fieldset>` per column).
- **Renders:** `.block.search-filter` > `label` > `input[type="search"]` (150 ms debounce) + one `fieldset`/`legend` per facet column with `button.facet-btn[data-facet][data-value]` toggling `aria-pressed`. **Known nit:** facet legends show the raw column name (e.g. `accepting_new`), not a human label.
- Emits are URL-synced by the wire's `urlSync` (see §3); on load, `block-bus` re-hydrates `filterState` from the query string so shared `?q=…&specialty=…` links restore the view.

```json
{ "page": "/providers", "blockId": "search-filter-1",
  "dataSource": "/data/providers.json", "facetColumns": "specialty,location,accepting_new" }
```

### `records-list` (P6)

- **What:** renders records from a DA Sheet as cards or a table; reactively filtered by `filterState`; emits the clicked record.
- **Ports:** consumes `filterState` · emits `selectedItem` `{ id, title, record }` on the row's "View" button.
- **Binding config:** `dataSource`, `layout` (`"cards"` (default) | anything else → table).
- **Filtering:** `q` matches `row.name` (case-insensitive); each facet column keeps rows whose value is in the selected array.
- **Renders:** `.block.records-list` > `p.count` ("N results"), `p.empty-state` when zero, then `div.cards > article.card` (`h3` name, `p.meta` = `specialty · location`, `p.bio`, `button.cta`) **or** a `table` with fixed columns `name, specialty, location, phone, accepting_new` + a CTA column. (Both layouts are hard-coded to the providers schema — a new data shape needs block changes.)

```json
{ "page": "/providers", "blockId": "records-list-1",
  "dataSource": "/data/providers.json", "layout": "cards", "facetColumns": "" }
```

### `smart-form` (P1)

- **What:** config-driven inquiry form with inline validation, Turnstile option, relay POST, and inline confirmation.
- **Ports:** consumes `prefill` (object of field values — sets matching `[name]` inputs) · emits `submitted` (`{status:'ok'}` | `{status:'error', message}`).
- **Binding config:**
  - `fields` — array `{ name, label, type, required, placeholder?, options? }`; types `text|email|tel|textarea|select|checkbox`, plus `type:"submit"` for the button label. `options` for selects: array or `"a|b|c"`. Authored via the Wiring Studio Fields editor (`createFieldsEditor`).
  - Fallback when `fields` is absent/empty: a legacy DA Sheet at `dataSource` (`:type: "sheet"`, rows with `required: "yes"/"no"`, pipe-separated `options`) — see `content/data/appointment.json`.
  - `webhookUrl` — POST target (falls back to `window.hlx.relayUrl`); `notifyEmail` — relay delivery recipient; `spamProtection: "turnstile"` + `turnstileSitekey` — mounts a `.cf-turnstile` widget (host page must load the Turnstile script, e.g. in `head.html`); `confirmationMessage` — inline thank-you.
- **Submit:** POSTs the canonical relay body to `webhookUrl || window.hlx.relayUrl`; with no target it fails inline ("not configured yet") and emits `submitted` error:

```json
{ "wiringUrl": "https://<origin>/config/wiring.json", "blockId": "smart-form-1",
  "data": { "<field>": "<value>", "…": "…" }, "turnstileToken": "", "email": "<notifyEmail>" }
```

  The relay (`edge-relay/`) **ignores** `email` and resolves the real destination server-side from the site's published wiring.json (anti-open-relay).
- **Renders:** `.block.smart-form` > `form` > `p.field` wrappers (label + control), optional `.cf-turnstile`, `p.smart-form-status[role="status"][aria-live="polite"]`.

```json
{ "page": "/providers", "blockId": "smart-form-1",
  "dataSource": "/data/appointment.json",
  "fields": [
    { "name": "provider_name", "label": "Provider", "type": "text", "required": false },
    { "name": "full_name", "label": "Your name", "type": "text", "required": true },
    { "name": "email", "label": "Email", "type": "email", "required": true },
    { "name": "submit", "label": "Request appointment", "type": "submit" }
  ],
  "notifyEmail": "intake@example.com", "spamProtection": "",
  "confirmationMessage": "Thanks! …", "webhookUrl": "" }
```

### `doc-library` (P3)

- **What:** searchable, tag-filterable DA Media document table backed by a DA Sheet.
- **Ports:** consumes `filterState` (keyword matches `row.title`) · emits `docSelected` `{ title, url, category }` on row-link click.
- **Sheet row schema:** `{ title, category, url, size }` (`url` = same-origin DA Media/file download link).
- **Renders:** `.block.doc-library` > `p.count`, `p.empty`, then `table` (Title / Category / Size) with `a[download]` titles and `span.badge` categories. Ceiling honesty: P3 targets ≤ 10 GB of media (Studio warns above ceilings).

### `interactive-tool` (P5)

- **What:** self-contained estimator shell (quantity input + option select + Calculate) backed by a rate sheet.
- **Ports:** consumes `filterState` and `rateParams` (both lenient pre-selection — `{option, quantity}` / `{option?, tags?, quantity?}`, ignored when the control doesn't exist) · emits `calculatedResult` `{ summary, total, recommendedTags, fields }`.
- **Sheet row schema:** `{ option, rate, unit }`. **Binding extras:** `title` (heading), `quantityLabel`.
- **Renders:** `.block.interactive-tool` > `div.shell` > optional `h4`, `form.estimator` (`input.quantity`, `select.option`, submit), `p.result`. `calculate()` renders `"<qty> × <option> (<unit>) = <total>"` and emits the result (consumable by e.g. a smart-form for a quote request).

### `consent-embed` (P7)

- **What:** third-party iframe/pixel embed behind a consent gate.
- **Ports:** consumes `consentState` `{ categories: [...] }` (from a consent manager) · emits `embedLoaded` `{ url }` once the iframe fires `load` (loads at most once).
- **Binding config:** `embedUrl`, `consentCategory` (`"functional"` loads immediately, no consent; `"marketing"`/`"analytics"` need explicit consent via the "Load content" button or a matching `consentState`), `label`.
- **URL mapping:** YouTube share/shorts → `youtube-nocookie.com/embed/…`; Vimeo → `player.vimeo.com/video/…`; anything else embedded raw.
- **Renders:** `.block.consent-embed` > `.consent-embed-placeholder` (label + note + `button.consent-embed-btn`), replaced on load by `.consent-embed-media` > lazy `iframe`.

### Port graph cheat-sheet

| Block | consumes (in) | emits (out) |
|---|---|---|
| search-filter | — | `filterState` |
| records-list | `filterState` | `selectedItem` |
| smart-form | `prefill` | `submitted` |
| doc-library | `filterState` | `docSelected` |
| interactive-tool | `filterState`, `rateParams` | `calculatedResult` |
| consent-embed | `consentState` | `embedLoaded` |

Demo wiring (`content/config/wiring.json`): `search-filter-1 —filterState→ records-list-1` (urlSync `q,specialty,location`) and `records-list-1 —selectedItem→ smart-form-1` (transform `map:title->provider_name,location->office_location`, which is why the form's prefill fields are named `provider_name`/`office_location`).

---

## 3. Wiring model

### `content/config/wiring.json` — the single source of truth

A Helix **multi-sheet** (`:version: 3`, `:type: "multi-sheet"`, sheets `wires` + `bindings`). Both sheets carry a `page` column (a page path, `*`, or empty = all pages; matched by `rowForPage` in `block-bus.js`).

- **`bindings` rows** — *what blocks the page has and their config*: `page`, `blockId` (`<name>-<n>`), plus per-block keys passed through untouched (`dataSource`, `layout`, `facetColumns`, `fields`, `webhookUrl`, `notifyEmail`, …) and the optional positional key `insertAfter`. **Sheet order = page layout order** for the blocks sharing a placement; `insertAfter` positions individual blocks (next bullet).
- **`insertAfter` (positional placement)** — an optional 0-based index into the **authored** children of `<main>`, captured before any block is inserted. A block with `insertAfter: k` renders immediately AFTER authored child k (before whatever authored node followed it); bindings sharing an index keep sheet order among themselves. Absent, `"end"`, null/empty, or an out-of-range index → append at the end of `<main>` (the default — pages without `insertAfter` rows are untouched). `/providers` uses it to interleave: `search-filter-1` + `records-list-1` after the intro div (index 0), `smart-form-1` after the appointment-copy div (index 1) → intro, filter, cards, appointment copy, form.
- **`wires` rows** — *how blocks talk*: `page`, `sourceBlock`, `sourcePort`, `targetBlock`, `targetPort`, `transform` (`"passthrough"`/empty, or `"map:a->b,c->d"` to rename object fields — a key missing at top level falls back to `value.record`), `urlSync` (comma-separated query params to mirror into the URL; empty values delete the param, unmanaged params are preserved).

### Why wiring drives instantiation (the load-bearing finding)

The EDS **Document Authoring → Markdown → HTML pipeline strips `data-block-name`/class/data-* markers** from authored page markup, so authored HTML **cannot reliably carry block identity** (FJ-confirmed; see the runbook's Day-0 §2 troubleshooting for the related content-bus 404 root cause). Therefore `/config/wiring.json` is the source of truth for which blocks a page has:

`scripts/scripts.js` → `instantiateFromWiring(wiring)` on every page load:

1. Reveal the page first (`body.appear` — EDS bootstrap stub, so a 404 can never leave a blank page).
2. Fetch `/config/wiring.json` once (only when `<main>` exists; static pages fetch nothing extra).
3. For each binding row of the current page, in sheet order: create a `div` inside `<main>` — at its `insertAfter` position if the row carries one, else appended after the authored divs — stamp `data-wiring-block-id = blockId`, `import('/blocks/<name>/<name>.js')`, and `decorate(el, blockId, row)`. One failing block never halts the others.
4. `instantiateFromMarkup` remains as a **legacy fallback** for pages whose `data-block-name` markers survived the round-trip (skips ids already taken by wiring).
5. `window.hlx.blockBus.start({ wiring })` reuses the same fetch.

### `scripts/block-bus.js` — the reactive runtime

Zero-dependency pub/sub (browser singleton: `window.hlx.blockBus`). Key API: `register(id, name, ports)`, `on(blockId, port, fn)`, `onBinding(blockId, fn)`, `emit(sourceId, port, value)`, `applyWiring(json)`, `start(opts)`, `reload()`. Behavior that matters:

- `emit` routes the value along every matching wire (transform applied per wire) and applies `urlSync` via `history.replaceState` — filtered views are shareable URLs.
- `hydrateFromUrl` on load rebuilds `filterState` for state-owner blocks (those with a `filterState` **output** and no `filterState` input) from the query string — shared links restore filtered views.
- `start()` fetches nothing when the page has no `[data-wiring-block-id]` blocks (perf gate: 0 extra requests on static pages).
- `reload()` re-fetches wiring and rebinds live — this is what the Wiring Studio calls after a save so new connections work immediately.
- All deps (`fetch`, `location`, `history`) are injectable for DOM-free Node tests.

### The three wiring surfaces

| Surface | File | Where it runs | Trigger |
|---|---|---|---|
| **Graph overlay** | `tools/sidekick/wiring/wiring-overlay.js` (`<eds-wiring-overlay>`, Shadow DOM) | Preview / Live / Dev pages; anchors a node per `[data-wiring-block-id]` over its real DOM rect | Sidekick **Wire Blocks** button (`custom:wiring-toggle`, capture listener in `scripts.js`) **or** the floating pill from `scripts/wiring-control.js` |
| **Floating control** | `scripts/wiring-control.js` | Any page with `<body>` (mounted by `scripts.js`) | Bottom-right **Wire Blocks** button; syncs `#wiring-overlay` hash (deep link + back/forward), follows `wiring-overlay-state` events, Esc closes; `data-wiring-hidden` on `<body>`/`<html>` disables it (production leak immunity) |
| **Wiring Studio palette** | `tools/sidekick/wiring/index.html` + `wiring-palette.js` | Sidekick palette iframe in da.live Edit/Admin + Preview | Sidekick `isPalette` plugin; loads preview wiring + block modules from the referrer page |

All three share `tools/sidekick/wiring/wiring-studio.js`: pure logic (palette-URL parsing, hlx5-vs-hlx6 backend detection, endpoint builders, multi-sheet round-trip that never drops unknown columns) + browser clients (IMS/DA-SDK token acquisition, DA Source read/write, HEAD Last-Modified conflict check, Admin preview trigger) + the shared node canvas, plain-English inspector, and smart-form Fields editor. Both Sidekick plugin records are registered in `tools/sidekick/config.json` (repo fallback) — production sites register the same records in Configuration Service (`docs/sidekick-config.md`).

**Leak immunity by construction:** the overlay/studio modules have **zero side effects on import**; nothing is created until `init()`/`createCanvas()` runs, and the Sidekick toggle only exists for authors with Sidekick installed. An unauthenticated visitor on published `.aem.live` sees none of it.

### How a wiring edit saves (`createWiringSaver`)

1. Acquire an auth token: DA SDK inside a DA app host; on preview/live origins the **DA auth handoff app** (`tools/wiring-auth`, a DA app at `da.live/app/{org}/{site}/tools/wiring-auth/wiring-auth`) is embedded as a panel and posts the author's IMS bearer back via `postMessage`; a configured IMS client is the fallback. Then detect the backend: **hlx5** (`admin.da.live` source bus, multipart `data` field) or **hlx6** (`api.aem.live`, raw JSON).
2. **Conflict check:** re-read the *authenticated source* `config/wiring.json`, HEAD for Last-Modified, and compare against the baseline the editor opened. A mismatch throws `WiringConflictError` → the UI asks to confirm overwrite (`force`) or cancels.
3. `saveWiring` writes the full multi-sheet back to the DA **source** bus (this is a DA content write — Code Sync does **not** do this; see §5).
4. `triggerPreview` POSTs the Admin preview (`hlx5`: `admin.hlx.page/preview/{org}/{site}/{branch}/*`; `hlx6`: `api.aem.live/.../preview/`, body `{paths, forceAsync:true}`), and the saved payload is applied to the live page immediately via `window.hlx.blockBus.applyWiring()` (the CDN copy can lag the DA source, so a re-fetch would be stale).
5. Saving requires an authenticated DA session: the handoff panel surfaces the exact sign-in error (blocked panel, closed early, timeout) in the status bar — an unauthenticated save must show an auth error, not hang on "Saving".

---

## 4. Adding / configuring a new block or page

### New block

1. Create `blocks/<name>/<name>.js` exporting `wiringPorts = { inputs, outputs }` and `async decorate(block, id)`:
   - `window.hlx.blockBus.register(id, '<name>', wiringPorts)`;
   - load config/data in `bus.onBinding(id, async (row) => …)` (fetch `row.dataSource` if it's a sheet);
   - subscribe input ports with `bus.on(id, port, fn)`; emit with `bus.emit(id, port, value)`.
   - Injected-deps style (as in `scripts.js`/`block-bus.js`) keeps it Node-testable.
2. Add its styles to **`styles/blocks.css`** (per-block `.css` files in the block dir are *not* auto-loaded for wiring-instantiated blocks — see §2).
3. Add a unit test under `test/` exercising the pure logic (filtering, transforms, DOM via a fake).
4. Add a `bindings` row to `content/config/wiring.json` (and a `wires` row if it connects to other blocks), then mirror the same edit into the DA multi-sheet `config/wiring` (sheets exactly named `wires` + `bindings`) — DA upload paths in the runbook §2.
5. `node --test` — must stay green.

### New page

1. Author `content/<path>.html` (`<main>` with prose `<div>`s; EDS serves it at `/<path>`). Note: authored divs are *prose*, block placement comes from wiring — wiring blocks default to appending **after** the authored divs; set `insertAfter` on a bindings row to interleave a block between authored sections (§3).
2. Add data sheet(s) under `content/data/*.json` (`:version: 3`, `:type: "sheet"`, rows in `data`).
3. Add `bindings` rows to wiring.json with `"page": "/<path>"` (order = layout order); add `wires` rows for connections.
4. Multi-sheet caveat: `config/wiring` must land **byte-for-byte**; the da.live browser path can silently degrade a multi-sheet to a single sheet — verify with `GET https://admin.da.live/source/<org>/<site>/config/wiring.json` after import (runbook §2).
5. Get the content onto the **DA content bus** (upload `content/` items + trigger preview, or Author in da.live) — Code Sync alone won't do it (runbook §2: content paths 404 under bare paths is the classic symptom).
6. Verify: page renders, `scripts/scripts.js` → 200, blocks instantiate, filters/URL sync work, `node --test` green.

---

## 5. Manual vs agent responsibility

| Agent / coding agent (this machine can do it) | Manual / human gate (needs credentials, clicks, or legal review) |
|---|---|
| Scaffold the repo; author/modify blocks, `block-bus.js`, `scripts.js`, `wiring-control.js`, Wiring Studio code | **GitHub app installs:** AEM Code Sync (required) + AEM Code Connector (optional) — each has a re-auth gate; select *only this repo* (runbook §1.3) |
| Write `content/config/wiring.json` and `content/data/*.json` sheets (repo copies) | **DA workspace creation** in da.live + uploading `content/` (pages, sheets, multi-sheet wiring) to DA — needs an **IMS user access token**; none exists on this machine (runbook §2 fix path) |
| Edit wiring via repo files and hand a human the exact DA-source `POST`s to run | **Any DA content-bus upload/preview trigger with live auth** — Code Sync syncs **CODE only** (blocks/scripts/styles + repo static files); it never imports DA content |
| Add/adjust unit tests; run `node --test` and keep it green | **Publishing to `.aem.live`** — opt-in, human decision (and a prerequisite for the leak/gate acceptance checks) |
| `git commit` / `push` to the template repo, open PRs | **Deploying the Edge Relay Worker** (`edge-relay/`) — `npx wrangler login` + D1 create + schema + secrets (`RESEND_API_KEY`, `RESEND_FROM`, optional `TURNSTILE_SECRET_KEY`) — human with Cloudflare credentials |
| Local verification: unit tests, local mirror server + screenshot checks against `content/` | **Turnstile sitekey/secret provisioning + legal review** of `consent-embed` categories and form data handling |
| Draft runbook/doc updates from verified behavior | **Reviewing/merging PRs**; Day-1 Zero-Git acceptance sign-off (runbook §5–6) |

---

## 6. Verify / test

- **Unit tests:** `node --test` from the repo root (or `npm test`) — currently **85/85 passing** across 9 files (`test/block-bus`, `scripts`, `wiring-control`, `smart-form`, `doc-library`, `wiring-fields`, `wiring-overlay`, `wiring-palette`, `wiring-studio`). No build step, no dependencies (`package.json` is `{ "type": "module" }` + the test script only).
- **Local mirror (no DA needed):** the repo has no committed dev server — run a throwaway static server with **`content/` as web root** and **inject `head.html`'s tags** (aem.js, scripts.js, styles.css, blocks.css) into each page's `<head>`, because `content/*.html` files don't link the runtime themselves (EDS injects `head.html` at build time, not locally). Then browse `/` and `/providers`, and screenshot-verify: search box + facet pills render, typing filters the cards, facet clicks update `?q=…&specialty=…`, clicking a card's **View** prefills the appointment form. (`data-wiring-hidden` on `<body>` lets you screenshot the no-overlay state.)
- **Live preview:** `https://main--smb-eds-template--badvision.aem.page` — check `/providers`, `/config/wiring.json`, `/data/providers.json` → 200, and `/scripts/scripts.js` → 200 (code-bundle deployed). If content paths 404 while `/` works → runbook §2 (DA content missing, not Code Sync).
- **After a wiring change in DA:** poll the preview job, then hard-reload the preview page and confirm the graph (Wire Blocks overlay) matches.

---

## 7. Known limits / open items

- **Gated acceptance items (runbook §6) — each blocked on a human gate:**
  1. **Zero-Git Day-1 test** (gate 1) needs a fresh DA workspace + content uploaded via an **IMS user token** — none on this machine.
  2. **Edge Relay deploy** needs **`wrangler login`** + D1 + secrets — not deployed, so `smart-form` submission delivery is untested end-to-end (inline "not configured yet" path works).
  3. **Production leak / gate checks** (gate 2) need actual **publishing to `.aem.live`** to prove zero overlay UI for unauthenticated visitors and no `blocks/graph/` exposure.
- **Facet legends show raw column names** (`search-filter` renders `legend.textContent = column`, e.g. `accepting_new`) — no label mapping yet.
- **Schema coupling:** `records-list` card/table layouts and its `q` filter assume the providers sheet columns (`name`, `specialty`, `location`, `bio`, `phone`, `accepting_new`); other sheets need block changes or a new block.
- **Multi-sheet fragility:** `config/wiring` must be a genuine multi-sheet in DA (sheets `wires` + `bindings`); browser-side da.live editing can degrade it — always verify the source JSON after import.
- **Author-auth save path unproven:** until an author authentication flow is configured, a wiring save in the Studio/overlay must fail with an auth error (never hang); the save/preview round-trip itself is acceptance-gated (runbook §7).
- **Performance ceilings (honesty gates):** `block-bus.js` ≤ 3.5 KB gzipped; P6 ≤ 1,000 rows, P3 ≤ 10 GB; Edge Relay free tiers (Workers 100K req/day, D1 100K writes/day, Resend 3K/mo) are **capacity, not SLA**. P4 Portals and P8 Commerce are out of scope.

---

## 8. One-command gates

The credential-gated acceptance items (§7) collapse to **a single command each**, once the credential exists. Both helpers are idempotent and non-destructive, and neither stores secrets in the repo.

| Gate | One command | Credential needed |
|---|---|---|
| **Edge Relay deploy** (runbook §4; unblocks gate-2 relay routing) | `bash edge-relay/deploy.sh` | `npx wrangler login` (Cloudflare). The script fails fast with that exact command if you're not authed, guards the one-time `d1 create` database_id step, re-applies `schema.sql` safely (`IF NOT EXISTS`), deploys, and prints the `wrangler secret put` commands for `RESEND_API_KEY` / `RESEND_FROM` / optional `TURNSTILE_SECRET_KEY` |
| **DA content upload + preview** (runbook §2 fix path; unblocks gate-1 Zero-Git test) | `node scripts/upload-to-da.mjs --org badvision --site smb-eds-template` | `DA_TOKEN` env var or `--token` — an **IMS user access token** for an org member. `--dry-run` prints the planned endpoints/files with **zero writes** |

`scripts/upload-to-da.mjs` reuses the proven write path from `tools/sidekick/wiring/wiring-studio.js` (`sourceUrl` / `previewUrl` / `normalizePath` / backend detection): auto-detects hlx5 vs hlx6, uploads every `content/` file to the DA source bus preserving paths, verifies each write byte-for-byte via GET-back + diff (loud fail on multi-sheet degradation of `config/wiring.json`), triggers the Admin preview for the uploaded paths, and prints a per-file PASS/FAIL summary. Dependency-free (node ≥ 18 global `fetch`).