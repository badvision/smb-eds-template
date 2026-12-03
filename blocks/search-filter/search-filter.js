export const wiringPorts = { inputs: [], outputs: ['filterState'] };

export async function decorate(block, id) {
  const bus = window.hlx.blockBus;
  bus.register(id, 'search-filter', wiringPorts);

  let state = { q: '', facets: {}, sort: '' };
  let rows = [];
  let timer = 0;

  bus.onBinding(id, async (row) => {
    if (!row) return;
    const sheet = await (await fetch(row.dataSource)).json();
    rows = sheet.data || [];
    const columns = row.facetColumns
      ? row.facetColumns.split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    render(block, columns);
  });

  bus.on(id, 'filterState', (s) => {
    if (s) state = { q: s.q || '', facets: s.facets || {}, sort: s.sort || '' };
    const input = block.querySelector('input[type="search"]');
    if (input) input.value = state.q;
    syncDom(block);
  });

  function emit() {
    bus.emit(id, 'filterState', { q: state.q, facets: state.facets, sort: state.sort });
  }

  function render(block, facetColumns) {
    block.classList.add('block', 'search-filter');
    block.textContent = '';

    const label = document.createElement('label');
    label.htmlFor = `${id}-q`;
    label.textContent = 'Search';

    const input = document.createElement('input');
    input.type = 'search';
    input.id = `${id}-q`;
    input.placeholder = 'Search…';
    input.value = state.q;
    input.addEventListener('input', () => {
      state.q = input.value;
      clearTimeout(timer);
      timer = setTimeout(emit, 150);
    });

    label.append(input);
    block.append(label);

    for (const column of facetColumns) {
      const fieldset = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = column;
      fieldset.append(legend);

      const values = [...new Set(
        rows
          .map((r) => r[column])
          .filter((v) => v !== undefined && v !== null && v !== ''),
      )].sort();

      for (const value of values) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'facet-btn';
        button.dataset.facet = column;
        button.dataset.value = value;
        button.textContent = value;
        button.addEventListener('click', () => {
          const selected = state.facets[column] || [];
          state.facets[column] = selected.includes(value)
            ? selected.filter((v) => v !== value)
            : [...selected, value];
          syncDom(block);
          emit();
        });
        fieldset.append(button);
      }
      block.append(fieldset);
    }

    syncDom(block);
  }

  function syncDom(block) {
    for (const button of block.querySelectorAll('button[data-facet]')) {
      const selected = state.facets[button.dataset.facet] || [];
      button.setAttribute('aria-pressed', String(selected.includes(button.dataset.value)));
    }
  }
}
