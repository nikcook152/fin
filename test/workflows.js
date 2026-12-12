import assert from 'node:assert/strict';

// Exercise the real encrypted browser client in the release rehearsal's unlocked vault.
export async function workflows(page, select, password) {
  const press = key => page.keyboard.press(key);
  const type = value => page.keyboard.type(value);
  const focused = selector => page.waitForSelector(selector + ':focus');
  const view = name => page.click('[data-view="' + name + '"]');
  const value = id => page.inputValue('#' + id);
  const summary = () => page.textContent('#metric-balance');
  const requests = [];
  page.on('request', req => {
    if (req.url().includes('/api/entries')) requests.push(req.method());
  });
  const switchInField = async (id, key, kind) => {
    const before = await value(id);
    await press(key);
    await focused('#' + id);
    assert.equal(await value(id), before);
    assert.equal(await value('e-type'), kind);
  };
  const start = await summary();
  await focused('#e-title');
  await press('Escape');
  await press('i');
  assert.equal(await value('e-type'), 'Income');
  await type('Client invoice');
  assert.equal(await value('e-title'), 'Client invoice');
  await switchInField('e-title', 'Alt+e', 'Expense');
  await press('Tab');
  await type('350,50');
  await switchInField('e-amount', 'Alt+i', 'Income');
  await press('Tab');
  await type('Freelance');
  await switchInField('e-category', 'Alt+e', 'Expense');
  await switchInField('e-category', 'Alt+i', 'Income');
  await press('Control+Enter');
  await focused('#e-title');
  await press('Escape');
  await press('e');
  assert.equal(await value('e-type'), 'Expense');
  for (let i = 0; i < 20; i++) {
    await type(i ? 'Market ' + i : 'Bakery');
    await press('Tab');
    await type('4.75');
    await press('Tab');
    await type(i ? 'gro' : 'Groceries');
    await press('Enter');
    assert.equal(await value('e-category'), 'Groceries');
    await press('Enter');
    await focused('#e-title');
  }
  assert.deepEqual(requests, Array(21).fill('POST'));
  assert.notEqual(await summary(), start);
  await press('Escape');
  await press('/');
  await type('bakery');
  assert.equal(await page.locator('#entries-tbody tr').count(), 1);
  await page.click('.edit-btn');
  await focused('#e-title');
  await switchInField('e-title', 'Alt+i', 'Income');
  assert.equal(await page.textContent('#entry-heading'), 'Edit entry');
  await page.focus('#e-date');
  await switchInField('e-date', 'Alt+e', 'Expense');
  await page.focus('#e-title');
  await press('Tab');
  await press('Control+a');
  await type('3.9999');
  await press('Enter');
  await focused('#e-amount');
  assert.match(await page.textContent('#entry-error'), /decimal/);
  await press('Control+a');
  await type('-1.25');
  await press('Enter');
  await focused('.edit-btn');
  assert.equal(await value('search'), 'bakery');
  assert.match(await page.textContent('.transactions .amount'), /\+1,25/);
  assert.equal(requests.at(-1), 'PUT');
  await page.click('.edit-btn');
  await press('Escape');
  await focused('.edit-btn');
  await page.click('#clear-filters');

  // Merge from across both entry types and multiple pages, even with an active type filter.
  const source = 'Groceris';
  const csv = Array.from({ length: 51 }, (_, i) =>
    '2026-02-13,Food ' + i + ',2,' + source + ',' + (i ? 'Expense' : 'Income')).join('\n');
  await select(csv);
  await page.click('#import');
  await page.getByText('Inserted 51.', { exact: false }).waitFor();
  await page.click('#close');
  await page.selectOption('#type-filter', 'Income');
  const balance = await summary();
  await view('categories');
  await page.click('#cat-review');
  const replace = name => page.getByRole('button', { name: 'Replace ' + name, exact: true });
  await replace(source).click();
  await type('Groceries');
  await press('Enter');
  assert.match(await page.textContent('#cat-confirm-count'), /51 entries.*1 income.*50 expense/);
  await page.click('#cat-cancel-confirm');
  await replace(source).click();
  await type('Groceries');
  await press('Enter');

  // Lose the first acknowledgement after commit and resume from a fresh snapshot.
  await page.route('**/api/entries', async route => {
    await route.fetch();
    await route.fulfill({ json: {} });
  }, { times: 1 });
  await page.click('#cat-confirm');
  await page.waitForSelector('#resume');
  assert.match(await page.textContent('#change-status'), /50 of 51/);
  await page.click('#resume');
  await page.waitForSelector('#resume', { state: 'hidden' });
  assert.match(await page.textContent('#change-status'), /51 of 51/);
  await page.click('#cat-all');
  assert.equal(await replace(source).count(), 0);

  // Undo must invalidate an open editor, or a later save could restore the old category.
  await view('entries');
  await page.fill('#search', 'Food ');
  await page.click('.edit-btn');
  assert.equal(await value('e-category'), 'Groceries');
  await page.click('#undo');
  await page.waitForSelector('#change-status', { state: 'hidden' });
  assert.equal(await page.textContent('#entry-heading'), 'New entry');
  assert.equal(await page.textContent('.transactions .category'), source);
  await view('categories');
  await replace(source).waitFor();
  const row = name => page.locator('#cat-rows tr').filter({ has: replace(name) });
  assert.equal(await row('Groceries').locator('.cat-count').textContent(), '20');
  assert.equal(await row(source).locator('.cat-count').textContent(), '51');

  // Both tabs preview the same change. The losing tab must not be able to undo the winner's work.
  const other = await page.context().newPage();
  other.setDefaultTimeout(7500);
  await other.goto(page.url());
  await other.fill('#pass', password);
  await other.click('#open-vault');
  await other.click('[data-view="categories"]');
  await other.getByRole('button', { name: 'Replace ' + source, exact: true }).click();
  await other.fill('#cat-target', 'Dining');
  await other.click('#cat-proceed');
  await replace(source).click();
  await type('Dining');
  await press('Enter');
  await page.click('#cat-confirm');
  await replace('Dining').waitFor();
  const conflict = other.waitForResponse(r => r.request().method() === 'PUT' && r.status() === 409);
  await other.click('#cat-confirm');
  await conflict;
  await other.getByRole('button', { name: 'Replace Dining', exact: true }).waitFor();
  assert.equal(await other.isVisible('#change-status'), false);

  await other.click('[data-view="entries"]');
  await other.locator('.edit-btn').first().click();
  await other.setInputFiles('#file-import', { name: 'interrupted.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await other.route('**/api/entries', route => route.fulfill({ status: 409 }), { times: 1 });
  await other.click('#import');
  await other.getByText('Import interrupted.', { exact: false }).waitFor();
  await other.click('#close');
  assert.equal(await other.textContent('#entry-heading'), 'New entry');
  await other.close();

  await page.getByRole('button', { name: 'View entries in Dining', exact: true }).click();
  assert.equal(await value('category-filter'), 'Dining');
  assert.match(await page.textContent('#page-info'), /1–50 of 51/);
  assert.equal(await summary(), balance);
  await page.click('#page-next');
  await page.click('.edit-btn');
  await press('Control+a');
  await type('Updated item');
  await press('Enter');
  await focused('.edit-btn');
  assert.match(await page.textContent('#page-info'), /51–51 of 51/);
  await view('insights');
  await page.locator('#income-breakdown button').filter({ hasText: 'Freelance' }).click();
  assert.equal(await value('type-filter'), 'Income');
  assert.equal(await value('category-filter'), 'Freelance');

  await page.click('#lock');
  await page.fill('#pass', password);
  await page.click('#open-vault');
  await focused('#e-title');
  assert.equal(await summary(), balance);
  await page.fill('#search', 'Updated item');
  assert.equal(await page.textContent('.transactions .category'), 'Dining');
  await page.click('#clear-filters');
  await select(csv);
  await page.click('#import');
  await page.getByText('Inserted 0.', { exact: false }).waitFor();
  await page.click('#close');
  await page.waitForSelector('#preview', { state: 'hidden' });
  await select('2025-01-01,A,1,Food,Expense\n2025-02-01,B,2,FOOD,Expense\n2025-03-01,C,3, Food ,Expense');
  await page.click('#import');
  await page.getByText('Inserted 3.', { exact: false }).waitFor();
  await page.click('#close');
  await page.fill('#e-category', 'Food');
  assert.equal(await page.textContent('#entry-categories [aria-selected="true"]'), 'Food');
  assert.ok((await page.locator('#entry-categories li').allTextContents()).includes('␠Food␠'));
  await press('Enter');
  assert.equal(await value('e-category'), 'Food');
  await page.fill('#e-category', '');
  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(await page.locator('.transactions .kind').first().isVisible());
  for (const name of ['entries', 'categories', 'insights']) {
    await view(name);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name);
  }
}
