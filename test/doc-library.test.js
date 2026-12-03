import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyFilter, wiringPorts } from '../blocks/doc-library/doc-library.js';

const docs = [
  { title: 'Rooftop Spec Sheet', category: 'Spec Sheet', url: '/media/roof.pdf', size: '1.2 MB' },
  { title: 'ballast warranty', category: 'Warranty', url: '/media/warranty.pdf', size: '640 KB' },
  { title: 'Ground Mount Spec Sheet', category: 'Spec Sheet', url: '/media/ground.pdf', size: '980 KB' },
  { title: 'Invoice Template', category: 'Admin', url: '/media/invoice.pdf', size: '220 KB' },
];

test('doc-library declares its wiring ports', () => {
  assert.deepEqual(wiringPorts, { inputs: ['filterState'], outputs: ['docSelected'] });
});

test('applyFilter returns the input list untouched without filter state', () => {
  assert.equal(applyFilter(docs, undefined), docs);
  assert.equal(applyFilter(docs, null), docs);
});

test('applyFilter matches q case-insensitively against title', () => {
  const rows = applyFilter(docs, { q: 'SPEC' });
  assert.deepEqual(rows.map((r) => r.title), ['Rooftop Spec Sheet', 'Ground Mount Spec Sheet']);
});

test('applyFilter keeps rows in every selected facet column', () => {
  const two = applyFilter(docs, { q: '', facets: { category: ['Spec Sheet', 'Warranty'] } });
  assert.equal(two.length, 3);
  const one = applyFilter(docs, { facets: { category: ['Warranty'] } });
  assert.equal(one.length, 1);
  assert.equal(one[0].title, 'ballast warranty');
});

test('applyFilter ignores empty facet selections; missing column matches nothing', () => {
  assert.equal(applyFilter(docs, { q: '', facets: { category: [] } }).length, docs.length);
  assert.equal(applyFilter(docs, { q: '', facets: { unknown: ['x'] } }).length, 0);
});

test('applyFilter combines q with facets', () => {
  const both = applyFilter(docs, { q: 'spec', facets: { category: ['Spec Sheet'] } });
  assert.equal(both.length, 2);
  const none = applyFilter(docs, { q: 'spec', facets: { category: ['Admin'] } });
  assert.equal(none.length, 0);
});
