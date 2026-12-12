import { compare, displayName, exportCSV, fields, fmtCurrency, parseCSV, today, validate } from './records.js';
import { decrypt, encrypt, importIds, unwrap, wrap } from './vault.js';
import { batchSize } from '../format.js';
import { createEditor } from './editor.js';
import { createCategories } from './categories.js';
import { createLedger } from './ledger.js';
import { createInsights } from './insights.js';

let vault, keys, preview, generation;
let entries = [], nonces = new Map(), busy = false, view = 'entries';
let editor, ledger, categories, insights, change;
const $ = id => document.getElementById(id);
const show = el => el.classList.remove('hidden');
const hide = el => el.classList.add('hidden');

function toast(message, type = 'info') {
  const box = document.createElement('p');
  box.className = 'toast ' + type;
  box.textContent = message;
  const dialog = document.querySelector('dialog[open]');
  if (dialog === $('settings')) {
    dialog.querySelector('.toast')?.remove();
    dialog.append(box);
  } else $('toast-host').replaceChildren(box);
  setTimeout(() => box.remove(), type === 'error' ? 8000 : 3000);
}

const channel = new BroadcastChannel('fin-lock');
const idleMs = 10 * 60_000;
let expires = Infinity, idle = Infinity, timer, locked = false;
function schedule(activity = false) {
  if (locked || expires === Infinity) return;
  const now = Date.now();
  if (now >= Math.min(idle, expires)) return lock();
  if (activity || idle === Infinity) idle = now + idleMs;
  clearTimeout(timer);
  timer = setTimeout(schedule, Math.min(idle, expires) - now);
}

function wipe() {
  locked = true;
  clearTimeout(timer);
  insights?.clear();
  entries = [];
  nonces.clear();
  editor = ledger = categories = insights = change = keys = preview = vault = null;
  document.querySelectorAll('form').forEach(form => form.reset());
  document.body.replaceChildren();
}
function lock() {
  if (locked) return;
  wipe();
  location.replace('/');
}
async function logout() {
  wipe();
  try {
    await fetch('/auth/logout', { method: 'POST', headers: writeHeaders, signal: AbortSignal.timeout(8000) })
      .then(response => { if (!response.ok) throw Error(); });
    channel.postMessage('logout');
    location.replace('/');
  } catch {
    channel.postMessage('lock');
    document.body.textContent = 'Vault locked. Sign-out failed. ';
    const retry = document.createElement('button');
    retry.textContent = 'Retry sign-out';
    retry.onclick = logout;
    document.body.append(retry);
  }
}
channel.onmessage = lock;
addEventListener('pagehide', wipe);
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
for (const name of ['keydown', 'pointerdown', 'scroll']) addEventListener(name, () => schedule(true));
document.addEventListener('visibilitychange', () => schedule());
$('lock').onclick = () => { channel.postMessage('lock'); lock(); };
$('btn-logout').onclick = $('signout').onclick = logout;
$('reload').onclick = () => location.replace('/');

const writeHeaders = { 'Content-Type': 'application/json', 'X-Fin': '1' };
async function request(path, method = 'GET', body) {
  if (locked) throw Error();
  const start = Date.now();
  const response = await fetch(path, {
    method, headers: method === 'GET' ? {} : writeHeaders, signal: AbortSignal.timeout(15000),
    body: JSON.stringify(body), redirect: 'error'
  });
  if (response.status === 401 && expires !== Infinity) lock();
  if (!response.ok || locked) throw Object.assign(Error(), { status: response.status });
  if (response.headers.has('X-Fin-Session-Ms')) {
    expires = Math.min(expires, start + Number(response.headers.get('X-Fin-Session-Ms')));
    schedule();
  }
  if (response.status === 200) return response.json();
}

$('login').onclick = async () => {
  try {
    location.assign((await request('/auth/github', 'POST')).url);
  } catch {
    $('message').textContent = 'Unable to start sign-in. Please retry.';
  }
};

