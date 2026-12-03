/**
 * Doc Library Block (P3)
 * Searchable, tag-filterable DA Media document table backed by a DA Sheet.
 *
 * Metadata sheet row schema: { title, category, url, size }
 *   title    — display name of the document
 *   category — facet value (e.g. "Spec Sheet"), rendered as a badge
 *   url      — same-origin DA Media / file link (download target)
 *   size     — human-readable file size (e.g. "1.2 MB")
 *
 * Ports: in  filterState { q, facets: { [column]: [values] } } (e.g. from search-filter)
 *        out docSelected { title, url, category } (emitted on row link click)
 */

export const wiringPorts = { inputs: ['filterState'], outputs: ['docSelected'] };

/**
 * Filters document rows by a search-filter state.
 * Keeps a row when (fs.q is empty OR title includes q case-insensitively)
 * AND for every facet column with a non-empty selected array, row[column]
 * is in the array.
 */
export function applyFilter(rows, fs) {
  if (!fs) return rows;
  const q = (fs.q || '').toLowerCase();
  return rows.filter((row) => {
    if (q && !String(row.title || '').toLowerCase().includes(q)) return false;
    for (const [column, selected] of Object.entries(fs.facets || {})) {
      if (selected?.length && !selected.includes(row[column])) return false;
    }
    return true;
  });
}

export async function decorate(block, id) {
  const bus = window.hlx.blockBus;
  bus.register(id, 'doc-library', wiringPorts);

  let all = [];

  bus.onBinding(id, async (row) => {
    if (!row) return;
    const sheet = await (await fetch(row.dataSource)).json();
    all = sheet.data || [];
    render(all);
  });

  bus.on(id, 'filterState', (fs) => render(applyFilter(all, fs)));

  function render(list) {
    block.classList.add('block', 'doc-library');
    block.textContent = '';

    const count = document.createElement('p');
    count.className = 'count';
    count.textContent = list.length === 1 ? '1 document' : `${list.length} documents`;
    block.append(count);

    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'No documents match the current filters.';
      block.append(empty);
      return;
    }

    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const tbody = document.createElement('tbody');

    const headerRow = document.createElement('tr');
    for (const label of ['Title', 'Category', 'Size']) {
      const th = document.createElement('th');
      th.setAttribute('scope', 'col');
      th.textContent = label;
      headerRow.append(th);
    }
    thead.append(headerRow);

    for (const row of list) {
      const tr = document.createElement('tr');

      const titleCell = document.createElement('td');
      const link = document.createElement('a');
      link.href = row.url;
      link.setAttribute('download', '');
      link.textContent = row.title;
      link.addEventListener('click', () => {
        bus.emit(id, 'docSelected', { title: row.title, url: row.url, category: row.category });
      });
      titleCell.append(link);

      const categoryCell = document.createElement('td');
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = row.category || '';
      categoryCell.append(badge);

      const sizeCell = document.createElement('td');
      sizeCell.className = 'size';
      sizeCell.textContent = row.size || '';

      tr.append(titleCell, categoryCell, sizeCell);
      tbody.append(tr);
    }

    table.append(thead, tbody);
    block.append(table);
  }
}
