/**
 * Wire Blocks overlay: public wiring read and toggle/pending/error shell.
 * Runs with `node --test test/wiring-overlay.test.js`. The DOM is a minimal
 * fake; the canvas is not created on these paths (it needs a real layout).
 */

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { init, loadPublicWiring } from '../tools/sidekick/wiring/wiring-overlay.js';
import { readLiveBlocks } from '../tools/sidekick/wiring/wiring-studio.js';

function fakeEl(tag) {
  const el = {
    tag,
    style: {},
    children: [],
    parentNode: null,
    attrs: {},
    setAttribute(k, v) { el.attrs[k] = String(v); },
    addEventListener() {},
    append(...nodes) {
      for (const n of nodes) { n.parentNode = el; el.children.push(n); }
    },
    attachShadow() { el.shadow = fakeEl('#shadow'); return el.shadow; },
  };
  return el;
}

function installDom(fetchImpl) {
  const body = fakeEl('body');
  body.removeChild = (node) => {
    body.children = body.children.filter((c) => c !== node);
    node.parentNode = null;
  };
  globalThis.document = { body, documentElement: body, createElement: fakeEl };
  globalThis.window = {
    location: { href: 'https://main--site--org.aem.page/providers', pathname: '/providers' },
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.fetch = fetchImpl;
  return body;
}

function fetchWith(wiringResponse) {
  return async (url) => {
    if (String(url).endsWith('wiring.css')) return new Response('', { status: 200 });
    return wiringResponse(url);
  };
}

afterEach(async () => {
  // Leave module state closed so the next test starts from no overlay.
  if (globalThis.document?.body?.children.length) await init();
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.fetch;
});

test('public wiring: 200 returns the envelope, 404 returns an empty envelope', async () => {
  const wiring = { ':version': 3, wires: { data: [] }, bindings: { data: [] } };
  const ok = await loadPublicWiring(async () => new Response(JSON.stringify(wiring), { status: 200 }));
  assert.deepEqual(ok, wiring);

  const none = await loadPublicWiring(async () => new Response('', { status: 404 }));
  assert.deepEqual(none.wires.data, []);
  assert.deepEqual(none.bindings.data, []);
});

test('public wiring: a server error rejects with the status', async () => {
  await assert.rejects(
    loadPublicWiring(async () => new Response('', { status: 500 })),
    /wiring GET failed: 500/,
  );
});

test('toggle shows the overlay shell immediately, before wiring finishes loading', async () => {
  const body = installDom(fetchWith(() => new Promise(() => {}))); // never resolves
  const opening = init(); // not awaited: wiring fetch is pending forever
  assert.equal(body.children.length, 1, 'overlay attached synchronously');
  assert.equal(body.children[0].tag, 'eds-wiring-overlay');
  assert.ok(opening instanceof Promise);
});

test('a failed wiring load surfaces its error in the visible shell and keeps it open', async () => {
  const body = installDom(fetchWith(async () => new Response('', { status: 500 })));
  const opened = await init();
  assert.equal(opened, true);
  assert.equal(body.children.length, 1);
  const shell = body.children[0].shadow;
  const bar = shell.children.find((c) => c.className === 'eds-status-bar');
  const status = bar.children.find((c) => c.className === 'eds-status');
  assert.equal(status.textContent, 'Could not load wiring: wiring GET failed: 500');
});

test('a second toggle while loading removes the overlay', async () => {
  const body = installDom(fetchWith(() => new Promise(() => {})));
  void init();
  assert.equal(body.children.length, 1);
  const closed = await init();
  assert.equal(closed, false);
  assert.equal(body.children.length, 0);
});

/** Like a real DOMRect: geometry lives on prototype getters, not own properties. */
class DOMRectLike {
  constructor(x, y, width, height) { this.#x = x; this.#y = y; this.#w = width; this.#h = height; }
  #x; #y; #w; #h;
  get x() { return this.#x; }
  get y() { return this.#y; }
  get left() { return this.#x; }
  get top() { return this.#y; }
  get width() { return this.#w; }
  get height() { return this.#h; }
}

test('live block geometry survives readLiveBlocks, so nodes anchor to the block, not (0,0)', () => {
  const rect = new DOMRectLike(16, 400, 1408, 284);
  globalThis.document = {
    querySelectorAll: () => [{ getAttribute: () => 'search-filter-1', getBoundingClientRect: () => rect }],
  };
  globalThis.window = { hlx: { blockBus: { blocks: {} } } };
  const [block] = readLiveBlocks();
  assert.deepEqual(
    { left: block.rect.left, top: block.rect.top, width: block.rect.width, height: block.rect.height },
    { left: 16, top: 400, width: 1408, height: 284 },
  );
});
