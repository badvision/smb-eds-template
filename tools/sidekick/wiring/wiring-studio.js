/**
 * Visual Wiring Studio — shared core (Phase A)
 * ============================================================
 * Zero-dependency ES module shared by:
 *   - `wiring-overlay.js`  (in-page <eds-wiring-overlay>, Preview/Live/Dev)
 *   - `index.html`         (Sidekick `isPalette` studio, da.live Edit/Admin)
 *
 * It contains:
 *   1. Pure, unit-testable logic:  palette-URL / org-site-referrer parsing,
 *      hlx5 vs hlx6 backend detection decision, endpoint URL builders, and the
 *      `/config/wiring.json` multi-sheet read/round-trip helpers that NEVER drop
 *      unknown columns on save.
 *   2. Browser-only async clients:  IMS Bearer token acquisition, the DA Source
 *      read/write client (hlx5 multipart vs hlx6 raw JSON), the HEAD Last-Modified
 *      conflict check (plan open-question #5), and the Admin preview trigger.
 *   3. The shared node canvas + plain-English inspector (DOM) used by both
 *      surfaces.
 *
 * IMPORTANT (production-leak-immunity, plan §5 gate 2):
 *   This module has NO side effects on import. Every browser global (window,
 *   document, fetch, FormData, Blob, atob) is referenced only *inside* function
 *   bodies, so importing the file (in Node or in the page) is inert. All UI is
 *   created only when `createCanvas()` / `createStudio()` are explicitly called.
 *
 * Endpoint contracts are replicated EXACTLY from the AEM Experience Catalyst
 * `workspace-service` source (citations inline). See `docs/sidekick-config.md`
 * for the full contract table.
 *
 * Citations (aem-experience-catalyst/workspace-service/src/...):
 *   - hlx5SourceService.ts   : `sourceUrl` L35, `fetchSourceResponse` L203,
 *                              `headDocument` L223, `putDocument` L270
 *                              (multipart `data` Blob), `DEFAULT_DA_ADMIN_HOST`
 *                              via daTokenService.ts L19 = https://admin.da.live
 *   - hlx6SourceService.ts   : `HLX6_API_HOST` via utils/contentSourceResolver.ts
 *                              L24 = https://api.aem.live; `hlx6SourceBase` L51,
 *                              `fetchSourceResponse` L193, `headDocument` L213,
 *                              `putDocument` L237 (raw application/json),
 *                              `fetchContentSourceUrl` L88 (config.json detect)
 *   - aemAdminService.ts     : `bulkJobUrl` L311 (hlx6 trailing-slash preview
 *                              endpoint vs admin.hlx.page `.../*`), body
 *                              `{ paths, forceAsync:true }` L489,
 *                              `bulkTriggerHeaders` L297 (adds
 *                              x-content-source-authorization), `normalizeAdminPath`
 *                              L31; adminApiBase via config/aem.ts L20 =
 *                              https://admin.hlx.page
 *   - adobe/aem-sidekick v7  : `src/extension/app/store/app.js` setupCustomPlugins
 *                              — `passConfig` appends ref/repo/owner/host/
 *                              previewHost/liveHost/reviewHost/project;
 *                              `passReferrer` appends `referrer` = location.href;
 *                              palettes get `theme`.
 */

/* ------------------------------------------------------------------ *
 * 1. Host constants (mirrored from workspace-service, see citations) *
 * ------------------------------------------------------------------ */

/** https://api.aem.live — Helix 6 Source Bus / Admin host.
 *  Source: utils/contentSourceResolver.ts L24 (`HLX6_API_HOST`). */
export const HLX6_HOST = 'https://api.aem.live';

/** https://admin.da.live — Helix 5 (da-admin) Source Bus host.
 *  Source: daTokenService.ts L19 (`DEFAULT_DA_ADMIN_HOST`). */
export const DA_ADMIN_HOST = 'https://admin.da.live';

/** https://admin.hlx.page — Helix 5 / legacy Admin API base.
 *  Source: config/aem.ts L20 (`adminApiBase` default). */
export const ADMIN_HLX_PAGE = 'https://admin.hlx.page';

/** Adobe IMS client-side library (imslib). Loaded in-browser only. */
export const IMS_LIB_URL = 'https://auth.services.adobe.com/imslib/imslib.min.js';

/** DA App SDK — da.live-native in-browser auth (gives `{ context, token }`).
 *  Pattern: da-block-collection/tools/demo-app/demo-app.js L3 (`await DA_SDK`). */
export const DA_SDK_URL = 'https://da.live/nx/utils/sdk.js';

/** The wiring document path (DA Source relative, WITH extension, no leading
 *  slash — matches the `docPath` convention in hlx5/hlx6SourceService). */
export const WIRING_PATH = 'config/wiring.json';

/** Canonical column sets for the two sheets (plan §3d). Unknown columns in a
 *  row are ALWAYS preserved on save; these lists only drive the inspector UI. */
export const WIRE_COLUMNS = [
  'page', 'sourceBlock', 'sourcePort', 'targetBlock', 'targetPort', 'transform', 'urlSync',
];
export const BINDING_COLUMNS = [
  'page', 'blockId', 'dataSource', 'layout', 'facetColumns',
  // Phase B form fields — read + round-trip now, rendered in the Phase B group.
  'notifyEmail', 'spamProtection', 'confirmationMessage', 'webhookUrl',
  // smart-form field config: array of { name, label, type, required, ... },
  // edited through the Fields editor (createFieldsEditor) below.
  'fields',
];

/* ================================================================== *
 * 2. PURE, TESTABLE LOGIC                                             *
 * ================================================================== */

/**
 * Portable base64 decode (browser `atob` or Node `Buffer`). Pure.
 * @param {string} s base64 string
 * @returns {string}
 */
function b64Decode(s) {
  if (typeof globalThis.atob === 'function') return globalThis.atob(s);
  const { Buffer } = globalThis;
  if (Buffer) return Buffer.from(String(s), 'base64').toString('utf8');
  throw new Error('no base64 decoder available');
}

/**
 * Parse a Sidekick `config` query param: a JSON object, or a base64-encoded
 * JSON object (plan 2b: "config is the sidekick config JSON or base64").
 * @param {string} raw
 * @returns {object|null}
 */
export function parseConfigParam(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { /* not plain JSON — try base64 */ }
  try { return JSON.parse(b64Decode(raw)); } catch { return null; }
}

/**
 * Derive `{ ref, site, org }` from an EDS CDN host name of the form
 * `{ref}--{site}--{org}.aem.page|.aem.live|.aem.reviews|.aem.network`.
 * Mirrors the Sidekick's own `matchProjectHost` host parsing. Pure.
 * @param {string} hostname
 * @returns {{ref:string,site:string,org:string}|null}
 */
export function parseEdsHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  const m = host.match(
    /^(.*)--([a-z0-9][a-z0-9-]*)--([a-z0-9][a-z0-9-]*)\.(?:aem\.page|aem\.live|aem\.reviews|aem\.network)$/,
  );
  if (!m) return null;
  return { ref: m[1] || 'main', site: m[2], org: m[3] };
}

/**
 * Parse the Sidekick palette URL into a studio context.
 *
 * Handles BOTH shapes:
 *   a) Real Sidekick v7 `passConfig`/`passReferrer` params (verified from
 *      aem-sidekick v7 `app.js`): `owner`, `repo`, `ref`, `referrer`, `host`,
 *      `previewHost`, `liveHost`, `reviewHost`, `project`, `theme`.
 *   b) Plan 2b fallback where `config` is a (base64-encoded) sidekick config
 *      JSON object carrying `owner`/`repo`/`ref`.
 *
 * `referrer` is the originating document URL. DA puts the document path in
 * its hash, while Preview puts it in the URL pathname.
 *
 * @param {string|URL} input
 * @returns {{org:?string,site:?string,ref:string,referrer:?string,docPath:?string,
 *            hosts:object,project:?string,config:?object}}
 */
