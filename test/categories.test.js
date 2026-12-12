import assert from 'node:assert/strict';
import test from 'node:test';
import { collectCategories, resolveCategoryTarget } from '../client/categories.js';

const now = new Date(2026, 2, 31, 12);
const entry = (category, date = '2026-03-01', type = 'Expense') => ({ category, date, type });

test('category counts track exact imported names, both entry kinds and the latest date', () => {
  const categories = collectCategories([
    entry('Food shopping', '2025-09-29'), entry('Food shopping', '2026-03-01', 'Income'),
    entry('Food shopping', '2026-02-01'), entry(' food   shopping '), entry('FOOD SHOPPING'),
    entry('Fees', '2025-09-30'), entry('Travel', '2025-09-29')
  ], now);
  const byName = name => categories.find(category => category.name === name);
  assert.equal(categories.length, 5);
  assert.deepEqual(byName('Food shopping'), {
    name: 'Food shopping', key: 'food shopping', count: 3, income: 1, expense: 2,
    last: '2026-03-01', variant: ' food   shopping ', inactive: false, rare: false
  });
  assert.equal(byName(' food   shopping ').variant, 'Food shopping');
  assert.equal(byName('FOOD SHOPPING').variant, 'Food shopping');
  assert.equal(byName('Fees').inactive, false);
  assert.equal(byName('Travel').inactive, true);
  assert.equal(byName('Travel').rare, true);
});

test('one-character omissions, substitutions and adjacent swaps flag likely duplicates', () => {
  const categories = collectCategories([
    'Groceries', 'Groceris', 'Rentals', 'Rentahs', 'Dining', 'Dinnig', 'Books', 'Transit', 'Cat', 'Car'
  ].map(name => entry(name)), now);
  const hint = name => categories.find(category => category.name === name).similar;
  assert.equal(hint('Groceris'), 'Groceries');
  assert.equal(hint('Rentahs'), 'Rentals');
  assert.equal(hint('Dinnig'), 'Dining');
  assert.equal(hint('Books'), undefined);
  assert.equal(hint('Transit'), undefined);
  assert.equal(hint('Cat'), undefined);
});

test('replacement uses an exact existing label or a new name without case or whitespace duplicates', () => {
  const categories = collectCategories([' Food ', 'Work\nTravel', 'Savings'].map(name => entry(name)), now);
  const resolve = (value, selected) => resolveCategoryTarget(categories, ' Food ', value, selected);
  assert.deepEqual(resolve('Food '), { name: 'Food' });
  assert.equal(resolve('Savings').existing.count, 1);
  assert.equal(resolve('WorkTravel', 'Work\nTravel').name, 'Work\nTravel');
  assert.equal(resolve('WorkTravel', 'Work\nTravel').existing.name, 'Work\nTravel');
  assert.match(resolve('Work travel').error, /already exists/);
  assert.match(resolve('  SAVINGS ').error, /already exists/);
  assert.match(resolve(' Food ', ' Food ').error, /different category/);
  assert.match(resolve('  ').error, /different category/);
  assert.deepEqual(resolve('Groceries'), { name: 'Groceries' });
});
