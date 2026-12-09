import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { instantiateFromWiring, listenForWiringToggle } from '../scripts/scripts.js';

// Mirrors the /providers rows of content/config/wiring.json.
const wiring = {
  ':version': 3,
  ':names': ['wires', 'bindings'],
  ':type': 'multi-sheet',
  wires: {
    total: 2,
    offset: 0,
    limit: 2,
    data: [
      {
        page: '/providers',
        sourceBlock: 'search-filter-1',
        sourcePort: 'filterState',
        targetBlock: 'records-list-1',
        targetPort: 'filterState',
        transform: 'passthrough',
        urlSync: 'q,specialty,location',
      },
      {
        page: '/providers',
        sourceBlock: 'records-list-1',
        sourcePort: 'selectedItem',
        targetBlock: 'smart-form-1',
        targetPort: 'prefill',
        transform: 'map:title->provider_name,location->office_location',
        urlSync: '',
      },
    ],
  },
  bindings: {
    total: 3,
    offset: 0,
    limit: 3,
    data: [
      {
        page: '/providers',
        blockId: 'search-filter-1',
        dataSource: '/data/providers.json',
        facetColumns: 'specialty,location,accepting_new',
      },
      {
        page: '/providers',
        blockId: 'records-list-1',
        dataSource: '/data/providers.json',
        layout: 'cards',
        facetColumns: '',
      },
      {
        page: '/providers',
        blockId: 'smart-form-1',
        dataSource: '/data/appointment.json',
        notifyEmail: 'intake@example.com',
        confirmationMessage: 'Thanks!',
      },
    ],
  },
};

/**
 * Minimal fake DOM: a <main> with optional authored children, supporting
 * `append` and `insertBefore` (elements expose a live `nextSibling`).
 * `authored` labels become the initial direct children of <main>, in order.
 */
function fakeDom(authored = []) {
  const main = {
    children: [],
    append(...els) { main.children.push(...els); },
    insertBefore(el, ref) {
      const i = ref ? main.children.indexOf(ref) : -1;
      if (i < 0) main.children.push(el);
      else main.children.splice(i, 0, el);
    },
  };
  const doc = {
    querySelector(sel) { return sel === 'main' ? main : null; },
    createElement(tag) {
      const el = { tag, attrs: Object.create(null) };
      el.setAttribute = (k, v) => { el.attrs[k] = v; };
      Object.defineProperty(el, 'nextSibling', {
        get() {
          const i = main.children.indexOf(el);
          return i < 0 || i === main.children.length - 1 ? null : main.children[i + 1];
        },
      });
      return el;
    },
  };
  for (const label of authored) {
    const el = doc.createElement('div');
    el.attrs['data-authored'] = label;
    main.append(el);
  }
  return { doc, main };
}

/** Current <main> child order: wiring block ids, else authored labels. */
function order(main) {
  return main.children.map((el) => el.attrs['data-wiring-block-id'] || el.attrs['data-authored']);
}

/** Minimal multi-sheet wiring with the given binding rows. */
function bindingsWiring(rows) {
  return { bindings: { data: rows } };
}

function recordingLoadBlock(decorated) {
  return async (name) => ({
    decorate: async (el, id, row) => {
      decorated.push({ name, id, row, el });
    },
  });
}

test('instantiates /providers blocks in binding order with exact blockIds + binding config', async () => {
  const { doc, main } = fakeDom();
  const decorated = [];
  await instantiateFromWiring(wiring, {
    document: doc,
    location: { pathname: '/providers' },
    loadBlock: recordingLoadBlock(decorated),
  });

  assert.equal(main.children.length, 3);
  const expected = ['search-filter-1', 'records-list-1', 'smart-form-1'];
  main.children.forEach((el, i) => {
    assert.equal(el.attrs['data-wiring-block-id'], expected[i]);
  });
  assert.deepEqual(
    decorated.map((d) => [d.name, d.id]),
    [
      ['search-filter', 'search-filter-1'],
      ['records-list', 'records-list-1'],
      ['smart-form', 'smart-form-1'],
    ],
  );
  // Each decorate call receives its binding row as the per-block config.
  assert.equal(decorated[0].row.dataSource, '/data/providers.json');
  assert.equal(decorated[0].row.facetColumns, 'specialty,location,accepting_new');
  assert.equal(decorated[1].row.layout, 'cards');
  assert.equal(decorated[2].row.dataSource, '/data/appointment.json');
  assert.equal(decorated[2].row.notifyEmail, 'intake@example.com');
  // decorate targets the element stamped with the wiring id.
  assert.equal(decorated[0].el.attrs['data-wiring-block-id'], 'search-filter-1');
});

test('non-matching page instantiates 0 blocks', async () => {
  const { doc, main } = fakeDom();
  const decorated = [];
  await instantiateFromWiring(wiring, {
    document: doc,
    location: { pathname: '/index?specialty=x' },
    loadBlock: recordingLoadBlock(decorated),
  });
  assert.equal(main.children.length, 0);
  assert.equal(decorated.length, 0);
});

test('browser default: uses window.location when no location dep is injected', async () => {
  // Regression: with no injected location the function must read the page's
  // real pathname, not fall back to '/'.
  globalThis.window = { location: { pathname: '/providers' } };
  try {
    const { doc, main } = fakeDom();
    const decorated = [];
    await instantiateFromWiring(wiring, {
      document: doc,
      loadBlock: recordingLoadBlock(decorated),
    });
    assert.equal(main.children.length, 3);
    assert.deepEqual(
      decorated.map((d) => d.id),
      ['search-filter-1', 'records-list-1', 'smart-form-1'],
    );
  } finally {
    delete globalThis.window;
  }
});

