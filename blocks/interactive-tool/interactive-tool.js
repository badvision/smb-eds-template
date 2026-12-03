/**
 * Interactive Tool Block (P5)
 * Configurable estimator shell (widget.js pattern, fully self-contained):
 * quantity input + option select + Calculate, backed by a rate DA Sheet.
 *
 * Rate/option sheet row schema: { option, rate, unit }
 *   option — choice label (e.g. "Rooftop"), populates the select
 *   rate   — numeric rate per unit (e.g. 4150)
 *   unit   — unit text (e.g. "per m²")
 *
 * Optional binding row fields: title (heading), quantityLabel (input label).
 *
 * Ports: in  rateParams { option?, quantity? }       — pre-selection, lenient
 *        in  filterState { option?, tags?, quantity? } — pre-selection, lenient
 *        out calculatedResult { summary, total, recommendedTags, fields }
 */

export const wiringPorts = { inputs: ['filterState', 'rateParams'], outputs: ['calculatedResult'] };

function formatTotal(total) {
  return total.toLocaleString('en-US');
}

export async function decorate(block, id) {
  const bus = window.hlx.blockBus;
  bus.register(id, 'interactive-tool', wiringPorts);

  let rates = [];
  let binding = null;

  bus.onBinding(id, async (row) => {
    if (!row) return;
    binding = row;
    const sheet = await (await fetch(row.dataSource)).json();
    rates = sheet.data || [];
    renderTool(block, binding);
  });

  // Lenient pre-selection from upstream blocks (e.g. recommendedTags);
  // ignored when the matching control does not exist.
  bus.on(id, 'rateParams', (params) => {
    if (!params) return;
    preselect({ option: params.option ?? params.facet, quantity: params.quantity ?? params.size });
  });

  bus.on(id, 'filterState', (fs) => {
    if (!fs) return;
    preselect({ option: fs.option ?? (fs.tags && fs.tags[0]), quantity: fs.quantity });
  });

  function preselect({ option, quantity }) {
    if (quantity !== undefined && quantity !== null && quantity !== '') {
      const input = block.querySelector('input.quantity');
      if (input) input.value = String(quantity);
    }
    if (option) {
      const select = block.querySelector('select.option');
      if (select && [...select.options].some((o) => o.value === option)) {
        select.value = option;
      }
    }
  }

  function calculate() {
    const quantityInput = block.querySelector('input.quantity');
    const optionSelect = block.querySelector('select.option');
    if (!quantityInput || !optionSelect) return;

    const quantity = parseFloat(quantityInput.value);
    const row = rates.find((r) => r.option === optionSelect.value);
    if (!row || !Number.isFinite(quantity) || quantity < 0) return;

    const rate = parseFloat(row.rate);
    if (!Number.isFinite(rate)) return;

    const total = quantity * rate;
    const unit = row.unit ? ` (${row.unit})` : '';
    const summary = `${quantity} × ${row.option}${unit} = ${formatTotal(total)}`;

    const result = block.querySelector('p.result');
    if (result) {
      result.textContent = summary;
      result.hidden = false;
    }

    bus.emit(id, 'calculatedResult', {
      summary,
      total,
      recommendedTags: [row.option],
      fields: { quantity, option: row.option, rate, unit: row.unit, total },
    });
  }

  function renderTool(block, row) {
    block.classList.add('block', 'interactive-tool');
    block.textContent = '';

    const shell = document.createElement('div');
    shell.className = 'shell';

    if (row.title) {
      const heading = document.createElement('h4');
      heading.textContent = row.title;
      shell.append(heading);
    }

    const form = document.createElement('form');
    form.className = 'estimator';
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      calculate();
    });

    const quantityField = document.createElement('label');
    quantityField.className = 'field';
    const quantityText = document.createElement('span');
    quantityText.textContent = row.quantityLabel || 'Quantity';
    const quantityInput = document.createElement('input');
    quantityInput.type = 'number';
    quantityInput.className = 'quantity';
    quantityInput.min = '0';
    quantityInput.step = 'any';
    quantityInput.value = '1';
    quantityField.append(quantityText, quantityInput);

    const optionField = document.createElement('label');
    optionField.className = 'field';
    const optionText = document.createElement('span');
    optionText.textContent = 'Option';
    const optionSelect = document.createElement('select');
    optionSelect.className = 'option';
    for (const r of rates) {
      const option = document.createElement('option');
      option.value = r.option;
      option.textContent = r.unit ? `${r.option} (${r.unit})` : r.option;
      optionSelect.append(option);
    }
    optionField.append(optionText, optionSelect);

    const button = document.createElement('button');
    button.type = 'submit';
    button.textContent = 'Calculate';

    form.append(quantityField, optionField, button);

    const result = document.createElement('p');
    result.className = 'result';
    result.hidden = true;

    shell.append(form, result);
    block.append(shell);
  }
}
