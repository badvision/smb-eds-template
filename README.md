# SMB Dynamic Site Template

`smb-eds-template` is a Day-0 code template for building data-driven EDS (Edge Delivery Service) sites for small and mid-sized customers — clinic and professional directories, service finders, document hubs, and interactive calculators. It packages a dynamic block kit (`search-filter`, `records-list`, `smart-form`, `doc-library`, `interactive-tool`, `consent-embed`) with a small reactive runtime (`scripts/block-bus.js`, ~3 KB) and a browser-based **Visual Wiring Studio** (Sidekick v7 plugin), so a non-technical site owner can bind DA Sheets to blocks and connect blocks to each other with typed ports — without ever touching code, Git, or CLI tools.

## How it works: Day-0 vs Day-1..N

- **Day-0 (once, provider/agency):** this repository is provisioned a single time — pushed to GitHub and connected to the EDS / Experience Workspace site via **AEM Code Sync**. No further code changes are needed.
- **Day-1..N (browser, SMB owner):** author pages, DA Sheets (`/data/*.json`), and DA Media in Experience Workspace / `da.live`. Sidekick's **Wiring Studio** palette (Edit/Admin or Preview) and **Wire Blocks** overlay (Preview/Live) show the previewed wiring without author authentication. Saving wiring requires a separately configured author authentication flow; signing in to Sidekick or DA alone is not enough.

## File layout

```text
smb-eds-template/
├── scripts/
│   ├── aem.js                      # Standard EDS core loader
│   ├── scripts.js                  # Boots block-bus.js; listens for sidekick-ready + custom:wiring-toggle
│   ├── wiring-control.js           # Floating "Wire Blocks" pill: toggles the overlay, syncs #wiring-overlay; data-wiring-hidden disables
│   └── block-bus.js                # ~3 KB reactive pub/sub, URL query sync, /config/wiring.json loader
├── tools/sidekick/wiring/
│   ├── index.html                  # Palette Studio entry point (works in da.live Edit/Admin + Preview)
│   ├── wiring-studio.js            # Shared canvas + plain-English inspector + hlx5/hlx6 DA write-back client
│   ├── wiring-overlay.js           # <eds-wiring-overlay> in-page DOM anchor overlay (lazy-loaded on toggle)
│   └── wiring.css                  # Studio & overlay styles (isolated via Shadow DOM)
├── blocks/                         # Dynamic block kit (each declares static wiring ports)
│   ├── smart-form/                 # P1 forms: Turnstile, Edge Relay/webhook, prefill, inline confirmation
│   ├── search-filter/              # P2 search: keyword + auto-derived facet pills, filterState output
│   ├── records-list/               # P6 records: cards/table/directory from a DA Sheet, reactive filter
│   ├── doc-library/                # P3 libraries: tag-filterable DA Media document table
│   ├── interactive-tool/           # P5 tools: calculator/estimator shell reading rate DA Sheets
│   └── consent-embed/              # P7 embeds: third-party iframes/pixels behind a consent gate
├── content/
│   ├── index.html                  # Home page (prose + link to /providers)
│   ├── providers.html              # Phase A demo: search-filter -> records-list
│   ├── data/
│   │   └── providers.json          # Example DA sheet — 8 clinic provider rows
│   └── config/
│       └── wiring.json             # Phase A wiring + bindings (Helix multi-sheet)
├── head.html                       # Site head: title, aem.js, scripts.js, styles
├── styles/                         # Site styles (styles.css, fonts.css, lazy-styles.css)
├── .gitignore
├── .hlxignore
└── README.md
```

## Planning doc

Full architecture, phasing, and verification gates: [mining/reports/graph-overlay-plan.md](../mining/reports/graph-overlay-plan.md).

## Connecting a live site

1. **Create an EW workspace** for the customer in [da.live](https://da.live) (Experience Workspace).
2. **Install the GitHub apps** — **AEM Code Sync** and **AEM Code Connector** — and connect this repository to the EW site (GitHub → repository Settings → Integrations, then select the site/branch in the app's configuration).
3. **Open the preview:** `https://<branch>--<repo>--<org>.aem.page` (e.g. `https://main--smb-eds-template--<org>.aem.page`).
4. **Author in the supported browser:** Chrome or Edge with Sidekick v7 (the visitor runtime works in all evergreen browsers, including Safari).