async function start() {
  try {
    const response = await fetch('/api/session', { signal: AbortSignal.timeout(10000) });
    if (response.status === 401) {
      $('heading').textContent = 'Your private finances';
      $('guide').textContent = 'Sign in with GitHub, then unlock your entries on this device. Your passphrase stays in your browser.';
      if (location.search) $('message').textContent = 'Sign-in failed. Check your GitHub account and try again.';
      show($('login'));
      return;
    }
    if (!response.ok) throw Error();
    show($('signout'));
    ({ vault } = await request('/api/vault'));
    if (vault === null) {
      $('heading').textContent = 'Create your vault';
      $('guide').textContent = 'Choose a unique passphrase of at least 16 characters. Keep a protected backup. GitHub cannot recover a lost passphrase.';
      $('pass').minLength = 16;
      $('confirm').required = true;
      show($('confirm-label'));
      $('open-vault').textContent = 'Create vault';
    } else {
      if (!vault?.id || !vault.wrapped) throw Error();
      $('heading').textContent = 'Unlock your vault';
      $('guide').textContent = 'Your entries are decrypted locally. Fin locks after 10 minutes of inactivity.';
      $('open-vault').textContent = 'Unlock';
    }
    show($('unlock'));
    $('pass').focus();
  } catch {
    $('heading').textContent = 'Vault unavailable';
    $('guide').textContent = 'Check your connection and try again. No changes were made.';
    show($('reload'));
  }
}

function validPass(value, repeat) {
  return value === repeat && value.trim().length >= 16 && new Set(value).size >= 6;
}

$('unlock').onsubmit = async event => {
  event.preventDefault();
  const password = $('pass').value;
  const creating = vault === null;
  if (creating && !validPass(password, $('confirm').value)) {
    $('message').textContent = 'Use at least 16 characters with six distinct characters and match both fields.';
    return;
  }
  $('unlock').reset();
  $('open-vault').disabled = true;
  let failure = 'Unable to unlock. Check your passphrase and vault key.';
  try {
    if (creating) {
      failure = 'Setup could not be confirmed. Reload to check your vault.';
      const wrapped = await wrap(password);
      await request('/api/vault', 'POST', wrapped);
      vault = (await request('/api/vault')).vault;
    }
    keys = await unwrap(vault, password);
    failure = 'Unable to verify all entries. Check the connection or restore a known good backup. No partial totals are shown.';
    await loadEntries();
    hide($('auth-screen'));
    show($('app-screen'));
    initWorkspace();
    editor.focus();
  } catch {
    keys = null;
    if (locked) return;
    $('message').textContent = failure;
    if (creating) {
      hide($('unlock'));
      show($('reload'));
    }
  } finally {
    if (!locked) $('open-vault').disabled = false;
  }
};

$('change').onclick = () => {
  $('settings').close();
  $('rotation').showModal();
};
$('cancel-pass').onclick = () => $('rotation').close();
$('rotation').onclose = () => { $('change-form').reset(); $('change-error').textContent = ''; };
$('change-form').onsubmit = async event => {
  event.preventDefault();
  const current = $('current').value, next = $('new').value;
  if (next === current || !validPass(next, $('repeat').value)) {
    $('change-error').textContent = 'Choose a different passphrase with six distinct characters and match both new fields.';
    return;
  }
  $('change-form').reset();
  $('save-pass').disabled = true;
  try {
    await request('/api/vault', 'PUT', await wrap(next, vault, current));
    channel.postMessage('lock');
    lock();
  } catch {
    if (!locked) {
      $('change-error').textContent = 'Change unconfirmed. Verify the current passphrase and reload before retrying.';
      $('save-pass').disabled = false;
    }
  }
};

