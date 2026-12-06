const textOrder = new Intl.Collator('ja', { numeric: true });

export function compareValues(x, y, direction) {
  if (x == null || y == null) return Number(x == null) - Number(y == null);
  if (typeof x === 'number' && typeof y === 'number') return direction * (x - y);
  return direction * textOrder.compare(x, y);
}

export function compareRows(a, b, key, direction) {
  if ((key.endsWith('_minor') || key === 'currency') && a.currency && b.currency) {
    const currencies = compareValues(a.currency, b.currency, key === 'currency' ? direction : 1);
    if (currencies) return currencies;
  }
  const order = compareValues(a[key], b[key], direction);
  return order || (key === 'created_at' ? compareValues(a.id, b.id, direction) : 0);
}

export function markSort(table, key, order) {
  for (const button of table.querySelectorAll('[data-sort-key]')) {
    const active = key === button.dataset.sortKey;
    const header = button.closest('th');
    if (active) header.setAttribute('aria-sort', order === 'asc' ? 'ascending' : 'descending');
    else header.removeAttribute('aria-sort');
    button.querySelector('span').textContent = active ? (order === 'asc' ? '↑' : '↓') : '↕';
  }
}

export function tableSort(component, container, apply, initialKey, initialOrder = 'asc') {
  let key = initialKey;
  let order = initialOrder;
  component.on(container, 'click', 'sortTableColumn', ({ target }) => {
    const button = target.closest('[data-sort-key]');
    if (!button) return;
    order = button.dataset.sortKey === key && order === 'asc' ? 'desc' : 'asc';
    key = button.dataset.sortKey;
    apply();
    container.querySelector(`[data-sort-key="${key}"]`)?.focus({ preventScroll: true });
  });
  return {
    rows(rows) {
      return key ? rows.toSorted((a, b) => compareRows(a, b, key, order === 'asc' ? 1 : -1)) : rows;
    },
    mark: () => markSort(container, key, order),
    groups() {
      if (!key) return;
      const table = container.querySelector('table');
      const header = container.querySelector(`[data-sort-key="${key}"]`)?.closest('th');
      if (!table || !header) return;
      const direction = order === 'asc' ? 1 : -1;
      function compare(a, b) {
        const x = a.cells[header.cellIndex].dataset.sortValue;
        const y = b.cells[header.cellIndex].dataset.sortValue;
        if (key === 'remaining_minor') {
          const currencies = compareValues(a.dataset.currency, b.dataset.currency, 1);
          if (currencies) return currencies;
          return compareValues(Number(x), Number(y), direction);
        }
        return compareValues(x || null, y || null, direction);
      }
      for (const body of Array.from(table.tBodies).sort((a, b) => compare(a.rows[0], b.rows[0]))) {
        for (const row of Array.from(body.rows).slice(1).sort(compare)) body.append(row);
        table.append(body);
      }
      markSort(container, key, order);
    },
  };
}
