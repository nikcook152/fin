import Papa from 'papaparse';
import { maxPayload } from '../format.js';

const header = ['Date', 'Title', 'Amount', 'Category', 'Expense/Income'];
export const pad2 = n => String(n).padStart(2, '0');
export const fields = ({ date, title, amount, category, type }) => [date, title, amount, category, type];
const format = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
export const fmtCurrency = cents => format.format(cents / 100);

export const cleanName = value => value.trim().replace(/\s+/gu, ' ');
export const nameKey = value => cleanName(value).normalize('NFC').toLowerCase();

export function today() {
  const date = new Date();
  return [date.getFullYear(), pad2(date.getMonth() + 1), pad2(date.getDate())].join('-');
}

// Whitespace is significant for existing CSV labels, even if they look alike.
export function displayName(name) {
  return name.replace(/^\s+|\s+$|\s{2,}|[^\S ]/gu,
    whitespace => Array.from(whitespace, char => ({ '\t': '⇥', '\n': '↵' }[char] || '␠')).join(''));
}

function dateISO(value) {
  const raw = value.trim();
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(raw);
  const local = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(raw);
  if (!iso && !local) throw Error('Invalid date');
  const [, y, m, d] = iso || [null, local[3], local[2], local[1]];
  const date = y + '-' + pad2(m) + '-' + pad2(d);
  const parsed = new Date(date + 'T00:00:00Z');
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date || Number(y) < 1000)
    throw Error('Invalid date');
  return date;
}

function cents(value) {
  const s = value.trim().replace(/^€\s*|\s*€$/g, '');
  const match = /^([+-]?)(\d+|\d{1,3}(?:\.\d{3})+(?=,)|\d{1,3}(?:,\d{3})+(?=\.))(?:[.,](\d{1,2}))?$/.exec(s);
  if (!match) throw Error('Invalid amount');
  const amount = Number(match[2].replace(/[.,]/g, '') + (match[3] || '').padEnd(2, '0'));
  if (!Number.isSafeInteger(amount) || amount > 90_000_000_000) throw Error('Amount out of range');
  return match[1] === '-' && amount ? -amount : amount;
}

export function validate(record) {
  const { date, title, amount, category, type } = record;
  if (dateISO(date) !== date || !title.trim() || !category.trim() || !Number.isSafeInteger(amount) ||
      Math.abs(amount) > 90_000_000_000 || !['Expense', 'Income'].includes(type) ||
      Object.keys(record).length !== 5) throw Error('Invalid entry');
  if (new TextEncoder().encode(JSON.stringify(record)).length > maxPayload) throw Error('Entry too long');
  return record;
}

export function normalize(row) {
  if (row.length !== 5) throw Error('Expected five columns');
  const [date, title, amount, category, type] = row;
  const kind = { income: 'Income', expense: 'Expense' }[type.trim().toLowerCase()];
  if (!['Income', 'Expense'].includes(kind)) throw Error('Expected Expense or Income');
  return validate({ date: dateISO(date), title, amount: cents(amount), category: category.trim() ? category : 'Misc', type: kind });
}

export function parseCSV(text) {
  const { data, errors } = Papa.parse(text.replace(/^\uFEFF/, ''), {
    delimitersToGuess: [',', ';', '\t'], skipEmptyLines: true
  });
  const invalid = errors.map(e => 'Record ' + ((e.row ?? 0) + 1) + ' · ' + e.message);
  const records = [];
  for (const [i, row] of data.entries()) {
    if (i === 0 && row.length === 5 && header.every((h, j) => h.toLowerCase() === row[j].trim().toLowerCase())) continue;
    try {
      records.push(normalize(row));
    } catch (error) {
      invalid.push('Record ' + (i + 1) + ' · ' + error.message);
    }
  }
  if (!records.length && !invalid.length) invalid.push('No entries found');
  return { records, invalid };
}

export function exportCSV(entries) {
  return Papa.unparse([header, ...entries.map(entry => {
    const row = fields(entry);
    row[2] = (row[2] / 100).toFixed(2);
    return row;
  })]);
}

export function compare(records, entries) {
  const counts = new Map();
  const key = record => JSON.stringify(fields(record));
  for (const record of records) counts.set(key(record), (counts.get(key(record)) || 0) + 1);
  const duplicates = records.length - counts.size;
  let matched = 0;
  for (const entry of entries) {
    const remaining = counts.get(key(entry));
    if (remaining) {
      matched++;
      counts.set(key(entry), remaining - 1);
    }
  }
  return { duplicates, matched, missing: records.length - matched, extra: entries.length - matched };
}
