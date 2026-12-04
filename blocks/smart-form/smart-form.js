/**
 * smart-form — config-driven inquiry form with block-bus wiring.
 *
 * Field definitions come from the binding row's `fields` config when present
 * (author-configured via the Wiring Studio Fields editor):
 *
 *   fields: [{ name, label, type, required, placeholder?, options? }]
 *     name         field name (prefill key + payload key)
 *     label        visible label text
 *     type         'text' | 'email' | 'tel' | 'textarea' | 'select' | 'checkbox'
 *     required     boolean (true = required)
 *     placeholder  optional input placeholder text
 *     options      `select` values: string array or pipe-separated "a|b|c"
 *
 * When `fields` is absent, the block falls back to the DA Sheet at the binding
 * row's `dataSource` (Helix sheet JSON, `{ data: [...] }`) with the legacy
 * row schema: `required` is 'yes'/'no' and `options` is pipe-separated.
 *
 * A field with `type: 'submit'` (optional, both sources) sets the
 * submit-button label.
 *
 * Binding row extras (wiring.json `bindings` sheet):
 *   webhookUrl           POST target (falls back to window.hlx.relayUrl)
 *   notifyEmail          recipient the relay delivers to
 *   spamProtection       'turnstile' mounts a Cloudflare Turnstile widget
 *   turnstileSitekey     sitekey for the widget
 *   confirmationMessage  inline thank-you text (optional)
 *
 * On submit the block posts the canonical relay body to the POST target
 * (bound `webhookUrl`, else `window.hlx.relayUrl`):
 *   { wiringUrl: origin + '/config/wiring.json', blockId, data: { field: value },
 *     turnstileToken?, email? }
 * The relay resolves the actual delivery destination from the site's own
 * published wiring.json (see edge-relay/README.md) and ignores `email`.
 *
 * Ports: in `prefill` (object of field values) · out `submitted`
 * (`{ status: 'ok' }` | `{ status: 'error', message }`).
 */

export const wiringPorts = { inputs: ['prefill'], outputs: ['submitted'] };

