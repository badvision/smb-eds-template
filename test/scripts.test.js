import { test } from 'node:test';
import assert from 'node:assert/strict';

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

/** Minimal fake DOM: a <main> that records appended elements. */
function fakeDom() {
  const main = {
    children: [],
    append(...els) { main.children.push(...els); },
  };
  const doc = {
    querySelector(sel) { return sel === 'main' ? main : null; },
    createElement(tag) {
      const el = { tag, attrs: Object.create(null) };
      el.setAttribute = (k, v) => { el.attrs[k] = v; };
      return el;
    },
  };
  return { doc, main };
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