export function parsePaletteUrl(input) {
  const url = input instanceof URL ? input : new URL(input);
  const p = url.searchParams;

  let org = p.get('owner');
  let site = p.get('repo');
  let ref = p.get('ref');

  const config = parseConfigParam(p.get('config'));
  // `config` object fallbacks (plan 2b)
  if (config) {
    if (!org && config.owner) org = config.owner;
    if (!site && config.repo) site = config.repo;
    if (!ref && config.ref) ref = config.ref;
  }

  const referrer = p.get('referrer') || null;

  // Derive from an EDS host if the params were not passed (e.g. opened directly).
  if (!org || !site) {
    const derived = parseEdsHost(url.hostname)
      || (referrer ? parseEdsHost(safeHost(referrer)) : null);
    if (derived) {
      org = org || derived.org;
      site = site || derived.site;
      ref = ref || derived.ref;
    }
  }

  let docPath = referrer || '/';
  if (referrer) {
    try {
      const { hostname, pathname, hash } = new URL(referrer);
      const [path] = hash.slice(1).split(/[?#]/, 1);
      const prefix = `/${org}/${site}`;
      if (hostname === 'da.live' && (path === prefix || path.startsWith(`${prefix}/`))) {
        docPath = normalizePath(path.slice(prefix.length)).replace(/\/$/, '') || '/';
      } else {
        docPath = pathname;
      }
    } catch { /* a relative referrer is already a document path */ }
  }

  return {
    org: org || null,
    site: site || null,
    ref: ref || 'main',
    referrer,
    docPath: docPath || '/',
    hosts: {
      host: p.get('host') || (config && config.host) || null,
      previewHost: p.get('previewHost') || (config && config.previewHost) || null,
      liveHost: p.get('liveHost') || (config && config.liveHost) || null,
      reviewHost: p.get('reviewHost') || (config && config.reviewHost) || null,
    },
    project: p.get('project') || (config && config.project) || null,
    config: config || null,
  };
}

function safeHost(referrer) {
  try { return new URL(referrer).hostname; } catch { return ''; }
}

/**
 * hlx5 vs hlx6 backend DECISION (pure — the fetch lives in `detectBackendAsync`).
 *
 * Plan 2b step 2 / hlx6SourceService.fetchContentSourceUrl: read
 * `content.source.url` from `/{org}/sites/{site}/config.json`. If it starts with
 * `https://api.aem.live` the site is Helix 6; a 404 (null config) or a
 * `content.da.live` source is Helix 5.
 *
 * @param {object|null} config parsed `config.json` (or null on 404)
 * @returns {'hlx5'|'hlx6'}
 */
export function detectBackend(config) {
  const sourceUrl = config && config.content && config.content.source && config.content.source.url;
  if (typeof sourceUrl === 'string' && sourceUrl.startsWith(HLX6_HOST)) return 'hlx6';
  return 'hlx5';
}

/**
 * Normalize a content path for the Admin API.
 * EXACT copy of aemAdminService.ts `normalizeAdminPath` (L31-36).
 * @param {string} p
 * @returns {string}
 */
export function normalizePath(p) {
  const stripped = String(p).replace(/^\/+/, '').replace(/\.plain\.html$|\.html$/, '');
  if (stripped === 'index') return '/';
  if (stripped.endsWith('/index')) return `/${stripped.slice(0, -'index'.length)}`;
  return `/${stripped}`;
}

/**
 * DA Source URL for a document.
 *  - hlx5: `https://admin.da.live/source/{org}/{site}/{path}`  (hlx5SourceService L35)
 *  - hlx6: `https://api.aem.live/{org}/sites/{site}/source/{path}`  (hlx6SourceBase L51)
 * The leading slash is stripped, matching both services.
 * @param {'hlx5'|'hlx6'} backend
 * @param {string} org
 * @param {string} site
 * @param {string} path
 * @returns {string}
 */
export function sourceUrl(backend, org, site, path) {
  const clean = String(path).replace(/^\/+/, '');
  if (backend === 'hlx6') return `${HLX6_HOST}/${org}/sites/${site}/source/${clean}`;
  return `${DA_ADMIN_HOST}/source/${org}/${site}/${clean}`;
}

/**
 * Site `config.json` URL used for backend detection.
 * (hlx6SourceService.fetchContentSourceUrl L88.)
 */
export function siteConfigUrl(org, site) {
  return `${HLX6_HOST}/${org}/sites/${site}/config.json`;
}

/**
 * Admin preview endpoint for a set of paths.
 *  - hlx6: `https://api.aem.live/{org}/sites/{site}/preview/` (TRAILING SLASH —
 *          api.aem.live rejects `.../*` with 400; aemAdminService.bulkJobUrl L321)
 *  - hlx5: `https://admin.hlx.page/preview/{org}/{site}/{branch}/*`
 *          (aemAdminService.bulkJobUrl L330; adminApiBase = admin.hlx.page)
 * @param {'hlx5'|'hlx6'} backend
 * @param {string} org
 * @param {string} site
 * @param {string} [branch='main']
 * @returns {string}
 */
export function previewUrl(backend, org, site, branch = 'main') {
  if (backend === 'hlx6') return `${HLX6_HOST}/${org}/sites/${site}/preview/`;
  return `${ADMIN_HLX_PAGE}/preview/${org}/${site}/${branch}/*`;
}

/* ----------------------- wiring.json round-trip --------------------- *
 * The wiring document is a Helix multi-sheet JSON (plan §3d). Rows are treated
 * as OPAQUE objects: we never rebuild a row from a fixed column list, so any
 * unknown column (today or a future phase) survives a save.                 */

/** Fresh empty wiring document with the canonical envelope + two empty sheets. */
export function emptyWiringJson() {
  return {
    ':version': 3,
    ':names': ['wires', 'bindings'],
    ':type': 'multi-sheet',
    wires: { total: 0, offset: 0, limit: 0, data: [] },
    bindings: { total: 0, offset: 0, limit: 0, data: [] },
  };
}

/**
 * Read one sheet's raw object (or null if absent/not a sheet).
 * @param {object} json
 * @param {string} name
 * @returns {?{total:number,offset:number,limit:number,data:object[]}}
 */
export function getSheet(json, name) {
  const s = json && json[name];
  return s && Array.isArray(s.data) ? s : null;
}

/**
 * Write one sheet's rows, preserving every other top-level key, every other
 * sheet, and every unknown column in each row. Updates `total`/`limit` to the
 * row count and keeps the existing `offset`. Keeps the sheet name in `:names`.
 * Returns a NEW object (input is not mutated).
 * @param {object} json current wiring document
 * @param {string} name sheet name
 * @param {object[]} rows opaque row objects
 * @returns {object}
 */
export function setSheet(json, name, rows) {
  const base = (json && typeof json === 'object') ? { ...json } : emptyWiringJson();
  const existing = base[name];
  const offset = (existing && typeof existing.offset === 'number') ? existing.offset : 0;
  base[name] = { total: rows.length, offset, limit: rows.length, data: rows };
  if (Array.isArray(base[':names'])) {
    if (!base[':names'].includes(name)) base[':names'] = [...base[':names'], name];
  } else {
    base[':names'] = Object.keys(base).filter((k) => !k.startsWith(':'));
  }
  return base;
}

/**
 * Insert or update a row by predicate, preserving unknown columns on update.
 * Pure. Returns a NEW array.
 * @param {object[]} rows
 * @param {(row:object)=>boolean} match
 * @param {object} values fields to set (spread over the existing row on update)
 * @returns {object[]}
 */
export function upsertRow(rows, match, values) {
  const next = rows.slice();
  const idx = next.findIndex(match);
  if (idx >= 0) next[idx] = { ...next[idx], ...values }; // preserve unknown columns
  else next.push({ ...values });
  return next;
}

/** Pure. Return rows minus the first match. */
export function removeRow(rows, match) {
  return rows.filter((r) => !match(r));
}

/**
 * Convenience: the current page's wires (rows whose `page` equals `pagePath`).
 * Pure.
 */
export function wiresForPage(wiringJson, pagePath) {
  const sheet = getSheet(wiringJson, 'wires');
  const rows = sheet ? sheet.data : [];
  return rows.filter((r) => !r.page || r.page === pagePath);
}

/** Convenience: the binding row for a block id (or null). Pure. */
export function bindingForBlock(wiringJson, blockId, pagePath) {
  const sheet = getSheet(wiringJson, 'bindings');
  const rows = sheet ? sheet.data : [];
  if (!pagePath) return rows.find((r) => r.blockId === blockId) || null;
  return rows.find((r) => r.blockId === blockId && r.page === pagePath)
    || rows.find((r) => r.blockId === blockId && (!r.page || r.page === '*')) || null;
}

/* ================================================================== *
 * 3. BROWSER-ONLY ASYNC CLIENTS                                       *
 *    (referenced globals are used only inside these bodies)           *
 * ================================================================== */

export class WiringConflictError extends Error {
  constructor(message, { baseLastModified, remoteLastModified } = {}) {
    super(message);
    this.name = 'WiringConflictError';
    this.baseLastModified = baseLastModified;
    this.remoteLastModified = remoteLastModified;
  }
}

async function authHeaders(getToken, extra = {}) {
  const headers = { ...extra };
  try {
    const token = await getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  } catch { /* no token yet — proceed unauthenticated (may 401) */ }
  return headers;
}

function lastModifiedOf(res) {
  const lm = res.headers && res.headers.get('last-modified');
  const parsed = lm ? Date.parse(lm) : NaN;
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Fetch `/{org}/sites/{site}/config.json` and decide the backend.
 * Plan 2b step 2. A 404 (no config) is Helix 5.
 * @returns {Promise<'hlx5'|'hlx6'>}
 */
export async function detectBackendAsync(ctx, fetchImpl, getToken) {
  const url = siteConfigUrl(ctx.org, ctx.site);
  let res = await fetchImpl(url, { headers: { Accept: 'application/json' }, credentials: 'include' });
  // Best-effort auth retry if the site requires it for config reads.
  if (res.status === 401 || res.status === 403) {
    res = await fetchImpl(url, { headers: await authHeaders(getToken, { Accept: 'application/json' }), credentials: 'include' });
  }
  if (res.status === 404) return 'hlx5';
  if (!res.ok) throw new Error(`site config read failed: ${res.status}`);
  let config = null;
  try { config = await res.json(); } catch { config = null; }
  return detectBackend(config);
}

/**
 * HEAD the wiring document for existence + `Last-Modified` (open-question #5).
 * Mirrors hlx5SourceService.headDocument / hlx6SourceService.headDocument.
 * @returns {Promise<{exists:boolean,lastModified:?number}>}
 */
export async function headWiring(ctx, fetchImpl, getToken) {
  const url = sourceUrl(ctx.backend, ctx.org, ctx.site, WIRING_PATH);
  const res = await fetchImpl(url, { method: 'HEAD', cache: 'no-store', headers: await authHeaders(getToken) });
  if (res.status === 404) return { exists: false, lastModified: null };
  if (!res.ok) throw new Error(`wiring HEAD failed: ${res.status}`);
  return { exists: true, lastModified: lastModifiedOf(res) };
}

/**
 * GET the wiring document (parsed) + its `Last-Modified`. A 404 means the site
 * has none yet — returns the empty envelope so the studio can start clean.
 * Mirrors hlx5/hlx6SourceService.fetchSourceResponse (GET sourceUrl).
 * @returns {Promise<{json:object,lastModified:?number,exists:boolean}>}
 */
export async function readWiring(ctx, fetchImpl, getToken) {
  const url = sourceUrl(ctx.backend, ctx.org, ctx.site, WIRING_PATH);
  const res = await fetchImpl(url, { cache: 'no-store', headers: await authHeaders(getToken, { Accept: 'application/json' }) });
  if (res.status === 404) return { json: emptyWiringJson(), lastModified: null, exists: false };
  if (!res.ok) throw new Error(`wiring GET failed: ${res.status}`);
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : emptyWiringJson(); } catch { json = emptyWiringJson(); }
  return { json, lastModified: lastModifiedOf(res), exists: true };
}

/**
 * Write the wiring document.
 *
 *  - hlx5 (da-admin): `POST .../source/{org}/{site}/config/wiring.json` with
 *    `multipart/form-data`, FormData field `data` = a `Blob` of the JSON text
 *    (hlx5SourceService.putDocument L278-284). No manual Content-Type (the
 *    browser sets the multipart boundary).
 *  - hlx6 (Source Bus): `POST .../sites/{site}/source/config/wiring.json` with
 *    `Content-Type: application/json` and the RAW JSON string body
 *    (hlx6SourceService.putDocument L254-259).
 *
 * Open-question #5 conflict check: when `baseLastModified` is provided and not
 * `force`, a HEAD is issued first; a deleted source or newer Last-Modified
 * raises `WiringConflictError` so the caller can warn before overwriting.
 *
 * @returns {Promise<{lastModified:?number}>} the new baseline Last-Modified
 */
export async function saveWiring(ctx, json, fetchImpl, getToken, { baseLastModified, force } = {}) {
  if (!force && baseLastModified != null) {
    const { exists, lastModified } = await headWiring(ctx, fetchImpl, getToken);
    if (!exists || (lastModified != null && lastModified > baseLastModified)) {
      throw new WiringConflictError(
        '/config/wiring.json changed since you opened it',
        { baseLastModified, remoteLastModified: lastModified },
      );
    }
  }

  const url = sourceUrl(ctx.backend, ctx.org, ctx.site, WIRING_PATH);
  const token = await getToken();
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const body = JSON.stringify(json);

  let init;
  if (ctx.backend === 'hlx6') {
    headers['Content-Type'] = 'application/json';
    init = { method: 'POST', headers, body };
  } else {
    const fd = new FormData();
    fd.append('data', new Blob([body], { type: 'application/json' }));
    init = { method: 'POST', headers, body: fd };
  }

  const res = await fetchImpl(url, init);
  if (!res.ok) throw new Error(`wiring POST failed: ${res.status}`);
  // Re-HEAD to establish the new baseline for the next save.
  const { lastModified } = await headWiring(ctx, fetchImpl, getToken)
    .catch(() => ({ lastModified: null }));
  return { lastModified };
}

/**
 * Trigger an Admin preview for a set of paths so the new wiring.json is live.
 *
 *  - hlx6: `POST https://api.aem.live/{org}/sites/{site}/preview/`
 *  - hlx5: `POST https://admin.hlx.page/preview/{org}/{site}/{branch}/*`
 * Body: `{ paths: [normalized], forceAsync: true }`.
 * Headers: `Authorization` + `x-content-source-authorization` (both Bearer) +
 * `Content-Type: application/json` — aemAdminService.bulkTriggerHeaders L297.
 * Expects `202` (aemAdminService.triggerBulkPreview L502).
 * @returns {Promise<{ok:true,jobUrl:?string}>}
 */
export async function triggerPreview(ctx, paths, fetchImpl, getToken) {
  const url = previewUrl(ctx.backend, ctx.org, ctx.site, ctx.ref);
  const token = await getToken();
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'x-content-source-authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ paths: (paths || []).map(normalizePath), forceAsync: true }),
  });
  if (res.status !== 202) throw new Error(`preview trigger failed: ${res.status}`);
  let data = {};
  try { data = await res.json(); } catch { data = {}; }
  return { ok: true, jobUrl: (data && data.links && data.links.self) || null };
}

