export const wiringPorts = { inputs: ['filterState'], outputs: ['selectedItem'] };

export async function decorate(block, id) {
  const bus = window.hlx.blockBus;
  bus.register(id, 'records-list', wiringPorts);

  let all = [];
  let layout = 'cards';
  let filterState = null;

  bus.onBinding(id, async (row) => {
    if (!row) return;
    layout = row.layout || 'cards';
    const sheet = await (await fetch(row.dataSource)).json();
    all = sheet.data || [];
    // Re-render through the active filter state so a URL-hydrated view
    // (?q= / ?specialty=...) survives the initial data fetch.
    render(block, applyFilter(all, filterState));
  });

  bus.on(id, 'filterState', (fs) => {
    filterState = fs || null;
    render(block, applyFilter(all, filterState));
  });

  function applyFilter(rows, fs) {
    if (!fs) return rows;
    const q = (fs.q || '').toLowerCase();
    return rows.filter((row) => {
      if (q && !String(row.name).toLowerCase().includes(q)) return false;
      for (const [column, values] of Object.entries(fs.facets || {})) {
        if (!Array.isArray(values) || values.length === 0) continue;
        if (!values.includes(row[column])) return false;
      }
      return true;
    });
  }

  function cta(row, index) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cta';
    button.textContent = 'View';
    button.addEventListener('click', () => {
      bus.emit(id, 'selectedItem', { id: index, title: row.name, record: row });
    });
    return button;
  }

  function renderCard(row, index) {
    const card = document.createElement('article');
    card.className = 'card';

    const title = document.createElement('h3');
    title.textContent = row.name;

    const meta = document.createElement('p');
    meta.className = 'meta';
    meta.textContent = `${row.specialty} · ${row.location}`;

    const bio = document.createElement('p');
    bio.className = 'bio';
    bio.textContent = row.bio;

    card.append(title, meta, bio, cta(row, index));
    return card;
  }

  function renderCards(list) {
    const grid = document.createElement('div');
    grid.className = 'cards';
    for (const [index, row] of list.entries()) grid.append(renderCard(row, index));
    return grid;
  }

  function renderTable(list) {
    const columns = ['name', 'specialty', 'location', 'phone', 'accepting_new'];
    const table = document.createElement('table');

    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const column of columns) {
      const th = document.createElement('th');
      th.textContent = column;
      headRow.append(th);
    }
    headRow.append(document.createElement('th'));
    thead.append(headRow);
    table.append(thead);

    const tbody = document.createElement('tbody');
    for (const [index, row] of list.entries()) {
      const tr = document.createElement('tr');
      for (const column of columns) {
        const td = document.createElement('td');
        td.textContent = row[column];
        tr.append(td);
      }
      const cell = document.createElement('td');
      cell.append(cta(row, index));
      tr.append(cell);
      tbody.append(tr);
    }
    table.append(tbody);
    return table;
  }

  function render(block, list) {
    block.classList.add('block', 'records-list');
    block.textContent = '';

    const count = document.createElement('p');
    count.className = 'count';
    count.textContent = `${list.length} result${list.length === 1 ? '' : 's'}`;
    block.append(count);

    if (list.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'No providers match your current filters.';
      block.append(empty);
      return;
    }

    block.append(layout === 'cards' ? renderCards(list) : renderTable(list));
  }
}
