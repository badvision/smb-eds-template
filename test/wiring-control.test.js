/**
 * Floating "Wire Blocks" control: button semantics, overlay toggle, URL-hash
 * sync, state-event sync, and the data-wiring-hidden kill switch.
 * Runs with `node --test test/wiring-control.test.js` against a minimal fake.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mountWiringControl, WIRING_HASH, STATE_EVENT } from '../scripts/wiring-control.js';

function fakeEl(tag) {
  const el = {
    tag,
    attrs: {},
    children: [],
    parentNode: null,
    listeners: {},
    setAttribute(k, v) { el.attrs[k] = String(v); },
    getAttribute(k) { return k in el.attrs ? el.attrs[k] : null; },
    hasAttribute(k) { return k in el.attrs; },
    addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); },
    append(...nodes) { for (const n of nodes) { n.parentNode = el; el.children.push(n); } },
    click() { for (const fn of el.listeners.click || []) fn({}); },
  };
  return el;
}

/** Fake window whose history.replaceState really moves location.hash. */
function fakeWindow(hash = '') {
  const location = { pathname: '/providers', search: '', hash };
  const listeners = {};
  return {
    location,
    history: {
      replaceState(_state, _title, url) {
        const u = new URL(url, 'https://main--site--org.aem.page');
        location.pathname = u.pathname;
        location.search = u.search;
        location.hash = u.hash;
      },
    },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    fire(type) { for (const fn of listeners[type] || []) fn({}); },
  };
}

function fakeDoc({ hidden = false } = {}) {
  const body = fakeEl('body');
  if (hidden) body.setAttribute('data-wiring-hidden', '');
  const listeners = {};
  return {
    body,
    documentElement: fakeEl('html'),
    createElement: fakeEl,
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    dispatchEvent(ev) { for (const fn of listeners[ev.type] || []) fn(ev); return true; },
  };
}

/** Stub overlay module whose init() toggles an internal open state. */
function stubOverlay() {
  const calls = [];
  let open = false;
  return {
    calls,
    loadOverlay: async () => ({
      init: async () => { calls.push(1); open = !open; return open; },
    }),
  };
}

const flush = () => new Promise((resolve) => { setTimeout(resolve, 0); });

test('mount: button is appended with collapsed aria-expanded', () => {
  const doc = fakeDoc();
  const button = mountWiringControl({ document: doc, window: fakeWindow(), loadOverlay: stubOverlay().loadOverlay });
  assert.equal(doc.body.children.length, 1);
  assert.equal(doc.body.children[0], button);
  assert.equal(button.tag, 'button');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.ok(button.getAttribute('aria-label'));
});

test('data-wiring-hidden on body disables the control', () => {
  const doc = fakeDoc({ hidden: true });
  const button = mountWiringControl({ document: doc, window: fakeWindow(), loadOverlay: stubOverlay().loadOverlay });
  assert.equal(button, null);
  assert.equal(doc.body.children.length, 0);
});

test('click toggles the overlay and syncs aria-expanded + #wiring-overlay hash', async () => {
  const doc = fakeDoc();
  const win = fakeWindow();
  const stub = stubOverlay();
  const button = mountWiringControl({ document: doc, window: win, loadOverlay: stub.loadOverlay });

  button.click();
  await flush();
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(win.location.hash, WIRING_HASH);

  button.click();
  await flush();
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(win.location.hash, '');
  assert.equal(stub.calls.length, 2);
});

test('wiring-overlay-state event syncs the button (Sidekick/Esc toggles)', () => {
  const doc = fakeDoc();
  const win = fakeWindow();
  mountWiringControl({ document: doc, window: win, loadOverlay: stubOverlay().loadOverlay });
  const button = doc.body.children[0];

  doc.dispatchEvent({ type: STATE_EVENT, detail: { open: true } });
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(win.location.hash, WIRING_HASH);

  doc.dispatchEvent({ type: STATE_EVENT, detail: { open: false } });
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(win.location.hash, '');
});

test('deep link: #wiring-overlay on load opens the graph; hashchange follows', async () => {
  const doc = fakeDoc();
  const win = fakeWindow(WIRING_HASH);
  const stub = stubOverlay();
  mountWiringControl({ document: doc, window: win, loadOverlay: stub.loadOverlay });
  await flush();
  assert.equal(stub.calls.length, 1, 'auto-opened from the hash');
  assert.equal(doc.body.children[0].getAttribute('aria-expanded'), 'true');

  // Manual hash removal (back button) closes the overlay.
  win.location.hash = '';
  win.fire('hashchange');
  await flush();
  assert.equal(stub.calls.length, 2);
  assert.equal(doc.body.children[0].getAttribute('aria-expanded'), 'false');
});