/**
 * Floating "Wire Blocks" control — the visible, clickable affordance for the
 * in-page wiring overlay (`tools/sidekick/wiring/wiring-overlay.js`).
 *
 * Mounts one small pill button (bottom-right) that:
 *   - toggles the overlay via the overlay module's `init()` (same entry point
 *     the Sidekick "Wire Blocks" button uses, so both stay consistent),
 *   - keeps the URL in sync: open  => `#wiring-overlay` hash (replaceState,
 *     no scroll jump, no extra history entry), closed => hash removed,
 *   - opens automatically on load when the page is served with that hash
 *     (deep link), and follows back/forward hash navigation,
 *   - stays in sync with toggles from ANY source (Sidekick button, Esc) via
 *     the `wiring-overlay-state` event the overlay dispatches,
 *   - is a real <button> with aria-expanded + a visible focus ring.
 *
 * DISABLING (production / leak immunity): put `data-wiring-hidden` on <body>
 * (or <html>) and the control never mounts — e.g. via page markup or a block.
 * The overlay itself remains lazy-loaded and Sidekick-gated as before; this
 * module has zero side effects on import.
 */

/** URL hash that mirrors the overlay's open state. */
export const WIRING_HASH = '#wiring-overlay';

/** Event name the overlay dispatches on open/close (see wiring-overlay.js). */
export const STATE_EVENT = 'wiring-overlay-state';

/**
 * Mount the floating toggle button on <body>.
 * @param {object} deps injectable for tests: `document`, `window`, `loadOverlay`
 * @returns {?HTMLElement} the button, or null when disabled / no body
 */
export function mountWiringControl(deps = {}) {
  const doc = deps.document || (typeof document !== 'undefined' ? document : null);
  if (!doc || !doc.body) return null;
  const hidden = (el) => Boolean(el) && typeof el.hasAttribute === 'function'
    && el.hasAttribute('data-wiring-hidden');
  if (hidden(doc.body) || hidden(doc.documentElement)) return null;

  const win = deps.window || (typeof window !== 'undefined' ? window : null);
  const loadOverlay = deps.loadOverlay
    || (() => import('/tools/sidekick/wiring/wiring-overlay.js'));

  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'eds-wiring-control';
  button.textContent = 'Wire Blocks';
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-label', 'Wire Blocks — show or hide the block wiring graph');

  let open = false;
  let pending = null; // coalesce rapid clicks into one overlay transition

  /** Reflect the overlay's state in the button + URL (idempotent). */
  const sync = (nowOpen) => {
    open = nowOpen;
    button.setAttribute('aria-expanded', String(nowOpen));
    if (!win || !win.location || !win.history) return;
    const { pathname = '', search = '', hash = '' } = win.location;
    if (nowOpen && hash !== WIRING_HASH) {
      win.history.replaceState(null, '', `${pathname}${search}${WIRING_HASH}`);
    } else if (!nowOpen && hash === WIRING_HASH) {
      win.history.replaceState(null, '', `${pathname}${search}`);
    }
  };

  const toggle = () => {
    if (pending) return pending;
    pending = (async () => {
      try {
        const mod = await loadOverlay();
        return sync(await mod.init());
      } finally {
        pending = null;
      }
    })();
    return pending;
  };

  button.addEventListener('click', () => { toggle(); });

  // Sync with toggles from any source (Sidekick button, Esc key): the overlay
  // dispatches `wiring-overlay-state` on document whenever it opens/closes.
  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener(STATE_EVENT, (e) => {
      sync(Boolean(e && e.detail && e.detail.open));
    });
  }

  if (win && typeof win.addEventListener === 'function') {
    // Deep link: `…#wiring-overlay` opens the graph on load.
    if (win.location.hash === WIRING_HASH) toggle();
    // Back/forward or manual hash edits keep button and overlay in sync.
    win.addEventListener('hashchange', () => {
      if ((win.location.hash === WIRING_HASH) !== open) toggle();
    });
  }

  doc.body.append(button);
  return button;
}

export default { mountWiringControl, WIRING_HASH, STATE_EVENT };