export async function decorate(block, id) {
  const bus = window.hlx.blockBus;
  bus.register(id, 'smart-form', wiringPorts);

  let binding = null;

  bus.onBinding(id, async (row) => {
    if (!row) return;
    binding = row;
    renderForm(block, row);
  });

  bus.on(id, 'prefill', (values) => {
    if (!values) return;
    for (const [k, v] of Object.entries(values)) {
      const el = block.querySelector(`[name="${k}"]`);
      if (el) el.value = v;
    }
  });

  async function renderForm(block, row) {
    block.classList.add('block', 'smart-form');
    block.textContent = '';

    const form = document.createElement('form');
    form.noValidate = true;
    form.addEventListener('submit', (e) => handleSubmit(e, form));

    for (const fd of await resolveFields(row)) {
      if (!fd || !fd.name) continue;
      if (fd.type === 'submit') {
        const button = document.createElement('button');
        button.type = 'submit';
        button.textContent = fd.label || 'Submit';
        form.append(button);
      } else {
        form.append(createField(fd, id));
      }
    }

    if (!form.querySelector('button[type="submit"]')) {
      const button = document.createElement('button');
      button.type = 'submit';
      button.textContent = 'Submit';
      form.append(button);
    }

    if (row.spamProtection === 'turnstile' && row.turnstileSitekey) {
      // The Turnstile widget script is added once by the host page, e.g. in head.html:
      //   <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
      const widget = document.createElement('div');
      widget.className = 'cf-turnstile';
      widget.dataset.sitekey = row.turnstileSitekey;
      form.append(widget);
    }

    const status = document.createElement('p');
    status.className = 'smart-form-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    form.append(status);

    block.append(form);
  }

  /**
   * Field definitions to render: the binding row's `fields` config when it is
   * a non-empty array (author-configured through the Wiring Studio Fields
   * editor), else the DA Sheet at `dataSource` (legacy default field set).
   */
  async function resolveFields(row) {
    if (Array.isArray(row.fields) && row.fields.length > 0) {
      return row.fields.filter((fd) => fd && fd.name);
    }
    return loadFields(row.dataSource);
  }

  async function loadFields(dataSource) {
    if (!dataSource) return [];
    try {
      const sheet = await (await fetch(dataSource)).json();
      return sheet.data || [];
    } catch {
      return [];
    }
  }

  function createField(fd, id) {
    const wrapper = document.createElement('p');
    wrapper.className = 'field';

    const label = document.createElement('label');
    label.htmlFor = `${id}-${fd.name}`;
    label.textContent = fd.label || fd.name;

    let control;
    if (fd.type === 'textarea') {
      control = document.createElement('textarea');
      control.rows = 4;
    } else if (fd.type === 'select') {
      control = document.createElement('select');
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = 'Choose…';
      control.append(placeholder);
      const options = Array.isArray(fd.options)
        ? fd.options
        : String(fd.options || '').split('|');
      options
        .map((opt) => String(opt).trim())
        .filter(Boolean)
        .forEach((opt) => {
          const option = document.createElement('option');
          option.value = opt;
          option.textContent = opt;
          control.append(option);
        });
    } else {
      control = document.createElement('input');
      control.type = fd.type || 'text';
    }

    control.id = `${id}-${fd.name}`;
    control.name = fd.name;
    if (fd.placeholder) control.placeholder = String(fd.placeholder);
    // Config uses booleans; the legacy DA sheet uses 'yes'/'no'.
    if (fd.required === true || fd.required === 'yes') control.required = true;

    wrapper.append(label, control);
    return wrapper;
  }

  function handleSubmit(e, form) {
    e.preventDefault();
    if (form.dataset.submitting === 'true') return;

    const status = form.querySelector('.smart-form-status');
    const submit = form.querySelector('button[type="submit"]');
    setStatus(form, '');

    const values = {};
    form.querySelectorAll('input, select, textarea').forEach((el) => {
      if (!el.name) return;
      values[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    });

    form.querySelectorAll('.invalid').forEach((el) => el.classList.remove('invalid'));
    const missing = [...form.querySelectorAll('[required]')].filter((el) => (
      el.type === 'checkbox' ? !el.checked : !String(el.value || '').trim()
    ));
    if (missing.length > 0 || !form.checkValidity()) {
      missing.forEach((el) => el.classList.add('invalid'));
      setStatus(form, 'error', 'Please complete all required fields.');
      return;
    }

    const url = binding.webhookUrl || window.hlx.relayUrl || '';
    if (!url) {
      setStatus(form, 'error', 'This form is not configured yet — please try again later.');
      bus.emit(id, 'submitted', { status: 'error', message: 'form not configured' });
      return;
    }

    form.dataset.submitting = 'true';
    if (submit) submit.disabled = true;

    const body = {
      wiringUrl: window.location.origin + '/config/wiring.json',
      blockId: id,
      data: values,
      turnstileToken: block.querySelector('.cf-turnstile')?.dataset?.token || '',
      email: binding.notifyEmail || '',
    };

    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setStatus(form, 'ok', binding.confirmationMessage || 'Thank you — your submission was received.');
        bus.emit(id, 'submitted', { status: 'ok' });
      })
      .catch((err) => {
        setStatus(form, 'error', 'Something went wrong sending your submission. Please try again.');
        bus.emit(id, 'submitted', { status: 'error', message: err.message });
      })
      .finally(() => {
        form.dataset.submitting = 'false';
        if (submit) submit.disabled = false;
      });
  }

  function setStatus(form, kind, message) {
    const status = form.querySelector('.smart-form-status');
    if (!status) return;
    status.classList.remove('ok', 'error');
    if (kind) status.classList.add(kind);
    status.textContent = message || '';
  }
}
