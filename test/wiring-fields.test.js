/**
 * smart-form Fields editor (Wiring Studio) — config-driven field list.
 * Runs with `node --test test/wiring-fields.test.js` on a minimal fake DOM:
 *   - createFieldsEditor: list / add / edit / remove mutations
 *   - createCanvas: the editor appears for smart-form nodes only, and its
 *     mutations flow through the canvas onChange (the host save path)
 *   - createWiringSaver: editor mutations persist to the wiring document
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createCanvas,
  createFieldsEditor,
  createWiringSaver,
  FIELD_TYPES,
} from '../tools/sidekick/wiring/wiring-studio.js';

/* ------------------------------ fake DOM ------------------------------ */

function fakeEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    children: [],
    attrs: Object.create(null),
    handlers: Object.create(null),
    style: {},
    _classes: new Set(),
  };
  Object.defineProperty(el, 'className', {
    get: () => [...el._classes].join(' '),
    set: (v) => { el._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
  });
  let _text = '';
  Object.defineProperty(el, 'textContent', {
    get: () => _text,
    set: (v) => { _text = String(v); el.children = []; },
  });
  el.classList = {
    add: (...cs) => cs.forEach((c) => el._classes.add(c)),
    remove: (...cs) => cs.forEach((c) => el._classes.delete(c)),
    contains: (c) => el._classes.has(c),
  };
  el.append = (...nodes) => nodes.forEach((n) => el.children.push(n));
  el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
  el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
  el.addEventListener = (type, fn) => { (el.handlers[type] ||= []).push(fn); };
  return el;
}

function installDom() {
  globalThis.document = {
    createElement: fakeEl,
    createElementNS: (_ns, tag) => fakeEl(tag),
  };
}

function findAll(root, pred, out = []) {
  for (const child of root.children || []) {
    if (pred(child)) out.push(child);
    findAll(child, pred, out);
  }
  return out;
}
const byClass = (root, cls) => findAll(root, (el) => el._classes.has(cls));
const textInputs = (root) => findAll(root, (el) => el.tagName === 'INPUT' && el.type === 'text');
const fire = (el, type) => (el.handlers[type] || [])
  .forEach((fn) => fn({ stopPropagation() {}, preventDefault() {} }));

function seedFields() {
  return [
    { name: 'full_name', label: 'Your name', type: 'text', required: true },
    { name: 'email', label: 'Email', type: 'email', required: false },
  ];
}

/* --------------------------- createFieldsEditor --------------------------- */

test('Fields editor lists fields; edits patch the array and preserve unknown keys', () => {
  installDom();
  const changes = [];
  const editor = createFieldsEditor({
    fields: [{ name: 'email', label: 'Email', type: 'email', required: true, keep: 'x' }],
    onChange: (f) => changes.push(f),
  });

  const rows = byClass(editor, 'eds-field-row');
  assert.equal(rows.length, 1);
  const labelInput = textInputs(rows[0])[0];
  assert.equal(labelInput.value, 'Email');
  labelInput.value = 'Email address';
  fire(labelInput, 'change');

  assert.deepEqual(changes, [
    [{ name: 'email', label: 'Email address', type: 'email', required: true, keep: 'x' }],
  ]);
  // The editor rebuilt itself with the new value.
  assert.equal(textInputs(byClass(editor, 'eds-field-row')[0])[0].value, 'Email address');
});

test('Fields editor adds a default field', () => {
  installDom();
  const changes = [];
  const editor = createFieldsEditor({ fields: seedFields(), onChange: (f) => changes.push(f) });
  fire(byClass(editor, 'eds-fields-add')[0], 'click');

  assert.equal(changes.length, 1);
  assert.equal(changes[0].length, 3);
  assert.deepEqual(changes[0][2], { name: 'field_3', label: 'Field 3', type: 'text', required: false });
  assert.equal(byClass(editor, 'eds-field-row').length, 3);
});