async function loadEntries(retry = true) {
  const fresh = [], versions = new Map();
  let cursor = '', snapshot;
  do {
    const page = await request('/api/entries/' + keys.id + cursor);
    if (!page.generation) throw Error();
    if (snapshot && snapshot !== page.generation) {
      if (retry) return loadEntries(false);
      throw Error();
    }
    snapshot = page.generation;
    fresh.push(...await Promise.all(page.rows.map(row => decrypt(keys, row))));
    for (const row of page.rows) versions.set(row.id, row.iv);
    cursor = page.next ? '?after=' + page.next : '';
  } while (cursor);
  if (locked) throw Error();
  entries = fresh.sort(byDate);
  nonces = versions;
  generation = snapshot;
}
const byDate = (a, b) => b.date.localeCompare(a.date);

function refresh() {
  if (view === 'entries') ledger.render();
  if (view === 'categories') categories.render();
  if (view === 'insights') insights.render();
  renderChange();
}

function discardDraft() {
  if (editor.isDirty() && !confirm('Discard your unsaved changes?')) return false;
  editor.reset();
  return true;
}

function navigate(next) {
  if (busy) return false;
  if (view === next) return true;
  if (view === 'entries' && !discardDraft()) return false;
  insights.clear();
  view = next;
  for (const button of document.querySelectorAll('nav button')) {
    const name = button.dataset.view;
    $(name + '-view').classList.toggle('hidden', name !== next);
    if (name === next) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  refresh();
  window.scrollTo(0, 0);
  return true;
}

function shortcut(event) {
  if (!keys || locked || busy || event.defaultPrevented || event.isComposing || event.repeat ||
      event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]') ||
      event.target.matches('input, textarea, select, [contenteditable]')) return;
  const key = event.key.toLowerCase();
  if (!['n', 'e', 'i', '/', '?'].includes(key)) return;
  event.preventDefault();
  if (key === '?') return $('shortcuts').showModal();
  if (key === '/' && view === 'categories') return categories.focus();
  if (!navigate('entries')) return;
  if (key === '/') return $('search').focus();
  if (key !== 'n' && editor.isEditing() && !discardDraft()) return;
  editor.start({ i: 'Income', e: 'Expense' }[key]);
}

function initWorkspace() {
  const data = () => entries;
  const filter = (...args) => {
    if (navigate('entries')) {
      ledger.filter(...args);
      $('category-filter').focus();
    }
  };
  ledger = createLedger({
    entries: data, remove: deleteEntry,
    edit(entry) {
      if (!busy && discardDraft()) {
        editor.edit(entry);
        $('editor').scrollIntoView({ block: 'nearest' });
      }
    }
  });
  editor = createEditor({
    host: $('editor'), entries: data, save: saveEntry, cancel: id => ledger.restore(id)
  });
  categories = createCategories({ host: $('categories-view'), entries: data, filter, replace: replaceCategory });
  insights = createInsights({ entries: data, filter });
  for (const button of document.querySelectorAll('nav button')) button.onclick = () => navigate(button.dataset.view);
  $('help').onclick = () => $('shortcuts').showModal();
  $('settings-open').onclick = () => $('settings').showModal();
  $('choose-import').onclick = () => $('file-import').click();
  $('undo').onclick = () => { if (discardDraft()) applyChange(true); };
  $('resume').onclick = () => { if (discardDraft()) applyChange(false); };
  $('dismiss-change').onclick = () => { change = null; renderChange(); };
  document.addEventListener('keydown', shortcut);
  refresh();
}

function setBusy(value) {
  busy = value;
  editor.busy(value);
  categories.busy(value);
  for (const el of document.querySelectorAll('nav button, #settings-open, #change-status button')) el.disabled = value;
  $('entries-tbody').inert = value;
}