/* Sidekick authenticates Admin calls, not DA Source calls, and the DA App SDK
 * only delivers auth inside a DA app host. On a preview origin the proven
 * handoff is the DA app at `tools/wiring-auth`: the Experience Workspace host
 * supplies the author's bearer there (da.live origin) and the app posts it
 * back to the embedding page (see wiring-auth.js). An IMS client provisioned
 * for the preview origin remains a fallback escape hatch. */

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

let imsReady;
let imsPolicy;
function imsScript() {
  // Preview/live pages enforce Trusted Types (`require-trusted-types-for`),
  // which blocks a plain `script.src = <string>`; a named policy is the
  // sanctioned escape hatch.
  const script = document.createElement('script');
  if (typeof window !== 'undefined' && window.trustedTypes) {
    if (!imsPolicy) {
      imsPolicy = window.trustedTypes.createPolicy('edsWiringStudio', { createScriptURL: (u) => u });
    }
    script.setAttribute('src|edsWiringStudio', IMS_LIB_URL);
  } else {
    script.src = IMS_LIB_URL;
  }
  return script;
}
function loadImsLib(clientId, scope) {
  if (!imsReady) {
    imsReady = withTimeout(new Promise((resolve, reject) => {
      if (window.adobeIMS) {
        resolve(window.adobeIMS);
        return;
      }
      window.adobeid = {
        client_id: clientId,
        scope,
        useLocalStorage: true,
        autoValidateToken: true,
        modalMode: true,
        modalSettings: { allowedOrigin: window.location.origin },
        onReady: () => resolve(window.adobeIMS),
        onError: () => reject(new Error('IMS could not start author sign-in')),
      };
      const script = imsScript();
      script.onerror = () => reject(new Error('Could not load IMS for author sign-in'));
      document.head.append(script);
    }), 5000, 'IMS did not respond for author sign-in');
  }
  return imsReady;
}

