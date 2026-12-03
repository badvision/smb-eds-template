/**
 * Visual Wiring Studio — in-page overlay (Phase A)
 * ============================================================
 * `<eds-wiring-overlay>`: a Shadow-DOM overlay drawn on top of the LIVE page
 * (Preview / Live / Dev) that anchors one node per `[data-wiring-block-id]`
 * block over its real DOM rect and draws the current wiring.json as Bezier
 * wires. Authors click a node for the plain-English binding inspector, drag
 * from an output port to a block to add a wire, and click a wire to edit or
 * delete it. Saving writes `/config/wiring.json` back through the shared DA
 * Source client (wiring-studio.js), triggers an Admin preview, and calls
 * `window.hlx.blockBus.reload()` so the new connections work immediately.
 *
 * PRODUCTION-LEAK IMMUNITY (plan §5 gate 2) — this is the load-bearing gate:
 *   - This module has ZERO side effects on import. Importing it injects
 *     nothing into the page and registers no custom elements.
 *   - Nothing is created until `init()` is explicitly called — and it is only
 *     called from the Sidekick `custom:wiring-toggle` handler in scripts.js,
 *     which the extension only dispatches in dev/preview/live/prod (NEVER
 *     Edit/Admin) and only for authors with the Sidekick installed. An
 *     unauthenticated visitor (no Sidekick, no toggle) therefore sees zero
 *     overlay UI, on Preview or on Published `.aem.live`.
 *   - `init()` toggles: the first call builds the overlay, the second call
 *     self-removes it cleanly.
 *
 * The overlay sources blocks from the live DOM (`[data-wiring-block-id]`) and
 * `window.hlx.blockBus.blocks` ({id,name,ports}); wiring comes from the site's
 * current `/config/wiring.json` via the DA Source client.
 *
 * org/site/ref are derived from the page's own EDS host name
 * (`{ref}--{site}--{org}.aem.page`), since the overlay runs in-page (there is
 * no palette `?owner=&repo=` query string here).
 */

import {
  parsePaletteUrl,
  createStudio,
  createCanvas,
  readLiveBlocks,
  reloadBlockBus,
  WIRING_PATH,
  WiringConflictError,
} from './wiring-studio.js';

let active = false;
let overlayEl = null;
let shadow = null;
let canvas = null;
let studio = null;
let baseline = null; // Last-Modified of the wiring doc as loaded
let ctx = null;
let statusEl = null;
let scrollHandler = null;
let resizeHandler = null;
let ro = null; // ResizeObserver

/**
 * Fetch the shared stylesheet and return its text (single source of truth is
 * `wiring.css`, served same-origin next to this module). Returns '' on failure
 * so the overlay still functions (unstyled) rather than blocking.
 */
async function loadCss() {
  try {
    const href = new URL('./wiring.css', import.meta.url).href;
    const res = await fetch(href, { cache: 'no-cache' });
    if (!res.ok) return '';
    return await res.text();
  } catch {
    return '';
  }
}

function setStatus(text) {
  if (statusEl) statusEl.textContent = text || '';
}

/** Persist the canvas's current wiring, preview it, and reload the block bus. */
async function commit(json, action) {
  if (!studio) return;
  try {
    setStatus(`Saving (${action})…`);
    const saved = await studio.saveWiring(json, { baseLastModified: baseline });
    baseline = saved.lastModified;
    setStatus('Previewing…');
    await studio.preview([WIRING_PATH]);
    // Re-apply the new wiring live without a full page refresh (plan 2b step 4).
    const reloaded = reloadBlockBus();
    setStatus(reloaded ? 'Saved & live' : 'Saved (reload page to apply)');
  } catch (err) {
    if (err instanceof WiringConflictError) {
      // Open-question #5: someone else edited wiring.json — warn, don't clobber.
      const proceed = (typeof window !== 'undefined' && window.confirm)
        ? window.confirm(
          'Another author updated /config/wiring.json after you opened it.\n'
          + 'Save anyway and overwrite their changes?',
        )
        : true;
      if (proceed) {
        try {
          const saved = await studio.saveWiring(json, { force: true });
          baseline = saved.lastModified;
          await studio.preview([WIRING_PATH]);
          reloadBlockBus();
          setStatus('Saved (overwrote newer changes)');
        } catch (e2) { setStatus(`Save failed: ${e2.message}`); }
      } else {
        setStatus('Save cancelled (newer changes detected)');
      }
    } else {
      setStatus(`Save failed: ${err.message}`);
    }
  }
}

