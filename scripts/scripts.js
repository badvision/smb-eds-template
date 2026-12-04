import './block-bus.js';
import { pageBindings } from './block-bus.js';
import { mountWiringControl } from './wiring-control.js';

const WIRING_URL = '/config/wiring.json';

/** Block name from a wiring blockId (`search-filter-1` → `search-filter`). */
function blockName(blockId) {
  return String(blockId || '').replace(/-\d+$/, '');
}

/**
 * Client-side block instantiation from the wiring `bindings` sheet. The EDS
 * pipeline round-trips authored HTML through Markdown, which strips
 * `data-block-name` markers, so /config/wiring.json is the source of truth
 * for which blocks a page has. For each binding row of the current page, in
 * sheet order (the intended page layout): create a block element inside
 * <main>, stamp its exact blockId as `data-wiring-block-id` (so the `wires`
 * sheet keeps matching), import the block module, and decorate it with its
 * binding row as the per-block config (dataSource, layout, facetColumns, ...).
 *
 * Injectable deps for unit tests: `document`, `location`, `loadBlock`.
 */
export async function instantiateFromWiring(wiring, deps = {}) {
  const doc = deps.document || (typeof document !== 'undefined' ? document : null);
  const location = deps.location
    || (typeof window !== 'undefined' ? window.location : { pathname: '/' });
  const loadBlock = deps.loadBlock || ((name) => import(`/blocks/${name}/${name}.js`));
  const main = doc && doc.querySelector('main');
  if (!main) return;
  for (const row of pageBindings(wiring, location.pathname)) {
    const name = blockName(row.blockId);
    if (!name) continue;
    const el = doc.createElement('div');
    el.setAttribute('data-wiring-block-id', row.blockId);
    main.append(el);
    try {
      const mod = await loadBlock(name);
      if (mod && typeof mod.decorate === 'function') {
        await mod.decorate(el, row.blockId, row);
      }
    } catch {
      // One failing/404 block must not reject the bootstrap (the body is
      // already revealed); the remaining blocks still instantiate.
    }
  }
}

/**
 * Legacy fallback for pages whose authored markup survived the round-trip:
 * decorate `data-block-name` markers with 1-based doc-order ids, skipping ids
 * already instantiated from wiring.
 */
async function instantiateFromMarkup(wiring) {
  const main = document.querySelector('main');
  if (!main) return;
  const taken = new Set(pageBindings(wiring, location.pathname).map((b) => b.blockId));
  const count = {};
  for (const block of main.querySelectorAll('[data-block-name]')) {
    const name = block.dataset.blockName;
    count[name] = (count[name] || 0) + 1;
    const id = `${name}-${count[name]}`;
    if (taken.has(id)) continue;
    block.setAttribute('data-wiring-block-id', id);
    try {
      const mod = await import(`/blocks/${name}/${name}.js`);
      if (mod && typeof mod.decorate === 'function') await mod.decorate(block, id);
    } catch {
      // Same guarantee as the wiring path: one bad block never halts boot.
    }
  }
}

async function decorate() {
  // EDS bootstrap stub: styles.css holds body at `display: none` until the
  // page reveals itself (`body.appear`). Reveal first, so a 404 on any
  // load-time fetch (wiring.json, a block module, a data sheet) can never
  // leave the page blank.
  document.body.classList.add('appear');

  // Single wiring fetch: reused for instantiation and passed to block-bus so
  // start() does not fetch /config/wiring.json a second time.
  let wiring = null;
  if (document.querySelector('main')) {
    try {
      const res = await fetch(WIRING_URL);
      if (res && res.ok) wiring = await res.json();
    } catch {
      wiring = null;
    }
  }

  await instantiateFromWiring(wiring);
  await instantiateFromMarkup(wiring);
  await window.hlx.blockBus.start({ wiring });
}

/**
 * Sidekick "Wire Blocks" button → lazy-load and toggle the wiring overlay.
 * Sidekick dispatches `custom:<event>` on its own `<aem-sidekick>` element as
 * a non-bubbling event, and the extension prepends that element to <body>
 * asynchronously, after this module has run. A capture listener on `document`
 * receives every toggle regardless of when the element appears or is replaced.
 */
export function listenForWiringToggle(
  doc = document,
  loadOverlay = () => import('/tools/sidekick/wiring/wiring-overlay.js'),
) {
  doc.addEventListener('custom:wiring-toggle', () => {
    loadOverlay()
      .then((overlay) => overlay.init())
      .catch((err) => console.error('Wire Blocks overlay failed to load', err));
  }, true);
}

if (typeof document !== 'undefined') {
  listenForWiringToggle();
  if (document.readyState !== 'loading') {
    decorate();
    mountWiringControl();
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      decorate();
      mountWiringControl();
    }, { once: true });
  }
}
