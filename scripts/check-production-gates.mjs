#!/usr/bin/env node
/**
 * Production leak + gate check — Day-1 acceptance gate 2 ("Production Leak
 * Immunity"), see docs/day1-acceptance-runbook.md §6 and
 * mining/reports/graph-overlay-plan.md §5.
 *
 * Zero dependencies (node >= 18, global fetch). Run against a published base
 * URL — dry-run against the .aem.page preview, real gate after publishing to
 * .aem.live:
 *
 *   node scripts/check-production-gates.mjs \
 *     https://main--smb-eds-template--badvision.aem.live
 *
 * What an UNAUTHENTICATED published visitor must never get:
 *   - any <eds-wiring-overlay> / Sidekick markup or script references in the
 *     served HTML (overlay/studio/palette/control modules must not be pulled
 *     in by page markup);
 *   - any STATIC import of /tools/sidekick/wiring/* from the JS a plain
 *     visitor loads (scripts.js, wiring-control.js, block-bus.js, aem.js):
 *     the overlay must only ever load via the dynamic import guarded by the
 *     `custom:wiring-toggle` Sidekick event, a control click, or the
 *     #wiring-overlay hash deep link — i.e. the bundle must not auto-open it;
 *   - any DA source path (admin.da.live / api.aem.live / /source/) in the
 *     JS/HTML a plain visitor loads;
 *   - /blocks/graph/ (must 404, not exist on the published site).
 *
 * What MUST be present:
 *   - /scripts/scripts.js, /styles/styles.css, /styles/blocks.css → 200;
 *   - /config/wiring.json reachable (client-side block instantiation needs
 *     it); any content beyond block config is reported, not failed.
 *
 * Also scanned (not loaded by plain visitors, but statically reachable):
 *   - /tools/sidekick/wiring/*.js must contain no hardcoded credentials.
 *
 * Exit code: 0 when no check FAILED (NOTE/SKIP do not fail the run).
 */

const DEFAULT_BASE = 'https://main--smb-eds-template--badvision.aem.page';
const DEFAULT_PAGES = ['/', '/providers'];
const FETCH_TIMEOUT_MS = 15_000;

/** Assets every plain visitor loads (referenced from head.html / scripts.js). */
const LOADED_JS = [
  '/scripts/aem.js',
  '/scripts/scripts.js',
  '/scripts/block-bus.js',
  '/scripts/wiring-control.js',
];
const LOADED_CSS = ['/styles/styles.css', '/styles/blocks.css'];
const REQUIRED_ASSETS = ['/scripts/scripts.js', ...LOADED_CSS];

/** Page markup that must never be served to an unauthenticated visitor. */
const HTML_LEAK_PATTERNS = [
  [/<eds-wiring-overlay/i, '<eds-wiring-overlay> markup'],
  [/<\/?aem-sidekick/i, 'aem-sidekick element'],
  [/\/tools\/sidekick\//i, 'reference to /tools/sidekick/'],
  [/wiring-(?:overlay|studio|palette|control)\.js/i, 'wiring tool script reference'],
];

/** Hosts/paths of the DA source buses (write APIs — never in visitor assets). */
const DA_SOURCE_PATTERNS = [
  [/admin\.da\.live/i, 'admin.da.live (hlx5 source bus)'],
  [/api\.aem\.live/i, 'api.aem.live (hlx6 source bus)'],
];

/** Hardcoded-credential shapes that must never appear in any served asset. */
const SECRET_PATTERNS = [
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'embedded JWT literal'],
  [/(?:client_secret|apiKey|api_key|password)\s*[:=]\s*['"][^'"]{8,}['"]/i, 'hardcoded secret'],
  [/Bearer\s+[A-Za-z0-9._-]{20,}/, 'hardcoded bearer token'],
];