// An uncertain write must never be treated as a fresh draft and submitted twice.
async function runUpdate(action, recoverBulk = false) {
  if (busy || locked) return false;
  setBusy(true);
  try {
    await action();
    if (locked) return false;
    refresh();
    return true;
  } catch (error) {
    if (locked) return false;
    if (error.status === 409 || recoverBulk) {
      try {
        const id = editor.editingId(), before = nonces.get(id);
        await loadEntries();
        const staleEdit = id && before !== nonces.get(id);
        if (staleEdit) editor.reset();
        refresh();
        toast(staleEdit ? 'This entry changed elsewhere. Reopen it to review the latest version.'
          : 'Entries refreshed. Check the latest changes before trying again.', 'error');
        return false;
      } catch { /* Fall through to lock if the new snapshot cannot be verified. */ }
    }
    if (!locked) {
      alert('Update could not be verified. Unlock again to check the latest entries before retrying.');
      lock();
    }
    return false;
  } finally {
    if (!locked) setBusy(false);
  }
}

async function writeRows(records, method, expected) {
  const rows = await Promise.all(records.map(({ id, ...record }) => encrypt(keys, record, id)));
  // Keep the intended versions even if the response gets lost after commit.
  if (expected) for (const row of rows) expected.set(row.id, row.iv);
  const result = await request('/api/entries', method, { vault: keys.id, generation, rows });
  if (!result.generation || (result.updated ?? result.inserted) !== rows.length) throw Error();
  for (const row of rows) nonces.set(row.id, row.iv);
  generation = result.generation;
}

async function saveEntry(record, id) {
  const next = { ...record, id: id ?? crypto.randomUUID() };
  const saved = await runUpdate(async () => {
    await writeRows([next], id ? 'PUT' : 'POST');
    if (id) entries = entries.map(e => e.id === id ? next : e);
    else {
      entries = [next, ...entries];
      ledger.firstPage();
    }
    entries.sort(byDate);
    change = null;
  });
  if (saved) {
    if (id) ledger.restore(id);
    toast(id ? 'Changes saved.' : record.type + ' saved.');
  }
  return saved;
}

async function deleteEntry(entry) {
  if (busy || !confirm('Delete “' + entry.title + '” (' + fmtCurrency(entry.amount) + ')?')) return;
  if (editor.isEditing() && !discardDraft()) return;
  if (await runUpdate(async () => {
    const result = await request('/api/entries/' + keys.id + '/' + entry.id, 'DELETE', { generation });
    if (!result.generation) throw Error();
    generation = result.generation;
    nonces.delete(entry.id);
    entries = entries.filter(e => e.id !== entry.id);
    change = null;
  })) toast('Entry deleted.');
}

// Match the exact encrypted version, never just a category and ID. A different
// tab may have moved the same rows to the same destination while we were offline.
function changeRows(undo) {
  const name = undo ? change.target : change.source;
  const expected = undo ? change.moved : change.original;
  return entries.filter(e => e.category === name && expected.get(e.id) === nonces.get(e.id));
}

function renderChange() {
  const bar = $('change-status');
  if (!change) return hide(bar);
  const moved = changeRows(true).length, pending = changeRows(false).length;
  const partial = moved + pending !== change.original.size;
  if (!moved) { change = null; return hide(bar); }
  bar.querySelector('span').textContent = moved + ' of ' + change.original.size + ' moved from “' +
    displayName(change.source) + '” to “' + displayName(change.target) + '”.' + (partial ? ' Other entries changed elsewhere.' : '');
  $('resume').hidden = !pending;
  show(bar);
}

async function replaceCategory(source, target, progress) {
  if (busy || source === target) return false;
  const matches = entries.filter(e => e.category === source);
  if (!matches.length) return false;
  // A long replacement could exceed the encrypted payload limit on a later page.
  try {
    for (const { id, ...record } of matches) validate({ ...record, category: target });
  } catch {
    toast('This category would make an entry too long. Use a shorter name.', 'error');
    return false;
  }
  const original = new Map(matches.map(e => [e.id, nonces.get(e.id)]));
  change = { source, target, original, moved: new Map() };
  return applyChange(false, progress);
}

