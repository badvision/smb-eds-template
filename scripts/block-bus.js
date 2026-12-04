/**
 * block-bus.js — EDS reactive block-wiring runtime.
 *
 * Typed pub/sub between page blocks driven by the DA-authored multi-sheet
 * `/config/wiring.json` (graph-overlay-plan §3d):
 *   wires row:    page, sourceBlock, sourcePort, targetBlock, targetPort,
 *                 transform ("passthrough" | "map:a->b,c->d"), urlSync
 *   bindings row: page, blockId + per-block config (dataSource, layout,
 *                 facetColumns, ...; passed through, not interpreted here)
 *
 * Every dynamic block module exports `wiringPorts = { inputs, outputs }`
 * and stamps `data-wiring-block-id` on its root during `decorate(block)`;
 * block instance ids are `<block-name>-<n>` (1-based document order).
 *
 * Zero dependencies, no framework, no DOM requirement: `createBlockBus()`
 * accepts injectable `fetch` / `location` / `history` / `hasDynamicBlocks`
 * for Node unit tests. In the browser the page singleton is published as
 * `window.hlx.blockBus`.
 */

/** Parse a wiring.json payload (Helix multi-sheet, with single-sheet fallback). */
export function parseWiring(json) {
  if (!json || typeof json !== 'object') return { wires: [], bindings: [] };
  const rows = (sheet) => (sheet && Array.isArray(sheet.data) ? sheet.data : []);
  if (json[':names'] || json.wires || json.bindings) {
    return { wires: rows(json.wires), bindings: rows(json.bindings) };
  }
  if (Array.isArray(json.data)) {
    // Single-sheet fallback: wires carry sourceBlock/sourcePort, bindings do not.
    return json.data[0] && json.data[0].sourcePort
      ? { wires: json.data, bindings: [] }
      : { wires: [], bindings: json.data };
  }
  return { wires: [], bindings: [] };
}

/**
 * Wire transform. `passthrough`/empty passes the value through.
 * `map:a->b,c->d` renames object fields (a key missing at the top level falls
 * back to `value.record`), so `map:title->provider,location->office` works on
 * `{ id, title, record }`.
 */
export function applyTransform(value, transform) {
  const spec = String(transform || '').trim();
  if (!spec || spec === 'passthrough' || !value || typeof value !== 'object') return value;
  if (!spec.startsWith('map:')) return value;
  const pairs = spec.slice(4).split(',')
    .map((p) => p.split('->').map((s) => s.trim()))
    .filter((p) => p.length === 2 && p[0] && p[1]);
  if (!pairs.length) return value;
  const out = {};
  Object.keys(value).forEach((k) => { out[k] = value[k]; });
  pairs.forEach(([src, dst]) => {
    if (src in value) {
      delete out[src];
      out[dst] = value[src];
    } else if (value.record && typeof value.record === 'object' && src in value.record) {
      out[dst] = value.record[src];
    }
  });
  return out;
}

/**
 * Serialize a wire's urlSync keys for an emitted value into a query string.
 * Keys resolve on the value or under `value.facets` (arrays join with ",");
 * empty values delete their param, unmanaged params are preserved.
 */
export function syncUrlState(currentSearch, value, spec) {
  const params = new URLSearchParams(currentSearch || '');
  String(spec || '').split(',').map((s) => s.trim()).filter(Boolean).forEach((name) => {
    let v = value && typeof value === 'object' ? value[name] : undefined;
    if (v === undefined && value && value.facets) v = value.facets[name];
    if (Array.isArray(v)) v = v.join(',');
    if (v !== null && v !== undefined && String(v).length) params.set(name, String(v));
    else params.delete(name);
  });
  return params.toString();
}

