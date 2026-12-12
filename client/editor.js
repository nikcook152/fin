import { cleanName, displayName, nameKey, normalize, today } from './records.js';

const MAX_SUGGESTIONS = 8;

export function createEditor({ host, entries, save, cancel }) {
  host.classList.add('entry-editor');
  host.setAttribute('aria-labelledby', 'entry-heading');
  host.innerHTML = `
    <form id="entry-form" autocomplete="off" novalidate>
      <div class="entry-editor-header">
        <h2 id="entry-heading">New entry</h2>
        <fieldset class="entry-type">
          <legend class="sr-only">Entry type</legend>
          <label>
            <input class="sr-only" type="radio" name="entry-kind" aria-keyshortcuts="Alt+E" value="Expense" checked>
            <span>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12l8-8m-6 0h6v6" /></svg>
              Expense <kbd aria-hidden="true">Alt E</kbd>
            </span>
          </label>
          <label>
            <input class="sr-only" type="radio" name="entry-kind" aria-keyshortcuts="Alt+I" value="Income">
            <span>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4l-8 8m0-6v6h6" /></svg>
              Income <kbd aria-hidden="true">Alt I</kbd>
            </span>
          </label>
        </fieldset>
      </div>
      <input type="hidden" id="e-type" value="Expense">
      <div class="entry-editor-fields">
        <div class="entry-title">
          <label for="e-title">Title</label>
          <input class="field" id="e-title" type="text" placeholder="e.g. Groceries" required>
        </div>
        <div class="entry-amount">
          <label for="e-amount">Amount (€)</label>
          <input class="field" id="e-amount" type="text" inputmode="decimal" placeholder="0.00" required>
        </div>
        <div class="entry-category">
          <label for="e-category">Category</label>
          <div class="entry-combobox">
            <input class="field" id="e-category" type="text" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="entry-categories" aria-describedby="entry-category-help" placeholder="Choose or create" required>
            <svg class="entry-category-caret" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
            <ul id="entry-categories" class="entry-options" role="listbox" aria-label="Category suggestions" hidden></ul>
          </div>
          <span class="sr-only" id="entry-category-help">Use the arrow keys to browse. Press Enter to select a category or create a new one.</span>
        </div>
        <div class="entry-date">
          <label for="e-date">Date</label>
          <input class="field" id="e-date" type="date" min="1000-01-01" max="9999-12-31" required>
        </div>
        <div class="entry-editor-actions">
          <button type="button" class="secondary" id="entry-cancel" hidden>Cancel</button>
          <button type="submit" class="primary" id="entry-submit">
            <span id="entry-submit-label">Save entry</span><kbd aria-hidden="true">↵</kbd>
          </button>
        </div>
      </div>
      <p class="entry-error" id="entry-error" role="alert" hidden></p>
    </form>
  `;

  const find = id => host.querySelector(`#${id}`);
  const form = find('entry-form');
  const heading = find('entry-heading');
  const title = find('e-title');
  const amount = find('e-amount');
  const category = find('e-category');
  const date = find('e-date');
  const type = find('e-type');
  const list = find('entry-categories');
  const submit = find('entry-submit');
  const submitLabel = find('entry-submit-label');
  const cancelButton = find('entry-cancel');
  const error = find('entry-error');
  const kinds = [...form.querySelectorAll('input[name="entry-kind"]')];
  const controls = [title, amount, category, date, ...kinds, cancelButton, submit];

  let original = null, baseline, acceptedCategory = null;
  let batchType = 'Expense', batchDate = null;
  let suggestions = [], activeIndex = -1;
  let choiceCache;
  let invalidField = null;
  let saving = false, externallyBusy = false, revision = 0;

  function isBusy() { return saving || externallyBusy; }
  function isEditing() { return original !== null; }
  function focus() { title.focus(); }

  function syncControls() {
    const disabled = isBusy();
    for (const control of controls) control.disabled = disabled;
    form.setAttribute('aria-busy', String(disabled));
    submitLabel.textContent = saving ? 'Saving…' : isEditing() ? 'Save changes' : 'Save entry';
  }

  function setType(kind) {
    type.value = kind;
    for (const input of kinds) input.checked = input.value === kind;
    if (!isEditing()) batchType = kind;
  }

  function clearError() {
    if (!invalidField) return;
    invalidField.removeAttribute('aria-invalid');
    invalidField.removeAttribute('aria-errormessage');
    invalidField = null;
    error.textContent = '';
    error.hidden = true;
  }

  function showError(field, message) {
    clearError();
    invalidField = field;
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-errormessage', error.id);
    error.hidden = false;
    error.textContent = message;
    field.focus();
  }

  function setActive(index) {
    const previous = list.children[activeIndex];
    if (previous) previous.setAttribute('aria-selected', 'false');
    activeIndex = index;
    const option = list.children[index];
    if (option) {
      option.setAttribute('aria-selected', 'true');
      category.setAttribute('aria-activedescendant', option.id);
      const top = option.offsetTop;
      const bottom = top + option.offsetHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    } else {
      category.removeAttribute('aria-activedescendant');
    }
  }

  function closeSuggestions() {
    list.hidden = true;
    category.setAttribute('aria-expanded', 'false');
    setActive(-1);
    suggestions = [];
    list.replaceChildren();
  }

  function categoryChoices() {
    const records = entries();
    const currentTitle = nameKey(title.value);
    const kind = type.value;
    if (choiceCache?.records === records && choiceCache.currentTitle === currentTitle && choiceCache.kind === kind) {
      return choiceCache.choices;
    }
    const choices = new Map();
    for (const entry of records) {
      const value = entry.category;
      const sameType = entry.type === kind;
      const sameTitle = sameType && !!currentTitle && nameKey(entry.title) === currentTitle;
      const priority = Number(sameType) + Number(sameTitle);
      const existing = choices.get(value);
      if (existing) existing.priority = Math.max(existing.priority, priority);
      else choices.set(value, { key: nameKey(value), label: displayName(value), value, priority });
    }
    choiceCache = { records, currentTitle, kind, choices };
    return choices;
  }

  function matchingChoices() {
    const query = nameKey(category.value);
    const choices = categoryChoices();
    const raw = category.value;
    return [...choices.values()]
      .filter(option => query ? option.key.includes(query) : option.priority > 0)
      .sort((a, b) => Number(b.value === raw) - Number(a.value === raw) ||
        Number(b.key === query) - Number(a.key === query) || b.priority - a.priority ||
        Number(b.key.startsWith(query)) - Number(a.key.startsWith(query)) || a.label.localeCompare(b.label))
      .slice(0, MAX_SUGGESTIONS);
  }

  function openSuggestions(activateMatch = false) {
    if (isBusy()) return;
    const query = nameKey(category.value);
    suggestions = matchingChoices();
    if (query && suggestions[0]?.key !== query && acceptedCategory === null) {
      const value = cleanName(category.value);
      suggestions.push({ label: `Create “${value}”`, value, create: true });
    }
    if (!suggestions.length) return closeSuggestions();

    list.replaceChildren(...suggestions.map((item, index) => {
      const option = document.createElement('li');
      option.id = `entry-category-option-${index}`;
      option.dataset.index = index;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      if (item.create) option.className = 'entry-create-option';
      option.textContent = item.label;
      return option;
    }));
    list.hidden = false;
    category.setAttribute('aria-expanded', 'true');
    list.scrollTop = 0;
    setActive(activateMatch && query ? 0 : -1);
  }

  function chooseCategory(option) {
    acceptedCategory = option.value;
    category.value = cleanName(option.value);
    if (invalidField === category) clearError();
    closeSuggestions();
  }

  function loadEntry(entry) {
    revision++;
    original = entry;
    acceptedCategory = null;
    closeSuggestions();
    clearError();
    setType(entry?.type ?? batchType);
    title.value = entry?.title.replace(/[\r\n]+/g, ' ') ?? '';
    amount.value = entry ? (entry.amount / 100).toFixed(2) : '';
    category.value = entry ? cleanName(entry.category) : '';
    date.value = entry?.date ?? batchDate ?? today();
    baseline = { title: title.value, amount: amount.value, category: category.value, date: date.value };
    heading.textContent = entry ? 'Edit entry' : 'New entry';
    cancelButton.hidden = !entry;
    syncControls();
  }

  function reset() { loadEntry(null); }

  function cancelEdit() {
    if (isBusy() || !original) return;
    const id = original.id;
    reset();
    cancel(id);
  }

  function isDirty() {
    return title.value !== baseline.title || amount.value !== baseline.amount ||
      category.value !== baseline.category || date.value !== baseline.date ||
      (isEditing() && (type.value !== original.type ||
        (acceptedCategory !== null && acceptedCategory !== original.category)));
  }

  function readRecord() {
    if (!title.value.trim()) return showError(title, 'Enter a title.');
    if (!amount.value.trim()) return showError(amount, 'Enter an amount.');
    if (!category.value.trim()) return showError(category, 'Choose or create a category.');
    if (!date.validity.valid) return showError(date, 'Enter a valid date.');

    const recordTitle = original && title.value === baseline.title ? original.title : title.value.trim();
    const unchangedCategory = original && category.value === baseline.category ? original.category : null;
    const key = nameKey(category.value);
    const recordCategory = acceptedCategory ?? unchangedCategory ?? matchingChoices().find(option => option.key === key)?.value;
    if (!recordCategory) {
      showError(category, 'Select Create to add this category.');
      openSuggestions();
      setActive(suggestions.findIndex(option => option.create));
      return;
    }

    try {
      return normalize([date.value, recordTitle, amount.value, recordCategory, type.value]);
    } catch (failure) {
      switch (failure.message) {
        case 'Invalid amount': return showError(amount, 'Enter a number with up to two decimal places.');
        case 'Amount out of range': return showError(amount, 'Enter an amount between −€900,000,000 and €900,000,000.');
        case 'Invalid date': return showError(date, 'Enter a valid date.');
        case 'Entry too long': return showError(recordTitle.length >= recordCategory.length ? title : category, 'Shorten the title or category.');
        default: return showError(title, 'Check the entry details.');
      }
    }
  }

  for (const input of [title, amount, category, date]) {
    input.addEventListener('input', () => {
      if (invalidField === input) clearError();
      if (input === category) {
        acceptedCategory = null;
        openSuggestions(true);
      }
    });
  }
  for (const input of kinds) input.addEventListener('change', () => setType(input.value));
  cancelButton.addEventListener('click', cancelEdit);
  category.addEventListener('focus', () => openSuggestions());
  category.addEventListener('click', () => openSuggestions());
  category.addEventListener('blur', closeSuggestions);
  list.addEventListener('mousedown', event => event.preventDefault());
  list.addEventListener('click', event => {
    const option = event.target.closest('[role="option"]');
    if (option && !isBusy()) chooseCategory(suggestions[Number(option.dataset.index)]);
  });

  form.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const kind = { KeyE: 'Expense', KeyI: 'Income' }[event.code];
      if (!kind) return;
      event.preventDefault();
      if (event.repeat || isBusy()) return;
      setType(kind);
      if (event.target === category && acceptedCategory === null) openSuggestions(true);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || isBusy()) return;
      if (!list.hidden) closeSuggestions();
      else if (isEditing()) cancelEdit();
      else {
        if (!isDirty()) reset();
        document.activeElement?.blur();
      }
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        const option = suggestions[activeIndex];
        if (option) chooseCategory(option);
        form.requestSubmit();
      }
      return;
    }
    if (event.target === category && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const wasClosed = list.hidden;
      if (wasClosed) openSuggestions();
      if (suggestions.length) {
        const down = event.key === 'ArrowDown';
        const index = wasClosed || activeIndex < 0 ? (down ? 0 : suggestions.length - 1) : activeIndex + (down ? 1 : -1);
        setActive((index + suggestions.length) % suggestions.length);
      }
      return;
    }
    if (event.target === category && !list.hidden) {
      const option = suggestions[activeIndex];
      if (option && event.key === 'Enter') {
        event.preventDefault();
        if (!event.repeat) chooseCategory(option);
        return;
      }
      if (option && event.key === 'Tab' && !event.shiftKey && !option.create) chooseCategory(option);
    }
    if (event.key === 'Enter' && [title, amount, category, date].includes(event.target)) {
      event.preventDefault();
      if (!event.repeat) form.requestSubmit();
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (isBusy()) return;
    const record = readRecord();
    if (!record) return;
    clearError();
    closeSuggestions();
    const previousFocus = document.activeElement;
    const startedRevision = revision;
    const id = original?.id ?? null;
    saving = true;
    syncControls();
    let success;
    try {
      success = await save(record, id);
    } finally {
      saving = false;
      syncControls();
    }
    if (revision !== startedRevision || !host.isConnected) return;
    if (success) {
      if (id === null) batchDate = record.date;
      reset();
      if (id === null && (document.activeElement === document.body || form.contains(document.activeElement))) focus();
    } else if (document.activeElement === document.body && form.contains(previousFocus)) {
      previousFocus.focus();
    }
  });

  reset();
  return {
    start(kind) {
      if (isBusy()) return;
      if (kind === 'Income' || kind === 'Expense') setType(kind);
      focus();
    },
    edit(entry) {
      if (isBusy()) return;
      loadEntry(entry);
      focus();
    },
    focus,
    busy(value) {
      externallyBusy = value;
      if (value) closeSuggestions();
      syncControls();
    },
    reset,
    editingId: () => original?.id,
    isEditing,
    isDirty
  };
}