/** The DA app that performs the IMS handoff on da.live (no extension). */
export const DA_APP_PATH = 'tools/wiring-auth/wiring-auth';

/** How long the author may take to complete DA sign-in in the handoff panel
 *  (the one-time app trust prompt plus, at worst, a full sign-in). */
export const DA_AUTH_TIMEOUT_MS = 600000;

/** Origin the DA app iframe is served from for this site + ref. */
export function daAuthFrameOrigin(ctx) {
  return `https://${ctx.ref || 'main'}--${ctx.site}--${ctx.org}.preview.da.live`;
}

/** Panel URL embedding the DA auth handoff app for this context. */
export function daAuthPanelUrl(ctx, request, origin) {
  const url = new URL(`https://da.live/app/${ctx.org}/${ctx.site}/${DA_APP_PATH}`);
  url.searchParams.set('ref', ctx.ref || 'main');
  url.searchParams.set('origin', origin);
  url.searchParams.set('request', request);
  return url.href;
}

/**
 * Mount the small fixed DA sign-in panel hosting the auth app next to `host`
 * (an element or ShadowRoot). `onUserClose` fires when the author dismisses
 * the panel; programmatic `destroy()` does not. Browser-only.
 * @returns {{frame: HTMLElement, destroy: Function}}
 */
export function mountDaAuthPanel(host, href, { onUserClose } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'eds-da-auth-panel';
  const frame = document.createElement('iframe');
  frame.className = 'eds-da-auth-frame';
  frame.title = 'DA sign-in';
  frame.src = href;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'eds-btn eds-da-auth-close';
  close.setAttribute('aria-label', 'Close the DA sign-in panel');
  close.textContent = '×';
  const destroy = (user) => {
    if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
    if (user && typeof onUserClose === 'function') onUserClose();
  };
  close.addEventListener('click', () => destroy(true));
  wrap.append(frame, close);
  host.append(wrap);
  return { frame, destroy: () => destroy(false) };
}

/**
 * Acquire the author's IMS bearer through the DA auth handoff app: embed the
 * DA app panel and wait for the token the app posts back, tagged with the
 * request id we generated. Rejects loudly (panel blocked, closed early,
 * timed out, or the app reported an error) — never a silent no-op.
 * @param {object} ctx
 * @param {{mount?:Function,origin?:string,request?:string,timeoutMs?:number,
 *   addListener?:Function,removeListener?:Function}} [opts]
 * @returns {Promise<string>}
 */
export function requestDaToken(ctx, opts = {}) {
  const origin = opts.origin || (typeof window !== 'undefined' ? window.location.origin : '');
  const request = opts.request
    || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const timeoutMs = opts.timeoutMs || DA_AUTH_TIMEOUT_MS;
  const addListener = opts.addListener || ((fn) => window.addEventListener('message', fn));
  const removeListener = opts.removeListener || ((fn) => window.removeEventListener('message', fn));
  const mount = opts.mount
    || ((href, hooks) => mountDaAuthPanel(document.body, href, hooks));
  const expectedFrame = daAuthFrameOrigin(ctx);
  return new Promise((resolve, reject) => {
    let panel = null;
    let done = false;
    const cleanup = () => {
      done = true;
      clearTimeout(timer);
      removeListener(onMessage);
      if (panel) panel.destroy();
    };
    const finish = (fn, arg) => { cleanup(); fn(arg); };
    const onMessage = (e) => {
      if (done || !e.data || e.data.type !== 'eds-wiring-auth-token') return;
      if (e.data.request !== request || e.origin !== expectedFrame) return;
      if (e.data.token) finish(resolve, e.data.token);
      else finish(reject, new Error(e.data.error || 'DA sign-in did not return a token'));
    };
    const timer = setTimeout(() => {
      finish(reject, new Error('DA sign-in timed out — the author did not complete sign-in'));
    }, timeoutMs);
    try {
      panel = mount(daAuthPanelUrl(ctx, request, origin), {
        onUserClose: () => { if (!done) finish(reject, new Error('DA sign-in was closed before it returned a token')); },
      });
    } catch {
      panel = null;
    }
    if (!panel) {
      cleanup();
      const err = new Error('Could not open the DA sign-in panel on this page.');
      err.blocked = true;
      reject(err);
      return;
    }
    addListener(onMessage);
  });
}

/**
 * Acquire the author's IMS Bearer token in the browser.
 * 1) DA App SDK (`await DA_SDK` → `{ token }`) — da.live-native, no client_id.
 * 2) The DA auth handoff app embedded as a panel (da.live host supplies the
 *    bearer from the author's signed-in DA session).
 * 3) Adobe IMS with a client registered for this preview origin (fallback).
 * @param {object} ctx
 * @param {{ims?:{clientId?:string,scope?:string},mount?:Function}} [opts]
 * @returns {Promise<string>}
 */
export async function getImsToken(ctx, opts = {}) {
  if (typeof window !== 'undefined' && window.parent !== window) {
    try {
      const { token } = await withTimeout(
        import(DA_SDK_URL).then(({ default: sdk }) => sdk),
        1500,
        'DA app host did not respond',
      );
      if (token) return token;
    } catch { /* Not running as a DA app, or its host is unavailable. */ }
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    try {
      return await requestDaToken(ctx, opts);
    } catch (err) {
      // A blocked panel may still have a configured IMS client below; any
      // other failure (closed, timeout, app error) must stay loud.
      if (!err.blocked) throw err;
    }
  }

  const ims = opts.ims || ctx.config?.ims;
  const clientId = ims?.clientId || globalThis.hlx?.wiringImsClientId;
  if (!clientId) {
    throw new Error('Author sign-in unavailable: the DA sign-in panel could not be opened here, and no IMS client is configured for this preview origin.');
  }
  const author = await loadImsLib(clientId, ims?.scope || 'AdobeID,openid,gnav');
  const accessToken = author.getAccessToken();
  if (accessToken?.token) return accessToken.token;
  author.signIn();
  throw new Error('Author sign-in required — complete sign-in and retry');
}

