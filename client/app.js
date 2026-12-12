import Chart from 'chart.js/auto';
import { compare, exportCSV, fields, fmtCurrency, normalize, pad2, parseCSV } from './records.js';
import { decrypt, encrypt, importIds, unwrap, wrap } from './vault.js';
import { batchSize } from '../format.js';

const PAGE_SIZE = 50;
const state = { entries: [], filter: { mode: 'all' }, page: 0 };
let vault, keys, preview;
function formatDateForDisplay(iso) {
  if (!iso || iso.length < 10) return iso || "";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m-1, d).toLocaleDateString();
}
function $(id) { return document.getElementById(id); }
function show(el) { el.classList.remove("hidden"); }
function hide(el) { el.classList.add("hidden"); }

function toast(msg, type = "info") {
  const colors = { info: "bg-gray-800 text-gray-100", error: "bg-red-600/20 text-red-200 border border-red-500/30", ok: "bg-emerald-600/20 text-emerald-200 border border-emerald-500/30" };
  const div = document.createElement("div");
  div.className = `toast rounded-lg px-4 py-2.5 text-sm shadow-lg ${colors[type] || colors.info}`;
  div.textContent = msg;
  $("toast-host").appendChild(div);
  setTimeout(() => div.remove(), 4000);
}
/* =====================================================================
 * FILTER UI
 * ===================================================================== */
document.querySelectorAll("#filter-chips .chip").forEach(btn => {
  btn.addEventListener("click", () => {
    const range = btn.getAttribute("data-range");
    document.querySelectorAll("#filter-chips .chip").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");

    if (range === "custom") {
      show($("custom-range"));
      if (!$("filter-from").value || !$("filter-to").value) {
        const ago = new Date(); ago.setMonth(ago.getMonth() - 1);
        $("filter-from").value = localDate(ago);
        $("filter-to").value   = localDate();
      }
      state.filter = { mode: "custom", from: $("filter-from").value, to: $("filter-to").value };
    } else {
      hide($("custom-range"));
      state.filter = { mode: range, from: null, to: null };
    }
    state.page = 0;
    renderAll();
  });
});

$("filter-apply").addEventListener("click", () => {
  state.filter = { mode: "custom", from: $("filter-from").value, to: $("filter-to").value };
  state.page = 0;
  renderAll();
});