test('Fields editor removes fields and toggles type/required/options', () => {
  installDom();
  assert.deepEqual(FIELD_TYPES, ['text', 'email', 'tel', 'textarea', 'select', 'checkbox']);
  const changes = [];
  const editor = createFieldsEditor({
    fields: [
      { name: 'full_name', label: 'Your name', type: 'text', required: true },
      { name: 'plan', label: 'Plan', type: 'select', required: false, options: ['a', 'b'] },
    ],
    onChange: (f) => changes.push(f),
  });
  const rows = byClass(editor, 'eds-field-row');
  assert.equal(rows.length, 2);
  // Select fields expose their options as a pipe-separated input.
  assert.ok(textInputs(rows[1]).some((i) => i.value === 'a|b'), 'options input shown for select');

  fire(byClass(rows[0], 'eds-field-remove')[0], 'click');
  assert.deepEqual(changes[0], [
    { name: 'plan', label: 'Plan', type: 'select', required: false, options: ['a', 'b'] },
  ]);

  const typeSelect = findAll(byClass(editor, 'eds-field-row')[0], (el) => el.tagName === 'SELECT')[0];
  typeSelect.value = 'textarea';
  fire(typeSelect, 'change');
  assert.equal(changes[1][0].type, 'textarea');

  const check = findAll(byClass(editor, 'eds-field-row')[0], (el) => el.tagName === 'INPUT' && el.type === 'checkbox')[0];
  assert.equal(check.checked, false);
  check.checked = true;
  fire(check, 'change');
  assert.equal(changes[2][0].required, true);
});

test('a seeded out-of-list type (submit) stays selectable in the Type dropdown', () => {
  installDom();
  const editor = createFieldsEditor({
    fields: [{ name: 'submit', label: 'Request appointment', type: 'submit' }],
  });
  const typeSelect = findAll(byClass(editor, 'eds-field-row')[0], (el) => el.tagName === 'SELECT')[0];
  const values = findAll(typeSelect, (el) => el.tagName === 'OPTION').map((o) => o.value);
  assert.equal(values[0], 'submit');
  assert.ok(values.includes('text'));
});

/* ------------------------------ reorder ------------------------------ */

const moveBtn = (row, dir) => findAll(row, (el) => el._classes.has(`eds-field-move--${dir}`))[0];

test('Fields editor reorders fields via move buttons, preserving unknown keys', () => {
  installDom();
  const fields = [
    { name: 'a', label: 'A', type: 'text', keep: 1 },
    { name: 'b', label: 'B', type: 'email', keep: 2 },
  ];
  const changes = [];
  const editor = createFieldsEditor({ fields, onChange: (f) => changes.push(f) });

  const rows = byClass(editor, 'eds-field-row');
  assert.ok(moveBtn(rows[1], 'up'), 'move-up control present');
  assert.equal(moveBtn(rows[1], 'up').getAttribute('aria-label'), 'Move B up');
  fire(moveBtn(rows[1], 'up'), 'click');

  assert.equal(changes.length, 1);
  // Pure reorder: same row objects (identity), same keys, new order.
  assert.equal(changes[0].length, 2);
  assert.equal(changes[0][0], fields[1]);
  assert.equal(changes[0][1], fields[0]);
  assert.deepEqual(changes[0][0], { name: 'b', label: 'B', type: 'email', keep: 2 });
  // The editor rebuilt itself in the new order.
  const rebuilt = byClass(editor, 'eds-field-row');
  assert.equal(textInputs(rebuilt[0])[0].value, 'B');
  assert.equal(textInputs(rebuilt[1])[0].value, 'A');

  // Move down works the same way.
  fire(moveBtn(byClass(editor, 'eds-field-row')[0], 'down'), 'click');
  assert.equal(changes.length, 2);
  assert.equal(changes[1][0], fields[0]);
  assert.equal(changes[1][1], fields[1]);
});

test('Fields editor disables move up on the first row and move down on the last (no-op clicks)', () => {
  installDom();
  const changes = [];
  const editor = createFieldsEditor({ fields: seedFields(), onChange: (f) => changes.push(f) });
  const rows = byClass(editor, 'eds-field-row');
  assert.equal(moveBtn(rows[0], 'up').disabled, true);
  assert.equal(moveBtn(rows[0], 'down').disabled, false);
  assert.equal(moveBtn(rows[1], 'up').disabled, false);
  assert.equal(moveBtn(rows[1], 'down').disabled, true);

  fire(moveBtn(rows[0], 'up'), 'click');
  fire(moveBtn(rows[1], 'down'), 'click');
  assert.equal(changes.length, 0, 'end-of-list moves never report a change');
});

