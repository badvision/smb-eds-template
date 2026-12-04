import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createBlockBus,
  parseWiring,
  applyTransform,
  syncUrlState,
  pageBindings,
} from '../scripts/block-bus.js';

const fixture = {
  ':version': 3,
  ':names': ['wires', 'bindings'],
  ':type': 'multi-sheet',
  wires: {
    total: 1,
    offset: 0,
    limit: 1,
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
    ],
  },
  bindings: {
    total: 2,
    offset: 0,
    limit: 2,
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
    ],
  },
};

test('parseWiring extracts wires and bindings', () => {
  const wiring = parseWiring(fixture);
  assert.equal(wiring.wires.length, 1);
  assert.equal(wiring.bindings.length, 2);
  assert.equal(wiring.wires[0].sourceBlock, 'search-filter-1');
  assert.equal(wiring.wires[0].targetBlock, 'records-list-1');
});

test('bus routes filterState from search-filter to records-list', async () => {
  const bus = createBlockBus({
    fetch: async () => ({ ok: true, json: async () => fixture }),
    location: { pathname: '/providers', search: '' },
    history: { replaceState: (s, t, u) => { globalThis.__url = u; } },
    hasDynamicBlocks: () => true,
  });
  bus.register('search-filter-1', 'search-filter', { inputs: [], outputs: ['filterState'] });
  bus.register('records-list-1', 'records-list', { inputs: ['filterState'], outputs: ['selectedItem'] });
  let got;
  bus.on('records-list-1', 'filterState', (v) => { got = v; });
  await bus.start();
  bus.emit('search-filter-1', 'filterState', { q: 'patel', facets: {} });
  assert.deepEqual(got, { q: 'patel', facets: {} });
});

test('applyTransform maps fields from value and record', () => {
  const out = applyTransform(
    { title: 'Dr X', record: { location: 'Downtown' } },
    'map:title->provider,location->office',
  );
  assert.equal(out.provider, 'Dr X');
  assert.equal(out.office, 'Downtown');
});

test('pageBindings returns current-page rows in sheet order with config intact', () => {
  const rows = pageBindings(fixture, '/providers');
  assert.deepEqual(rows.map((r) => r.blockId), ['search-filter-1', 'records-list-1']);
  assert.equal(rows[0].dataSource, '/data/providers.json');
  assert.equal(rows[0].facetColumns, 'specialty,location,accepting_new');
  assert.equal(rows[1].layout, 'cards');
});

test('pageBindings matches wildcard/blank pages, rejects other pages, tolerates no path', () => {
  const mixed = {
    wires: { data: [] },
    bindings: {
      data: [
        { page: '/other', blockId: 'other-1' },
        { page: '*', blockId: 'any-1' },
        { blockId: 'blank-1' },
      ],
    },
  };
  assert.deepEqual(pageBindings(mixed, '/providers').map((r) => r.blockId), ['any-1', 'blank-1']);
  assert.deepEqual(pageBindings(mixed, '/other').map((r) => r.blockId), ['other-1', 'any-1', 'blank-1']);
  assert.equal(pageBindings(fixture, '/index').length, 0);
  assert.equal(pageBindings(null, '/providers').length, 0);
  assert.deepEqual(pageBindings(fixture, '/providers?specialty=Dermatology').map((r) => r.blockId), ['search-filter-1', 'records-list-1']);
});

test('syncUrlState builds the query string', () => {
  const url = syncUrlState('', { q: 'a', facets: { specialty: ['x', 'y'] } }, 'q,specialty');
  const decoded = decodeURIComponent(url);
  assert.ok(decoded.includes('q=a'));
  assert.ok(decoded.includes('specialty=x,y'));
});