function getFilterBounds() {
  const now = new Date();

  switch (state.filter.mode) {
    case "month": {
      const from = new Date(now.getFullYear(), now.getMonth(), 1);
      const to   = new Date(now.getFullYear(), now.getMonth()+1, 0);
      return { from: localDate(from), to: localDate(to), label: `${now.toLocaleString(undefined,{month:"long"})} ${now.getFullYear()}` };
    }
    case "year": {
      return { from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-12-31`, label: `${now.getFullYear()}` };
    }
    case "custom": {
      return {
        from: state.filter.from || null,
        to:   state.filter.to   || null,
        label: `${state.filter.from || "…"} → ${state.filter.to || "…"}`
      };
    }
    case "all":
    default:
      return { from: null, to: null, label: "All time" };
  }
}

function entryInFilter(e, bounds) {
  if (!e.date) return false;
  if (bounds.from && e.date < bounds.from) return false;
  if (bounds.to   && e.date > bounds.to)   return false;
  return true;
}
function renderAll() {
  renderCategorySuggestions();
  renderMetrics();
  const bounds = getFilterBounds();
  const filtered = state.entries.filter(e => entryInFilter(e, bounds));
  $("filter-summary").textContent = `Showing ${filtered.length} entr${filtered.length===1?"y":"ies"} · ${bounds.label}`;
  renderTable(filtered);
  renderCharts(filtered);
}

function renderCategorySuggestions() {
  const unique = Array.from(
    new Set(state.entries.map(e => (e.category || "").trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

  const dl = $("category-suggestions");
  dl.innerHTML = "";
  for (const cat of unique) {
    const opt = document.createElement("option");
    opt.value = cat;
    dl.appendChild(opt);
  }
}

function renderMetrics() {
  const now = new Date();
  const ym = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
  let monthIncome = 0, monthExpense = 0, totalIncome = 0, totalExpense = 0;
  for (const e of state.entries) {
    const isIncome = (e.type || "").toLowerCase() === "income";
    if (isIncome) totalIncome += e.amount; else totalExpense += e.amount;
    if ((e.date || "").startsWith(ym)) {
      if (isIncome) monthIncome += e.amount; else monthExpense += e.amount;
    }
  }
  $("metric-income").textContent = fmtCurrency(monthIncome);
  $("metric-expense").textContent = fmtCurrency(monthExpense);
  $("metric-balance").textContent = fmtCurrency(totalIncome - totalExpense);
}

function renderTable(filtered) {
  const tb = $("entries-tbody");
  tb.innerHTML = "";

  const total = filtered.length;
  const maxPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
  if (state.page > maxPage) state.page = maxPage;
  const start = state.page * PAGE_SIZE;
  const slice = filtered.slice(start, start + PAGE_SIZE);

  if (slice.length === 0) {
    tb.innerHTML = `<tr><td colspan="6" class="text-center py-8 text-gray-500">No entries in this range.</td></tr>`;
  } else {
    for (const e of slice) {
      const isIncome = (e.type || "").toLowerCase() === "income";
      const tr = document.createElement("tr");
      tr.className = "border-b border-gray-800/60 hover:bg-white/[0.02]";
      tr.innerHTML = `
        <td class="py-2 px-2 text-gray-300 whitespace-nowrap">${escapeHtml(formatDateForDisplay(e.date))}</td>
        <td class="py-2 px-2 text-white">${escapeHtml(e.title)}</td>
        <td class="py-2 px-2"><span class="text-xs px-2 py-0.5 rounded-full bg-gray-800 text-gray-300">${escapeHtml(e.category)}</span></td>
        <td class="py-2 px-2 text-xs ${isIncome ? "text-emerald-400" : "text-red-400"}">${escapeHtml(e.type)}</td>
        <td class="py-2 px-2 text-right font-mono ${isIncome ? "text-emerald-400" : "text-red-400"}">${fmtCurrency(isIncome ? e.amount : -e.amount)}</td>
        <td class="py-2 px-2 text-right">
          <button aria-label="Delete entry" data-id="${e.id}" class="del-btn text-xs text-gray-500 hover:text-red-400">✕</button>
        </td>
      `;
      tb.appendChild(tr);
    }
    tb.querySelectorAll(".del-btn").forEach(b => {
      b.addEventListener("click", () => deleteEntry(b.getAttribute("data-id")));
    });
  }

  const showingFrom = total === 0 ? 0 : start + 1;
  const showingTo   = Math.min(start + PAGE_SIZE, total);
  $("page-info").textContent = `Showing ${showingFrom}–${showingTo} of ${total}`;
  $("page-prev").disabled = state.page <= 0;
  $("page-next").disabled = state.page >= maxPage;
  $("table-status").textContent = `${total} matching entr${total===1?"y":"ies"} · page ${state.page+1}/${maxPage+1}`;
}

$("page-prev").addEventListener("click", () => {
  if (state.page > 0) { state.page--; renderAll(); window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }); }
});
$("page-next").addEventListener("click", () => {
  state.page++; renderAll(); window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
});

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}

function renderCharts(filtered) {
  /* ---------- Pie ---------- */
  const byCat = Object.create(null);
  for (const e of filtered) {
    if ((e.type || "").toLowerCase() === "income") continue;
    const key = e.category || "Misc";
    byCat[key] = (byCat[key] || 0) + e.amount;
  }
  const catLabels = Object.keys(byCat);
  const catData   = catLabels.map(k => byCat[k]);

  // Doughnut arcs use absolute magnitudes and would misrepresent a net refund.
  const signed = catData.some(value => value < 0);
  const pieCtx = document.getElementById("chart-pie").getContext("2d");
  if (state.pie) state.pie.destroy();
  state.pie = new Chart(pieCtx, {
    type: signed ? "bar" : "doughnut",
    data: {
      labels: catLabels,
      datasets: [{
        data: catData,
        backgroundColor: ["#6366f1","#ec4899","#f59e0b","#10b981","#3b82f6","#a855f7","#ef4444","#14b8a6","#eab308","#06b6d4","#f97316","#84cc16"],
        borderColor: "#0b0f17",
        borderWidth: 2
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: !signed, labels: { color: "#cbd5e1" } },
        tooltip: { callbacks: { label: ctx => `${ctx.label}: ${fmtCurrency(ctx.raw)}` } }
      },
      ...(signed && { scales: { y: { ticks: { callback: fmtCurrency } } } })
    }
  });

  /* ---------- Bar: month-grouped, chronological ---------- */
  const byMonth = {};
  for (const e of filtered) {
    if ((e.type || "").toLowerCase() === "income") continue;
    if (!e.date || e.date.length < 7) continue;
    const key = e.date.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(key)) continue;
    byMonth[key] = (byMonth[key] || 0) + e.amount;
  }

  const bounds = getFilterBounds();
  let startYm, endYm;
  if (bounds.from && bounds.to) {
    startYm = bounds.from.slice(0,7);
    endYm   = bounds.to.slice(0,7);
  } else {
    const keys = Object.keys(byMonth).sort();
    if (keys.length === 0) { startYm = endYm = null; }
    else { startYm = keys[0]; endYm = keys[keys.length - 1]; }
  }

  const monthsList  = (startYm && endYm) ? buildMonthRange(startYm, endYm, byMonth) : [];
  const monthLabels = monthsList.map(formatMonthLabel);
  const monthData   = monthsList.map(m => byMonth[m] || 0);

  const lineCtx = document.getElementById("chart-line").getContext("2d");
  if (state.line) state.line.destroy();
  state.line = new Chart(lineCtx, {
    type: "bar",
    data: {
      labels: monthLabels,
      datasets: [{
        label: "Spending",
        data: monthData,
        backgroundColor: "rgba(99,102,241,0.65)",
        borderColor: "#6366f1",
        borderWidth: 1,
        borderRadius: 4
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: "#cbd5e1" } },
        tooltip: { callbacks: { label: ctx => fmtCurrency(ctx.parsed.y) } }
      },
      scales: {
        x: { ticks: { color: "#94a3b8" }, grid: { color: "rgba(255,255,255,0.05)" } },
        y: { ticks: { color: "#94a3b8", callback: v => fmtCurrency(v) }, grid: { color: "rgba(255,255,255,0.05)" }, beginAtZero: true }
      }
    }
  });
}

function buildMonthRange(startYm, endYm, byMonth) {
  const [sy, sm] = startYm.split("-").map(Number);
  const [ey, em] = endYm.split("-").map(Number);
  if (!sy || !sm || !ey || !em) return [];
  const out = [];
  let y = sy, m = sm;
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${pad2(m)}`);
    m++; if (m > 12) { m = 1; y++; }
    if (out.length > 600) return Object.keys(byMonth).sort();
  }
  return out;
}

function formatMonthLabel(ym) {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  const d = new Date(y, m-1, 1);
  return d.toLocaleString(undefined, { month: "short", year: "numeric" });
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
  state.pie?.destroy();
  state.line?.destroy();
  state.entries = [];
  state.pie = state.line = keys = preview = vault = null;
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
  if (!response.ok || locked) throw Error();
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
    $('e-date').value = localDate();
    renderAll();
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

$('change').onclick = () => $('rotation').showModal();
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

async function loadEntries() {
  const entries = [];
  let cursor = '';
  do {
    const page = await request('/api/entries/' + keys.id + cursor);
    entries.push(...await Promise.all(page.rows.map(row => decrypt(keys, row))));
    cursor = page.next ? '?after=' + page.next : '';
  } while (cursor);
  if (locked) throw Error();
  state.entries = entries.sort((a, b) => b.date.localeCompare(a.date));
  state.page = 0;
}

function localDate(now = new Date()) {
  return [now.getFullYear(), pad2(now.getMonth() + 1), pad2(now.getDate())].join('-');
}

async function update(action) {
  if (state.busy) return;
  state.busy = true;
  $('entry-submit').disabled = true;
  try {
    await action();
    await loadEntries();
    renderAll();
  } catch {
    if (!locked) {
      alert('Update could not be verified. Unlock again to check the latest entries before retrying.');
      lock();
    }
  } finally {
    state.busy = false;
    if (!locked) $('entry-submit').disabled = false;
  }
}

$('entry-form').onsubmit = event => {
  event.preventDefault();
  let record;
  try {
    record = normalize(['date', 'title', 'amount', 'category', 'type'].map(name => $('e-' + name).value.trim()));
  } catch {
    toast('Check the date, title, amount and category. Use at most two decimal places.', 'error');
    return;
  }
  update(async () => {
    await request('/api/entries', 'POST', { vault: keys.id, rows: [await encrypt(keys, record)] });
    $('entry-form').reset();
    $('e-date').value = localDate();
  });
};
function deleteEntry(id) {
  if (confirm('Delete this entry?')) update(() => request('/api/entries/' + keys.id + '/' + id, 'DELETE'));
}

$('btn-export').onclick = () => {
  if (!state.entries.length) return toast('No entries to export.');
  if (!confirm('Save an unencrypted CSV? Protect this file and open it as text to avoid spreadsheet formulas.')) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([exportCSV(state.entries)], { type: 'text/csv;charset=utf-8' }));
  link.download = 'fin-' + localDate() + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

$('preview').onclose = () => {
  preview = null;
  for (const id of ['sample', 'summary', 'progress']) $(id).textContent = '';
};
$('close').onclick = () => $('preview').close();
$('preview').oncancel = event => { if (state.busy) event.preventDefault(); };
$('file-import').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || state.busy) return;
  if (file.size > 10 * 1024 * 1024) return toast('Choose a file up to 10 MiB.', 'error');
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    if (locked) return;
    const { records, invalid } = parseCSV(text);
    const { duplicates, matched, missing, extra } = compare(records, state.entries);
    const balance = records.reduce((sum, r) => sum + (r.type === 'Income' ? r.amount : -r.amount), 0);
    $('summary').textContent = records.length + ' valid · ' + invalid.length + ' invalid · ' + duplicates +
      ' repeated · Balance ' + fmtCurrency(balance) + '. ' + matched + ' match · ' + missing + ' missing · ' + extra + ' extra in vault.';
    $('sample').textContent = invalid.length ? invalid.slice(0, 100).join('\n') :
      records.slice(0, 8).map(r => fields({ ...r, amount: fmtCurrency(r.amount) }).join(' · ')).join('\n');
    $('import').disabled = !!invalid.length || records.length > 50000;
    $('progress').textContent = invalid.length ? 'Fix invalid records before importing.' :
      records.length > 50000 ? 'Maximum 50,000 records per file.' : 'Showing up to eight records.';
    preview = records;
    $('preview').showModal();
  } catch {
    if (!locked) toast('Could not read the file as UTF-8 CSV.', 'error');
  }
};

$('import').onclick = () => {
  if (!preview || state.busy) return;
  if (compare(preview, state.entries).matched && !confirm('Some entries match. A different file may create duplicates. Continue?')) return;
  $('close').disabled = $('import').disabled = true;
  let inserted = 0;
  update(async () => {
    const id = await importIds(keys, preview);
    for (let i = 0; i < preview.length; i += batchSize) {
      const rows = await Promise.all(preview.slice(i, i + batchSize)
        .map(async (record, j) => encrypt(keys, record, await id(i + j))));
      const result = await request('/api/entries', 'POST', { vault: keys.id, rows });
      inserted += result.inserted;
      $('progress').textContent = 'Processed ' + (i + rows.length) + ' of ' + preview.length;
    }
  }).then(() => {
    if (locked) return;
    const { missing, extra } = compare(preview, state.entries);
    $('progress').textContent = 'Inserted ' + inserted + '. Verified against vault · ' + missing + ' missing · ' + extra + ' extra.';
    $('close').disabled = false;
  });
};

start();
