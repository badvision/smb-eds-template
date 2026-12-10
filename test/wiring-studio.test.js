/**
 * Smoke tests for the Visual Wiring Studio pure logic (Phase A).
 *
 * Runs with `node --test test/wiring-studio.test.js`. Node 22 auto-detects ESM
 * for these `.js` files, so no package.json "type" is required. Only the PURE,
 * browser-independent functions are exercised here (backend detection decision,
 * org/site/referrer parsing, endpoint URL builders, and the /config/wiring.json
 * multi-sheet round-trip that must preserve unknown columns). The browser-only
 * network/IMS/canvas code is intentionally out of scope for the unit smoke.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  detectBackend,
  parsePaletteUrl,
  parseEdsHost,
  parseConfigParam,
  normalizePath,
  sourceUrl,
  siteConfigUrl,
  previewUrl,
  emptyWiringJson,
  getSheet,
  setSheet,
  upsertRow,
  removeRow,
  wiresForPage,
  bindingForBlock,
  rebaseWiring,
} from '../tools/sidekick/wiring/wiring-studio.js';

/* ------------------------- backend detection ------------------------- */

test('detectBackend: api.aem.live source URL => hlx6', () => {
  assert.equal(
    detectBackend({ content: { source: { url: 'https://api.aem.live/acme/sites/shop/source' } } }),
    'hlx6',
  );
});

test('detectBackend: 404 (null config) => hlx5', () => {
  assert.equal(detectBackend(null), 'hlx5');
});

test('detectBackend: content.da.live source => hlx5', () => {
  assert.equal(detectBackend({ content: { source: { url: 'content.da.live' } } }), 'hlx5');
});

test('detectBackend: missing source.url => hlx5', () => {
  assert.equal(detectBackend({ content: {} }), 'hlx5');
  assert.equal(detectBackend({}), 'hlx5');
});

/* ----------------------------- EDS host ------------------------------ */

test('parseEdsHost: main--site--org.aem.page', () => {
  assert.deepEqual(parseEdsHost('main--site--org.aem.page'), { ref: 'main', site: 'site', org: 'org' });
});

test('parseEdsHost: dashed branch on .aem.live', () => {
  assert.deepEqual(
    parseEdsHost('feature-branch--my-site--my-org.aem.live'),
    { ref: 'feature-branch', site: 'my-site', org: 'my-org' },
  );
});

test('parseEdsHost: non-EDS host => null', () => {
  assert.equal(parseEdsHost('example.com'), null);
  assert.equal(parseEdsHost(''), null);
  assert.equal(parseEdsHost('site.aem.live'), null); // no ref--site--org triple
});

/* --------------------------- config param ---------------------------- */

test('parseConfigParam: plain JSON', () => {
  assert.deepEqual(parseConfigParam('{"owner":"o","repo":"s","ref":"main"}'), { owner: 'o', repo: 's', ref: 'main' });
});

test('parseConfigParam: base64 JSON', () => {
  const b64 = Buffer.from(JSON.stringify({ owner: 'o', repo: 's' })).toString('base64');
  assert.deepEqual(parseConfigParam(b64), { owner: 'o', repo: 's' });
});

test('parseConfigParam: garbage => null', () => {
  assert.equal(parseConfigParam('not json'), null);
  assert.equal(parseConfigParam(''), null);
});

/* --------------------------- palette URL ----------------------------- */

test('parsePaletteUrl: real v7 passConfig/passReferrer params', () => {
  const url = 'https://main--site--org.aem.page/tools/sidekick/wiring/index.html'
    + '?theme=dark&owner=org&repo=site&ref=main'
    + '&referrer=' + encodeURIComponent('https://da.live/site/providers');
  const ctx = parsePaletteUrl(url);
  assert.equal(ctx.org, 'org');
  assert.equal(ctx.site, 'site');
  assert.equal(ctx.ref, 'main');
  assert.equal(ctx.referrer, 'https://da.live/site/providers');
  assert.equal(ctx.docPath, '/site/providers');
});

test('parsePaletteUrl: config-object fallback (owner/repo/ref)', () => {
  const cfg = encodeURIComponent(JSON.stringify({ owner: 'o2', repo: 's2', ref: 'dev' }));
  const ctx = parsePaletteUrl(`https://x.example/tools/index.html?config=${cfg}`);
  assert.equal(ctx.org, 'o2');
  assert.equal(ctx.site, 's2');
  assert.equal(ctx.ref, 'dev');
});

test('parsePaletteUrl: derives org/site/ref from an EDS host when params absent', () => {
  const url = 'https://main--mysite--myorg.aem.page/tools/sidekick/wiring/index.html'
    + '?referrer=' + encodeURIComponent('https://da.live/mysite/docs/page');
  const ctx = parsePaletteUrl(url);
  assert.equal(ctx.org, 'myorg');
  assert.equal(ctx.site, 'mysite');
  assert.equal(ctx.ref, 'main');
  assert.equal(ctx.docPath, '/mysite/docs/page'); // from the referrer doc URL
});

