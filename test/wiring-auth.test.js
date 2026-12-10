/**
 * Wiring Studio auth handoff + post-save publish tests.
 *
 * Covers the fixed save path: the DA app token handoff (`requestDaToken`,
 * fully dependency-injectable), the live-page apply after a save
 * (`applyWiringToPage` / `publishSavedWiring`), the DA app URL builders, and a
 * syntax gate on the handoff app module itself.
 * Runs with `node --test test/wiring-auth.test.js`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import {
  DA_APP_PATH,
  daAuthPanelUrl,
  daAuthFrameOrigin,
  requestDaToken,
  applyWiringToPage,
  publishSavedWiring,
} from '../tools/sidekick/wiring/wiring-studio.js';

const CTX = { org: 'badvision', site: 'smb-eds-template', ref: 'main' };
const PAGE_ORIGIN = 'https://main--smb-eds-template--badvision.aem.page';
const FRAME_ORIGIN = 'https://main--smb-eds-template--badvision.preview.da.live';

/* ------------------------- DA app URL builders ------------------------- */

test('daAuthPanelUrl targets the repo DA app with ref/origin/request params', () => {
  const u = new URL(daAuthPanelUrl(CTX, 'req1', PAGE_ORIGIN));
  assert.equal(u.origin, 'https://da.live');
  assert.equal(u.pathname, `/app/${CTX.org}/${CTX.site}/${DA_APP_PATH}`);
  assert.equal(u.searchParams.get('ref'), 'main');
  assert.equal(u.searchParams.get('origin'), PAGE_ORIGIN);
  assert.equal(u.searchParams.get('request'), 'req1');
});

test('daAuthFrameOrigin mirrors the preview.da.live origin the app is served from', () => {
  assert.equal(daAuthFrameOrigin(CTX), FRAME_ORIGIN);
  assert.equal(daAuthFrameOrigin({ org: CTX.org, site: CTX.site }), `https://main--${CTX.site}--${CTX.org}.preview.da.live`);
});

test('the DA auth handoff app parses as ESM (syntax gate)', () => {
  const file = new URL('../tools/wiring-auth/wiring-auth.js', import.meta.url);
  execFileSync(process.execPath, ['--check', file.pathname], { stdio: 'pipe' });
});

/* ------------------------- requestDaToken handoff ------------------------- */

function tokenFlow(overrides = {}) {
  const calls = { mounted: [], listener: null, hooks: null };
  const deps = {
    origin: PAGE_ORIGIN,
    request: 'req-ok',
    mount: (href, hooks) => {
      calls.mounted.push(href);
      calls.hooks = hooks;
      return { frame: {}, destroy() {} };
    },
    addListener: (fn) => { calls.listener = fn; },
    removeListener: () => {},
    ...overrides,
  };
  return { calls, promise: requestDaToken(CTX, deps) };
}

const handoff = (request, token, origin = FRAME_ORIGIN) => (
  { data: { type: 'eds-wiring-auth-token', request, token }, origin });

test('requestDaToken resolves with the token posted back by the DA app frame', async () => {
  const { calls, promise } = tokenFlow();
  // Ignore: other request, foreign origin, other message types.
  calls.listener(handoff('other', 'nope'));
  calls.listener(handoff('req-ok', 'nope', 'https://evil.example'));
  calls.listener({ data: { type: 'unrelated' }, origin: FRAME_ORIGIN });
  calls.listener(handoff('req-ok', 'tok-1'));
  assert.equal(await promise, 'tok-1');
  assert.match(calls.mounted[0], /request=req-ok/);
});

test('requestDaToken rejects loudly when the panel cannot mount', async () => {
  const { promise } = tokenFlow({ mount: () => { throw new Error('no dom here'); } });
  await assert.rejects(promise, (err) => err.blocked === true
    && /could not open/i.test(err.message));
});

test('requestDaToken rejects when the author closes the panel first', async () => {
  const { calls, promise } = tokenFlow();
  calls.hooks.onUserClose();
  await assert.rejects(promise, /closed before it returned a token/);
});

test('requestDaToken rejects when the DA app reports a sign-in error', async () => {
  const { calls, promise } = tokenFlow();
  calls.listener({
    data: { type: 'eds-wiring-auth-token', request: 'req-ok', error: 'DA sign-in failed: nope' },
    origin: FRAME_ORIGIN,
  });
  await assert.rejects(promise, /DA sign-in failed: nope/);
});

test('requestDaToken times out instead of hanging forever', async () => {
  const { promise } = tokenFlow({ timeoutMs: 20 });
  await assert.rejects(promise, /timed out/);
});

/* ------------------------- post-save apply + publish ------------------------- */

function withWindow(fn) {
  const prev = globalThis.window;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prev === undefined) delete globalThis.window;
      else globalThis.window = prev;
    });
}

test('applyWiringToPage hands the saved payload to the live block bus', () => withWindow(() => {
  const applied = [];
  globalThis.window = { hlx: { blockBus: { applyWiring: (json) => applied.push(json) } } };
  const wiring = { bindings: { data: [{ blockId: 'smart-form-1' }] } };
  assert.equal(applyWiringToPage(wiring), true);
  assert.deepEqual(applied, [wiring]);
}));

test('applyWiringToPage is a no-op without a live bus (palette)', () => withWindow(() => {
  globalThis.window = {};
  assert.equal(applyWiringToPage({}), false);
}));

test('publishSavedWiring applies locally and reports a preview failure without throwing', async () => withWindow(async () => {
  globalThis.window = {};
  const json = { ok: true };
  const boom = await publishSavedWiring({ preview: async () => { throw new Error('preview 500'); } }, json);
  assert.equal(boom.applied, false);
  assert.match(boom.previewError.message, /preview 500/);

  globalThis.window = { hlx: { blockBus: { applyWiring: () => {} } } };
  const good = await publishSavedWiring({ preview: async () => ({ ok: true }) }, json);
  assert.equal(good.applied, true);
  assert.equal(good.previewError, null);
}));