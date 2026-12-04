# Day-0 Sidekick Configuration — Visual Wiring Studio

The two Sidekick v7 plugins that power the **Visual Wiring Studio**, plus how to
register them and the supported-browser boundary. This is the Day-0 (provision
once) configuration from `mining/reports/graph-overlay-plan.md` §2b step 1.

## The two `plugins[]` records

```json
{
  "project": "SMB Dynamic Site",
  "plugins": [
    {
      "id": "wiring-overlay",
      "title": "Wire Blocks",
      "event": "wiring-toggle",
      "environments": ["dev", "preview", "live"],
      "pinned": true
    },
    {
      "id": "wiring-studio",
      "title": "Wiring Studio",
      "url": "/tools/sidekick/wiring/index.html",
      "isPalette": true,
      "passConfig": true,
      "passReferrer": true,
      "paletteRect": "top:72px;left:5vw;width:90vw;height:80vh;",
      "environments": ["edit", "admin", "preview", "dev"],
      "pinned": true
    }
  ]
}
```

### `wiring-overlay` (in-page overlay — Preview / Live / Dev)

- `event: "wiring-toggle"` — clicking **Wire Blocks** dispatches
  `custom:wiring-toggle` on the `aem-sidekick` element (after `sidekick-ready`),
  carrying `{ config, location, status }` in `event.detail`.
  (`sidekick-development.md` — *Event-based Plugins*.)
- `environments: ["dev","preview","live"]` — event plugins **cannot run in
  Edit/Admin** (the extension suppresses them there), so the overlay is only
  offered on rendered pages. This is also the production-leak-immunity gate: an
  unauthenticated visitor has no Sidekick and no toggle, so no overlay is ever
  injected on Published `.aem.live`.
- The site's `scripts/scripts.js` listens for `custom:wiring-toggle` and
  **lazy-imports** `/tools/sidekick/wiring/wiring-overlay.js`, then calls its
  exported `init()`. `init()` builds the `<eds-wiring-overlay>` (Shadow DOM) on
  the first call and self-removes it on the second (toggle). The module is
  inert on import — nothing is injected until `init()` runs.

### `wiring-studio` (palette studio — Edit / Admin / Preview / Dev)

- `isPalette: true` — opens the URL in a floating Sidekick **palette** (iframe)
  instead of a new tab. This is the Edit/Admin companion: it works inside
  `da.live` where `event` plugins are blocked, and it carries zero risk of
  publishing an internal diagram to the live site.
- `url: "/tools/sidekick/wiring/index.html"` — the self-hosted studio page
  (same node canvas + inspector as the overlay, but sourcing blocks from the
  referrer document's HTML via the DA Source client, since a palette iframe has
  no live page DOM).
- `passConfig: true` — Sidekick v7 appends the project coordinates as query
  params: `ref`, `repo` (site), `owner` (org), and optional `host`,
  `previewHost`, `liveHost`, `reviewHost`, `project`
  (`adobe/aem-sidekick` v7 `app.js`, `setupCustomPlugins`).
- `passReferrer: true` — Sidekick passes the originating URL. The palette uses the document path after `#/<org>/<site>` in DA Edit, or the pathname in Preview. It builds the graph from the site's previewed `/config/wiring.json` without waiting for author sign-in.
- `paletteRect` — DOMRect-style size/position of the floating palette.
- Palettes also receive a `theme` query param (light/dark); the studio reads it
  and sets `data-theme` on `<body>` for Sidekick theme parity.

## How `index.html` resolves `{org}`, `{site}`, `{ref}`, and the document

`parsePaletteUrl()` in `wiring-studio.js` reads the palette URL and returns a
context. It accepts **both** shapes:

1. Real Sidekick v7 params (from `passConfig`/`passReferrer` above):
   `owner`→org, `repo`→site, `ref`, `referrer`, `host`, `previewHost`, `liveHost`,
   `reviewHost`, `project`.
2. A `config` query param containing a sidekick config object (JSON or
   base64-encoded JSON) carrying `owner`/`repo`/`ref` — the plan §2b
   "config is the sidekick config JSON or base64" fallback.

