import test from 'node:test';
import assert from 'node:assert/strict';
import { matches, totals } from '../client/ledger.js';
import { monthlyTotals } from '../client/insights.js';

const now = '2026-03-20';
const entry = { title: 'Market', amount: 560, type: 'Expense', category: 'Food', date: now };
const entries = [
  entry,
  { ...entry, date: '2026-03-10', amount: -80 },
  { ...entry, date: '2026-01-02', type: 'Income', amount: 1000 },
  { ...entry, date: '2025-12-31', type: 'Income', amount: -100 }
];
const filter = options => entries.filter(e => matches(e, options, now));

test('ledger filters compose, include both boundaries and keep refunds signed', () => {
  assert.deepEqual(totals(entries), { income: 900, expense: 480, net: 420 });
  assert.equal(totals(filter({ range: 'month' })).net, -480);
  assert.equal(totals(filter({ range: 'year' })).net, 520);
  assert.deepEqual(filter({ category: 'Food', type: 'Income', query: 'arke', range: 'custom',
    from: '2026-01-02', to: now }), [entries[2]]);
  assert.deepEqual(filter({ category: 'Food ' }), []);
  assert.deepEqual(filter({ range: 'custom', from: '2027-01-01' }), []);
});

test('cash flow spans empty months without losing either kind of reversal', () => {
  const result = monthlyTotals(entries, {}, now);
  assert.deepEqual(result.map(m => m.net), [-100, 1000, 0, -480]);
  assert.equal(monthlyTotals(filter({ range: 'year' }), { range: 'year' }, now).length, 12);
  assert.equal(monthlyTotals(entries, { range: 'custom', from: '1000-01-01', to: '9999-12-31' }, now).length, 3);
  assert.deepEqual(monthlyTotals([], {}, now), []);
});