test('parsePaletteUrl: defaults ref to main and docPath to /', () => {
  const ctx = parsePaletteUrl('https://host.example/tools/index.html?owner=o&repo=s');
  assert.equal(ctx.ref, 'main');
  assert.equal(ctx.docPath, '/');
});

/* --------------------------- path normalize -------------------------- */

test('normalizePath mirrors aemAdminService.normalizeAdminPath', () => {
  assert.equal(normalizePath('/config/wiring.json'), '/config/wiring.json');
  assert.equal(normalizePath('/providers'), '/providers');
  assert.equal(normalizePath('/index.html'), '/');
  assert.equal(normalizePath('/foo/index'), '/foo/');
  assert.equal(normalizePath('providers.html'), '/providers');
  assert.equal(normalizePath('/a.plain.html'), '/a');
  assert.equal(normalizePath('/'), '/');
});

/* ------------------------- endpoint builders ------------------------- */

test('sourceUrl: hlx5 admin.da.live source path (leading slash stripped)', () => {
  assert.equal(
    sourceUrl('hlx5', 'org', 'site', '/config/wiring.json'),
    'https://admin.da.live/source/org/site/config/wiring.json',
  );
});

test('sourceUrl: hlx6 api.aem.live source path', () => {
  assert.equal(
    sourceUrl('hlx6', 'org', 'site', 'config/wiring.json'),
    'https://api.aem.live/org/sites/site/source/config/wiring.json',
  );
});

test('siteConfigUrl', () => {
  assert.equal(siteConfigUrl('org', 'site'), 'https://api.aem.live/org/sites/site/config.json');
});

test('previewUrl: hlx5 admin.hlx.page bulk vs hlx6 trailing-slash', () => {
  assert.equal(previewUrl('hlx5', 'org', 'site'), 'https://admin.hlx.page/preview/org/site/main/*');
  assert.equal(previewUrl('hlx5', 'org', 'site', 'dev'), 'https://admin.hlx.page/preview/org/site/dev/*');
  assert.equal(previewUrl('hlx6', 'org', 'site'), 'https://api.aem.live/org/sites/site/preview/');
});

/* ----------------------- wiring.json round-trip ---------------------- */

test('emptyWiringJson has the canonical multi-sheet envelope', () => {
  const j = emptyWiringJson();
  assert.equal(j[':version'], 3);
  assert.deepEqual(j[':names'], ['wires', 'bindings']);
  assert.equal(j[':type'], 'multi-sheet');
  assert.deepEqual(j.wires, { total: 0, offset: 0, limit: 0, data: [] });
  assert.deepEqual(j.bindings, { total: 0, offset: 0, limit: 0, data: [] });
});

test('setSheet round-trip preserves unknown top-level keys, sheets, and columns', () => {
  const original = {
    ':version': 3,
    ':names': ['wires', 'bindings'],
    ':type': 'multi-sheet',
    _future: 'keep-me', // unknown top-level key
    wires: {
      total: 1, offset: 0, limit: 1,
      data: [{ page: '/', sourceBlock: 'a#1', sourcePort: 'out', targetBlock: 'b#1', targetPort: 'in', transform: 'passthrough', urlSync: '', customCol: 'x' }],
    },
    bindings: {
      total: 1, offset: 0, limit: 1,
      data: [{ page: '/', blockId: 'b#1', dataSource: '/data/x.json', layout: 'cards', facetColumns: '', extraField: 'y' }],
    },
    audit: { total: 1, offset: 0, limit: 1, data: [{ at: 123 }] }, // unknown sheet
  };

  // No-op write of the same wires must be a deep round-trip (nothing dropped).
  const same = setSheet(original, 'wires', getSheet(original, 'wires').data);
  assert.deepEqual(same, original);

  // Adding a wire must keep the unknown top-level key, the audit sheet, and the
  // unknown columns on untouched rows.
  const added = setSheet(original, 'wires', [
    ...getSheet(original, 'wires').data,
    { page: '/', sourceBlock: 'c#1', sourcePort: 'out', targetBlock: 'b#1', targetPort: 'in', transform: 'passthrough', urlSync: '' },
  ]);
  assert.equal(added._future, 'keep-me');
  assert.deepEqual(added.audit, original.audit);
  assert.equal(getSheet(added, 'wires').total, 2);
  // The pre-existing wire still carries its unknown column.
  assert.equal(added.wires.data[0].customCol, 'x');
});

test('upsertRow preserves unknown columns on update and adds on insert', () => {
  const rows = [{ page: '/', sourceBlock: 'a#1', transform: 'passthrough', keep: 'yes' }];
  const updated = upsertRow(rows, (r) => r.sourceBlock === 'a#1', { transform: 'map:x->y' });
  assert.equal(updated[0].transform, 'map:x->y');
  assert.equal(updated[0].keep, 'yes'); // unknown column preserved
  const inserted = upsertRow(rows, (r) => r.sourceBlock === 'zzz#9', { page: '/', sourceBlock: 'zzz#9', transform: 'passthrough' });
  assert.equal(inserted.length, 2);
});