/* ================================================================== *
 * 4. STUDIO FACTORY — the small shared API for palette + overlay      *
 * ================================================================== */

/**
 * Build the shared studio API bound to a parsed context. Both the overlay and
 * the palette use this. `ctx.backend` must be set (via `detect()`) before the
 * DA Source calls.
 *
 * @param {object} ctx from {@link parsePaletteUrl}
 * @param {{fetch?:Function,ims?:{clientId?:string,scope?:string}}} [opts]
 */
export function createStudio(ctx, opts = {}) {
  const fetchImpl = (typeof opts.fetch === 'function') ? opts.fetch : globalThis.fetch;
  let tokenPromise = null;
  const getToken = () => {
    if (!tokenPromise) tokenPromise = getImsToken(ctx, opts).catch((e) => { tokenPromise = null; throw e; });
    return tokenPromise;
  };

  return {
    ctx,
    /** @returns {'hlx5'|'hlx6'|undefined} the resolved backend */
    backend: undefined,
    getToken,
    /** Detect + cache the backend on `ctx`. */
    async detect() {
      if (!ctx.backend) ctx.backend = await detectBackendAsync(ctx, fetchImpl, getToken);
      return ctx.backend;
    },
    headWiring: () => headWiring(ctx, fetchImpl, getToken),
    loadWiring: () => readWiring(ctx, fetchImpl, getToken),
    saveWiring: (json, saveOpts) => saveWiring(ctx, json, fetchImpl, getToken, saveOpts),
    preview: (paths) => triggerPreview(ctx, paths, fetchImpl, getToken),
  };
}

function sameJson(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object'
    || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length
    && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
}

/** Row identity per sheet, for the three-way rebase below. Pure. */
const SHEET_IDENTITY = {
  wires: (r) => [r.page, r.sourceBlock, r.sourcePort, r.targetBlock, r.targetPort].join('|'),
  bindings: (r) => [r.page, r.blockId].join('|'),
};

/**
 * Three-way rebase of `edited` (the editor's json: baseline + the author's
 * changes) onto `source` (the freshly-read authenticated DA source). The
 * public CDN copy the editor opened can lag (or lead) the DA source, so a
 * baseline-vs-source mismatch must NOT fail or clobber the write: instead,
 * the author's edits are replayed onto the source. Per row identity:
 *   - author changed it            -> the author's row wins
 *   - source changed it, author didn't -> the source's row wins
 *   - author deleted it            -> deleted (author intent)
 *   - only in source (drift added) -> kept
 *   - only in edited (author added) -> kept
 * Sheets outside {@link SHEET_IDENTITY} and all envelope metadata come from
 * the source untouched. Pure.
 */
export function rebaseWiring(baseline, edited, source) {
  let out = { ...source };
  Object.keys(SHEET_IDENTITY).forEach((sheet) => {
    const idOf = SHEET_IDENTITY[sheet];
    const src = getSheet(source, sheet)?.data || [];
    const base = getSheet(baseline, sheet)?.data || [];
    const edt = getSheet(edited, sheet)?.data || [];
    const byId = (rows) => new Map(rows.map((r) => [idOf(r), r]));
    const srcById = byId(src);
    const baseById = byId(base);
    const edtById = byId(edt);
    const rows = [];
    src.forEach((r) => {
      const id = idOf(r);
      const b = baseById.get(id);
      const e = edtById.get(id);
      if (e) {
        rows.push(sameJson(e, b) ? r : e);
      } else if (b) {
        // author deleted it; drop even if the source drifted
      } else {
        rows.push(r); // drift the editor never saw: keep
      }
    });
    edt.forEach((e) => {
      const id = idOf(e);
      if (!srcById.has(id)) rows.push(e); // author-added row
    });
    if (getSheet(out, sheet)) out = setSheet(out, sheet, rows);
  });
  return out;
}

/**
 * Guard edits loaded from the (possibly stale) public CDN copy against the
 * current authenticated source: re-read the source on every save and rebase
 * the author's edits onto it, so neither side's changes are lost and a stale
 * baseline never blocks (or clobbers) the write.
 */
export function createWiringSaver(studio, baseline) {
  return async (json, { force } = {}) => {
    await studio.getToken();
    await studio.detect();
    let baseLastModified;
    if (!force) {
      // The CDN can lag behind DA. Only a source response supplies a revision
      // suitable for the existing Last-Modified check before the write.
      const current = await studio.loadWiring();
      if (!current.exists) {
        throw new WiringConflictError('/config/wiring.json no longer exists in the DA source');
      }
      baseLastModified = current.lastModified;
      if (!sameJson(baseline, current.json)) json = rebaseWiring(baseline, json, current.json);
    }
    const saved = await studio.saveWiring(json, { baseLastModified, force });
    baseline = json;
    return saved;
  };
}

/* ================================================================== *
 * 5. SHARED NODE CANVAS + PLAIN-ENGLISH INSPECTOR (DOM, browser-only) *
 * ================================================================== */

const NODE_W = 190;
const NODE_H = 64;
const NODE_GAP = 40;
const SCHEMATIC_COLUMN_GAP = 128;
const SCHEMATIC_NODE_H = 96;
const CANVAS_PAD = 24;

/** Field types the smart-form Fields editor offers (a value already on a
 *  field, e.g. a seeded `submit` row, stays selectable even if not listed). */
export const FIELD_TYPES = ['text', 'email', 'tel', 'textarea', 'select', 'checkbox'];

/** Is this canvas block a smart-form? (bus/palette name or block id). */
function isSmartFormBlock(b) {
  return /^smart-form/.test(String((b && (b.name || b.id)) || ''));
}

/**
 * The smart-form "Fields" editor: lists the binding row's `fields` config and
 * lets the author add / edit / remove / REORDER fields (label, name, type,
 * required, plus pipe-separated `options` for selects). Every mutation reports
 * the new fields array through `onChange(fields)` so hosts persist it through
 * the SAME wiring save path as every other edit (`createWiringSaver` → save +
 * preview). Per-field unknown keys are preserved on edit; reordering is a
 * pure array reorder (rows keep their identity and unknown keys).
 *
 * Pure DOM; no side effects until called (safe to import in Node).
 *
 * @param {{fields?: ?object[], onChange?: (fields: object[]) => void}} [opts]
 * @returns {HTMLElement} the editor element
 */
