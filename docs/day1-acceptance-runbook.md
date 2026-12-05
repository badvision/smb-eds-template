# Day-1 Acceptance Runbook — SMB Dynamic Site Template

Concrete onboarding + **Zero-Git Day-1 acceptance checklist** for `smb-eds-template`.
Day-0 is done once by the provider/agency; Day-1 is the acceptance test that proves a
non-developer can author a working data-driven page with **zero Git commits**.

Companion docs (this runbook references them, does not duplicate them):

- [`../README.md`](../README.md) — template overview, file layout, Day-0/Day-1 split
- [`sidekick-config.md`](sidekick-config.md) — Sidekick plugin records, registration, IMS auth, hlx5/hlx6 endpoint contracts
- [`../edge-relay/README.md`](../edge-relay/README.md) — Edge Relay Worker: contract, anti-open-relay design, `wrangler` deploy
- [`../../mining/reports/graph-overlay-plan.md`](../../mining/reports/graph-overlay-plan.md) §4 (Phases) & §5 (Acceptance Gates) — full planning doc

**One-command gates:** once the credential exists, the gated Day-0 steps are a single command each — `bash edge-relay/deploy.sh` (needs `npx wrangler login`; §4) and `node scripts/upload-to-da.mjs --org <org> --site <site>` (needs the `DA_TOKEN` IMS user token; §2 fix path, `--dry-run` supported). Details: `AGENTS.md` §8.

---

## 1. Day-0 — Connect a live site (human)

One-time provisioning of a customer site from the template.

1. **Push the template to a GitHub repo** for the customer (e.g. `<org>/<site>`).
   - ⚠️ **GitHub fork-limit gotcha:** if a repo with that name already exists in the org, a "Use this template / fork" will fail. Instead, **create from the template**:
     ```bash
     gh repo create <org>/<name> --template <owner>/smb-eds-template --public
     ```
2. **Create the EW/DA workspace** for the customer in [da.live](https://da.live) (Experience Workspace) and paste the GitHub repo URL to connect it (see `README.md` → *Connecting a live site*).
3. **Install BOTH GitHub apps** for the customer — each install has its own re-auth gate:
   - **AEM Code Sync** — <https://github.com/apps/aem-code-sync/installations/new>
   - **AEM Code Connector** — <https://github.com/apps/aem-code-connector/installations/new>
   - On each app's install screen: complete the re-auth gate, choose **"Only select repositories"**, and select **this repo** (not "All repositories").
4. **Verify both installations** at <https://github.com/<org>/<repo>/settings/installations> — both apps must appear with the repo selected.
5. **Confirm the preview is live** (code bundle deployed):
   ```
   https://<branch>--<repo>--<org>.aem.page/scripts/scripts.js   → expect HTTP 200
   ```
   e.g. `https://main--<site>--<org>.aem.page/scripts/scripts.js`.
   - Note: EDS preview hosts are **`.aem.page`**, **not** `.hlx.page`.

## 2. Day-0 — Troubleshooting: content pages 404 but `/` is live (DA content not in the da.live workspace)

**Symptom.** The preview serves the root page `/` and static files, and the repo
`content/` files are reachable under a `/content/` prefix (all 200), but the DA
content paths 404:

```
/providers            -> 404  x-error: failed to load /providers.md from content-bus: 404
/config/wiring.json   -> 404
/data/providers.json  -> 404
```

In the da.live workspace, only the auto-seeded default `index` document exists.

**Root cause (NOT an Adobe content-bus / Code Sync resync issue).** AEM Code Sync
syncs **code only** (blocks/scripts/styles + repo static files) to the code/static
bus — it does **not** import DA content. DA content (documents + sheets) must
**exist in the da.live workspace and be previewed**. The repo `content/` files land
on the static bus (served at `/content/…`), not the DA content bus (bare paths).
So pushing git commits, re-saving the Code Sync app, or an Adobe-side "resync"
will NOT bring the DA content paths up — they were never DA content to begin
with. (Earlier notes suggesting a Code Sync/content-bus resync were incorrect.)

**Fix (programmatic, verified).** With **one IMS user access token** for an Adobe
ID that's a member of the org (a Bearer JWT, or the `x-auth-token` cookie; no
client secret / technical account needed):

1. Upload each item to the DA source bus: `POST
   https://admin.da.live/source/<org>/<site>/<path>` as multipart (field `data`;
   content-type `text/html` for documents, `application/json` for sheets /
   multi-sheets) — e.g. `providers.html`, `config/wiring.json`,
   `data/providers.json`, `data/appointment.json`.
2. Trigger preview: `POST https://admin.hlx.page/preview/<org>/<site>/<branch>/*`
   with body `{"paths":["/providers","/config/wiring.json","/data/providers.json","/data/appointment.json"],"forceAsync":true,"forceUpdate":true}` → returns a job; poll until it completes.
3. Verify the bare paths on `https://main--<site>--<org>.aem.page` (each → 200).

- **Multi-sheet risk:** a multi-sheet (e.g. `config/wiring` with sub-sheets
  `wires` + `bindings`) must land byte-for-byte; the API/CLI path guarantees this,
  but the da.live browser path can silently degrade it to a single sheet. Verify
  with `GET https://admin.da.live/source/<org>/<site>/config/wiring.json`
  after import.
- **Fallbacks (in order):** `aem content clone → add → commit → push`
  (`@adobe/aem-cli`) → `@adobe/aem-import-helper da upload` → da.live browser
  (New Document at `providers`; New Sheet at `data/providers` +
  `data/appointment`; New multi-sheet workbook at `config/wiring` with sheets
  exactly named `wires` + `bindings`; then Preview each).
