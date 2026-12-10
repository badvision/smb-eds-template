/**
 * Visual Wiring Studio — in-page overlay (Phase A)
 * ============================================================
 * `<eds-wiring-overlay>`: a Shadow-DOM overlay drawn on top of the LIVE page
 * (Preview / Live / Dev) that anchors one node per `[data-wiring-block-id]`
 * block over its real DOM rect and draws the current wiring.json as Bezier
 * wires. Authors click a node for the plain-English binding inspector, drag
 * from an output port to a block to add a wire, and click a wire to edit or
 * delete it. Saving writes `/config/wiring.json` back through the shared DA
 * Source client (wiring-studio.js), triggers an Admin preview, and applies the
 * saved payload to `window.hlx.blockBus` so the new connections work
 * immediately. Auth rides the DA auth handoff app (`tools/wiring-auth`).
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
 * `window.hlx.blockBus.blocks` ({id,name,ports}). Wiring is read from the public
 * `/config/wiring.json`; saves go through the DA Source client.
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
  publishSavedWiring,
  mountDaAuthPanel,
  WIRING_PATH,
  WiringConflictError,
  createWiringSaver,
  emptyWiringJson,
} from './wiring-studio.js';

let session = null; // token of the open overlay; async steps bail out once it changes
let overlayEl = null;
let shadow = null;
let canvas = null;
let studio = null;
let save = null; // guarded saver for the open graph (createWiringSaver: source check + HEAD guard)
let ctx = null;
let statusEl = null;
let scrollHandler = null;
let resizeHandler = null;
let escHandler = null; // Esc-to-close keydown listener (added with the overlay)
let ro = null; // ResizeObserver
let paletteBtn = null; // "Palette" toggle in the status bar (null once torn down)
let palettePanel = null; // lazily-created iframe panel hosting the Wiring Studio
let paletteFrame = null;
let hintEl = null; // status-bar hint text (hidden while the palette panel is open)

/**
 * Announce open/close so in-page listeners (the floating Wire Blocks control
 * in scripts/wiring-control.js) can stay in sync no matter who toggled the
 * overlay. Guarded: minimal DOM stubs in tests have no dispatchEvent.
 */
function notifyState(open) {
  if (typeof document === 'undefined' || typeof document.dispatchEvent !== 'function') return;
  try {
    document.dispatchEvent(new CustomEvent('wiring-overlay-state', { detail: { open } }));
  } catch {
    // CustomEvent unavailable (test stub) — state sync is best-effort here.
  }
}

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

/** Publish a saved wiring: apply it to the live page now, preview for others. */
async function publish(json) {
  setStatus('Applying & previewing…');
  return publishSavedWiring(studio, json);
}

/** Persist the canvas's current wiring, then apply + preview it. */
async function commit(json, action) {
  if (!save) return;
  try {
    setStatus(`Saving (${action})…`);
    await save(structuredClone(json));
    const { applied, previewError } = await publish(json);
    setStatus(savedStatus(applied, previewError, false));
  } catch (err) {
    if (!(err instanceof WiringConflictError)) {
      setStatus(`Save failed: ${err.message}`);
      return;
    }
    // Open-question #5: with the rebase in createWiringSaver, a conflict now
    // means the DA source itself is gone — confirm before recreating it.
    const proceed = (typeof window !== 'undefined' && window.confirm)
      ? window.confirm(
        'The DA source for /config/wiring.json no longer exists.\n'
        + 'Recreate it from the wiring you edited?',
      )
      : true;
    if (!proceed) {
      setStatus('Save cancelled (DA source missing)');
      return;
    }
    try {
      await save(structuredClone(json), { force: true });
      const { applied, previewError } = await publish(json);
      setStatus(savedStatus(applied, previewError, true));
    } catch (e2) { setStatus(`Save failed: ${e2.message}`); }
  }
}

/** Accurate, loud status line after a save (never a silent success). */
function savedStatus(applied, previewError, overwrote) {
  const base = overwrote ? 'Saved (overwrote newer changes)' : 'Saved';
  if (previewError) return `${base} — preview trigger failed: ${previewError.message}`;
  if (!applied) return `${base} (reload page to apply)`;
  return overwrote ? 'Saved & live (overwrote newer changes)' : 'Saved & live';
}

function teardown() {
  if (scrollHandler) { window.removeEventListener('scroll', scrollHandler); window.removeEventListener('resize', scrollHandler); scrollHandler = null; }
  if (escHandler) {
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', escHandler);
    }
    escHandler = null;
  }
  if (ro) { try { ro.disconnect(); } catch { /* noop */ } ro = null; }
  if (canvas) { canvas.destroy(); canvas = null; }
  // The embedded Wiring Studio panel (if open) lives inside the overlay's
  // Shadow DOM, so removing the host closes it with the overlay.
  palettePanel = null;
  paletteFrame = null;
  paletteBtn = null;
  hintEl = null;
  if (overlayEl && overlayEl.parentNode) overlayEl.parentNode.removeChild(overlayEl);
  overlayEl = null;
  shadow = null;
  studio = null;
  ctx = null;
  save = null;
  statusEl = null;
  session = null;
  notifyState(false);
}

/**
 * Toggle the embedded Wiring Studio panel (the same schematic-mode studio the
 * Sidekick palette opens, at ./index.html) inside the overlay. The panel lives
 * in the overlay's Shadow DOM, so closing the overlay closes the palette too.
 */