export function createFieldsEditor(opts = {}) {
  let list = Array.isArray(opts.fields) ? opts.fields : [];

  const commit = (next) => {
    list = next;
    build();
    if (typeof opts.onChange === 'function') opts.onChange(next);
  };
  const patch = (index, partial) => commit(
    list.map((fd, i) => (i === index ? { ...fd, ...partial } : fd)),
  );
  const removeAt = (index) => {
    const next = list.slice();
    next.splice(index, 1);
    commit(next);
  };
  const moveAt = (from, to) => {
    if (from === to || from < 0 || from >= list.length || to < 0 || to >= list.length) return;
    const next = list.slice();
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    commit(next);
  };
  const addField = () => {
    const n = list.length + 1;
    commit([...list, { name: `field_${n}`, label: `Field ${n}`, type: 'text', required: false }]);
  };

  function miniInput(labelText, value, onCommit, { type = 'text' } = {}) {
    const wrap = document.createElement('label');
    wrap.className = 'eds-field eds-mf';
    const cap = document.createElement('span');
    cap.className = 'eds-field-label';
    cap.textContent = labelText;
    const el = document.createElement('input');
    el.type = type;
    el.value = value == null ? '' : String(value);
    el.addEventListener('change', () => onCommit(el));
    wrap.append(cap, el);
    return { wrap, el };
  }

  function miniSelect(labelText, value, types, onCommit) {
    const wrap = document.createElement('label');
    wrap.className = 'eds-field eds-mf';
    const cap = document.createElement('span');
    cap.className = 'eds-field-label';
    cap.textContent = labelText;
    const el = document.createElement('select');
    // Keep an out-of-list value (e.g. a seeded `submit` row) selectable.
    (value && !types.includes(value) ? [value, ...types] : types).forEach((t) => {
      const option = document.createElement('option');
      option.value = t;
      option.textContent = t;
      if (t === value) option.selected = true;
      el.append(option);
    });
    el.addEventListener('change', () => onCommit(el));
    wrap.append(cap, el);
    return { wrap, el };
  }

  function miniCheck(labelText, checked, onCommit) {
    const wrap = document.createElement('label');
    wrap.className = 'eds-field eds-mf eds-mf--check';
    const el = document.createElement('input');
    el.type = 'checkbox';
    el.checked = checked === true || checked === 'yes';
    el.addEventListener('change', () => onCommit(el));
    const cap = document.createElement('span');
    cap.className = 'eds-field-label';
    cap.textContent = labelText;
    wrap.append(el, cap);
    return { wrap, el };
  }

  function build() {
    rows.textContent = '';
    if (list.length === 0) {
      const hint = document.createElement('div');
      hint.className = 'eds-fields-empty';
      hint.textContent = 'No fields configured — the block renders its data source fields.';
      rows.append(hint);
      return;
    }
    list.forEach((fd, index) => {
      const row = document.createElement('div');
      row.className = 'eds-field-row';
      row.setAttribute('data-field-index', String(index));

      const label = miniInput('Label', fd.label || '', (el) => patch(index, { label: el.value }));
      const name = miniInput('Name', fd.name || '', (el) => patch(index, { name: el.value }));
      const type = miniSelect('Type', fd.type || 'text', FIELD_TYPES, (el) => patch(index, { type: el.value }));
      const required = miniCheck('Required', fd.required, (el) => patch(index, { required: el.checked }));
      row.append(label.wrap, name.wrap, type.wrap, required.wrap);

      if (fd.type === 'select') {
        const options = Array.isArray(fd.options) ? fd.options.join('|') : (fd.options || '');
        const opts = miniInput('Options (pipe-separated)', options,
          (el) => patch(index, { options: el.value }));
        row.append(opts.wrap);
      }

      // Move up / move down: reorder the fields array (the submit row is a
      // normal row — wherever it sits is where the button renders).
      const what = fd.label || fd.name || `field ${index + 1}`;
      const mkMove = (dir, glyph) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `eds-btn eds-field-move-btn eds-field-move--${dir < 0 ? 'up' : 'down'}`;
        btn.textContent = glyph;
        btn.setAttribute('aria-label', `Move ${what} ${dir < 0 ? 'up' : 'down'}`);
        btn.disabled = index === (dir < 0 ? 0 : list.length - 1);
        btn.addEventListener('click', () => moveAt(index, index + dir));
        return btn;
      };
      const actions = document.createElement('div');
      actions.className = 'eds-field-actions';
      actions.append(mkMove(-1, '↑'), mkMove(1, '↓'));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'eds-btn eds-btn--danger eds-field-remove';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => removeAt(index));
      actions.append(remove);
      row.append(actions);

      rows.append(row);
    });
  }

  const root = document.createElement('div');
  root.className = 'eds-fields-editor';
  const title = document.createElement('div');
  title.className = 'eds-inspector-title';
  title.textContent = 'Fields';
  const rows = document.createElement('div');
  rows.className = 'eds-fields-list';
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'eds-btn eds-fields-add';
  add.textContent = 'Add field';
  add.addEventListener('click', addField);
  root.append(title, rows, add);
  build();
  return root;
}

/**
 * Create the shared node canvas. Pure DOM; no side effects until `render()`.
 *
 * @param {HTMLElement} host element to render into (overlay shadow root or a
 *   palette container div).
 * @param {{mode?:'anchored'|'schematic',
 *          pagePath?: (string|()=>string),
 *          onChange?: (json:object, action:string)=>void,
 *          status?: (text:string)=>void,
 *          onMeasureBlocks?: (blocks:object[])=>void}} [opts]
 *   - `mode: 'anchored'` positions nodes over live DOM rects (overlay);
 *     `mode: 'schematic'` lays blocks out in a computed grid (palette).
 *   - `pagePath` the current document path (string or getter) that scopes the
 *     `page` column of wires/bindings.
 *   - `onChange(json, action)` fires after every user mutation; the host
 *     persists via `studio.saveWiring` and applies the result live.
 *   - `status(text)` reports save/auth state to the host's status line.
 * @returns {object} canvas controller
 */