function teardown() {
  if (scrollHandler) { window.removeEventListener('scroll', scrollHandler); window.removeEventListener('resize', scrollHandler); scrollHandler = null; }
  if (ro) { try { ro.disconnect(); } catch { /* noop */ } ro = null; }
  if (canvas) { canvas.destroy(); canvas = null; }
  if (overlayEl && overlayEl.parentNode) overlayEl.parentNode.removeChild(overlayEl);
  overlayEl = null;
  shadow = null;
  studio = null;
  ctx = null;
  baseline = null;
  statusEl = null;
  active = false;
}

/**
 * Toggle the wiring overlay. Called by scripts.js on `custom:wiring-toggle`.
 * First call builds + shows; second call self-removes. Safe to call any number
 * of times; all work is guarded so a double-fire cannot stack two overlays.
 * @returns {Promise<boolean>} true if the overlay is now active
 */
export async function init() {
  if (active) { teardown(); return false; }
  if (typeof document === 'undefined' || !document.body) return false;

  // Derive org/site/ref + referrer from the current in-page URL.
  const pageUrl = window.location.href;
  ctx = parsePaletteUrl(pageUrl);
  ctx.referrer = pageUrl;
  ctx.docPath = window.location.pathname;

  overlayEl = document.createElement('eds-wiring-overlay');
  // Tag contains a hyphen, so attachShadow is allowed without registering a
  // custom element (keeps import side-effect-free). Pin the host to the
  // viewport and make it click-through; the Shadow-DOM children re-enable
  // pointer events on nodes/wires/inspector.
  overlayEl.style.cssText =
    'position:fixed;inset:0;z-index:2147483000;pointer-events:none;display:block;';
  shadow = overlayEl.attachShadow({ mode: 'open' });

  // Styles first so the canvas renders styled.
  const style = document.createElement('style');
  style.textContent = await loadCss();
  shadow.append(style);

  // Full-viewport, click-through host; interactive children re-enable pointer.
  const host = document.createElement('div');
  host.className = 'eds-overlay-host';
  shadow.append(host);

  const bar = document.createElement('div');
  bar.className = 'eds-status-bar';
  statusEl = document.createElement('span');
  statusEl.className = 'eds-status';
  statusEl.textContent = 'Loading wiring…';
  const hint = document.createElement('span');
  hint.className = 'eds-status-hint';
  hint.textContent = 'Click a block · drag from an output port to connect · click a wire to edit';
  bar.append(statusEl, hint);
  shadow.append(bar);

  let backend;
  try {
    studio = createStudio(ctx);
    backend = await studio.detect();
  } catch (err) {
    setStatus(`Backend detection failed: ${err.message}`);
    return false;
  }
  ctx.backend = backend;

  let wiring;
  try {
    const loaded = await studio.loadWiring();
    wiring = loaded.json;
    baseline = loaded.lastModified;
  } catch (err) {
    setStatus(`Could not load wiring: ${err.message}`);
    return false;
  }

  canvas = createCanvas(host, {
    mode: 'anchored',
    pagePath: () => ctx.docPath,
    onChange: (json, action) => { commit(json, action); },
    status: setStatus,
  });
  canvas.setBlocks(readLiveBlocks());
  canvas.setWiring(wiring);
  setStatus(`Wiring Mode · ${backend} · ${ctx.docPath}`);

  // Keep nodes glued to blocks across scroll / resize / layout shifts.
  // rAF-throttled so a burst of scroll events does one DOM read per frame.
  let measureQueued = false;
  const remeasure = () => {
    if (measureQueued || !canvas) return;
    measureQueued = true;
    const job = () => { measureQueued = false; if (canvas) canvas.setBlocks(readLiveBlocks()); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(job);
    else job();
  };
  scrollHandler = remeasure;
  window.addEventListener('scroll', remeasure, { passive: true });
  window.addEventListener('resize', remeasure, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(remeasure);
    ro.observe(document.documentElement);
  }

  (document.body || document.documentElement).append(overlayEl);
  active = true;
  return true;
}

export default { init };