test('the submit row is a normal movable row', () => {
  installDom();
  const submit = { name: 'submit', label: 'Request appointment', type: 'submit' };
  const email = { name: 'email', label: 'Email', type: 'email' };
  const changes = [];
  const editor = createFieldsEditor({ fields: [email, submit], onChange: (f) => changes.push(f) });
  fire(moveBtn(byClass(editor, 'eds-field-row')[1], 'up'), 'click');
  assert.equal(changes.length, 1);
  assert.equal(changes[0][0], submit);
  assert.equal(changes[0][1], email);
});

test('reorder flows through the inspector onChange with the new order in the wiring', () => {
  const { canvas, host, changes } = openStudio();
  selectNode(host, 'smart-form-1');

  const rows = byClass(host, 'eds-field-row');
  fire(moveBtn(rows[0], 'down'), 'click');

  assert.equal(changes.length, 1);
  assert.equal(changes[0].action, 'edit:fields');
  const row = canvas.getWiring().bindings.data.find((r) => r.blockId === 'smart-form-1');
  assert.deepEqual(row.fields.map((f) => f.name), ['email', 'full_name']);
  assert.equal(row.dataSource, '/data/appointment.json'); // unknown columns preserved
});

/* ------------------------- canvas + save integration ------------------------- */

function wiringFixture() {
  return {
    ':version': 3,
    ':names': ['wires', 'bindings'],
    ':type': 'multi-sheet',
    wires: { total: 0, offset: 0, limit: 0, data: [] },
    bindings: {
      total: 1, offset: 0, limit: 1,
      data: [{
        page: '/providers',
        blockId: 'smart-form-1',
        dataSource: '/data/appointment.json',
        fields: seedFields(),
      }],
    },
  };
}

function openStudio() {
  installDom();
  const changes = [];
  const host = fakeEl('div');
  const canvas = createCanvas(host, {
    mode: 'schematic',
    pagePath: '/providers',
    onChange: (json, action) => changes.push({ json, action }),
  });
  canvas.setBlocks([{
    id: 'smart-form-1',
    name: 'smart-form',
    ports: { inputs: ['prefill'], outputs: ['submitted'] },
  }]);
  canvas.setWiring(wiringFixture());
  return { canvas, host, changes };
}

function selectNode(host, blockId) {
  const node = findAll(host, (el) => el.attrs['data-block-id'] === blockId)[0];
  assert.ok(node, `node ${blockId} rendered`);
  fire(node, 'click');
}

test('inspector shows the Fields editor for a smart-form node; edits flow through onChange', () => {
  const { canvas, host, changes } = openStudio();
  selectNode(host, 'smart-form-1');

  assert.ok(byClass(host, 'eds-fields-editor')[0], 'Fields editor rendered for smart-form');
  assert.equal(byClass(host, 'eds-field-row').length, 2);

  const labelInput = textInputs(byClass(host, 'eds-field-row')[0])[0];
  labelInput.value = 'Full name';
  fire(labelInput, 'change');

  assert.equal(changes.length, 1);
  assert.equal(changes[0].action, 'edit:fields');
  const row = canvas.getWiring().bindings.data.find((r) => r.blockId === 'smart-form-1');
  assert.equal(row.fields[0].label, 'Full name');
  assert.equal(row.dataSource, '/data/appointment.json'); // unknown columns preserved
});

test('non-form blocks do not get a Fields editor', () => {
  installDom();
  const host = fakeEl('div');
  const canvas = createCanvas(host, { mode: 'schematic', pagePath: '/providers' });
  canvas.setBlocks([{
    id: 'records-list-1',
    name: 'records-list',
    ports: { inputs: ['filterState'], outputs: ['selectedItem'] },
  }]);
  canvas.setWiring(wiringFixture());
  selectNode(host, 'records-list-1');
  assert.equal(byClass(host, 'eds-fields-editor').length, 0);
});

test('field edits persist through createWiringSaver to the wiring document', async () => {
  const { canvas, host } = openStudio();
  selectNode(host, 'smart-form-1');
  fire(byClass(host, 'eds-fields-add')[0], 'click');

  const baseline = wiringFixture();
  let saved;
  const save = createWiringSaver({
    async getToken() { return 'author'; },
    async detect() {},
    async loadWiring() { return { exists: true, json: baseline, lastModified: null }; },
    async saveWiring(json) { saved = json; },
  }, baseline);
  await save(canvas.getWiring());

  const row = saved.bindings.data.find((r) => r.blockId === 'smart-form-1');
  assert.equal(row.fields.length, 3);
  assert.equal(row.fields[2].name, 'field_3');
  assert.equal(row.dataSource, '/data/appointment.json');
});