export function createCanvas(host, opts = {}) {
  const mode = opts.mode === 'anchored' ? 'anchored' : 'schematic';

  let blocks = [];
  let wiring = emptyWiringJson();
  let selected = null; // { type:'node'|'wire', id:string, index?:number }
  let draft = null;    // { sourceBlock, sourcePort, x, y }
  let rafPending = false;

  const columns = () => Math.max(1, Math.min(3, blocks.length));

  const root = document.createElement('div');
  root.className = 'eds-canvas eds-canvas--' + mode;

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'eds-wires');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  // Schematic coordinates are CSS pixels; a viewBox would scale just the
  // SVG with the pane and disconnect the edges from the HTML cards.
  if (mode === 'anchored') svg.setAttribute('preserveAspectRatio', 'none');

  const nodesLayer = document.createElement('div');
  nodesLayer.className = 'eds-nodes';

  const inspector = document.createElement('div');
  inspector.className = 'eds-inspector';

  root.append(svg, nodesLayer, inspector);
  host.append(root);

  function nodePos(b, i) {
    if (mode === 'anchored' && b.rect) {
      const r = b.rect;
      // Card top-left sits on the block's top-left corner; left is clamped into the viewport.
      // Top is not clamped, so scrolled-off cards stay at their real position.
      // Height matches the schematic card so title, ports and binding fit.
      const vw = typeof window !== 'undefined' ? window.innerWidth : Infinity;
      const left = Math.min(Math.max(0, r.left), Math.max(0, vw - NODE_W));
      return { left, top: r.top, width: NODE_W, height: SCHEMATIC_NODE_H };
    }
    const cols = mode === 'schematic' ? columns() : 1;
    const height = mode === 'schematic' ? SCHEMATIC_NODE_H : NODE_H;
    return {
      left: CANVAS_PAD + (i % cols) * (NODE_W + SCHEMATIC_COLUMN_GAP),
      top: CANVAS_PAD + Math.floor(i / cols) * (height + NODE_GAP),
      width: NODE_W,
      height,
    };
  }

  function portAnchor(b, side) {
    const p = nodePos(b, blocks.indexOf(b));
    const y = p.top + p.height / 2;
    return side === 'out'
      ? { x: p.left + p.width, y }
      : { x: p.left, y };
  }

  function bezier(x1, y1, x2, y2) {
    const dx = Math.max(40, Math.abs(x2 - x1) * 0.5);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  }

  function currentWires() {
    return wiresForPage(wiring, pagePath());
  }

  function pagePath() {
    const ctxPage = opts.pagePath;
    return typeof ctxPage === 'function' ? ctxPage() : (ctxPage || '/');
  }

  function render() {
    if (rafPending) return;
    rafPending = true;
    const doRender = () => {
      rafPending = false;
      if (mode === 'anchored' && typeof window !== 'undefined') {
        svg.setAttribute('viewBox', `0 0 ${window.innerWidth} ${window.innerHeight}`);
      }
      if (mode === 'anchored' && opts.onMeasureBlocks) opts.onMeasureBlocks(blocks);
      drawWires();
      drawNodes();
      drawInspector();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(doRender);
    else doRender();
  }

  function drawWires() {
    svg.textContent = '';
    currentWires().forEach((w, index) => {
      const s = portAnchorById(w.sourceBlock, 'out');
      const t = portAnchorById(w.targetBlock, 'in');
      if (!s || !t) return;
      const isSel = selected && selected.type === 'wire' && selected.index === index;
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', 'eds-wire' + (isSel ? ' eds-wire--selected' : ''));
      g.setAttribute('data-wire-index', String(index));
      const hit = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      hit.setAttribute('d', bezier(s.x, s.y, t.x, t.y));
      hit.setAttribute('class', 'eds-wire-hit');
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      line.setAttribute('d', bezier(s.x, s.y, t.x, t.y));
      line.setAttribute('class', 'eds-wire-line');
      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('x', (s.x + t.x) / 2);
      label.setAttribute('y', (s.y + t.y) / 2 - 6);
      label.setAttribute('class', 'eds-wire-label');
      label.textContent = `${w.sourcePort || ''}→${w.targetPort || ''}`.trim();
      g.append(hit, line, label);
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        selected = { type: 'wire', index };
        render();
      });
      svg.append(g);
    });

    // Draft wire while dragging
    if (draft) {
      const s = portAnchorById(draft.sourceBlock, 'out');
      if (s) {
        const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p.setAttribute('d', bezier(s.x, s.y, draft.x, draft.y));
        p.setAttribute('class', 'eds-wire-line eds-wire--draft');
        svg.append(p);
      }
    }
  }

  function portAnchorById(id, side) {
    const i = blocks.findIndex((b) => b.id === id);
    if (i < 0) return null;
    return portAnchor(blocks[i], side);
  }

  function drawNodes() {
    nodesLayer.textContent = '';
    blocks.forEach((b, i) => {
      const p = nodePos(b, i);
      const node = document.createElement('div');
      node.className = 'eds-node' + (isNodeSelected(b.id) ? ' eds-node--selected' : '');
      node.style.left = `${p.left}px`;
      node.style.top = `${p.top}px`;
      node.style.width = `${p.width}px`;
      node.style.height = `${p.height}px`;
      node.setAttribute('data-block-id', b.id);

      const title = document.createElement('div');
      title.className = 'eds-node-title';
      title.textContent = b.name || b.id;

      const ports = document.createElement('div');
      ports.className = 'eds-node-ports';
      const outs = (b.ports && b.ports.outputs) || [];
      const ins = (b.ports && b.ports.inputs) || [];
      if (outs.length) {
        const out = document.createElement('span');
        out.className = 'eds-port eds-port--out';
        out.title = 'Drag to a target block to add a wire';
        out.textContent = `→ ${outs.join(', ')}`;
        out.addEventListener('mousedown', (e) => startDrag(e, b, outs[0]));
        ports.append(out);
      }
      if (ins.length) {
        const inp = document.createElement('span');
        inp.className = 'eds-port eds-port--in';
        inp.textContent = `← ${ins.join(', ')}`;
        ports.append(inp);
      }

      const binding = bindingForBlock(wiring, b.id, pagePath());
      if (binding && binding.dataSource) {
        const ds = document.createElement('div');
        ds.className = 'eds-node-ds';
        ds.textContent = binding.dataSource;
        node.append(title, ports, ds);
      } else {
        node.append(title, ports);
      }

      node.addEventListener('click', (e) => {
        e.stopPropagation();
        selected = { type: 'node', id: b.id };
        render();
      });
      nodesLayer.append(node);
    });
  }

  function isNodeSelected(id) {
    return selected && selected.type === 'node' && selected.id === id;
  }

  function field(label, key, value, { type = 'text', options, disabled } = {}) {
    const wrap = document.createElement('label');
    wrap.className = 'eds-field';
    const cap = document.createElement('span');
    cap.className = 'eds-field-label';
    cap.textContent = label;
    let input;
    if (options) {
      input = document.createElement('select');
      options.forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o; opt.textContent = o;
        if (o === value) opt.selected = true;
        input.append(opt);
      });
    } else {
      input = document.createElement('input');
      input.type = type;
      input.value = value || '';
    }
    if (disabled) input.disabled = true;
    // Route through the canvas's own editField, which mutates the current
    // wiring (preserving unknown columns) and then calls onChange(json, action).
    input.addEventListener('change', () => editField(key, input.value));
    wrap.append(cap, input);
    return wrap;
  }

  function drawInspector() {
    inspector.textContent = '';
    if (!selected) {
      const hint = document.createElement('div');
      hint.className = 'eds-inspector-empty';
      hint.textContent = 'Select a block to edit its binding, or a wire to edit/delete it. Drag from an output port to connect blocks.';
      inspector.append(hint);
      return;
    }

    if (selected.type === 'wire') {
      const w = currentWires()[selected.index];
      if (!w) { selected = null; return drawInspector(); }
      inspector.append(section('Wire', [
        row('From', `${w.sourceBlock || '?'} · ${w.sourcePort || '?'}`),
        row('To', `${w.targetBlock || '?'} · ${w.targetPort || '?'}`),
        field('Transform', 'transform', w.transform || 'passthrough'),
        field('URL sync params', 'urlSync', w.urlSync || ''),
        button('Delete wire', 'danger', () => onDeleteWire(selected.index)),
      ]));
      return;
    }

    // node → binding inspector
    const b = blocks.find((x) => x.id === selected.id);
    const binding = bindingForBlock(wiring, b.id, pagePath());
    const base = binding || { page: pagePath(), blockId: b.id };
    inspector.append(section(`Block: ${b.name || b.id}`, [
      field('Bound sheet (data source)', 'dataSource', base.dataSource || ''),
      field('Layout', 'layout', base.layout || '', { options: ['cards', 'table', 'list', 'grid', 'directory'] }),
      field('Facet columns', 'facetColumns', base.facetColumns || ''),
    ]));
    // Phase B form fields — rendered in their own group, read + round-tripped.
    inspector.append(section('Form delivery (Phase B)', [
      field('Notify email', 'notifyEmail', base.notifyEmail || ''),
      field('Spam protection', 'spamProtection', base.spamProtection || 'off',
        { options: ['off', 'turnstile', 'hcaptcha'] }),
      field('Confirmation message', 'confirmationMessage', base.confirmationMessage || ''),
      field('Webhook URL', 'webhookUrl', base.webhookUrl || ''),
    ], true));

    // smart-form: configurable field list. Edits mutate the binding row's
    // `fields` through editField → the same onChange → save/preview path.
    if (isSmartFormBlock(b)) {
      const fieldsSection = document.createElement('div');
      fieldsSection.className = 'eds-inspector-section';
      fieldsSection.append(createFieldsEditor({
        fields: binding && Array.isArray(binding.fields) ? binding.fields : [],
        onChange: (fields) => editField('fields', fields),
      }));
      inspector.append(fieldsSection);
    }
  }

  function section(title, children, upcoming) {
    const s = document.createElement('div');
    s.className = 'eds-inspector-section' + (upcoming ? ' eds-inspector-section--upcoming' : '');
    const h = document.createElement('div');
    h.className = 'eds-inspector-title';
    h.textContent = upcoming ? `${title} (Phase B)` : title;
    s.append(h, ...children);
    return s;
  }

  function row(label, value) {
    const r = document.createElement('div');
    r.className = 'eds-inspector-row';
    const l = document.createElement('span'); l.className = 'eds-field-label'; l.textContent = label;
    const v = document.createElement('span'); v.className = 'eds-inspector-value'; v.textContent = value;
    r.append(l, v);
    return r;
  }

  function button(label, variant, onAction) {
    const b = document.createElement('button');
    b.className = `eds-btn eds-btn--${variant || 'default'}`;
    b.textContent = label;
    b.addEventListener('click', onAction);
    return b;
  }

  /* --------------------------- interactions --------------------------- */

  function startDrag(e, block, sourcePort) {
    e.preventDefault();
    e.stopPropagation();
    draft = { sourceBlock: block.id, sourcePort };
    root.classList.add('eds-dragging');
    const move = (ev) => {
      const rect = mode === 'schematic' ? svg.getBoundingClientRect() : null;
      draft.x = ev.clientX - (rect?.left || 0);
      draft.y = ev.clientY - (rect?.top || 0);
      drawWires();
    };
    move(e);
    const up = (ev) => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      root.classList.remove('eds-dragging');
      const target = hitBlock(ev);
      draft = null;
      if (target && target.id !== block.id) addWire(block.id, sourcePort, target.id, firstInput(target));
      else drawWires();
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }

  function hitBlock(ev) {
    const el = document.elementFromPoint(ev.clientX, ev.clientY);
    const node = el && el.closest ? el.closest('[data-block-id]') : null;
    if (!node) return null;
    return blocks.find((b) => b.id === node.getAttribute('data-block-id')) || null;
  }

  function firstInput(block) {
    return ((block.ports && block.ports.inputs) || [])[0] || '';
  }

  function addWire(sourceBlock, sourcePort, targetBlock, targetPort) {
    const page = pagePath();
    const rows = getSheet(wiring, 'wires')?.data || [];
    const next = upsertRow(rows, (r) =>
      r.page === page && r.sourceBlock === sourceBlock
        && r.targetBlock === targetBlock && r.sourcePort === sourcePort,
    { page, sourceBlock, sourcePort, targetBlock, targetPort, transform: 'passthrough', urlSync: '' });
    wiring = setSheet(wiring, 'wires', next);
    selected = null;
    render();
    opts.onChange && opts.onChange(wiring, 'addWire');
  }

  function editField(key, value) {
    if (!selected) return;
    if (selected.type === 'wire') {
      const wire = currentWires()[selected.index];
      if (!wire) return;
      const rows = getSheet(wiring, 'wires').data;
      wiring = setSheet(wiring, 'wires', rows.map((r) => (r === wire ? { ...r, [key]: value } : r)));
    } else {
      const rows = getSheet(wiring, 'bindings')?.data || [];
      const binding = bindingForBlock(wiring, selected.id, pagePath());
      const next = binding
        ? rows.map((r) => (r === binding ? { ...r, [key]: value } : r))
        : [...rows, { [key]: value, blockId: selected.id, page: pagePath() }];
      wiring = setSheet(wiring, 'bindings', next);
    }
    render();
    opts.onChange && opts.onChange(wiring, `edit:${key}`);
  }

  function onDeleteWire(index) {
    const wire = currentWires()[index];
    if (!wire) return;
    const rows = getSheet(wiring, 'wires').data;
    wiring = setSheet(wiring, 'wires', removeRow(rows, (r) => r === wire));
    selected = null;
    render();
    opts.onChange && opts.onChange(wiring, 'deleteWire');
  }

  /* ------------------------------ public ------------------------------ */

  function setBlocks(next) {
    blocks = next || [];
    if (mode === 'schematic') {
      const cols = columns();
      const rows = Math.max(1, Math.ceil(blocks.length / cols));
      root.style.minWidth = `${CANVAS_PAD * 2 + cols * NODE_W + (cols - 1) * SCHEMATIC_COLUMN_GAP}px`;
      root.style.minHeight = `max(100%, ${CANVAS_PAD * 2 + rows * SCHEMATIC_NODE_H + (rows - 1) * NODE_GAP}px)`;
    }
    render();
  }

  function setWiring(next) {
    wiring = next || emptyWiringJson();
    render();
  }

  function destroy() {
    if (root.parentNode) root.parentNode.removeChild(root);
    blocks = [];
    wiring = emptyWiringJson();
    selected = null;
    draft = null;
  }

  return {
    setBlocks,
    setWiring,
    getWiring: () => wiring,
    render,
    refresh: render,
    destroy,
    // expose field editor for hosts that build custom inspectors
    editField,
  };
}