async function applyChange(undo, progress) {
  if (busy || !change) return false;
  const replacement = undo ? change.source : change.target;
  const affected = changeRows(undo);
  if (!affected.length) return false;
  const updated = affected.map(entry => ({ ...entry, category: replacement }));
  return runUpdate(async () => {
    for (let i = 0; i < updated.length; i += batchSize) {
      const batch = updated.slice(i, i + batchSize);
      await writeRows(batch, 'PUT', undo ? change.original : change.moved);
      const done = i + batch.length;
      if (progress) progress(done, updated.length);
      else $('change-status').querySelector('span').textContent = 'Updating ' + done + ' of ' + updated.length + '…';
    }
    const byId = new Map(updated.map(e => [e.id, e]));
    entries = entries.map(e => byId.get(e.id) ?? e);
    if (!undo) change.filtered = ledger.rename(change.source, change.target);
    else {
      if (change.filtered) ledger.rename(change.target, change.source);
      change = null;
      toast('Category change undone.');
    }
  }, true);
}

$('btn-export').onclick = () => {
  if (!entries.length) return toast('No entries to export.');
  if (!confirm('Save an unencrypted CSV? Protect this file and open it as text to avoid spreadsheet formulas.')) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([exportCSV(entries)], { type: 'text/csv;charset=utf-8' }));
  link.download = 'fin-' + today() + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

$('preview').onclose = () => {
  preview = null;
  for (const id of ['sample', 'summary', 'progress']) $(id).textContent = '';
};
$('close').onclick = () => $('preview').close();
$('preview').oncancel = event => { if (busy) event.preventDefault(); };
$('file-import').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || busy) return;
  if (file.size > 10 * 1024 * 1024) return toast('Choose a file up to 10 MiB.', 'error');
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    if (locked) return;
    const { records, invalid } = parseCSV(text);
    const { duplicates, matched, missing, extra } = compare(records, entries);
    const balance = records.reduce((sum, r) => sum + (r.type === 'Income' ? r.amount : -r.amount), 0);
    $('summary').textContent = records.length + ' valid · ' + invalid.length + ' invalid · ' + duplicates +
      ' repeated · Balance ' + fmtCurrency(balance) + '. ' + matched + ' match · ' + missing + ' missing · ' + extra + ' extra in vault.';
    $('sample').textContent = invalid.length ? invalid.slice(0, 100).join('\n') :
      records.slice(0, 8).map(r => fields({ ...r, amount: fmtCurrency(r.amount) }).join(' · ')).join('\n');
    $('import').disabled = !!invalid.length || records.length > 50000;
    $('progress').textContent = invalid.length ? 'Fix invalid records before importing.' :
      records.length > 50000 ? 'Maximum 50,000 records per file.' : 'Showing up to eight records.';
    $('settings').close();
    preview = records;
    $('preview').showModal();
  } catch {
    if (!locked) toast('Could not read the file as UTF-8 CSV.', 'error');
  }
};

$('import').onclick = () => {
  if (!preview || busy) return;
  if (compare(preview, entries).matched && !confirm('Some entries match. A different file may create duplicates. Continue?')) return;
  if (!discardDraft()) return;
  $('close').disabled = $('import').disabled = true;
  let inserted = 0;
  runUpdate(async () => {
    const id = await importIds(keys, preview);
    for (let i = 0; i < preview.length; i += batchSize) {
      const rows = await Promise.all(preview.slice(i, i + batchSize)
        .map(async (record, j) => encrypt(keys, record, await id(i + j))));
      const result = await request('/api/entries', 'POST', { vault: keys.id, rows });
      inserted += result.inserted;
      $('progress').textContent = 'Processed ' + (i + rows.length) + ' of ' + preview.length;
    }
    await loadEntries();
    change = null;
  }).then(success => {
    if (locked) return;
    $('close').disabled = false;
    if (!success) {
      $('progress').textContent = 'Import interrupted. Close and select the same file to review and retry.';
      return;
    }
    const { missing, extra } = compare(preview, entries);
    $('progress').textContent = 'Inserted ' + inserted + '. Verified against vault · ' + missing + ' missing · ' + extra + ' extra.';
  });
};

start();