test('null wiring / missing main instantiate 0 blocks without throwing', async () => {
  const { doc, main } = fakeDom();
  await instantiateFromWiring(null, {
    document: doc,
    location: { pathname: '/providers' },
    loadBlock: recordingLoadBlock([]),
  });
  assert.equal(main.children.length, 0);

  const noMain = { querySelector: () => null, createElement: () => ({ setAttribute() {} }) };
  const decorated = [];
  await instantiateFromWiring(wiring, {
    document: noMain,
    location: { pathname: '/providers' },
    loadBlock: recordingLoadBlock(decorated),
  });
  assert.equal(decorated.length, 0);
});

test('default (no insertAfter anywhere): blocks still append after all authored divs', async () => {
  const { doc, main } = fakeDom(['intro', 'appointment']);
  await instantiateFromWiring(bindingsWiring([
    { page: '/p', blockId: 'search-filter-1' },
    { page: '/p', blockId: 'records-list-1' },
  ]), {
    document: doc,
    location: { pathname: '/p' },
    loadBlock: recordingLoadBlock([]),
  });
  assert.deepEqual(order(main), ['intro', 'appointment', 'search-filter-1', 'records-list-1']);
});

test('insertAfter k places the block immediately after authored child k', async () => {
  // Sheet order is deliberately NOT the DOM order here: placement is positional.
  const { doc, main } = fakeDom(['intro', 'appointment']);
  await instantiateFromWiring(bindingsWiring([
    { page: '/p', blockId: 'records-list-1', insertAfter: 1 },
    { page: '/p', blockId: 'search-filter-1', insertAfter: 0 },
  ]), {
    document: doc,
    location: { pathname: '/p' },
    loadBlock: recordingLoadBlock([]),
  });
  assert.deepEqual(order(main), ['intro', 'search-filter-1', 'appointment', 'records-list-1']);
});

test('bindings sharing an insertAfter index keep sheet order among themselves', async () => {
  const { doc, main } = fakeDom(['intro', 'appointment']);
  await instantiateFromWiring(bindingsWiring([
    { page: '/p', blockId: 'alpha-1', insertAfter: 0 },
    { page: '/p', blockId: 'beta-1', insertAfter: 0 },
    { page: '/p', blockId: 'gamma-1', insertAfter: 0 },
  ]), {
    document: doc,
    location: { pathname: '/p' },
    loadBlock: recordingLoadBlock([]),
  });
  assert.deepEqual(order(main), [
    'intro', 'alpha-1', 'beta-1', 'gamma-1', 'appointment',
  ]);
});

test('absent, "end", null/empty, non-integer, or out-of-range insertAfter append at the end', async () => {
  const { doc, main } = fakeDom(['intro']);
  await instantiateFromWiring(bindingsWiring([
    { page: '/p', blockId: 'absent-1' },
    { page: '/p', blockId: 'endword-1', insertAfter: 'end' },
    { page: '/p', blockId: 'null-1', insertAfter: null },
    { page: '/p', blockId: 'empty-1', insertAfter: '' },
    { page: '/p', blockId: 'negative-1', insertAfter: -1 },
    { page: '/p', blockId: 'range-1', insertAfter: 99 },
    { page: '/p', blockId: 'fraction-1', insertAfter: 0.5 },
    { page: '/p', blockId: 'word-1', insertAfter: 'middle' },
  ]), {
    document: doc,
    location: { pathname: '/p' },
    loadBlock: recordingLoadBlock([]),
  });
  assert.deepEqual(order(main), [
    'intro', 'absent-1', 'endword-1', 'null-1', 'empty-1',
    'negative-1', 'range-1', 'fraction-1', 'word-1',
  ]);
});

test('numeric-string insertAfter (sheet-typed cell) resolves like a number', async () => {
  const { doc, main } = fakeDom(['intro', 'appointment']);
  await instantiateFromWiring(bindingsWiring([
    { page: '/p', blockId: 'smart-form-1', insertAfter: '1' },
  ]), {
    document: doc,
    location: { pathname: '/p' },
    loadBlock: recordingLoadBlock([]),
  });
  assert.deepEqual(order(main), ['intro', 'appointment', 'smart-form-1']);
});

test('real /providers wiring.json places blocks in the intended section order', async () => {
  // content/providers.html <main> direct children: intro (h1 + copy, index 0)
  // and the appointment copy (h2 "Request an appointment" + "select a provider
  // above…", index 1). Desired render order: intro, search-filter,
  // records-list, appointment copy, smart-form.
  const providersWiring = JSON.parse(
    await readFile(new URL('../content/config/wiring.json', import.meta.url)),
  );
  const { doc, main } = fakeDom(['intro', 'appointment']);
  await instantiateFromWiring(providersWiring, {
    document: doc,
    location: { pathname: '/providers' },
    loadBlock: recordingLoadBlock([]),
  });
  assert.deepEqual(order(main), [
    'intro', 'search-filter-1', 'records-list-1', 'appointment', 'smart-form-1',
  ]);
});

test('Wire Blocks toggle reaches the overlay on every click, with no aem-sidekick present yet', async () => {
  // Sidekick prepends <aem-sidekick> to body after this module runs, so the
  // listener must be on the document (capture: the event is non-bubbling and
  // dispatched on the element), not on an element looked up at boot.
  const registered = [];
  const doc = { addEventListener: (type, fn, capture) => registered.push({ type, fn, capture }) };
  let opened = 0;
  listenForWiringToggle(doc, async () => ({ init: async () => { opened += 1; return true; } }));

  assert.equal(registered.length, 1);
  assert.equal(registered[0].type, 'custom:wiring-toggle');
  assert.equal(registered[0].capture, true);

  registered[0].fn();
  registered[0].fn();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(opened, 2);
});