/**
 * Read the page's live blocks from the DOM + `window.hlx.blockBus.blocks`.
 * Returns `[{ id, name, ports, rect }]` for `[data-wiring-block-id]` elements.
 * Browser-only.
 * @returns {object[]}
 */
export function readLiveBlocks() {
  const els = (typeof document !== 'undefined' ? document.querySelectorAll('[data-wiring-block-id]') : []);
  const bus = (typeof window !== 'undefined' && window.hlx && window.hlx.blockBus) ? window.hlx.blockBus : null;
  const list = [];
  els.forEach((el) => {
    const id = el.getAttribute('data-wiring-block-id');
    const busBlock = bus && bus.blocks ? bus.blocks[id] : null;
    const name = (busBlock && busBlock.name) || id;
    const ports = (busBlock && busBlock.ports)
      || { inputs: [], outputs: [] };
    list.push({ id, name, ports, rect: el.getBoundingClientRect() });
  });
  return list;
}

/**
 * Extract block ids from a DA-source HTML document (palette has no live DOM).
 * Blocks are identified by `data-wiring-block-id`; ports default to a single
 * in/out pair unless a `data-wiring-ports` attribute (JSON) is present.
 * Browser/Node-safe (string parsing only).
 * @param {string} html
 * @returns {object[]}
 */
export function blocksFromHtml(html) {
  const list = [];
  const re = /<[^>]*\bdata-wiring-block-id="([^"]+)"[^>]*>/g;
  let m;
  while ((m = re.exec(html || '')) !== null) {
    const id = m[1];
    const tag = m[0];
    const portsMatch = tag.match(/data-wiring-ports="([^"]*)"/);
    let ports = { inputs: ['filterState'], outputs: ['filterState'] };
    if (portsMatch) {
      try { ports = { inputs: [], outputs: [], ...(JSON.parse(decodeURIComponent(portsMatch[1])) || {}) }; }
      catch { /* keep default ports */ }
    }
    list.push({ id, name: id, ports, rect: null });
  }
  return list;
}

/**
 * Apply a freshly-saved wiring payload to the in-page block bus so live
 * blocks (e.g. the smart-form fields) update without a page reload — the CDN
 * copy can lag the DA source, so re-fetching (`blockBus.reload()`) right
 * after a save may still serve stale wiring. No-op in the palette (no live
 * bus). Browser-only.
 * @returns {boolean} true if a bus applied the payload
 */
export function applyWiringToPage(json) {
  if (typeof window !== 'undefined' && window.hlx && window.hlx.blockBus
    && typeof window.hlx.blockBus.applyWiring === 'function') {
    window.hlx.blockBus.applyWiring(json);
    return true;
  }
  return false;
}

/**
 * Publish a saved wiring: apply it to the live page immediately, then trigger
 * an Admin preview so other clients pick it up. A preview failure is returned,
 * not thrown — the local apply already made the change visible.
 * @param {object} studio from {@link createStudio}
 * @param {object} json the saved wiring document
 * @param {string[]} [paths] preview paths (default: the wiring document)
 * @returns {Promise<{applied:boolean,previewError:?Error}>}
 */
export async function publishSavedWiring(studio, json, paths = [WIRING_PATH]) {
  const applied = applyWiringToPage(json);
  let previewError = null;
  try {
    await studio.preview(paths);
  } catch (err) {
    previewError = err instanceof Error ? err : new Error(String(err));
  }
  return { applied, previewError };
}
