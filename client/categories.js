import { displayName, fmtCurrency, nameKey, pad2 } from './records.js';
import { maxPayload } from '../format.js';

const PAGE_SIZE = 50;
const PICKER_SIZE = 10;
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const numbers = new Intl.NumberFormat();
const named = (a, b) => collator.compare(a.name, b.name) || (a.name < b.name ? -1 : Number(a.name > b.name));

function sixMonthsBefore(now) {
  const date = new Date(now.getFullYear(), now.getMonth() - 6, 1);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(Math.min(now.getDate(), last))}`;
}

function markSimilar(groups) {
  function pair(first, second) {
    if (!second || first === second) return;
    first.similar ??= second.name;
    second.similar ??= first.name;
  }
  const names = [];
  let longest = 0;
  for (const [name, [category]] of groups) {
    if (name.length > 128) continue;
    const characters = Array.from(name);
    if (characters.length >= 4 && characters.length <= 64) {
      names.push({ category, characters });
      longest = Math.max(longest, characters.length);
    }
  }
  // Keep the deletion index for just one character position at a time.
  for (let i = 0; i < longest; i++) {
    const substitutions = new Map();
    for (const { category, characters } of names) {
      if (i >= characters.length) continue;
      const before = characters.slice(0, i).join('');
      const after = characters.slice(i + 1).join('');
      const omitted = before + after;
      if (characters.length > 4) pair(category, groups.get(omitted)?.[0]);
      pair(category, substitutions.get(omitted));
      if (!substitutions.has(omitted)) substitutions.set(omitted, category);
      if (i + 1 < characters.length && characters[i] !== characters[i + 1]) {
        const swapped = before + characters[i + 1] + characters[i] + characters.slice(i + 2).join('');
        pair(category, groups.get(swapped)?.[0]);
      }
    }
  }
}

export function collectCategories(entries, now = new Date()) {
  const byName = new Map();
  for (const { category: name, date, type } of entries) {
    if (!byName.has(name)) byName.set(name, { name, key: nameKey(name), count: 0, income: 0, expense: 0, last: date });
    const category = byName.get(name);
    category.count++;
    if (type === 'Income') category.income++; else category.expense++;
    if (date > category.last) category.last = date;
  }
  const groups = new Map();
  for (const category of byName.values()) {
    if (!groups.has(category.key)) groups.set(category.key, []);
    groups.get(category.key).push(category);
  }
  for (const group of groups.values()) {
    if (group.length > 1) {
      group.sort((a, b) => b.count - a.count || named(a, b));
      for (const category of group) category.variant = (category === group[0] ? group[1] : group[0]).name;
    }
  }
  markSimilar(groups);
  const cutoff = sixMonthsBefore(now);
  return Array.from(byName.values(), category => ({
    ...category, inactive: category.last < cutoff, rare: category.count <= 2
  }));
}

export function resolveCategoryTarget(categories, source, value, selected) {
  const name = selected ?? value.trim();
  if (!name || name === source) return { error: 'Choose a different category or enter a new name.' };
  const existing = categories.find(category => category.name === name);
  if (existing) return { name, existing };
  const key = nameKey(name);
  if (categories.some(category => category.name !== source && category.key === key)) {
    return { error: 'A category with this spelling already exists. Choose it from the list.' };
  }
  return { name };
}

const svg = path => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const searchIcon = svg('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>');
const sortIcon = svg('<path class="cat-sort-up" d="m8 9 4-4 4 4"/><path class="cat-sort-down" d="m8 15 4 4 4-4"/>');
const arrowIcon = svg('<path d="M4 12h15m-6-6 6 6-6 6"/>');
const leftIcon = svg('<path d="m14 6-6 6 6 6"/>');
const rightIcon = svg('<path d="m10 6 6 6-6 6"/>');
const tagIcon = svg('<path d="M3 5a2 2 0 0 1 2-2h6l9 9a2 2 0 0 1 0 2.8L15 20a2 2 0 0 1-2.8 0L3 11V5Z"/><circle cx="8" cy="8" r="1"/>');

const sortColumns = [ ['name', 'Category'], ['count', 'Entries'], ['last', 'Last used'] ];
const needsReview = category => category.inactive || category.rare || category.variant || category.similar;

function node(tag, className = '', content = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = content;
  return element;
}

function badge(text, hint) {
  const element = node('span', 'cat-badge', text);
  if (hint) {
    element.title = hint;
    element.append(node('span', 'sr-only', `. ${hint}`));
  }
  return element;
}

function categoryName(name, className) {
  const label = node('bdi', className, displayName(name));
  if (label.textContent !== name) label.title = 'Whitespace is marked with ␠, ⇥ or ↵.';
  return label;
}

function breakdown(category) {
  return `${numbers.format(category.income)} income · ${numbers.format(category.expense)} ${category.expense === 1 ? 'expense' : 'expenses'}`;
}

function countLabel(count) {
  return `${numbers.format(count)} ${count === 1 ? 'entry' : 'entries'}`;
}

export function createCategories({ host, entries, replace, filter }) {
  host.classList.add('categories-view');
  host.setAttribute('aria-labelledby', 'categories-heading');
  host.innerHTML = `
    <header class="cat-heading">
      <h2 id="categories-heading" tabindex="-1">Categories</h2>
      <p class="muted">Review and replace categories across your transaction history.</p>
    </header>
    <div class="panel cat-panel">
      <div class="cat-toolbar">
        <div class="cat-search">
          ${searchIcon}
          <label for="cat-search" class="sr-only">Search categories</label>
          <input id="cat-search" class="field" type="search" placeholder="Search categories" autocomplete="off">
        </div>
        <div class="cat-segment" role="group" aria-label="Filter categories">
          <button type="button" id="cat-all" aria-pressed="true">All <span></span></button>
          <button type="button" id="cat-review" aria-pressed="false">Needs review <span></span></button>
        </div>
        <label class="cat-mobile-sort">
          <span class="sr-only">Sort categories</span>
          <select class="field" id="cat-sort">
            <option value="name:1">Name A–Z</option><option value="name:-1">Name Z–A</option>
            <option value="count:-1">Most entries</option><option value="count:1">Fewest entries</option>
            <option value="last:-1">Recently used</option><option value="last:1">Least recently used</option>
          </select>
        </label>
      </div>
      <div class="cat-table-wrap">
        <table class="cat-table" aria-label="Categories" role="table">
          <thead role="rowgroup"><tr role="row">
            ${sortColumns.map(([key, label]) => `<th scope="col" role="columnheader" data-sort-column="${key}"><button type="button" data-sort="${key}">${label} ${sortIcon}</button></th>`).join('')}
            <th scope="col" role="columnheader"><span class="sr-only">Actions</span></th>
          </tr></thead>
          <tbody id="cat-rows" role="rowgroup"></tbody>
        </table>
        <div class="cat-empty" id="cat-empty" hidden>
          ${tagIcon}
          <p id="cat-empty-title"></p>
          <p class="muted" id="cat-empty-detail"></p>
          <button type="button" class="secondary" id="cat-reset">Clear filters</button>
        </div>
      </div>
      <footer class="cat-footer">
        <span id="cat-results" class="muted" role="status"></span>
        <div class="cat-pager" id="cat-pager" hidden>
          <button type="button" class="icon-button" id="cat-prev" aria-label="Previous categories page">${leftIcon}</button>
          <button type="button" class="icon-button" id="cat-next" aria-label="Next categories page">${rightIcon}</button>
        </div>
      </footer>
    </div>
    <p class="cat-error" role="alert" id="cat-error" hidden></p>
    <dialog class="cat-dialog" id="cat-dialog" aria-labelledby="cat-dialog-title">
      <h2 id="cat-dialog-title" tabindex="-1">Replace category</h2>
      <div id="cat-pick-stage" class="cat-dialog-stage">
        <p class="muted">Choose where to move all entries in <strong id="cat-pick-source"></strong>.</p>
        <div class="cat-picker">
          <label for="cat-target">Replace with</label>
          <input id="cat-target" class="field" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="cat-options" aria-describedby="cat-picker-help" placeholder="Search or enter a new category" maxlength="${maxPayload}" autocomplete="off" spellcheck="false">
          <ul id="cat-options" class="cat-options" role="listbox" aria-label="Replacement categories" hidden></ul>
          <p id="cat-picker-help" class="muted" role="status"></p>
        </div>
        <div class="cat-dialog-actions">
          <button type="button" class="secondary" id="cat-cancel">Cancel</button>
          <button type="button" class="primary" id="cat-proceed">Review change</button>
        </div>
      </div>
      <div id="cat-confirm-stage" class="cat-dialog-stage" hidden>
        <div class="cat-route">
          <div><span class="muted">From</span><strong id="cat-from"></strong></div>
          ${arrowIcon}
          <div><span class="muted">To</span><strong id="cat-to"></strong></div>
        </div>
        <p id="cat-confirm-count"></p>
        <div class="cat-sample">
          <h3 id="cat-sample-heading">Affected entries</h3>
          <ul id="cat-sample-rows" aria-labelledby="cat-sample-heading"></ul>
          <button type="button" class="cat-link" id="cat-see-entries">View all affected entries</button>
        </div>
        <p class="cat-confirm-note">Your balance stays the same. This changes the category on matching entries from all dates.</p>
        <div id="cat-progress-section" hidden>
          <label id="cat-progress-label" for="cat-progress" role="status"></label>
          <progress id="cat-progress"></progress>
        </div>
        <div class="cat-dialog-actions">
          <button type="button" class="secondary" id="cat-back">Back</button>
          <button type="button" class="secondary" id="cat-cancel-confirm">Cancel</button>
          <button type="button" class="primary" id="cat-confirm">Replace category</button>
        </div>
      </div>
    </dialog>`;

  const find = id => host.querySelector(`#${id}`);
  const search = find('cat-search'), table = find('cat-rows'), dialog = find('cat-dialog');
  const picker = find('cat-target'), options = find('cat-options'), pickerHelp = find('cat-picker-help');
  const pickStage = find('cat-pick-stage'), confirmStage = find('cat-confirm-stage');
  const heading = find('cat-dialog-title'), confirm = find('cat-confirm'), proceed = find('cat-proceed');
  const all = find('cat-all'), review = find('cat-review'), mobileSort = find('cat-sort');
  const pagePrevious = find('cat-prev'), pageNext = find('cat-next');
  const error = find('cat-error');
  const actions = new Map();
  let categories = [], source, target, candidates = [], selected, active = -1;
  let order = 'name', direction = 1, page = 0, reviewing = false, writing = false, submitted = false;

  function focus() {
    search.focus();
  }

  function renderRow(category) {
    const row = node('tr');
    row.setAttribute('role', 'row');
    const cells = Array.from({ length: 4 }, () => node('td'));
    for (const cell of cells) cell.setAttribute('role', 'cell');
    const [label, uses, last, action] = cells;
    const link = node('button', 'cat-link cat-category-name');
    link.type = 'button';
    link.setAttribute('aria-label', `View entries in ${displayName(category.name)}`);
    link.append(categoryName(category.name));
    link.onclick = () => filter(category.name);
    label.append(link);
    if (needsReview(category)) {
      const badges = node('div', 'cat-badges');
      if (category.variant) badges.append(badge('Case or spacing', `Also used as ${displayName(category.variant)}`));
      if (category.similar) badges.append(badge('Likely duplicate', `Similar to ${displayName(category.similar)}`));
      if (category.inactive) badges.append(badge('Unused >6 months'));
      if (category.rare) badges.append(badge('Rarely used', 'Used in at most two entries'));
      label.append(badges);
    }
    uses.append(node('span', 'cat-count', numbers.format(category.count)), node('span', 'cat-breakdown muted', breakdown(category)));
    const date = node('time', 'cat-last', dates.format(new Date(category.last)));
    date.dateTime = category.last;
    last.append(node('span', 'cat-mobile-last muted', 'Last used'), date);
    const button = node('button', 'secondary cat-replace', 'Replace');
    button.type = 'button';
    button.disabled = writing;
    button.setAttribute('aria-label', `Replace ${displayName(category.name)}`);
    button.onclick = () => openDialog(category);
    action.append(button);
    actions.set(category.name, { link, button });
    row.append(...cells);
    return row;
  }

  function drawTable() {
    const focused = document.activeElement;
    const focusedRow = [...actions].find(([, controls]) => focused === controls.link || focused === controls.button);
    const query = nameKey(search.value);
    const matches = categories.filter(category => (!reviewing || needsReview(category)) && category.key.includes(query));
    const byOrder = { name: named, count: (a, b) => a.count - b.count, last: (a, b) => a.last.localeCompare(b.last) }[order];
    matches.sort((a, b) => direction * byOrder(a, b) || named(a, b));
    const total = matches.length;
    page = Math.min(page, Math.max(0, Math.ceil(total / PAGE_SIZE) - 1));
    const start = page * PAGE_SIZE;
    actions.clear();
    table.replaceChildren(...matches.slice(start, start + PAGE_SIZE).map(renderRow));
    const newFocus = focusedRow && actions.get(focusedRow[0]);
    if (newFocus) (focused === focusedRow[1].link ? newFocus.link : newFocus.button).focus({ preventScroll: true });
    all.querySelector('span').textContent = numbers.format(categories.length);
    review.querySelector('span').textContent = numbers.format(categories.filter(needsReview).length);
    all.setAttribute('aria-pressed', String(!reviewing));
    review.setAttribute('aria-pressed', String(reviewing));
    mobileSort.value = `${order}:${direction}`;
    for (const header of host.querySelectorAll('[data-sort-column]')) {
      if (header.dataset.sortColumn === order) header.setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
      else header.removeAttribute('aria-sort');
    }
    find('cat-results').textContent = total > PAGE_SIZE
      ? `${numbers.format(start + 1)}–${numbers.format(Math.min(start + PAGE_SIZE, total))} of ${numbers.format(total)} categories`
      : `${numbers.format(total)} ${total === 1 ? 'category' : 'categories'}`;
    find('cat-pager').hidden = total <= PAGE_SIZE;
    pagePrevious.disabled = !page;
    pageNext.disabled = start + PAGE_SIZE >= total;
    find('cat-empty').hidden = !!total;
    find('cat-empty-title').textContent = !categories.length ? 'No categories yet' : query ? 'No matching categories' : 'No categories need review';
    find('cat-empty-detail').textContent = !categories.length ? 'Categories appear here when you add or import entries.'
      : query ? 'Try another search or clear the filters.' : 'Categories are flagged when they’re inactive, rarely used or similar to another name.';
    find('cat-reset').hidden = !query && !reviewing;
  }

  function render() {
    categories = collectCategories(entries()).sort(named);
    drawTable();
  }

  function busy(value) {
    writing = value;
    for (const { button } of actions.values()) button.disabled = writing;
    confirm.disabled = writing || submitted;
    proceed.disabled = writing || !target?.name;
  }

  function resetPage() {
    page = 0;
    drawTable();
  }

  function setSort(key, nextDirection) {
    order = key;
    direction = nextDirection;
    resetPage();
  }

  search.oninput = resetPage;
  all.onclick = () => { reviewing = false; resetPage(); };
  review.onclick = () => { reviewing = true; resetPage(); };
  find('cat-reset').onclick = () => { search.value = ''; reviewing = false; resetPage(); search.focus(); };
  for (const button of host.querySelectorAll('[data-sort]')) {
    button.onclick = () => setSort(button.dataset.sort, order === button.dataset.sort ? -direction : button.dataset.sort === 'name' ? 1 : -1);
  }
  mobileSort.onchange = () => {
    const [key, next] = mobileSort.value.split(':');
    setSort(key, Number(next));
  };
  pagePrevious.onclick = () => { page--; drawTable(); (pagePrevious.disabled ? pageNext : pagePrevious).focus(); };
  pageNext.onclick = () => { page++; drawTable(); (pageNext.disabled ? pagePrevious : pageNext).focus(); };

  function showOptions(show) {
    options.hidden = !show;
    picker.setAttribute('aria-expanded', String(show));
    if (!show) picker.removeAttribute('aria-activedescendant');
  }

  function highlight(index) {
    active = index;
    for (const [i, option] of Array.from(options.children).entries()) option.setAttribute('aria-selected', String(i === active));
    if (active < 0) {
      picker.removeAttribute('aria-activedescendant');
      return;
    }
    const option = options.children[active];
    picker.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }

  function paintPicker(expanded = true) {
    target = resolveCategoryTarget(categories, source.name, picker.value, selected);
    active = -1;
    picker.removeAttribute('aria-activedescendant');
    const query = nameKey(selected ?? picker.value);
    const matches = categories.filter(item => item.name !== source.name && item.key.includes(query));
    const priority = [target.existing?.name, source.variant, source.similar].filter(Boolean);
    const preferred = priority.flatMap(name => matches.find(item => item.name === name) || []);
    candidates = [...new Set([...preferred, ...matches.slice(0, PICKER_SIZE)])].slice(0, PICKER_SIZE);
    if (target.name && !target.existing) candidates.push({ name: target.name });
    options.replaceChildren(...candidates.map((item, index) => {
      const option = node('li', 'cat-option');
      option.id = `cat-option-${index}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.append(categoryName(item.name), node('span', 'muted', item.count ? countLabel(item.count) : 'New category'));
      option.onclick = () => choose(item.name);
      return option;
    }));
    pickerHelp.textContent = !query ? 'Select an existing category or enter a new name.'
      : target.error || (target.existing ? 'Entries will be merged into this category.' : 'This creates a new category.');
    if (matches.length > PICKER_SIZE) pickerHelp.textContent += ' Keep typing to narrow the results.';
    proceed.disabled = writing || !target.name;
    showOptions(expanded && !!candidates.length);
  }

  function choose(name) {
    selected = name;
    picker.value = displayName(name);
    paintPicker(false);
    picker.focus();
    picker.select();
  }

  function openDialog(category) {
    if (writing) return;
    source = category;
    error.hidden = true;
    dialog.returnValue = '';
    heading.textContent = 'Replace category';
    find('cat-pick-source').replaceChildren(categoryName(source.name));
    pickStage.hidden = false;
    confirmStage.hidden = true;
    picker.value = '';
    selected = undefined;
    paintPicker();
    dialog.showModal();
    picker.focus();
  }

  picker.oninput = () => { selected = undefined; paintPicker(); };
  picker.onclick = () => paintPicker();
  picker.onblur = () => highlight(-1);
  picker.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (options.hidden) paintPicker();
      if (!candidates.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      highlight(active === -1 && step < 0 ? candidates.length - 1 : (active + step + candidates.length) % candidates.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!options.hidden && active >= 0) choose(candidates[active].name);
      else if (!proceed.disabled) proceed.click();
    } else if (event.key === 'Escape' && !options.hidden) {
      event.preventDefault();
      showOptions(false);
    }
  };

  proceed.onclick = () => {
    if (writing || !target?.name) return;
    const affected = entries().filter(entry => entry.category === source.name);
    if (!affected.length) { dialog.close(); return; }
    affected.sort((a, b) => b.date.localeCompare(a.date));
    const income = affected.filter(entry => entry.type === 'Income').length;
    const count = { income, expense: affected.length - income };
    heading.textContent = target.existing ? 'Merge categories' : 'Rename category';
    find('cat-from').replaceChildren(categoryName(source.name));
    find('cat-to').replaceChildren(categoryName(target.name));
    find('cat-confirm-count').textContent = `${countLabel(affected.length)} will move · ${breakdown(count)}`;
    const sample = affected.slice(0, 5);
    find('cat-sample-heading').textContent = affected.length > sample.length ? 'Most recent affected entries' : 'Affected entries';
    find('cat-sample-rows').replaceChildren(...sample.map(({ title, date, type, amount }) => {
      const row = node('li');
      const details = node('span', 'cat-sample-text', title);
      const effect = (type === 'Income' ? amount : -amount) || 0;
      details.append(node('span', 'muted', `${dates.format(new Date(date))} · ${type}`));
      row.append(details, node('span', `cat-sample-amount ${effect < 0 ? 'cat-expense' : 'cat-income'}`,
        (effect > 0 ? '+' : '') + fmtCurrency(effect)));
      return row;
    }));
    find('cat-progress-section').hidden = true;
    confirm.textContent = target.existing ? 'Merge categories' : 'Rename category';
    pickStage.hidden = true;
    confirmStage.hidden = false;
    heading.focus();
  };

  function close() {
    if (!submitted) dialog.close();
  }

  find('cat-cancel').onclick = find('cat-cancel-confirm').onclick = close;
  find('cat-back').onclick = () => {
    if (submitted) return;
    heading.textContent = 'Replace category';
    confirmStage.hidden = true;
    pickStage.hidden = false;
    showOptions(false);
    picker.focus();
  };
  find('cat-see-entries').onclick = () => {
    if (submitted) return;
    const name = source.name;
    dialog.close('entries');
    filter(name);
  };
  dialog.oncancel = event => { if (submitted) event.preventDefault(); };
  dialog.onclose = () => {
    if (dialog.open) return;
    const returnTo = actions.get(source?.name)?.button;
    if (dialog.returnValue !== 'entries' && host.getClientRects().length) {
      if (returnTo && !returnTo.disabled) returnTo.focus(); else search.focus();
    }
    dialog.returnValue = '';
    picker.value = '';
    for (const id of ['cat-pick-source', 'cat-from', 'cat-to', 'cat-sample-rows', 'cat-progress-label', 'cat-confirm-count', 'cat-picker-help', 'cat-options']) {
      find(id).replaceChildren();
    }
    source = target = selected = undefined;
    candidates = [];
  };

  confirm.onclick = async () => {
    if (writing || submitted || !target?.name) return;
    submitted = true;
    for (const id of ['cat-back', 'cat-see-entries', 'cat-cancel-confirm', 'cat-confirm']) find(id).disabled = true;
    find('cat-progress-section').hidden = false;
    heading.focus();
    const progress = (done, total) => {
      const bar = find('cat-progress');
      bar.max = total;
      bar.value = done;
      find('cat-progress-label').textContent = `Updating ${numbers.format(done)} of ${countLabel(total)}…`;
    };
    progress(0, source.count);
    try {
      await replace(source.name, target.name, progress);
    } catch {
      error.textContent = 'The category replacement could not be completed.';
      error.hidden = false;
    } finally {
      submitted = false;
      for (const id of ['cat-back', 'cat-see-entries', 'cat-cancel-confirm']) find(id).disabled = false;
      confirm.disabled = writing;
      dialog.close();
    }
  };

  return { render, focus, busy };
}