function togglePalette() {
  if (!shadow) return;
  const showing = Boolean(palettePanel);
  if (showing) {
    if (palettePanel.parentNode && typeof palettePanel.parentNode.removeChild === 'function') {
      palettePanel.parentNode.removeChild(palettePanel);
    }
    palettePanel = null;
    paletteFrame = null;
  } else {
    palettePanel = document.createElement('div');
    palettePanel.className = 'eds-palette-panel';
    paletteFrame = document.createElement('iframe');
    paletteFrame.className = 'eds-palette-frame';
    paletteFrame.title = 'Wiring Studio';
    // The palette derives org/site from the EDS host and the document path
    // from `referrer`; same origin, no extra auth needed to view wiring.
    const ref = (typeof window !== 'undefined' && window.location) ? window.location.href : '';
    const base = new URL('./index.html', import.meta.url).href;
    paletteFrame.src = `${base}?referrer=${encodeURIComponent(ref)}`;
    palettePanel.append(paletteFrame);
    shadow.append(palettePanel);
  }
  if (paletteBtn) {
    paletteBtn.setAttribute('aria-expanded', String(!showing));
    paletteBtn.textContent = showing ? 'Palette' : 'Hide palette';
  }
  // The palette panel covers the canvas; the hint and the overlay's own
  // inspector would just overlap it. (`showing` is the pre-toggle state:
  // false means the panel is now open.)
  if (hintEl) hintEl.style.display = showing ? '' : 'none';
  if (overlayEl) overlayEl.classList.toggle('eds-palette-open', !showing);
}

const PUBLIC_WIRING_URL = '/config/wiring.json';

/**
 * Read the page's wiring from the public same-origin `/config/wiring.json`.
 * The graph needs no author auth: the document is public and the blocks are
 * already on the page. Auth is needed only to save (studio.saveWiring).
 * @returns {Promise<object>} the wiring envelope
 */
export async function loadPublicWiring(fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(PUBLIC_WIRING_URL, { cache: 'no-cache' });
  if (res.status === 404) return emptyWiringJson();
  if (!res.ok) throw new Error(`wiring GET failed: ${res.status}`);
  return res.json();
}

/**
 * Toggle the wiring overlay. Called by scripts.js on `custom:wiring-toggle`.
 * The status shell is attached synchronously so every click shows feedback;
 * the graph then renders from public wiring and live blocks. A second call
 * while loading or open tears the overlay down. Safe to call repeatedly.
 * @returns {Promise<boolean>} true if the overlay is now open
 */
export async function init() {
  if (session) { teardown(); return false; }
  if (typeof document === 'undefined' || !document.body) return false;

  const current = {};
  session = current;

  // Derive org/site/ref + referrer from the current in-page URL.
  const pageUrl = window.location.href;
  ctx = parsePaletteUrl(pageUrl);
  ctx.referrer = pageUrl;
  ctx.docPath = window.location.pathname;
  studio = createStudio(ctx, {
    // The DA sign-in panel renders inside the overlay so its styles load with
    // the overlay stylesheet.
    mount: (href, hooks) => mountDaAuthPanel(shadow, href, hooks),
  });

  overlayEl = document.createElement('eds-wiring-overlay');
  // Tag contains a hyphen, so attachShadow is allowed without registering a
  // custom element (keeps import side-effect-free). Pin the host to the
  // viewport and make it click-through; the Shadow-DOM children re-enable
  // pointer events on nodes/wires/inspector.
  overlayEl.style.cssText =
    'position:fixed;inset:0;z-index:2147483000;pointer-events:none;display:block;';
  shadow = overlayEl.attachShadow({ mode: 'open' });

  // Styles fill in when loaded; the status shell below is visible before that.
  const style = document.createElement('style');
  shadow.append(style);
  loadCss().then((css) => { style.textContent = css; });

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
  hintEl = hint;
  paletteBtn = document.createElement('button');
  paletteBtn.type = 'button';
  paletteBtn.className = 'eds-btn eds-palette-toggle';
  paletteBtn.textContent = 'Palette';
  paletteBtn.setAttribute('aria-expanded', 'false');
  paletteBtn.setAttribute('aria-label', 'Toggle the Wiring Studio palette');
  paletteBtn.addEventListener('click', togglePalette);
  bar.append(statusEl, hint, paletteBtn);
  shadow.append(bar);

  (document.body || document.documentElement).append(overlayEl);
  notifyState(true);

  // Esc closes the overlay (and, with it, any open palette panel).
  escHandler = (e) => { if (e && e.key === 'Escape' && session) teardown(); };
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', escHandler);
  }

  let wiring;
  try {
    wiring = await loadPublicWiring();
  } catch (err) {
    if (session === current) setStatus(`Could not load wiring: ${err.message}`);
    return true;
  }
  if (session !== current) return false;
  save = createWiringSaver(studio, structuredClone(wiring));

  canvas = createCanvas(host, {
    mode: 'anchored',
    pagePath: () => ctx.docPath,
    onChange: (json, action) => { commit(json, action); },
    status: setStatus,
  });
  canvas.setBlocks(readLiveBlocks());
  canvas.setWiring(wiring);
  setStatus(`Wiring Mode · ${ctx.docPath}`);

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
  return true;
}

export default { init };
