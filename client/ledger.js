import { displayName, fmtCurrency, today } from './records.js';

const $ = id => document.getElementById(id);
const pageSize = 50;
const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
export function totals(entries) {
  let income = 0, expense = 0;
  for (const e of entries) {
    if (e.type === 'Income') income += e.amount;
    else expense += e.amount;
  }
  return { income, expense, net: income - expense };
}

export function matches(e, { query, type, category, range, from, to }, now) {
  if (type && e.type !== type || category && e.category !== category ||
      query && !e.title.toLowerCase().includes(query)) return false;
  if (range === 'custom') return (!from || e.date >= from) && (!to || e.date <= to);
  if (range === 'month') return e.date.startsWith(now.slice(0, 7));
  if (range === 'year') return e.date.startsWith(now.slice(0, 4));
  return true;
}

export function showTotals(host, entries) {
  const { income, expense, net } = totals(entries);
  host.replaceChildren();
  for (const [label, value, color] of [
    ['Income', income, 'income'], ['Expenses', expense, 'expense'], ['Net', net, 'net']
  ]) {
    const span = document.createElement('span');
    const strong = document.createElement('strong');
    strong.className = color;
    strong.textContent = fmtCurrency(value);
    span.append(label + ' ', strong);
    host.append(span);
  }
}

function action(icon, label, name, onClick) {
  const button = document.createElement('button');
  button.className = 'icon-button ' + name;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#' + icon + '"/></svg>';
  button.onclick = onClick;
  return button;
}

export function createLedger({ entries, edit, remove }) {
  let page = 0;
  const search = $('search'), category = $('category-filter'), type = $('type-filter'), range = $('range');
  const from = $('filter-from'), to = $('filter-to'), body = $('entries-tbody');
  function rowFor(entry) {
    const row = document.createElement('tr');
    const cell = (value, name) => {
      const td = row.insertCell();
      td.className = name;
      td.append(value);
      return td;
    };
    const effect = entry.type === 'Income' ? entry.amount : -entry.amount;
    cell(day.format(new Date(entry.date + 'T12:00:00')), 'when');
    cell(entry.title, 'title');
    const chip = document.createElement('button');
    chip.textContent = displayName(entry.category);
    chip.title = 'Filter by this category';
    chip.onclick = () => { category.value = entry.category; resetPage(); category.focus(); };
    cell(chip, 'category');
    cell(entry.type, 'kind');
    cell((effect > 0 ? '+' : '') + fmtCurrency(effect || 0), 'amount ' + (effect < 0 ? 'expense' : 'income'));
    const editButton = action('pencil', 'Edit entry', 'edit-btn', () => edit(entry));
    editButton.dataset.id = entry.id;
    cell(editButton, 'actions').append(action('trash', 'Delete entry', 'del-btn', () => remove(entry)));
    return row;
  }

  function renderTable() {
    const filters = { query: search.value.trim().toLowerCase(), category: category.value,
      type: type.value, range: range.value, from: from.value, to: to.value };
    const active = Boolean(filters.query || filters.type || filters.category || filters.range !== 'all');
    const custom = filters.range === 'custom';
    const invalid = custom && from.value && to.value && from.value > to.value;
    $('custom-range').classList.toggle('hidden', !custom);
    $('clear-filters').classList.toggle('hidden', !active);
    const now = today();
    const filtered = entries().filter(e => matches(e, filters, now));
    const summary = $('filter-summary');
    summary.classList.toggle('hidden', !active);
    if (invalid) summary.textContent = 'Choose an end date on or after the start date.';
    else if (active) showTotals(summary, filtered);

    page = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
    const start = page * pageSize;
    const rows = filtered.slice(start, start + pageSize);
    body.replaceChildren(...rows.map(rowFor));
    if (!rows.length) {
      const td = body.insertRow().insertCell();
      td.colSpan = 6;
      td.className = 'empty';
      td.textContent = active ? 'No entries match your filters.' : 'Your first entry will appear here.';
    }
    $('page-info').textContent = filtered.length ?
      'Showing ' + (start + 1) + '–' + (start + rows.length) + ' of ' + filtered.length : '0 entries';
    $('page-prev').disabled = page === 0;
    $('page-next').disabled = start + pageSize >= filtered.length;
    $('page-prev').hidden = $('page-next').hidden = filtered.length <= pageSize;
  }

  function render() {
    const data = entries(), month = today().slice(0, 7);
    const current = totals(data.filter(e => e.date.startsWith(month)));
    for (const key of ['income', 'expense', 'net']) $('metric-' + key).textContent = fmtCurrency(current[key]);
    $('metric-balance').textContent = fmtCurrency(totals(data).net);
    const selected = category.value;
    const names = [...new Set(data.map(e => e.category))].sort((a, b) => a.localeCompare(b));
    category.replaceChildren(new Option('All categories', ''), ...names.map(name => new Option(displayName(name), name)));
    // Editing the last matching entry must not silently broaden the current filter.
    if (selected && !names.includes(selected)) {
      const empty = new Option(displayName(selected) + ' (empty)', selected);
      empty.disabled = true;
      category.add(empty);
    }
    category.value = selected;
    renderTable();
  }

  function resetPage() { page = 0; renderTable(); }
  function filter(name = '', kind = '', dates = {}) {
    search.value = '';
    type.value = kind;
    category.value = name;
    range.value = dates.range || 'all';
    from.value = dates.from || '';
    to.value = dates.to || '';
    resetPage();
  }
  function turnPage(amount) {
    page += amount;
    renderTable();
    body.querySelector('.edit-btn')?.focus({ preventScroll: true });
    $('entries-tbody').closest('section').scrollIntoView({ block: 'start' });
  }
  for (const el of [range, category, type, from, to]) el.onchange = resetPage;
  search.oninput = resetPage;
  search.onkeydown = e => { if (e.key === 'Escape' && !search.value) search.blur(); };
  $('clear-filters').onclick = () => { filter(); search.focus(); };
  $('page-prev').onclick = () => turnPage(-1);
  $('page-next').onclick = () => turnPage(1);
  return {
    render, filter,
    rename(source, target) {
      if (category.value !== source) return false;
      category.add(new Option(displayName(target), target));
      category.value = target;
      return true;
    },
    restore(id) {
      const row = body.querySelector('.edit-btn[data-id="' + id + '"]');
      (row ?? search).focus();
      return !!row;
    },
    firstPage() { page = 0; }
  };
}
