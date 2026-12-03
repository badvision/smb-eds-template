import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createBlockBus } from '../scripts/block-bus.js';
import { decorate } from '../blocks/smart-form/smart-form.js';

/**
 * Minimal fake DOM covering only what smart-form.js uses:
 * createElement, classList, dataset, append/replaceChildren, event listeners,
 * and querySelector(All) for the selectors the block emits:
 * tag, .class, [attr], [attr="v"], "tag[attr=\"v\"]", and comma lists.
 */
function makeEl(tag) {
  const el = {
    tagName: tag.toUpperCase(),
    children: [],
    _classes: new Set(),
    dataset: {},
    attrs: Object.create(null),
    handlers: Object.create(null),
    parent: null,
  };
  let _text = '';
  Object.defineProperty(el, 'className', {
    get: () => [...el._classes].join(' '),
    set: (v) => { el._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
  });
  Object.defineProperty(el, 'textContent', {
    get: () => _text,
    set: (v) => { _text = String(v); el.children = []; },
  });
  el.classList = {
    add: (...cs) => cs.forEach((c) => el._classes.add(c)),
    remove: (...cs) => cs.forEach((c) => el._classes.delete(c)),
    contains: (c) => el._classes.has(c),
  };
  el.append = (...nodes) => nodes.forEach((n) => { n.parent = el; el.children.push(n); });
  el.replaceChildren = (...nodes) => { el.children = []; el.append(...nodes); };
  el.replaceWith = (n) => {
    if (!el.parent) return;
    const i = el.parent.children.indexOf(el);
    if (i !== -1) el.parent.children[i] = n;
    n.parent = el.parent;
  };
  el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
  el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
  el.addEventListener = (type, fn) => { (el.handlers[type] ||= []).push(fn); };
  if (el.tagName === 'FORM') el.checkValidity = () => true;
  el.querySelectorAll = (selector) => collect(el, selector);
  el.querySelector = (selector) => el.querySelectorAll(selector)[0] || null;
  return el;
}

function attrValue(el, name) {
  if (name in el.attrs) return el.attrs[name];
  if (name === 'required') return el.required ? 'required' : null;
  if (name === 'name' || name === 'id' || name === 'type' || name === 'value') {
    return el[name] !== undefined && el[name] !== null ? String(el[name]) : null;
  }
  return null;
}

function parsePart(part) {
  const m = part.trim().match(/^([a-zA-Z][\w-]*)?((?:\.[\w-]+)*)(?:\[([\w-]+)(?:="([^"]*)")?\])?$/);
  const cls = part.trim().match(/\.([\w-]+)/);
  if (!m) throw new Error(`test selector not supported: ${part}`);
  return {
    tag: m[1] ? m[1].toLowerCase() : null,
    cls: cls ? cls[1] : null,
    attr: m[3] || null,
    attrVal: m[4],
  };
}

function matches(el, p) {
  if (p.tag && el.tagName.toLowerCase() !== p.tag) return false;
  if (p.cls && !el._classes.has(p.cls)) return false;
  if (p.attr) {
    const val = attrValue(el, p.attr);
    return p.attrVal === undefined ? val !== null : val === p.attrVal;
  }
  return true;
}

function collect(root, selector) {
  const parts = selector.split(',').map(parsePart);
  const out = [];
  const walk = (el) => {
    for (const child of el.children) {
      if (parts.some((p) => matches(child, p))) out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

const FIELDS = [
  { name: 'name', label: 'Full name', type: 'text', required: 'yes' },
  { name: 'email', label: 'Email', type: 'email', required: 'yes' },
  { name: 'provider', label: 'Provider', type: 'select', required: 'yes', options: 'Dr. Maya Patel|Dr. Lee' },
  { name: 'office', label: 'Office', type: 'text', required: 'no' },
  { name: 'notes', label: 'Notes', type: 'textarea', required: 'no' },
];

const BASE_BINDING = {
  dataSource: '/data/inquiry.json',
  webhookUrl: 'https://relay.example.com/lead',
  notifyEmail: 'intake@example.com',
  spamProtection: 'turnstile',
  turnstileSitekey: 'sitekey123',
  confirmationMessage: 'Thanks — we got your request.',
};

function setup(fields, bindingRow, fetchOpts = {}) {
  const fetchCalls = [];
  globalThis.document = { createElement: (t) => makeEl(t) };
  globalThis.window = {
    hlx: {},
    location: {
      origin: 'https://demo.example.com',
      pathname: '/providers',
      search: '',
      hostname: 'demo.example.com',
    },
  };
  globalThis.fetch = async (url, opts) => {
    fetchCalls.push({ url, opts });
    if (typeof url === 'string' && url.startsWith('/data/')) {
      return { ok: true, json: async () => ({ data: fields }) };
    }
    return { ok: (fetchOpts.webhookStatus ?? 200) < 400, status: fetchOpts.webhookStatus || 200 };
  };

  const bus = createBlockBus({
    location: { pathname: '/providers', search: '' },
    history: { replaceState: () => {} },
    hasDynamicBlocks: () => true,
  });
  globalThis.window.hlx.blockBus = bus;

  const wiring = {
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
          sourceBlock: 'records-list-1',
          sourcePort: 'selectedItem',
          targetBlock: 'smart-form-1',
          targetPort: 'prefill',
          transform: 'map:title->provider,location->office',
        },
      ],
    },
    bindings: {
      total: 1,
      offset: 0,
      limit: 1,
      data: [{ page: '/providers', blockId: 'smart-form-1', ...bindingRow }],
    },
  };
  return { bus, block: makeEl('div'), wiring, fetchCalls };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function boot(bindingRow = BASE_BINDING, fields = FIELDS, fetchOpts = {}) {
  const ctx = setup(fields, bindingRow, fetchOpts);
  await decorate(ctx.block, 'smart-form-1');
  await ctx.bus.start({ wiring: ctx.wiring });
  await flush();
  return { ...ctx, form: ctx.block.querySelector('form') };
}

function submit(form) {
  form.handlers.submit[0]({ preventDefault: () => {} });
}

function fillRequired(form) {
  form.querySelector('[name="name"]').value = 'Ada Lovelace';
  form.querySelector('[name="email"]').value = 'ada@example.com';
  form.querySelector('[name="provider"]').value = 'Dr. Maya Patel';
}

test('smart-form renders one field per sheet row', async () => {
  const { form } = await boot();
  assert.ok(form);
  assert.equal(form.noValidate, true);
  assert.equal(form.querySelector('[name="name"]').tagName, 'INPUT');
  assert.equal(form.querySelector('[name="name"]').required, true);
  assert.equal(form.querySelector('[name="email"]').type, 'email');
  const select = form.querySelector('[name="provider"]');
  assert.equal(select.tagName, 'SELECT');
  assert.equal(select.children.length, 3); // placeholder + 2 options
  assert.equal(form.querySelector('[name="notes"]').tagName, 'TEXTAREA');
  assert.ok(form.querySelector('button[type="submit"]'));
  assert.equal(form.querySelector('.cf-turnstile').dataset.sitekey, 'sitekey123');
});

test('prefill port populates fields from a mapped wire', async () => {
  const { form, bus } = await boot();
  bus.emit('records-list-1', 'selectedItem', { title: 'Dr. Maya Patel', record: { location: 'Downtown' } });
  assert.equal(form.querySelector('[name="provider"]').value, 'Dr. Maya Patel');
  assert.equal(form.querySelector('[name="office"]').value, 'Downtown');
});

test('valid submit posts payload, confirms inline, emits ok', async () => {
  const { form, bus, fetchCalls } = await boot();
  fillRequired(form);
  form.querySelector('.cf-turnstile').dataset.token = 'tok-123';

  submit(form);
  await flush();

  const call = fetchCalls.find((c) => c.url === 'https://relay.example.com/lead');
  assert.ok(call, 'webhook was called');
  assert.equal(call.opts.method, 'POST');
  const body = JSON.parse(call.opts.body);
  assert.equal(body.wiringUrl, 'https://demo.example.com/config/wiring.json');
  assert.equal(body.blockId, 'smart-form-1');
  // Field values are nested under `data` (canonical relay contract).
  assert.deepEqual(body.data, {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    provider: 'Dr. Maya Patel',
  });
  assert.equal(body.email, 'intake@example.com'); // relay recipient; ignored by the relay itself
  assert.equal(body.turnstileToken, 'tok-123');

  const status = form.querySelector('.smart-form-status');
  assert.ok(status.classList.contains('ok'));
  assert.equal(status.textContent, 'Thanks — we got your request.');
  assert.deepEqual(bus.lastValue('smart-form-1', 'submitted'), { status: 'ok' });
});

test('missing required fields block submission', async () => {
  const { form, fetchCalls } = await boot();
  form.querySelector('[name="name"]').value = 'Only Name';

  submit(form);
  await flush();

  const status = form.querySelector('.smart-form-status');
  assert.ok(status.classList.contains('error'));
  assert.ok(form.querySelector('[name="email"]').classList.contains('invalid'));
  assert.ok(!fetchCalls.some((c) => c.url === 'https://relay.example.com/lead'));
});

test('missing delivery target shows a not-configured error', async () => {
  const { form, bus, fetchCalls } = await boot({ ...BASE_BINDING, webhookUrl: '' });
  fillRequired(form);

  submit(form);
  await flush();

  const status = form.querySelector('.smart-form-status');
  assert.ok(status.classList.contains('error'));
  assert.match(status.textContent, /not configured/i);
  assert.ok(!fetchCalls.some((c) => c.url === 'https://relay.example.com/lead'));
  assert.deepEqual(bus.lastValue('smart-form-1', 'submitted'), { status: 'error', message: 'form not configured' });
});

test('non-2xx relay response surfaces an inline error', async () => {
  const { form, bus } = await boot(BASE_BINDING, FIELDS, { webhookStatus: 500 });
  fillRequired(form);

  submit(form);
  await flush();

  const status = form.querySelector('.smart-form-status');
  assert.ok(status.classList.contains('error'));
  assert.match(status.textContent, /went wrong/i);
  assert.equal(bus.lastValue('smart-form-1', 'submitted').status, 'error');
});