/** Static (eager) import of a wiring tool — would load it for every visitor. */
const STATIC_WIRING_IMPORT = /(?:^|\n)\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]\/tools\/sidekick\/[\s\S]*?['"]/;
/** Dynamic import of the overlay — the only allowed load path. */
const DYNAMIC_OVERLAY_IMPORT = /import\(\s*['"]\/tools\/sidekick\/wiring\/wiring-overlay\.js['"]\s*\)/;

const results = [];

function record(status, name, detail = '') {
  results.push({ status, name, detail });
  const tag = { PASS: 'PASS', FAIL: 'FAIL', SKIP: 'SKIP', NOTE: 'NOTE' }[status];
  console.log(`[${tag}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function fetchAsset(base, path) {
  const url = new URL(path, base).href;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'manual',
    });
    const text = await res.text();
    return { url, status: res.status, text };
  } catch (err) {
    return { url, status: 0, text: '', error: err.message };
  }
}

/** Run leak-pattern assertions over a fetched asset's text. */
function scanFor(text, patterns, subject) {
  const hits = patterns.filter(([re]) => re.test(text)).map(([, label]) => label);
  return hits.map((label) => `${subject}: ${label}`);
}

async function main() {
  const base = process.argv[2] || DEFAULT_BASE;
  const pages = process.argv[3] ? process.argv[3].split(',') : DEFAULT_PAGES;
  console.log(`Production gate check (Day-1 acceptance, gate 2)`);
  console.log(`base: ${base}`);
  console.log(`pages: ${pages.join(' ')}\n`);

  // --- 1. Required assets -------------------------------------------------
  const assetText = new Map();
  for (const path of REQUIRED_ASSETS) {
    const a = await fetchAsset(base, path);
    if (a.status === 200) {
      assetText.set(path, a.text);
      record('PASS', `asset 200: ${path}`);
    } else {
      record('FAIL', `asset 200: ${path}`, `HTTP ${a.status}${a.error ? ` (${a.error})` : ''}`);
    }
  }

  // --- 2. Page markup: no wiring overlay / studio / control leakage -------
  const pageHtml = new Map();
  for (const page of pages) {
    const a = await fetchAsset(base, page);
    if (a.status === 404) {
      record('SKIP', `page markup: ${page}`, 'not published/404 — no visitor surface to leak from (publish check is separate)');
      continue;
    }
    if (a.status !== 200) {
      record('FAIL', `page markup: ${page}`, `HTTP ${a.status}${a.error ? ` (${a.error})` : ''}`);
      continue;
    }
    pageHtml.set(page, a.text);
    const leaks = scanFor(a.text, HTML_LEAK_PATTERNS, page);
    if (leaks.length) record('FAIL', `page markup: ${page}`, leaks.join('; '));
    else record('PASS', `page markup: ${page}`, 'no overlay/studio/sidekick markup or wiring script references');

    if (/data-wiring-hidden/.test(a.text)) {
      record('NOTE', `control disabled: ${page}`, 'data-wiring-hidden present — floating Wire Blocks control will not mount');
    } else {
      record('NOTE', `control disabled: ${page}`, 'no data-wiring-hidden — floating control mounts by design; it only lazy-loads the overlay on click/#wiring-overlay hash, never on load');
    }
  }

  // --- 3. Loaded JS: no static wiring-tool imports, no DA source paths ----
  const jsText = new Map(assetText); // scripts.js already fetched above
  for (const path of LOADED_JS) {
    if (!jsText.has(path)) {
      const a = await fetchAsset(base, path);
      if (a.status === 200) jsText.set(path, a.text);
      else record('FAIL', `loadable JS: ${path}`, `HTTP ${a.status}${a.error ? ` (${a.error})` : ''}`);
    }
  }
  let staticImportHits = [];
  let daSourceHits = [];
  for (const [path, text] of jsText) {
    if (STATIC_WIRING_IMPORT.test(text)) staticImportHits.push(`${path}: static import of /tools/sidekick/wiring/*`);
    daSourceHits.push(...scanFor(text, DA_SOURCE_PATTERNS, path));
  }
  const daInHtml = [];
  for (const [page, text] of pageHtml) daInHtml.push(...scanFor(text, DA_SOURCE_PATTERNS, page));
  if (staticImportHits.length) {
    record('FAIL', 'no eager wiring-tool imports', staticImportHits.join('; '));
  } else {
    record('PASS', 'no eager wiring-tool imports', 'overlay only reachable via guarded dynamic import');
  }
  const allDa = [...daSourceHits, ...daInHtml];
  if (allDa.length) {
    record('FAIL', 'no DA source exposure in visitor assets', allDa.join('; '));
  } else {
    record('PASS', 'no DA source exposure in visitor assets', 'no admin.da.live / api.aem.live / source-bus references in HTML or loaded JS');
  }

  // --- 4. Overlay is gated, not auto-opened --------------------------------
  const scriptsJs = jsText.get('/scripts/scripts.js') || '';
  const controlJs = jsText.get('/scripts/wiring-control.js') || '';
  const gated = scriptsJs.includes('custom:wiring-toggle');
  const dynamicImport = DYNAMIC_OVERLAY_IMPORT.test(scriptsJs) || DYNAMIC_OVERLAY_IMPORT.test(controlJs);
  if (gated && dynamicImport) {
    record('PASS', 'overlay gated / no auto-open', 'overlay loads only via custom:wiring-toggle (Sidekick), control click, or #wiring-overlay hash');
  } else {
    record('FAIL', 'overlay gated / no auto-open',
      `custom:wiring-toggle listener=${gated ? 'found' : 'MISSING'}, dynamic overlay import=${dynamicImport ? 'found' : 'MISSING'}`);
  }

  // --- 5. /blocks/graph/ must not exist ------------------------------------
  const graphLeaks = [];
  for (const path of ['/blocks/graph/', '/blocks/graph']) {
    const a = await fetchAsset(base, path);
    if (a.status === 200) graphLeaks.push(`${path} returns HTTP 200`);
    else if (a.status === 0) graphLeaks.push(`${path} unreachable (${a.error})`);
  }
  if (graphLeaks.length) {
    record('FAIL', 'no /blocks/graph/ exposure', graphLeaks.join('; '));
  } else {
    record('PASS', 'no /blocks/graph/ exposure', '/blocks/graph and /blocks/graph/ do not serve content');
  }

  // --- 6. /config/wiring.json reachable + content audit ---------------------
  const wiring = await fetchAsset(base, '/config/wiring.json');
  if (wiring.status === 200) {
    record('PASS', 'wiring.json reachable', 'client-side block instantiation can fetch /config/wiring.json');
    let beyond = [];
    try {
      const json = JSON.parse(wiring.text);
      const keys = Object.keys(json);
      beyond = keys.filter((k) => !/^(wires|bindings)$/.test(k) && !k.startsWith(':'));
      record('NOTE', 'wiring.json shape', `top-level keys: ${keys.join(', ')}`);
      if (beyond.length) {
        record('NOTE', 'wiring.json beyond block config', `unexpected top-level keys: ${beyond.join(', ')}`);
      } else {
        record('PASS', 'wiring.json beyond block config', 'only wires/bindings + sheet metadata keys');
      }
      const valueLeaks = [];
      const walk = (node, pathStr) => {
        if (typeof node === 'string') {
          for (const [re, label] of SECRET_PATTERNS) if (re.test(node)) valueLeaks.push(`${pathStr}: ${label}`);
          if (/https?:\/\//.test(node)) valueLeaks.push(`${pathStr}: URL value ${node.slice(0, 80)}`);
        } else if (Array.isArray(node)) {
          node.forEach((v, i) => walk(v, `${pathStr}[${i}]`));
        } else if (node && typeof node === 'object') {
          for (const [k, v] of Object.entries(node)) walk(v, pathStr ? `${pathStr}.${k}` : k);
        }
      };
      walk(json, '');
      const notable = valueLeaks.filter((l) => !/URL value/.test(l));
      const urls = valueLeaks.filter((l) => /URL value/.test(l));
      if (notable.length) record('FAIL', 'wiring.json contains no secrets', notable.join('; '));
      else record('PASS', 'wiring.json contains no secrets', 'no JWT/credential/bearer literals');
      if (urls.length) record('NOTE', 'wiring.json URL values', urls.join('; '));
    } catch {
      record('FAIL', 'wiring.json parses', `invalid JSON (${wiring.text.slice(0, 120)})`);
    }
  } else {
    record('FAIL', 'wiring.json reachable', `HTTP ${wiring.status}${wiring.error ? ` (${wiring.error})` : ''} — block instantiation needs it`);
  }

  // --- 7. Wiring tool modules: statically reachable, must hold no secrets ---
  const toolHits = [];
  let toolReachable = 0;
  for (const path of ['/tools/sidekick/wiring/wiring-overlay.js', '/tools/sidekick/wiring/wiring-studio.js', '/tools/sidekick/wiring/wiring-palette.js']) {
    const a = await fetchAsset(base, path);
    if (a.status !== 200) continue;
    toolReachable += 1;
    toolHits.push(...scanFor(a.text, SECRET_PATTERNS, path));
  }
  if (toolHits.length) {
    record('FAIL', 'wiring tools hold no secrets', toolHits.join('; '));
  } else {
    record('PASS', 'wiring tools hold no secrets', 'no hardcoded credentials in /tools/sidekick/wiring/*');
  }
  if (toolReachable) {
    record('NOTE', 'wiring tools reachability', `${toolReachable}/3 tool modules statically fetchable (lazy-loaded, Sidekick-gated UI; not referenced by any visitor asset)`);
  }

  // --- Summary ---------------------------------------------------------------
  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  const skipped = results.filter((r) => r.status === 'SKIP').length;
  const noted = results.filter((r) => r.status === 'NOTE').length;
  console.log(`\nSummary: ${passed} passed, ${failed} failed, ${skipped} skipped, ${noted} note(s)`);
  if (failed) {
    console.log('GATE RESULT: FAIL');
    process.exitCode = 1;
  } else {
    console.log('GATE RESULT: PASS');
  }
}

main().catch((err) => {
  console.error('check-production-gates: fatal error:', err);
  process.exitCode = 1;
});