- **DA document vs sheet:** a document is an HTML page; structured data is a
  sheet/multi-sheet (`:version: 3`, `:type: "sheet"` / `"multi-sheet"`). DA paths
  map 1:1 to EDS URLs (`data/providers` → `/data/providers.json`).

## 3. Day-0 — Sidekick plugin registration

Register the two Sidekick v7 `plugins[]` records that power the Visual Wiring Studio:

- `wiring-overlay` — `event: "wiring-toggle"`, the in-page overlay for Preview/Live/Dev
- `wiring-studio` — `isPalette: true`, the Studio palette for `da.live` Edit/Admin + Preview

Full records, per-field rationale, `index.html` URL resolution, and IMS authentication
details: **[`sidekick-config.md`](sidekick-config.md)**.

Register them in **both** places (whichever wins, the two must match; Configuration
Service takes precedence):

1. **Configuration Service (primary)** — add both entries to the site's `sidekick` object at `sites/{site}/sidekick` (`/{org}/sites/{site}` → `sidekick`).
2. **`/tools/sidekick/config.json` (fallback)** — keep the equivalent records in the repo file for repo-sourced or not-yet-provisioned sites.

## 4. Day-0 — Deploy the Edge Relay (optional, needed for form delivery)

Only required if the site will deliver `smart-form` submissions (Phase B+).
Exact `wrangler` steps (login → `d1 create` → apply `schema.sql` → secrets → `deploy`)
and the full `/submit` contract: **[`../edge-relay/README.md`](../edge-relay/README.md)**.

After deploy, set the resulting Worker URL (e.g. `https://edge-relay.<account>.workers.dev`)
as the form's **relay target** — via `window.hlx.relayUrl` in the site head, or per-form
as the binding's `webhookUrl` in the Studio inspector. The relay resolves the actual
delivery destination server-side from the site's published `/config/wiring.json`
(anti-open-relay; see the relay README's *Anti-open-relay design* section).

## 5. Day-1 — Zero-Git authoring test (core acceptance, plan §5 gate 1)

The end-to-end acceptance: a **non-developer**, **in the browser only** (Chrome/Edge +
Sidekick v7), on the fresh Day-0 site. No CLI, no Git, no YAML, no code.

1. **Data:** create the `/data/providers` DA Sheet in `da.live` with ~100 rows
   (or start from the seed `content/data/providers.json` in the template).
2. **Page:** on the `/providers` page, insert the `search-filter` + `records-list` blocks
   — plus a `smart-form` for the full flow.
3. **Open the graph:** in [DA Edit](https://da.live/edit#/badvision/smb-eds-template/providers), click **Wiring Studio**. On the [preview page](https://main--smb-eds-template--badvision.aem.page/providers), click **Wire Blocks**. On both surfaces, check that loading finishes and the graph shows `search-filter → records-list → smart-form` (three blocks, two wires). The preview overlay should align with the page blocks; click **Wire Blocks** again to close it.
4. **Save and preview (separate check):** only after a supported author authentication flow is configured, make a wiring edit and verify that it persists to `/config/wiring.json` and appears on preview. Sidekick or DA sign-in alone does not enable this check.
5. **Submit a working pre-filled lead:** pick a record (e.g. click a provider card →
   "Request Appointment"), confirm the form is pre-filled, complete and submit it, and
   verify the inline confirmation (and, if the Edge Relay is deployed, the delivered lead).

**Accept:** the whole flow completes in **< 5 minutes** with `git status` clean —
**0 repo commits**. (Phase A gate: the `search-filter -> records-list` half with live
filtering + URL sync must pass on its own; step 5 is the full Phase B flow.)

## 6. Acceptance gates to check

Restated from [plan §5 — Verification & SMB Usability Acceptance Gates](../../mining/reports/graph-overlay-plan.md):

- [ ] **1. Zero-Git Day-1 (<5 min, 0 commits)** — non-developer completes §5 end-to-end under 5 minutes; `git status` shows 0 repo commits.
- [ ] **2. Production Leak Immunity** — publish all pages to `.aem.live`: unauthenticated visitors see zero `<eds-wiring-overlay>` UI (no Sidekick → no toggle), and no `blocks/graph/` exists in `/blocks/`; relay routing is server-verified so raw emails can't be abused as an open relay.
- [ ] **3. Dual-backend (hlx5/hlx6) parity** — Studio read/write/preview round-trips `/config/wiring.json` against both `admin.da.live/source/...` (multipart/form-data, hlx5) and `api.aem.live/.../source/...` (application/json, hlx6), with HTTP 200/202.
- [ ] **4. Edit/Admin + Preview open coverage** — verify the palette and anchored overlay separately using the `/providers` checks in §5. Opening does not count as a successful save.
- [ ] **5. Performance** — `scripts/block-bus.js` ≤ 3.5 KB gzipped; pages without dynamic blocks make 0 extra network requests (no `/config/wiring.json` fetch); `/tools/sidekick/wiring/*` is 100% lazy-loaded, preserving Lighthouse scores.
- [ ] **6. Scope/ceiling honesty** — P6 ≤ 1,000 rows and P3 ≤ 10 GB ceilings hold (Studio warns above them); P4 Portals and P8 Commerce are out of scope and never wired; Edge Relay free tiers documented as non-SLA capacity.

## 7. Open verification notes

- Verify the actual Sidekick buttons in an authoring browser using §5. A working iframe alone does not verify the extension click.
- After configuring author authentication, verify source write-back and preview on each supported backend. Until then, an attempted save should show an authentication error, not stay on **Saving** indefinitely.
