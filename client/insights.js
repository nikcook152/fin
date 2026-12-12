import Chart from 'chart.js/auto';
import { displayName, fmtCurrency, pad2, today } from './records.js';
import { matches, showTotals } from './ledger.js';

const $ = id => document.getElementById(id);
const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });

export function monthlyTotals(entries, filters, now) {
  const groups = new Map();
  for (const e of entries) {
    const key = e.date.slice(0, 7);
    if (!groups.has(key)) groups.set(key, { Income: 0, Expense: 0 });
    groups.get(key)[e.type] += e.amount;
  }
  const keys = [...groups.keys()].sort();
  if (!keys.length) return [];
  let start = keys[0], end = keys.at(-1);
  if (filters.range === 'year') {
    start = now.slice(0, 4) + '-01';
    end = now.slice(0, 4) + '-12';
  } else if (filters.range === 'custom') {
    if (filters.from) start = filters.from.slice(0, 7);
    if (filters.to) end = filters.to.slice(0, 7);
  }
  // Fill quiet months without generating a huge chart for outlying dates.
  const months = [];
  for (let key = start; key <= end && months.length <= 600;) {
    months.push(key);
    const date = new Date(key + '-01T12:00:00Z');
    date.setUTCMonth(date.getUTCMonth() + 1);
    key = date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1);
    if (date.getUTCFullYear() > 9999) break;
  }
  return (months.length > 600 ? keys : months).map(key => {
    const { Income: income, Expense: expense } = groups.get(key) || { Income: 0, Expense: 0 };
    return { key, income, expense, net: income - expense };
  });
}

function drawChart(months) {
  const labels = months.map(m => monthLabel.format(new Date(m.key + '-01T12:00:00')));
  $('figures').replaceChildren(...months.map((m, i) => {
    const row = document.createElement('tr');
    for (const text of [labels[i], ...[m.income, m.expense, m.net].map(fmtCurrency)]) row.insertCell().textContent = text;
    return row;
  }));
  const datasets = [['income', 'Income', '#62dbc0'], ['expense', 'Expenses', '#fa8d94'], ['net', 'Net', '#b6a2ff']]
    .map(([key, label, color]) => ({
      type: key === 'net' ? 'line' : 'bar', label, data: months.map(m => m[key]),
      backgroundColor: color, borderColor: color, borderRadius: 4, maxBarThickness: 44,
      borderWidth: key === 'net' ? 2 : 0, order: key === 'net' ? 0 : 1
    }));
  const axis = { color: '#a2abc0', maxRotation: 0 };
  return new Chart($('chart-flow'), {
    type: 'bar', data: { labels, datasets },
    options: {
      animation: false, maintainAspectRatio: false, interaction: { intersect: false, mode: 'index' },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: item => item.dataset.label + ' ' + fmtCurrency(item.raw) } }
      },
      scales: {
        x: { grid: { display: false }, ticks: axis },
        y: { grid: { color: '#282f40' }, beginAtZero: true, ticks: { ...axis, callback: fmtCurrency } }
      }
    }
  });
}

// A common zero point within each breakdown keeps refunds on the opposite side.
function categoryBar(amount, min, max) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const width = max - min || 1;
  const bar = document.createElementNS(svg.namespaceURI, 'rect');
  bar.setAttribute('x', 100 * (Math.min(amount, 0) - min) / width + '%');
  bar.setAttribute('width', 100 * Math.abs(amount) / width + '%');
  bar.setAttribute('height', '100%');
  bar.setAttribute('rx', '2');
  svg.append(bar);
  return svg;
}

export function createInsights({ entries, filter }) {
  let chart;
  const range = $('insights-range'), from = $('insights-from'), to = $('insights-to');
  function clear() { chart?.destroy(); chart = null; }
  function render() {
    clear();
    const dates = { range: range.value, from: from.value, to: to.value };
    $('insights-custom').classList.toggle('hidden', range.value !== 'custom');
    const now = today(), data = entries().filter(e => matches(e, dates, now));
    $('insights-data').classList.toggle('hidden', !data.length);
    $('insights-empty').classList.toggle('hidden', !!data.length);
    if (!data.length) {
      $('insights-empty').textContent = range.value === 'custom' && to.value && from.value > to.value ?
        'Choose an end date on or after the start date.' : 'No entries in this period.';
      return;
    }
    showTotals($('period-totals'), data);
    chart = drawChart(monthlyTotals(data, dates, now));
    for (const type of ['Income', 'Expense']) {
      const categories = new Map();
      for (const e of data) {
        if (e.type === type) categories.set(e.category, (categories.get(e.category) || 0) + e.amount);
      }
      const host = $(type.toLowerCase() + '-breakdown');
      host.replaceChildren();
      if (!categories.size) host.textContent = 'No entries in this period.';
      const sorted = [...categories].sort((a, b) => b[1] - a[1]);
      const min = Math.min(0, sorted.at(-1)?.[1] ?? 0), max = Math.max(0, sorted[0]?.[1] ?? 0);
      for (const [name, amount] of sorted) {
        const button = document.createElement('button');
        const label = document.createElement('span');
        label.textContent = displayName(name);
        const total = document.createElement('strong');
        total.textContent = fmtCurrency(amount);
        button.append(label, total, categoryBar(amount, min, max));
        button.onclick = () => filter(name, type, dates);
        host.append(button);
      }
    }
  }
  for (const el of [range, from, to]) el.onchange = render;
  return { render, clear };
}
