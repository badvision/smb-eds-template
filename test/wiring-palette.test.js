import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  createWiringSaver, parsePaletteUrl, saveWiring, WiringConflictError,
} from '../tools/sidekick/wiring/wiring-studio.js';
import { loadPalette } from '../tools/sidekick/wiring/wiring-palette.js';

const origin = 'https://main--smb-eds-template--badvision.aem.page';
const palette = new URL('/tools/sidekick/wiring/index.html', origin);
palette.search = new URLSearchParams({
  theme: 'dark', ref: 'main', repo: 'smb-eds-template', owner: 'badvision',
  referrer: 'https://da.live/edit#/badvision/smb-eds-template/providers',
});
const wiring = JSON.parse(await readFile(new URL('../content/config/wiring.json', import.meta.url)));

for (const route of ['/edit', '/canvas']) {
  test(`Sidekick ${route} referrer resolves the page key rather than the DA route`, () => {
    const url = new URL(palette);
    url.searchParams.set('referrer', `https://da.live${route}#/badvision/smb-eds-template/locations/providers.html?selection=2`);
    assert.equal(parsePaletteUrl(url).docPath, '/locations/providers');
  });
}

test('loads the provider graph from preview bindings and block declarations without authoring APIs', async () => {
  const preview = structuredClone(wiring);
  preview.bindings.data.push({ page: '/other', blockId: 'interactive-tool-1' });
  const { blocks } = await loadPalette(palette, async (url) => {
    assert.equal(String(url), `${origin}/config/wiring.json`);
    return Response.json(preview);
  });
  assert.deepEqual(blocks.map(({ id, ports }) => [id, ports.inputs, ports.outputs]), [
    ['search-filter-1', [], ['filterState']],
    ['records-list-1', ['filterState'], ['selectedItem']],
    ['smart-form-1', ['prefill'], ['submitted']],
  ]);
});

test('a missing preview wiring sheet is an error, not an empty editable graph', async () => {
  await assert.rejects(loadPalette(palette, async () => new Response(null, { status: 404 })), /config\/wiring\.json.*404/);
});

test('an unavailable author token prevents source reads, writes and preview', async () => {
  const calls = [];
  const save = createWiringSaver({
    async getToken() { throw new Error('Author sign-in unavailable in this palette'); },
    async detect() { calls.push('detect'); },
    async loadWiring() { calls.push('read'); },
    async saveWiring() { calls.push('write'); },
  }, wiring);
  await assert.rejects(save(wiring), /Author sign-in unavailable/);
  assert.deepEqual(calls, []);
});

test('a newer source than the preview is rebased onto instead of blocking the write', async () => {
  const remote = structuredClone(wiring);
  remote.wires.data[0].transform = 'map:another->value';
  const writes = [];
  const save = createWiringSaver({
    async getToken() { return 'author'; },
    async detect() {},
    async loadWiring() { return { exists: true, json: remote, lastModified: null }; },
    async saveWiring(json) { writes.push(json); },
  }, wiring);
  const edited = structuredClone(wiring);
  edited.bindings.data[0].fields = [{ name: 'x' }];
  await save(edited);
  assert.equal(writes.length, 1);
  // the author's edit lands on top of the drifted source...
  assert.deepEqual(writes[0].bindings.data[0].fields, [{ name: 'x' }]);
  // ...and the source-side change survives the stale baseline.
  assert.equal(writes[0].wires.data[0].transform, 'map:another->value');
  // force still overwrites the source verbatim.
  await save(wiring, { force: true });
  assert.deepEqual(writes[1], wiring);
});

test('a missing DA source conflicts before writing, unless the author confirms recreate', async () => {
  const writes = [];
  const save = createWiringSaver({
    async getToken() { return 'author'; },
    async detect() {},
    async loadWiring() { return { exists: false, json: null, lastModified: null }; },
    async saveWiring(json) { writes.push(json); },
  }, wiring);
  await assert.rejects(save(wiring), WiringConflictError);
  assert.deepEqual(writes, []);
  await save(wiring, { force: true });
  assert.deepEqual(writes, [wiring]);
});

test('key order differences between DA source and preview do not cause a false conflict', async () => {
  const remote = Object.fromEntries(Object.entries(wiring).reverse());
  let baseline;
  const save = createWiringSaver({
    async getToken() { return 'author'; },
    async detect() {},
    async loadWiring() { return { exists: true, json: remote, lastModified: 123 }; },
    async saveWiring(_, options) { baseline = options.baseLastModified; },
  }, wiring);
  await save(wiring);
  assert.equal(baseline, 123);
});

test('a rejected write preserves the saved baseline and propagates the permission error', async () => {
  let remote = wiring;
  let forbidden = false;
  const save = createWiringSaver({
    async getToken() { return 'author'; },
    async detect() {},
    async loadWiring() { return { exists: true, json: remote, lastModified: null }; },
    async saveWiring(json) {
      if (forbidden) throw new Error('wiring POST failed: 403');
      remote = json;
    },
  }, wiring);
  const first = structuredClone(wiring);
  first.wires.data[0].transform = 'map:title->first';
  await save(first);
  const second = structuredClone(first);
  second.wires.data[0].transform = 'map:title->second';
  forbidden = true;
  await assert.rejects(save(second), /wiring POST failed: 403/);
  forbidden = false;
  await save(second);
  assert.deepEqual(remote, second);
});

test('a source deleted after the baseline read is not recreated without confirmation', async () => {
  const methods = [];
  await assert.rejects(saveWiring(
    { backend: 'hlx5', org: 'badvision', site: 'smb-eds-template' }, wiring,
    async (_, { method }) => {
      methods.push(method);
      return new Response(null, { status: 404 });
    },
    async () => 'author', { baseLastModified: 123 },
  ), WiringConflictError);
  assert.deepEqual(methods, ['HEAD']);
});