/** Normalize a page path for wire-row matching. */
function pageOf(path) {
  let p = String(path || '/').split(/[?#]/)[0];
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p;
}

/** Is a wire/binding row with page `p` applicable to page path `path`? */
function rowForPage(p, path) {
  return !p || p === '*' || pageOf(p) === pageOf(path);
}

/** Binding rows that apply to a page path, in sheet order (page layout order). */
export function pageBindings(json, path) {
  return parseWiring(json).bindings.filter((b) => rowForPage(b.page, path));
}

/**
 * Create a block bus.
 * @param {object} [opts] Injectable deps (fetch, location, history,
 *   hasDynamicBlocks) for DOM-free testing; all default to the page.
 */
export function createBlockBus(opts = {}) {
  const browser = typeof window !== 'undefined';
  const fetchJson = opts.fetch || (browser ? (u) => fetch(u) : async () => null);
  const location = opts.location
    || (browser ? window.location : { pathname: '/', search: '', hash: '' });
  const history = opts.history || (browser ? window.history : { replaceState: () => {} });
  const hasDynamicBlocks = opts.hasDynamicBlocks
    || (() => (typeof document !== 'undefined' && !!document.querySelector('[data-wiring-block-id]')));

  /** Registered block instances: blockId -> { id, name, ports }. */
  const blocks = {};
  const handlers = Object.create(null); // blockId -> port -> fn(value)
  const bindingHandlers = Object.create(null); // blockId -> fn(bindingRow|null)
  const last = Object.create(null); // "blockId:port" -> last delivered value
  let wires = [];
  let bindingRows = [];

  /** Register a block instance and its port manifest (called during decorate). */
  function register(id, name, ports = {}) {
    const entry = blocks[id] || { id, name, ports: { inputs: [], outputs: [] } };
    entry.name = name;
    entry.ports = {
      inputs: [...(ports.inputs || [])],
      outputs: [...(ports.outputs || [])],
    };
    blocks[id] = entry;
    return entry;
  }

  /** Register an input-port handler for a block (also receives URL hydrate). */
  function on(blockId, port, handler) {
    (handlers[blockId] || (handlers[blockId] = Object.create(null)))[port] = handler;
  }

  /** Register the callback invoked when this block's binding row (re)applies. */
  function onBinding(blockId, handler) {
    bindingHandlers[blockId] = handler;
  }

  function deliver(blockId, port, value) {
    const h = handlers[blockId] && handlers[blockId][port];
    if (h) h(value);
    last[`${blockId}:${port}`] = value;
  }

  /**
   * Emit a port value from a source block: route it along every matching wire
   * (transform applied per wire), then replace the URL with the wire-managed
   * params so filtered views are shareable.
   */
  function emit(sourceId, port, value) {
    last[`${sourceId}:${port}`] = value;
    let synced = null;
    wires.forEach((w) => {
      if (w.sourceBlock !== sourceId || w.sourcePort !== port) return;
      if (blocks[w.targetBlock]) {
        deliver(w.targetBlock, w.targetPort, applyTransform(value, w.transform));
      }
      if (w.urlSync && w.urlSync.trim()) synced = syncUrlState(location.search, value, w.urlSync);
    });
    if (synced !== null) {
      history.replaceState(null, '', `${location.pathname}?${synced}${location.hash || ''}`);
    }
  }

  /** The binding row (dataSource, layout, facetColumns, ...) for a block, or null. */
  function binding(blockId) {
    return bindingRows.find((b) => b.blockId === blockId) || null;
  }

  function lastValue(blockId, port) {
    return last[`${blockId}:${port}`];
  }

  /**
   * Rebuild filter state for state-owner blocks (output `filterState`, e.g.
   * search-filter) from the URL query string and route it down their wires,
   * so a shared `?q=...&specialty=...` link restores the filtered view on load.
   */
  function hydrateFromUrl() {
    Object.values(blocks).forEach((b) => {
      if (!b.ports.outputs.includes('filterState') || b.ports.inputs.includes('filterState')) return;
      const params = new URLSearchParams(location.search);
      const state = { q: params.get('q') || '', facets: {}, sort: '' };
      const row = binding(b.id);
      if (row && row.facetColumns) {
        String(row.facetColumns).split(',').map((s) => s.trim()).filter(Boolean).forEach((col) => {
          const v = params.get(col);
          state.facets[col] = v ? v.split(',').filter(Boolean) : [];
        });
      }
      deliver(b.id, 'filterState', state);
      emit(b.id, 'filterState', state);
    });
  }

  /**
   * (Re)apply a wiring payload for the current page: rebind wires + binding
   * rows, re-notify bound blocks, re-hydrate URL state.
   */
  function applyWiring(json) {
    const parsed = parseWiring(json);
    wires = parsed.wires.filter((w) => rowForPage(w.page, location.pathname));
    bindingRows = pageBindings(json, location.pathname);
    Object.keys(bindingHandlers).forEach((id) => {
      if (blocks[id]) bindingHandlers[id](binding(id));
    });
    hydrateFromUrl();
  }

  /**
   * Boot: fetch /config/wiring.json (same-origin) and apply it; pages with
   * zero dynamic blocks fetch nothing. `options.wiring` injects a payload.
   */
  async function start(options = {}) {
    if (!hasDynamicBlocks()) return;
    const wiring = options.wiring !== undefined
      ? options.wiring
      : await fetchJson(options.wiringUrl || '/config/wiring.json')
        .then((r) => (r && r.ok ? r.json() : null))
        .catch(() => null);
    if (wiring) applyWiring(wiring);
  }

  /** Re-fetch /config/wiring.json and rebind live (wiring-studio save hook). */
  function reload(options = {}) {
    return start(options);
  }

  return {
    blocks,
    register,
    on,
    onBinding,
    deliver,
    emit,
    binding,
    lastValue,
    applyWiring,
    start,
    reload,
  };
}

// Publish the page singleton (browser only).
if (typeof window !== 'undefined') {
  window.hlx = window.hlx || {};
  if (!window.hlx.blockBus) window.hlx.blockBus = createBlockBus();
}