test('removeRow drops only the matched row', () => {
  const rows = [
    { id: 1, extra: 'a' },
    { id: 2, extra: 'b' },
  ];
  const out = removeRow(rows, (r) => r.id === 1);
  assert.equal(out.length, 1);
  assert.equal(out[0].extra, 'b');
});

test('wiresForPage scopes by page and bindingForBlock finds a row', () => {
  const j = {
    ':names': ['wires', 'bindings'],
    wires: {
      total: 2, offset: 0, limit: 2,
      data: [
        { page: '/a', sourceBlock: 'a#1', targetBlock: 'b#1', sourcePort: 'o', targetBlock: 'b#1', targetPort: 'i' },
        { page: '/b', sourceBlock: 'c#1', targetBlock: 'd#1', sourcePort: 'o', targetPort: 'i' },
      ],
    },
    bindings: { total: 1, offset: 0, limit: 1, data: [{ page: '/a', blockId: 'b#1', dataSource: '/data/b.json' }] },
  };
  assert.equal(wiresForPage(j, '/a').length, 1);
  assert.equal(wiresForPage(j, '/a')[0].sourceBlock, 'a#1');
  assert.equal(bindingForBlock(j, 'b#1').dataSource, '/data/b.json');
  assert.equal(bindingForBlock(j, 'nope#0'), null);
});

test('the smart-form `fields` config column round-trips through the sheet helpers', () => {
  const j = {
    ':names': ['wires', 'bindings'],
    wires: { total: 0, offset: 0, limit: 0, data: [] },
    bindings: {
      total: 1, offset: 0, limit: 1,
      data: [{
        page: '/providers',
        blockId: 'smart-form-1',
        dataSource: '/data/appointment.json',
        fields: [{ name: 'full_name', label: 'Your name', type: 'text', required: true }],
      }],
    },
  };
  const row = bindingForBlock(j, 'smart-form-1', '/providers');
  assert.equal(row.fields[0].name, 'full_name');

  const nextFields = [{ name: 'full_name', label: 'Full name', type: 'text', required: false }];
  const updated = setSheet(j, 'bindings', upsertRow(j.bindings.data, (r) => r.blockId === 'smart-form-1', { fields: nextFields }));
  const saved = bindingForBlock(updated, 'smart-form-1', '/providers');
  assert.deepEqual(saved.fields, nextFields);
  assert.equal(saved.dataSource, '/data/appointment.json'); // unknown columns preserved
});

/* ------------------------- three-way rebase on save ------------------------- */

const REBASE_BASE = {
  ':names': ['wires', 'bindings'],
  wires: { total: 1, offset: 0, limit: 1, data: [{ page: '/a', sourceBlock: 's#1', sourcePort: 'p', targetBlock: 't#1', targetPort: 'p' }] },
  bindings: {
    total: 2, offset: 0, limit: 2,
    data: [
      { page: '/a', blockId: 'form#1', fields: [{ name: 'a' }] },
      { page: '/a', blockId: 'list#1', layout: 'cards' },
    ],
  },
};

test('rebase replays author edits onto drifted source rows without clobbering either side', () => {
  // Author edited form#1's fields and deleted list#1's neighbor row? (no) —
  // here: author changes form#1; source drifted list#1 and ADDED a row.
  const edited = structuredClone(REBASE_BASE);
  edited.bindings.data[0].fields = [{ name: 'a' }, { name: 'b' }];
  const source = structuredClone(REBASE_BASE);
  source.bindings.data[1].layout = 'table'; // source-side drift, author never saw it
  source.bindings.data.push({ page: '/a', blockId: 'extra#1' }); // drift added

  const merged = rebaseWiring(REBASE_BASE, edited, source);
  const byId = Object.fromEntries(merged.bindings.data.map((r) => [r.blockId, r]));
  assert.deepEqual(byId['form#1'].fields, [{ name: 'a' }, { name: 'b' }]); // author wins
  assert.equal(byId['list#1'].layout, 'table'); // source drift wins (author untouched it)
  assert.ok(byId['extra#1']); // drift addition kept
  assert.equal(merged.wires.data.length, 1); // untouched sheet from source
  assert.deepEqual(merged[':names'], ['wires', 'bindings']);
});

test('rebase honors author deletions and author-added rows', () => {
  const edited = structuredClone(REBASE_BASE);
  edited.bindings.data = edited.bindings.data.filter((r) => r.blockId !== 'list#1');
  edited.bindings.data.push({ page: '/a', blockId: 'new#1' });
  const source = structuredClone(REBASE_BASE);

  const merged = rebaseWiring(REBASE_BASE, edited, source);
  const ids = merged.bindings.data.map((r) => r.blockId);
  assert.ok(!ids.includes('list#1')); // author deleted: stays deleted
  assert.ok(ids.includes('new#1')); // author added: kept
});

test('rebase with an identical source is a no-op passthrough of the edits', () => {
  const edited = structuredClone(REBASE_BASE);
  edited.wires.data = [];
  const merged = rebaseWiring(REBASE_BASE, edited, REBASE_BASE);
  assert.deepEqual(merged.wires.data, []);
});