If neither `owner` nor `repo` is present, the host is parsed from an EDS CDN
name of the form `{ref}--{site}--{org}.aem.page|.aem.live` (mirroring the
Sidekick's own `matchProjectHost`). The resolved document path scopes the `page` column of `wires` and `bindings`.

## Registration (open question #3)

Sidekick v7 reads its configuration from the **Configuration Service**
(`sites/{site}/sidekick`) by default, with `/tools/sidekick/config.json` in the
repo as the mediated fallback. At Day-0 provisioning, register the two records
above in **both** places so the studio is available regardless of which source
the extension resolves:

1. **Configuration Service (primary).** On site provisioning, add the two
   `plugins[]` entries to the site's `sidekick` object in the Configuration
   Service (`/{org}/sites/{site}` → `sidekick`). This is the path Sidekick v7
   prefers and the one that works for repo-less sites. A Day-0 bootstrap
   action/script should merge these records in so authors get **Wire Blocks**
   and **Wiring Studio** without touching a file.
2. **`/tools/sidekick/config.json` (fallback).** Keep an equivalent
   `config.json` in the template (merge the two records into any existing
   `plugins` array) so sites whose config is repo-sourced, or where the
   Configuration Service entry has not yet been written, still get the studio.

Whichever source wins, the two records must match. When both are present, the
Configuration Service entry takes precedence (Sidekick merges server config over
the repo file).

## Opening and saving

Both registered Sidekick surfaces read the previewed wiring without author authentication. For the exact `/providers` button checks, see [Day-1 acceptance](day1-acceptance-runbook.md#5-day-1--zero-git-authoring-test-core-acceptance-plan-5-gate-1).

**Saving is separate.** Sidekick or DA sign-in alone does not supply the author token these surfaces need. A Sidekick palette is not a DA app iframe and does not receive DA's app authentication handshake. A supported author authentication flow must be configured for the surface before it can save; the template does not configure one. Without it, a save attempt reports an authentication error.

## Supported browsers (open question #4)

- **Authoring (the Sidekick plugins):** Chrome and other Chromium browsers
  (Edge). Upstream `adobe/aem-sidekick` v7 builds for Chromium
  (`supportedBrowsers = ['chrome']`); Safari `isPalette` parity is unverified
  upstream, so the Studio is scoped to Chrome/Edge.
- **Visitor runtime** (`scripts/block-bus.js` + the dynamic blocks) works in all
  evergreen browsers, including Safari/iOS — only the *authoring* surface is
  Chromium-scoped.

## Endpoints implemented (exact contracts)

All replicated from `aem-experience-catalyst/workspace-service/src/services/`:

| Operation | hlx5 (Helix 5 / da-admin) | hlx6 (Helix 6 / Source Bus) |
|---|---|---|
| Backend detect | `GET https://api.aem.live/{org}/sites/{site}/config.json`; 404 ⇒ hlx5 | `content.source.url` starts with `https://api.aem.live` ⇒ hlx6 (`hlx6SourceService.fetchContentSourceUrl`) |
| Read wiring | `GET https://admin.da.live/source/{org}/{site}/config/wiring.json` | `GET https://api.aem.live/{org}/sites/{site}/source/config/wiring.json` |
| Freshness | `HEAD` same URL, read `Last-Modified` (404 ⇒ absent) | same (`hlx5/hlx6SourceService.headDocument`) |
| Save wiring | `POST https://admin.da.live/source/{org}/{site}/config/wiring.json`, `multipart/form-data`, `FormData` field `data` = `Blob([JSON])` (`hlx5SourceService.putDocument`) | `POST https://api.aem.live/{org}/sites/{site}/source/config/wiring.json`, `Content-Type: application/json`, raw JSON body (`hlx6SourceService.putDocument`) |
| Preview | `POST https://admin.hlx.page/preview/{org}/{site}/{branch}/*`, body `{ paths, forceAsync: true }` | `POST https://api.aem.live/{org}/sites/{site}/preview/` (trailing slash), same body (`aemAdminService.bulkJobUrl`/`triggerBulkPreview`) |

Both preview calls send `Authorization: Bearer` **and**
`x-content-source-authorization: Bearer` + `Content-Type: application/json`
(`aemAdminService.bulkTriggerHeaders`), and expect `202`. With author authentication configured, Studio compares the previewed wiring you opened against the current DA source and asks before overwriting changes.
