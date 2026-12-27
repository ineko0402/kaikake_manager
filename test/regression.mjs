import { checkSettlement } from './settlement.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const app = new URL('../app/', import.meta.url);
const temp = mkdtempSync(join(tmpdir(), 'kaikake-regression-'));
const instance = join(temp, 'app');
let server;
let browser;
try {
  cpSync(app, instance, { recursive: true, filter: (file) => !/[/\\](?:data|backup|test-db)$/.test(file) });
  const fixture = join(temp, 'fixture');
  execFileSync(process.execPath, [join(instance, 'create-test-db.mjs'), fixture]);
  mkdirSync(join(instance, 'data'));
  mkdirSync(join(instance, 'backup'));
  cpSync(
    process.env.KAIKAKE_FIXTURE || join(fixture, 'kaikake_test.db'),
    join(instance, 'backup', 'kaikake_test.db'),
  );
  execFileSync(process.execPath, [join(instance, 'restore-db.js'), 'kaikake_test.db']);
  execFileSync(process.execPath, [join(instance, 'backup-db.js')]);

  if (!process.env.KAIKAKE_FIXTURE) {
    const old = new DatabaseSync(join(instance,'data','kaikake.db'));
    old.exec('ALTER TABLE invoices DROP COLUMN arrival_pending; DROP TABLE advance_distribution; DROP TABLE voucher_marks; DELETE FROM schema_migrations WHERE version=512');
    old.close();
  }
  server = spawn(process.execPath, [join(instance, 'server.js')], {
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  const address = await Promise.race([
    once(server, 'message').then(([message]) => message),
    once(server, 'exit').then(([code]) => {
      throw Error('Server exited: ' + code);
    }),
  ]);
  const base = 'http://127.0.0.1:' + address.port;
  async function api(path, data, method = data === undefined ? 'GET' : 'POST') {
    const response = await fetch(base + '/api/' + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    const result = await response.json();
    assert(response.ok, JSON.stringify(result));
    return result;
  }
  if (!process.env.KAIKAKE_FIXTURE) assert((await api('backups')).some(name => name.startsWith('kaikake_before_512_')));
  const suppliers = await api('suppliers');
  assert.equal(suppliers.length, 4);
  const purchases = await api('purchases');
  assert.equal(purchases.length, 6);
  assert.equal(purchases.find((row) => row.branch_number === 2).invoice_number, 'TEST-PARTIAL');
  const invoices = await api('invoices');
  const byNumber = Object.fromEntries(invoices.map((row) => [row.invoice_number, row]));
  for (const [name, remaining] of Object.entries({
    PARTIAL: 10000,
    'RETURN-USED': 0,
    'RETURN-OPEN': -500,
    ADVANCE: 8000,
    OFFSET: 0,
    'CANCELLED-PAYMENT': 4000,
  }))
    assert.equal(byNumber['TEST-' + name].remaining_minor, remaining);
  const history = await api('transfers/history?month=2026-11');
  assert.equal(history.length, 2);
  assert(history.some((row) => row.remittance_message?.includes('編集済み')));
  assert((await api('transfers?month=2027-01')).some((row) => row.invoice_number === 'TEST-UNPAID'));
  assert.deepEqual(
    (await api('feedback')).map((row) => row.done),
    [0, 1],
  );
  const payments = await api('payments');
  const originalTransfer = payments.find((row) => row.method === 'transfer' && row.status === 'active');
  const cancelledTransfer = payments.find((row) => row.status === 'cancelled');
  const monthly = await api('payments/worksheet?month=2026-11');
  assert.equal(monthly.length, 3);
  assert(monthly.every((row) => row.id !== cancelledTransfer.id && row.payment_date.startsWith('2026-11')));
  const worksheet = monthly.find((row) => row.id === originalTransfer.id);
  assert.equal(worksheet.amount_minor, 8000);
  assert.deepEqual(
    worksheet.allocations.map((row) => [row.invoice_number, row.amount_minor]),
    [
      ['TEST-PARTIAL', 10000],
      ['TEST-RETURN-USED', -2000],
    ],
  );
  assert.equal(worksheet.allocations[0].invoice_jpy, 30000);
  assert.equal(worksheet.allocations[0].invoice_total_minor, 20000);
  assert.equal(monthly.find((row) => row.method === 'advance').remaining_minor, 15000);
  assert.deepEqual(await api('payments/worksheet?month=2025-11'), []);
  assert.equal((await fetch(base + '/api/payments/worksheet?month=2026-13')).status, 400);
  const registered = await api('purchases/import', {
    text: 'T001\tCHECK-ORDER\t2026-11-08\t700',
  });
  const registeredInvoice = await api('invoices', {
    supplier_id: suppliers[0].id,
    invoice_number: 'CHECK-INVOICE',
    invoice_date: '2026-11-08',
    total: '20.00',
    purchase_ids: registered.ids,
  });
  assert.equal(
    (await api('purchases')).find((row) => row.id === registered.ids[0]).invoice_id,
    registeredInvoice.id,
  );
  const payment = await api('payments', {
    supplier_id: suppliers[0].id,
    method: 'transfer',
    payment_date: '2026-11-26',
    amount: '5.00',
    allocations: [{ invoice_id: registeredInvoice.id, amount: '5.00' }],
  });
  const balance = async () =>
    (await api('invoices')).find((row) => row.id === registeredInvoice.id).remaining_minor;
  assert.equal(await balance(), 1500);
  await api('payments/' + payment.id + '/cancel', { reason: '回帰テスト' });
  assert.equal(await balance(), 2000);
  await api('invoices/' + registeredInvoice.id + '/cancel', { reason: '回帰テスト' });
  await api('purchases/' + registered.ids[0] + '/cancel', { reason: '回帰テスト' });
  const advanceInvoice = byNumber['TEST-ADVANCE'];
  const arrival = await api('purchases/import', {
    text: 'T002\tCHECK-ARRIVAL\t2026-11-12\t7000',
  });
  const advancePayment = (await api('payments')).find((row) => row.method === 'advance');
  await api('allocations', {
    payment_id: advancePayment.id,
    invoice_id: advanceInvoice.id,
    allocation_date: '2026-11-12',
    amount: String(advanceInvoice.remaining_minor),
  });
  const originalBalance = (await api('invoices')).find((row) => row.id === advanceInvoice.id).remaining_minor;
  assert.equal(originalBalance, 0);
  const beforeAdvancePayment = (await api('payments')).find((row) => row.id === advancePayment.id);
  const invalidLink = await fetch(base + `/api/invoices/${advanceInvoice.id}/purchases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ purchase_ids: [arrival.ids[0], purchases[0].id] }),
  });
  assert.equal(invalidLink.status, 400);
  assert.equal((await api('purchases')).find((row) => row.id === arrival.ids[0]).invoice_id, null);
  const backup = await api('backup', {});
  assert((await api('backups')).includes(backup.file));
  const db = new DatabaseSync(join(instance, 'data', 'kaikake.db'), { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version, 512);
  } finally {
    db.close();
  }
  console.log('API, DB compatibility, backup and restore passed');

  if (!process.env.KAIKAKE_PLAYWRIGHT) await checkSettlement(api,advanceInvoice.supplier_id);
  if (process.env.KAIKAKE_PLAYWRIGHT) {
    const { chromium } = createRequire(import.meta.url)(process.env.KAIKAKE_PLAYWRIGHT);
    browser = await chromium.launch({ executablePath: process.env.KAIKAKE_CHROMIUM });
    const page = await browser.newPage({
      viewport: { width: 1280, height: 720 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    page.setDefaultTimeout(10000);
    const issues = [];
    page.on('pageerror', (error) => issues.push(error.message));
    await page.goto(base);
    async function sortColumn(container, key) {
      const button = page.locator(container + ' [data-sort-key="' + key + '"]');
      await button.click();
      assert.match(
        await button.evaluate((node) => node.closest('th').getAttribute('aria-sort')),
        /^(ascending|descending)$/,
      );
    }
    await page.locator('#invoices.active #invoiceTable tbody tr').first().waitFor();
    const desktopList = page.locator('#invoiceTable');
    assert.equal(await page.locator('.sidebar button .line-icon').count(), 8);
    assert(await desktopList.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert(await desktopList.locator('tbody tr').nth(4).evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    for (const action of ['編集', '取消']) {
      assert(await desktopList.getByRole('button', {name:action,exact:true}).first().isVisible());
    }
    await page.locator('#stageButtons [data-stage=waiting]').click();
    await page.locator('#stageButtons [data-stage=""]').click();
    await page.locator('[data-page="dashboard"]').click();
    await page.locator('#dashboard summary').click();
    await sortColumn('#dashboardTable', 'remaining_minor');

    await page.locator('[data-page="workflow"]').click();
    assert(await page.evaluate(() => document.documentElement.scrollHeight === innerHeight));
    assert.equal(await page.locator('header').evaluate((node) => node.getBoundingClientRect().top), 0);
    await page.locator('[data-page="purchases"]').click();
    await page.getByRole('button', { name: '仕入明細', exact: true }).click();
    const purchaseGrid = page.locator('#purchaseTable');
    await purchaseGrid.locator('th[aria-sort=descending] [data-sort-key=purchase_date]').waitFor();
    async function assertFloating(button) {
      const position = () => button.evaluate(el => {
        const r = el.getBoundingClientRect();
        return [getComputedStyle(el).position, r.width, r.height, innerWidth - r.right, innerHeight - r.bottom];
      });
      const before = await position();
      assert.deepEqual(before.slice(0, 3), ['fixed', 56, 56]);
      assert(before[3] > 0 && before[3] <= 40 && before[4] > 0 && before[4] <= 40);
      await page.locator('main').evaluate(el => el.scrollTop = el.scrollHeight);
      assert.deepEqual(await position(), before);
      await page.locator('main').evaluate(el => el.scrollTop = 0);
    }
    await purchaseGrid.locator('.editPurchase').first().click();
    await assertFloating(page.locator('#purchaseEditActions button'));
    await page.locator('#purchaseEditPanel').getByText('閉じる').click();
    const amountHeader = purchaseGrid.locator('[data-sort-key=amount_jpy]');
    const readAmounts = () =>
      purchaseGrid
        .locator('tbody tr:visible')
        .evaluateAll((rows) => rows.map((row) => Number(row.cells[5].textContent.replace(/[^0-9-]/g, ''))));
    await amountHeader.click();
    const ascending = await readAmounts();
    assert.deepEqual(
      ascending,
      [...ascending].sort((a, b) => a - b),
    );
    await amountHeader.press('Enter');
    assert.deepEqual(await readAmounts(), [...ascending].reverse());
    const purchaseFilters = page.locator('#purchases .filterbar');
    await purchaseFilters.locator('input[type=search]').fill('TEST-PO-01');
    assert.deepEqual(await readAmounts(), [18000, 12000]);
    await purchaseFilters.getByRole('button', { name: '解除', exact: true }).click();
    await purchaseGrid.locator('th[aria-sort=descending] [data-sort-key=purchase_date]').waitFor();
    await page.locator('[data-page="invoices"]').click();
    await page.locator('#invoices .tabs button').first().click();
    const purchaseDetails = page.locator('#invoicePurchaseDetails');
    for (const width of [950, 960, 640, 390]) {
      await page.setViewportSize({ width, height: 720 });
      const [button, panel] = await Promise.all(
        ['#saveInvoice', '#invoices > .panel:visible'].map((selector) =>
          page.locator(selector).boundingBox(),
        ),
      );
      assert(button.x - panel.x < 24);
      assert(button.x + button.width < width && button.y + button.height < 720);
      assert(await page.locator('main').evaluate((main) => main.scrollWidth === main.clientWidth));
      for (const selector of ['#openFeedback', '#invoiceForm [name=total]', '#invoiceForm [name=currency]']) {
        const bounds = await page.locator(selector).boundingBox();
        assert(bounds.x >= 0 && bounds.x + bounds.width <= width);
      }
    }
    const tabColor = await page.locator('#invoices .tabs button[aria-pressed=true]').evaluate(
      (button) => getComputedStyle(button).backgroundColor,
    );
    const saveColor = await page.locator('#saveInvoice').evaluate((button) => getComputedStyle(button).backgroundColor);
    assert.notEqual(tabColor, saveColor);
    await page.locator('#saveInvoice').click();
    assert.equal(await page.locator('#invoiceSaveStatus').innerText(), '仕入先を候補から選択してください');
    assert.equal(
      await page.locator('#invoiceSupplierSearch').evaluate((field) => field === document.activeElement),
      true,
    );
    await page.setViewportSize({ width: 1280, height: 720 });
    const saveInvoice = await page.locator('#saveInvoice').boundingBox();
    const invoiceSearch = await page.locator('#invoiceSupplierSearch').boundingBox();
    assert(saveInvoice.y < invoiceSearch.y);
    assert.equal(await page.locator('#saveInvoice').getAttribute('form'), 'invoiceForm');
    assert.equal(saveInvoice.width, saveInvoice.height);
    assert.equal(await page.locator('#saveInvoice use').getAttribute('href'), '#icon-save');
    assert.equal(
      await page.locator('#applyInvoiceTemplate').getAttribute('aria-label'),
      '仕入先の番号テンプレートを適用',
    );
    assert.equal(await purchaseDetails.isVisible(), false);
    const supplierSearch = page.locator('#invoiceSupplierSearch');
    await supplierSearch.fill('Ｔ００１ テスト商事');
    assert.equal(await page.locator('#invoiceSupplierCount').innerText(), '1件一致');
    assert.equal(await page.locator('#invoiceSupplierOptions [role=option]').count(), 1);
    assert.equal(await page.locator('#invoiceSupplierOptions .supplier-code-unlinked').innerText(), 'T001');
    await supplierSearch.fill('T004');
    assert.equal(await page.locator('#invoiceSupplierOptions .supplier-code-unlinked').count(), 0);
    await supplierSearch.fill('T001');
    await supplierSearch.press('ArrowDown');
    await supplierSearch.press('Enter');
    assert.equal(await supplierSearch.inputValue(), 'T001 テスト商事');
    assert.equal(await page.locator('#invoiceSaveStatus').innerText(), '');
    await page.locator('#saveInvoice').click();
    assert.equal(await page.locator('#invoiceSaveStatus').innerText(), 'INVOICE番号を入力してください');
    assert.equal(await page.locator('#invoiceNumber').getAttribute('aria-invalid'), 'true');
    assert.equal(await page.locator('#invoiceNumber').evaluate((field) => field === document.activeElement), true);
    await supplierSearch.fill('テスト工業');
    assert.equal(await supplierSearch.evaluate((field) => field.validity.valid), false);
    await supplierSearch.press('Escape');
    assert.equal(await supplierSearch.inputValue(), 'T001 テスト商事');
    assert.equal(await page.locator('#invoiceForm [name=supplier_id]').inputValue(), String(suppliers[0].id));
    assert.equal(await purchaseDetails.evaluate((node) => node.open), true);
    assert.match(await page.locator('#invoicePurchaseAvailable').innerText(), /未紐付け仕入 1件/);
    await page.setViewportSize({ width: 640, height: 500 });
    const main = page.locator('main');
    await main.evaluate((node) => {
      node.scrollTop = 280;
    });
    const stickyTop = await page.locator('#saveInvoice').evaluate((node) => node.getBoundingClientRect().top);
    const mainTop = await main.evaluate((node) => node.getBoundingClientRect().top);
    const tabTop = await page.locator('#invoices .tabs').evaluate((node) => node.getBoundingClientRect().top);
    const heading = await page
      .locator('.invoice-heading')
      .evaluate((node) => node.getBoundingClientRect().top);
    assert((await page.locator('.invoice-heading').boundingBox()).height < 150);
    const scrolled = await main.evaluate((node) => node.scrollTop);
    assert(
      scrolled > 100 && heading >= mainTop && heading < mainTop + 18,
      JSON.stringify({ heading, mainTop, tabTop, stickyTop, scrolled }),
    );
    assert(
      tabTop >= heading && tabTop < heading + 65,
      JSON.stringify({ heading, mainTop, tabTop, stickyTop }),
    );
    assert(stickyTop > tabTop && stickyTop < mainTop + 125);
    await main.evaluate((node) => {
      node.scrollTop = 0;
    });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.locator('#chooseVisible').click();
    await sortColumn('#purchaseChoices', 'amount_jpy');
    assert.equal(await page.locator('#purchaseChoices input.purchaseChoice:checked').count(), 1);
    await purchaseDetails.locator('summary').click();
    assert.equal(await page.locator('#chosenSummary').isVisible(), true);
    const invoiceTotal = page.locator('#invoiceForm [name=total]');
    await invoiceTotal.fill('150.00');
    assert.match(await page.locator('#invoiceReferenceRate').innerText(), /60 円 \/ USD/);
    await invoiceTotal.fill('0');
    assert.equal(await page.locator('#invoiceReferenceRate').isVisible(), false);
    await invoiceTotal.fill('150.00');
    await page.locator('#invoiceForm [name=currency]').selectOption('JPY');
    assert.equal(await page.locator('#invoiceReferenceRate').isVisible(), false);
    assert.match(await page.locator('#chosenSummary').innerText(), /選択 1件/);

    await page.locator('[data-page="payments"]').click();
    assert.equal(await page.locator('#paymentAllocation').isVisible(), false);
    assert.equal(await page.locator('#advanceForm').isVisible(), false);
    await page.getByRole('button', { name: '前払・差額調整' }).click();
    assert.equal(await page.locator('#advanceForm').isVisible(), true);
    assert.equal(await page.locator('#adjustmentTable').isVisible(), true);
    await sortColumn('#adjustmentTable', 'amount_minor');
    await page.getByRole('button', { name: '決済履歴', exact: true }).click();
    assert.equal(await page.locator('#paymentTable').isVisible(), true);
    await sortColumn('#paymentTable', 'amount_minor');
    await page.locator('#voucherMonth').fill('2026-11');
    const [monthField, worksheetButton] = await Promise.all(
      ['#voucherMonth', '#openVoucher'].map((selector) => page.locator(selector).boundingBox()),
    );
    assert.equal(monthField.height, worksheetButton.height);
    assert.equal(monthField.y, worksheetButton.y);
    await page.locator('#openVoucher').click();
    await page.locator('#voucherDialog').waitFor({ state: 'visible' });
    const sheet = page.locator('#voucherSheet');
    await sheet.locator('table').waitFor();
    assert.match(await sheet.innerText(), /TEST-RETURN-USED/);
    assert.match(await sheet.innerText(), /80\.00 USD/);
    assert.match(await sheet.innerText(), /2026年11月　決済 3件/);
    const detail = page.locator('#voucherDetail');
    assert.equal(await detail.isChecked(), false);
    assert.doesNotMatch(await sheet.innerText(), /参考 150|分割決済/);
    assert.equal(await sheet.locator('th').count(), 6);
    assert.equal(await sheet.locator('th').nth(1).locator('button').getAttribute('data-sort-key'), 'supplier_code');
    await detail.check();
    assert.match(await sheet.innerText(), /参考 150 円 \/ USD/);
    assert.equal(await sheet.locator('table').first().locator('tbody tr').count(), 3);
    const ledger = sheet.locator('table').first();
    await sortColumn('#voucherSheet', 'purchase_jpy');
    assert.deepEqual(
      (await ledger.locator('th button').allTextContents())
        .slice(4, 6)
        .map((label) => label.replace(/ [↕↑↓]$/, '')),
      ['決済額', '仕入額（円）'],
    );
    const transferRow = ledger.locator('tbody tr').filter({ hasText: 'TEST-PARTIAL' });
    assert.equal(await transferRow.locator('td').nth(1).innerText(), 'T001');
    assert.equal(await transferRow.locator('td').nth(5).innerText(), '27,000 JPY');
    assert.equal(
      await transferRow
        .locator('td')
        .nth(3)
        .evaluate((cell) => getComputedStyle(cell).whiteSpace),
      'nowrap',
    );
    assert.equal(await sheet.locator('table').count(), 1);
    const day = transferRow.locator('td').first();
    assert.match(await day.innerText(), /^26日/);
    assert.equal(await day.evaluate((cell) => getComputedStyle(cell).whiteSpace), 'nowrap');
    assert.doesNotMatch(await sheet.innerText(), /手書き欄/);
    await page.evaluate(() => {
      window.print = () => {
        document.body.dataset.printInvoked = 'yes';
      };
    });
    await page.locator('#printVoucher').click();
    assert.equal(await page.locator('body').getAttribute('data-print-invoked'), 'yes');
    await page.emulateMedia({ media: 'print' });
    assert.equal(await page.locator('body > header').isVisible(), false);
    assert.equal(await page.locator('#printVoucher').isVisible(), false);
    assert.equal(await sheet.isVisible(), true);
    if (process.env.KAIKAKE_WORKSHEET_PDF) {
      await page.pdf({ path: process.env.KAIKAKE_WORKSHEET_PDF, preferCSSPageSize: true, tagged: true });
      await sheet
        .locator('table')
        .first()
        .locator('tbody')
        .evaluate((body) => {
          for (let index = 0; index < 90; index++) {
            const row = body.rows[0].cloneNode(true);
            row.cells[0].textContent = 'PRINT-ROW-' + index;
            body.append(row);
          }
        });
      await page.pdf({ path: process.env.KAIKAKE_WORKSHEET_PDF + '.long.pdf', preferCSSPageSize: true });
    }
    await page.emulateMedia({ media: 'screen' });
    await page.locator('#closeVoucher').click();
    for (const screen of ['workflow', 'dashboard', 'transfers']) {
      await page.locator(`[data-page="${screen}"]`).click();
      if (screen === 'transfers') await page.locator('#month').fill('2026-11');
      await page.locator(`#${screen}.active [data-voucher]:visible`).click();
      const previewMonth = page.locator('#voucherPreviewMonth');
      if (screen === 'transfers') assert.equal(await previewMonth.inputValue(), '2026-11');
      else await previewMonth.fill('2026-11');
      await sheet.locator('table').waitFor();
      assert.match(await sheet.innerText(), /2026年11月　決済 3件/);
      await page.locator('#closeVoucher').click();
    }
    await page.locator('#actualTab').click();
    await page.locator('#actualMonth').fill('2026-11');
    await page.locator('#actualPanel [data-voucher]').click();
    assert.equal(await page.locator('#voucherPreviewMonth').inputValue(), '2026-11');
    await sheet.locator('table').waitFor();
    await page.locator('#closeVoucher').click();
    await page.locator('[data-page="payments"]').click();
    await page.getByRole('button', { name: '新しい決済' }).click();
    const paymentSupplier = page.locator('#paymentSupplierSearch');
    await paymentSupplier.fill('Ｔ００１');
    await paymentSupplier.press('ArrowDown');
    await paymentSupplier.press('Enter');
    assert.equal(await paymentSupplier.inputValue(), 'T001 テスト商事');
    const [fields, allocations, submit] = await Promise.all(
      ['.payment-fields', '.payment-allocation', '#paymentForm button[type=submit]'].map((selector) =>
        page.locator(selector).boundingBox(),
      ),
    );
    assert(allocations.x > fields.x && Math.abs(allocations.y - fields.y) < 5);
    assert(submit.y + submit.height <= 720);
    const allocation = page.locator('#allocationChoices');
    await allocation.locator('.allocCheck').first().click();
    await allocation
      .locator('.allocCheck')
      .nth(2)
      .click({ modifiers: ['Shift'] });
    assert.match(await page.locator('#allocSummary').innerText(), /選択 3件/);
    await sortColumn('#allocationChoices', 'remaining_minor');
    assert.equal(await page.locator('#allocationChoices .allocCheck:checked').count(), 3);
    for (const width of [950, 640]) {
      await page.setViewportSize({ width, height: 720 });
      await page.locator('main').evaluate((node) => {
        node.scrollTop = 0;
      });
      const review = await page.locator('#reviewPayment').boundingBox();
      assert(review.y >= 0 && review.y + review.height <= 720);
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await paymentSupplier.fill('T002');
    assert.equal(await paymentSupplier.evaluate((field) => field.validity.valid), false);
    assert.match(await page.locator('#allocSummary').innerText(), /選択 3件/);
    await paymentSupplier.press('Escape');
    assert.equal(await paymentSupplier.inputValue(), 'T001 テスト商事');
    await page.locator('#paymentForm .filterbar input[type=search]').fill('no match');
    assert.match(await page.locator('#allocSummary').innerText(), /表示範囲外 3件/);
    const paymentReview = page.waitForEvent('dialog');
    const reviewClick = page.locator('#reviewPayment').click();
    const decision = await paymentReview;
    assert.match(decision.message(), /充当先 3件/);
    await decision.dismiss();
    await reviewClick;
    await page.locator('#allocClear').click();
    assert.match(await page.locator('#allocSummary').innerText(), /選択 0件/);
    await paymentSupplier.fill('T002');
    await page.getByRole('option', { name: 'T002 テスト工業' }).click();
    assert.equal(await page.locator('#paymentForm [name=currency]').inputValue(), 'JPY');

    await page.locator('[data-page="transfers"]').click();
    await page.locator('#actualTab').click();
    await page.locator('#actualMonth').fill('2026-11');
    await page.getByText('2件 ／', { exact: false }).waitFor();
    assert.match(await page.locator('#actualTable').textContent(), /編集済み/);
    await sortColumn('#actualTable', 'amount_minor');
    await page.locator('[data-page="supplier"]').click();
    const includesModules = await page.locator('script[type=module][src="/app.js"]').count();
    if (includesModules) {
      assert.equal(await page.locator('iframe').count(), 0);
      const route = await page.evaluate(async () => {
        const { Component } = await import('/ui/component.js');
        const notifications = [];
        const root = new Component(document, null, ({ source, type, detail }) => {
          notifications.push(type);
          source.handler(type, detail)?.(detail);
        });
        const parent = root.child('screen', document.body);
        const child = parent.child('table', document.body);
        const button = document.createElement('button');
        child.on(button, 'click', 'selectRow', () => notifications.push('handler'));
        button.click();
        return notifications;
      });
      assert.deepEqual(route, ['selectRow', 'handler']);
    }
    const frame = (await page.locator('iframe').count()) ? page.frameLocator('iframe') : page;
    assert.equal(await page.locator('#supplier .tabs button.active').innerText(), '仕入先一覧');
    await frame.locator('#list button').first().click();
    assert.match(await frame.locator('#editorTitle').innerText(), /T001/);
    await frame.locator('#form [name=message_prefix]').fill('CHECK ');
    await assertFloating(page.locator('#save'));
    await frame.locator('#save').click();
    await frame.getByText('保存しました', { exact: true }).waitFor();
    assert.equal((await api('suppliers')).find((row) => row.id === suppliers[0].id).message_prefix, 'CHECK');

    await Promise.all([
      page.waitForResponse((response) => response.url().includes('/api/transfers/history?month=2026-11')),
      page.locator('[data-page="transfers"]').click(),
    ]);
    await page.locator('#planTab').click();
    await page.locator('#month').fill('2027-01');
    const unpaid = page.locator('#transferTable tr').filter({ hasText: 'TEST-UNPAID' });
    assert.equal(await page.locator('#transferReview').isVisible(), false);
    await page.locator('#selectAllTransfers').click();
    assert.equal(await unpaid.locator('.transferCheck').isChecked(), false);
    assert.match(await page.locator('#transferExclusions').innerText(), /未照合/);
    await page.locator('#clearTransfers').click();
    await unpaid.locator('xpath=ancestor::tbody').locator('.groupCheck').click();
    assert.equal(await unpaid.locator('.transferCheck').isChecked(), false);
    await page.locator('#clearTransfers').click();
    page.once('dialog', d => d.accept());
    await unpaid.locator('input[type=checkbox]').check();
    assert.equal(await page.locator('#transferReview').isVisible(), true);
    assert.match(await page.locator('#transferSelectionSummary').innerText(), /選択 1件.*60\.00 USD/);
    const returnRow = page.locator('#transferTable tr').filter({ hasText: 'TEST-RETURN-OPEN' });
    await returnRow.locator('.transferCheck').check();
    await sortColumn('#transferTable', 'remaining_minor');
    assert.equal(await unpaid.locator('.transferCheck').isChecked(), true);
    assert.equal(await returnRow.locator('.transferCheck').isChecked(), true);
    assert(
      await page
        .locator('#transferTable tbody')
        .evaluateAll((groups) =>
          groups.every(
            (group) =>
              group.rows[0].classList.contains('transfer-group') &&
              group.rows[0].querySelector('input').dataset.ids.split(',').length === group.rows.length - 1,
          ),
        ),
    );
    assert.match(
      await page.locator('#transferSelectionSummary').innerText(),
      /選択 2件.*55\.00 USD.*返品含む/,
    );
    await returnRow.locator('.transferCheck').uncheck();
    for (const width of [950, 640]) {
      await page.setViewportSize({ width, height: 720 });
      await page.locator('main').evaluate((node) => {
        node.scrollTop = 0;
      });
      const review = await page.locator('#confirmTransfers').boundingBox();
      assert(review.y >= 0 && review.y + review.height <= 720);
      assert(await page.locator('#transferTable').evaluate((grid) => grid.scrollWidth === grid.clientWidth));
      const amount = await unpaid.locator('.transferAmount').boundingBox();
      assert(amount.x >= 0 && amount.x + amount.width <= width);
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    const draft = page.locator('#remittanceCards textarea');
    assert.equal(await draft.inputValue(), 'CHECK TEST-UNPAID(60)');
    await draft.fill('edited message for regression');
    await page.locator('#remittanceCards').getByRole('button', { name: '再生成' }).click();
    assert.equal(await draft.inputValue(), 'CHECK TEST-UNPAID(60)');
    await unpaid.locator('.transferAmount').fill('20.00');
    assert.equal(await draft.inputValue(), 'CHECK TEST-UNPAID(20)');
    await draft.fill('edited message for regression');
    await page.locator('#transferPaymentDate').fill('2027-01-10');
    const transferReview = page.waitForEvent('dialog');
    const confirmClick = page.locator('#confirmTransfers').click();
    const confirmation = await transferReview;
    assert.match(confirmation.message(), /通貨別合計/);
    await confirmation.accept();
    await confirmClick;
    await page
      .getByText(/送金確定: 1件/)
      .waitFor()
      .catch(async (error) => {
        throw new Error(String(error) + '\nStatus: ' + (await page.locator('#status').innerText()));
      });
    assert.equal(
      (await api('transfers/history?month=2027-01'))[0].remittance_message,
      'edited message for regression',
    );
    assert.equal(
      (await api('invoices')).find((row) => row.invoice_number === 'TEST-UNPAID').remaining_minor,
      4000,
    );

    await page.locator('#openFeedback').click();
    assert.equal(await page.locator('#feedbackForm [name=category]').inputValue(), '改善要望');
    await page.locator('#feedbackForm textarea').fill('Browser regression case');
    const [openedPreview] = await Promise.all([
      page.waitForEvent('popup'),
      page.getByRole('link', { name: '開発プレビュー（別タブ）' }).click(),
    ]);
    await openedPreview.waitForURL('**/ui-preview.html');
    await openedPreview.getByRole('heading', { name: '画面の表示確認' }).waitFor();
    await openedPreview.close();
    assert.equal(await page.locator('#feedbackDialog').isVisible(), true);
    assert.equal(await page.locator('#feedbackForm textarea').inputValue(), 'Browser regression case');
    await page.getByRole('button', { name: '要望を保存' }).click();
    await page.getByText('要望を保存しました').waitFor();
    await page.locator('#openFeedback').click();
    await page.locator('#feedbackHistory').click();
    await page.getByText('Browser regression case').waitFor();
    await page.locator('#feedbackList [data-sort-key=created_at]').click();
    assert.match(await page.locator('#feedbackList tbody tr').first().innerText(), /未対応要望/);
    await page.locator('#copyFeedback').click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copied, /Browser regression case/);
    assert.doesNotMatch(copied, /対応済み要望/);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#exportFeedback').click(),
    ]);
    assert.equal(download.suggestedFilename(), '要望.txt');
    await page.locator('#feedbackFilter').selectOption('done');
    assert.match(await page.locator('#feedbackList tbody').innerText(), /対応済み要望/);
    assert.doesNotMatch(await page.locator('#feedbackList tbody').innerText(), /Browser regression case/);
    await page.setViewportSize({ width: 390, height: 700 });
    await page.locator('[data-page="payments"]').click();
    assert(await page.evaluate(() => document.documentElement.scrollHeight === innerHeight));
    assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.locator('[data-page="workflow"]').click();
    assert.equal(await page.getByRole('heading', { name: '前払い', exact: true }).isVisible(), true);
    await page.getByRole('button', { name: '登録済みINVOICEに紐付け' }).click();
    const unlinkedInvoice = page.locator('#invoiceTable tr').filter({ hasText: 'TEST-UNPAID' });
    await unlinkedInvoice.getByText('未紐付け', { exact: true }).waitFor();
    const advanceRow = page.locator('#invoiceTable tr').filter({ hasText: 'TEST-ADVANCE' });
    await sortColumn('#invoiceTable', 'purchase_count');
    assert.equal(await advanceRow.locator('td').nth(3).innerText(), '1件');
    await page.goBack();
    await page.locator('#workflow.active').waitFor();
    await page.goForward();
    await page.locator('#invoices.active').waitFor();
    assert.equal(await page.locator('#invoices .tabs button.active').innerText(), '登録済みINVOICE');

    await page.locator(`.linkInvoicePurchases[data-id="${advanceInvoice.id}"]`).click();
    assert.match(await page.locator('#invoiceArrivalTitle').innerText(), /TEST-ADVANCE/);
    assert.equal(await page.locator('#invoiceEditPanel').isVisible(), false);
    await page.getByRole('checkbox', { name: 'CHECK-ARRIVAL 枝番1' }).check();
    await sortColumn('#invoiceArrivalChoices', 'amount_jpy');
    assert.equal(await page.getByRole('checkbox', { name: 'CHECK-ARRIVAL 枝番1' }).isChecked(), true);
    await page.locator('#pendingArrival').check();
    await page.locator('#linkArrival').click();
    await page.getByText('仕入明細 1件を紐付けました').waitFor();
    assert.equal(await advanceRow.locator('td').nth(3).innerText(), '2件');
    await page.locator('#stageButtons [data-stage=partial]').click();
    await advanceRow.locator('.partial').waitFor();
    await advanceRow.locator('.linkInvoicePurchases').click();
    await page.locator('#pendingArrival').uncheck();
    await page.locator('#linkArrival').click();
    await page.getByText('入荷状況を更新しました').waitFor();
    await page.locator('#stageButtons [data-stage=""]').click();
    await advanceRow.locator('.review').waitFor();
    await page.getByRole('button', { name: '新しいINVOICE', exact: true }).click();
    await page.goBack();
    await page.locator('#invoices .tabs button.active').filter({ hasText: '登録済みINVOICE' }).waitFor();
    await page.goForward();
    await page.locator('#invoices .tabs button.active').filter({ hasText: '新しいINVOICE' }).waitFor();
    await page.reload();
    await page.locator('#invoices.active .tabs button.active').filter({ hasText: '新しいINVOICE' }).waitFor();

    assert.equal(
      (await api('purchases')).find((row) => row.id === arrival.ids[0]).invoice_id,
      advanceInvoice.id,
    );
    assert.equal(
      (await api('invoices')).find((row) => row.id === advanceInvoice.id).remaining_minor,
      originalBalance,
    );
    assert.deepEqual(
      (await api('payments')).find((row) => row.id === beforeAdvancePayment.id),
      beforeAdvancePayment,
    );
    await page.locator('[data-page="dashboard"]').click();
    assert.equal(await page.locator('#summary [data-voucher]').isVisible(), true);
    const [tasks, schedule] = await Promise.all(
      ['#dashTasks', '#summary'].map((selector) => page.locator(selector).boundingBox()),
    );
    assert(tasks.y < schedule.y);
    await page.locator('#dashLinks').getByRole('button', { name: /未充当前払/ }).click();
    await page.locator('#payments.active .tabs [aria-pressed=true]').filter({ hasText: '前払・差額調整' }).waitFor();
    await page.locator('[data-page="dashboard"]').click();
    await page.getByRole('button', { name: /未紐付け仕入.*INVOICEへ/ }).click();
    await page.locator('#invoices.active .tabs button.active').filter({ hasText: '新しいINVOICE' }).waitFor();

    await page.locator('[data-page="workflow"]').click();
    await page
      .locator('[aria-labelledby=advanceFlowTitle] [data-method=advance][data-flow=invoices]')
      .click();
    await supplierSearch.fill('T001');
    await page.getByRole('option', { name: 'T001 テスト商事', exact: true }).click();
    assert.equal(await page.locator('#invoiceForm [name=settlement_method]').inputValue(), 'advance');
    await page.locator('#invoiceNumber').fill('');
    await page.locator('#temporaryNumber').click();
    assert.match(await page.locator('#invoiceNumber').inputValue(), /^仮-/);
    await page.locator('[data-page="workflow"]').click();
    await page.getByRole('button', { name: '前払を登録' }).click();
    assert.equal(await page.locator('#paymentForm [name=method]').inputValue(), 'advance');

    // Follow the normal workflow from a new purchase through a bank transfer.
    await page.locator('[data-page="workflow"]').click();
    const regular = page.locator('[aria-labelledby=regularFlowTitle]');
    assert.equal(await regular.getByRole('button', { name: '決済履歴を確認' }).isVisible(), true);
    assert.equal(await regular.getByRole('button', { name: '月別転記用紙' }).isVisible(), true);
    await regular.getByRole('button', { name: '仕入を取り込む' }).click();
    await page.locator('#paste').fill('T001\tFLOW-PURCHASE\t2025-07-15\t1500');
    await assertFloating(page.locator('#import'));
    await page.locator('#import').click();
    await page.getByText('1件登録しました', { exact: true }).waitFor();
    await page.locator('[data-page="workflow"]').click();
    await regular.getByRole('button', { name: 'INVOICEを登録' }).click();
    const invoiceForm = page.locator('#invoiceForm');
    await supplierSearch.fill('T001');
    await supplierSearch.press('Enter');
    await invoiceForm.locator('[name=settlement_method]').selectOption('transfer');
    await invoiceForm.locator('[name=invoice_number]').fill('FLOW-INVOICE');
    await invoiceForm.locator('[name=invoice_date]').fill('2025-07-15');
    await invoiceForm.locator('[name=total]').fill('10.00');
    await page.locator('#invoicePurchaseDetails select[aria-label="期間"]').selectOption('all');
    await page.locator('#purchaseChoices tr').filter({ hasText: 'FLOW-PURCHASE' }).locator('input').check();
    await page.locator('#saveInvoice').click();
    await page
      .locator('#invoiceSaveStatus')
      .getByText(/INVOICE #.*登録しました/)
      .waitFor();
    const flowInvoice = (await api('invoices')).find((row) => row.invoice_number === 'FLOW-INVOICE');
    assert.equal(flowInvoice.purchase_count, 1);
    await page.locator('[data-page="workflow"]').click();
    await regular.getByRole('button', { name: '月次送金を確認' }).click();
    await page.locator('#month').fill(flowInvoice.due_date.slice(0, 7));
    await page
      .locator('#transferTable tr')
      .filter({ hasText: 'FLOW-INVOICE' })
      .locator('.transferCheck')
      .check();
    await page.locator('#transferPaymentDate').fill(flowInvoice.due_date);
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#confirmTransfers').click();
    await page.getByText(/送金確定: 1件/).waitFor();
    assert.equal((await api('invoices')).find((row) => row.id === flowInvoice.id).remaining_minor, 0);
    const chargeTarget = await api('invoices', {
      supplier_id: advanceInvoice.supplier_id,
      invoice_number: 'CHECK-ADVANCE-TARGET',
      invoice_date: '2026-11-15',
      total: '100',
      settlement_method: 'advance',
      due_date: '2026-11-20',
    });
    await page.locator('[data-page="payments"]').click();
    await page.getByRole('button', { name: '前払・差額調整' }).click();
    const advanceSearch = page.locator('#advancePaymentSearch');
    await advanceSearch.fill('T002');
    await advanceSearch.press('Enter');
    const advanceTargetSearch = page.locator('#advanceInvoiceSearch');
    const advanceAction = page.locator('#advanceForm [name=action]');
    const expenseReason = page.locator('#advanceForm [name=reason]');
    assert.match(await page.locator('#advanceBalance').innerText(), /未充当残高 .+/);
    assert.equal(await expenseReason.isVisible(), false);
    await advanceAction.selectOption('expense');
    assert.equal(await advanceTargetSearch.isVisible(), false);
    assert.equal(await expenseReason.isVisible(), true);
    assert.equal(await expenseReason.evaluate((field) => field.required && !field.disabled), true);
    await advanceAction.selectOption('allocation');
    assert.equal(await expenseReason.isDisabled(), true);
    await advanceTargetSearch.fill('CHECK-ADVANCE-TARGET');
    await advanceTargetSearch.press('Enter');
    assert.equal(await page.locator('#advanceForm [name=invoice_id]').inputValue(), String(chargeTarget.id));
    await page.locator('#advanceForm [name=amount]').fill('1');
    await page.locator('#advanceForm [name=allocation_date]').fill('2026-11-16');
    await page.getByRole('button', { name: '追加処理', exact: true }).click();
    await page.getByText(/追加処理 #.*登録しました/).waitFor();
    assert.equal((await api('invoices')).find((row) => row.id === chargeTarget.id).remaining_minor, 99);

    // Pay the remaining advance directly, then track outstanding purchases.
    const quick = await browser.newPage();
    quick.setDefaultTimeout(6000);
    quick.on('pageerror', e => issues.push(e.message));
    await quick.goto(base);
    const targetRow = quick.locator('#invoiceTable tr').filter({ hasText: 'CHECK-ADVANCE-TARGET' });
    await quick.locator('#stageButtons [data-stage=payable]').click();
    await targetRow.locator('.recordPayment').click();
    await quick.locator('#payments.active').waitFor();
    assert.equal(await quick.locator('#paymentForm [name=method]').inputValue(), 'advance');
    assert.equal(await quick.locator('#paymentForm [name=amount]').inputValue(), '99');
    assert.equal(await quick.locator('.allocCheck:checked').count(), 1);
    quick.once('dialog', dialog => dialog.accept());
    await quick.locator('#reviewPayment').click();
    await quick.getByText(/決済 #.*登録しました/).waitFor();
    await quick.locator('[data-page=invoices]').click();
    await quick.locator('#stageButtons [data-stage=""]').click();
    await targetRow.getByText('決済済').waitFor();
    assert.match(await targetRow.locator('.progressLabel').innerText(), /仕入待ち|照合待ち/);
    await quick.close();

    const preview = await browser.newPage();
    const previewApiCalls = [];
    preview.on('request', (request) => {
      const pathname = new URL(request.url()).pathname;
      if (pathname.startsWith('/api/')) previewApiCalls.push(pathname);
    });
    await preview.addInitScript(() => {
      // Use a fixture video frame in headless Chromium. The native tab picker is interactive.
      navigator.mediaDevices.getDisplayMedia = async () => {
        const source = document.createElement('canvas');
        source.width = 640;
        source.height = 480;
        const context = source.getContext('2d');
        context.fillStyle = '#e5efff';
        context.fillRect(0, 0, source.width, source.height);
        const stream = source.captureStream();
        context.fillRect(0, 0, source.width, source.height);
        window.previewCaptureStream = stream;
        return stream;
      };
    });
    await preview.goto(base + '/ui-preview.html');
    const specimen = preview.frameLocator('#previewFrame');
    const previewStatus = preview.locator('#previewStatus');
    await previewStatus.getByText(/950 px.*タブ.*主ボタン/).waitFor();
    assert.equal(await specimen.locator('#invoiceNumber').inputValue(), 'DEMO-INV-202701-001');
    await preview.locator('#previewState').selectOption('invalid');
    await specimen.locator('#invoiceNumber[aria-invalid=true]').waitFor();
    await specimen.getByText('INVOICE番号を入力してください').waitFor();
    await preview.locator('#previewWidth').selectOption('640');
    await previewStatus.getByText(/640 px/).waitFor();
    await preview.locator('#previewScreen').selectOption('transfers');
    await preview.locator('#previewState').selectOption('selected');
    await specimen.locator('#transferReview').waitFor();
    assert.equal(await specimen.locator('.transferCheck').first().isChecked(), true);
    await previewStatus.getByText(/640 px.*画面内に収まっています.*主ボタン/).waitFor();
    await preview.locator('#previewState').selectOption('empty');
    await specimen.getByText('この月の送金予定はありません').waitFor();
    await preview.locator('#capturePreview').click();
    await preview.locator('#captureEditor[open]').waitFor();
    const screenshot = preview.locator('#captureCanvas');
    const cropped = await screenshot.evaluate((canvas) => ({ width: canvas.width, height: canvas.height }));
    assert(cropped.width > 0 && cropped.width < 640);
    assert(cropped.height > 0 && cropped.height < 480);
    const box = await screenshot.boundingBox();
    await preview.mouse.move(box.x + 30, box.y + 30);
    await preview.mouse.down();
    await preview.mouse.move(box.x + 100, box.y + 60, { steps: 5 });
    await preview.mouse.up();
    assert.equal(await preview.locator('#captureUndo').isEnabled(), true);
    const painted = await screenshot.evaluate((canvas) => {
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels.some((byte, index) => index % 4 === 0 && byte === 180 && pixels[index + 1] === 35);
    });
    assert.equal(painted, true);
    await preview.locator('#captureNote').fill('ここで迷った');
    await preview.locator('#captureAddNote').click();
    assert((await screenshot.evaluate((canvas) => canvas.height)) > cropped.height);
    await preview.locator('#captureUndo').click();
    assert.equal(await screenshot.evaluate((canvas) => canvas.height), cropped.height);
    const screenshotDownload = preview.waitForEvent('download');
    await preview.locator('#captureSave').click();
    assert.match((await screenshotDownload).suggestedFilename(), /^ui-preview-transfers-640px-empty\.png$/);
    assert.equal(await preview.evaluate(() => window.previewCaptureStream.getTracks()[0].readyState), 'ended');
    assert.deepEqual(previewApiCalls, []);
    await preview.close();
    await api('invoices', {
      supplier_id:suppliers[0].id, invoice_number:'JPY-ENTRY', invoice_date:'2029-01-01',
      settlement_method:'advance', due_date:'2029-01-02', total:'20',
    });
    const entry = await browser.newPage();
    entry.setDefaultTimeout(7000);
    await entry.goto(base);
    await entry.locator('#invoiceTable tr').filter({hasText:'JPY-ENTRY'}).locator('.recordPayment').click();
    await entry.locator('[name=advance_jpy]').fill('3,000');
    entry.once('dialog', d => d.accept());
    await entry.locator('#reviewPayment').click();
    await entry.getByText(/決済 #.*登録しました/).waitFor();
    assert((await api('payments')).some(p => p.advance_jpy === 3000 && p.amount_minor === 2000));
    await entry.close();
    const batchItems = [];
    for (const number of ['BATCH-A','BATCH-B']) {
      const inv = await api('invoices', {
        supplier_id:suppliers[0].id, invoice_number:number, invoice_date:'2029-02-01',
        settlement_method:'advance', due_date:'2029-02-02', total:'50',
      });
      batchItems.push({invoice_id:inv.id});
    }
    const batch = await api('transfers/confirm', {
      payment_date:'2029-02-02',items:batchItems,advance_yen:{[suppliers[0].id]:15000},
    });
    const linked = await api('purchases/import', {text:'T001\tSPLIT-YEN\t2029-02-10\t7500'});
    await api('invoices/'+batchItems[0].invoice_id+'/purchases',{purchase_ids:linked.ids});
    const split = await api('payments/worksheet?include=arrivals&month=2029-02');
    assert.equal(split.payments.find(p => p.id === batch.payments[0].payment_id).advance_jpy,15000);
    assert.equal(split.arrivals[0].prepaid_jpy,null);
    assert.equal(split.arrivals[0].needs_split,1);
    const order = await api('purchases/import', { text: 'T002\tPRICE-CHANGE\t2028-05-12\t152000' });
    const prepaid = await api('invoices', {
      supplier_id: advanceInvoice.supplier_id, invoice_number: 'EARLY-PAY',
      settlement_method: 'advance', invoice_date: '2028-04-01', due_date: '2028-04-10',
      total: '152000', purchase_ids: order.ids,
    });
    const addAdvance = (payment_date, amount) => api('payments', {
      supplier_id: advanceInvoice.supplier_id, method: 'advance', payment_date, amount,
      allocations: [{ invoice_id: prepaid.id, amount }],
    });
    const firstAdvance = await addAdvance('2028-04-10', '100000');
    await addAdvance('2028-04-20', '50000');
    const may = () => api('payments/worksheet?include=arrivals&month=2028-05');
    assert.equal((await may()).payments.length, 0);
    assert.deepEqual((await may()).arrivals.map(x => x.prepaid_minor), [150000]);
    await page.locator('[data-page="dashboard"]').click();
    await page.locator('#dashboard [data-voucher]:visible').first().click();
    await page.locator('#voucherPreviewMonth').fill('2028-05');
    await detail.uncheck();
    await sheet.getByText('前払振替候補', { exact: false }).waitFor();
    assert.equal(await sheet.locator('tbody td').nth(1).innerText(), 'T002');
    assert.match(await sheet.innerText(), /差額 2,000 JPY/);
    assert.equal(await page.locator('#printVoucher').isEnabled(), true);
    const usdPurchase = await api('purchases/import', {text:'T001\tUSD-YEN\t2028-07-10\t152000'});
    const usdInvoice = await api('invoices', {
      supplier_id:suppliers[0].id, invoice_number:'USD-BOOKED', invoice_date:'2028-06-10',
      settlement_method:'advance', due_date:'2028-06-11', total:'1000', purchase_ids:usdPurchase.ids,
    });
    const usdPayment = await api('payments', {
      method:'advance',supplier_id:suppliers[0].id, payment_date:'2028-06-11',
      amount:'1000',advance_jpy:'150,000',allocations:[{invoice_id:usdInvoice.id,amount:'1000'}],
    });
    await page.locator('#voucherPreviewMonth').fill('2028-07');
    await sheet.getByText('USD-BOOKED').waitFor();
    assert.match(await sheet.innerText(), /150,000 JPY/);
    assert.match(await sheet.innerText(), /差額 2,000 JPY/);
    await sheet.locator('.voucher-mark.open').click();
    await sheet.locator('.voucher-mark.posted').waitFor();
    await page.locator('#postingFilter').selectOption('open');
    assert.equal(await sheet.locator('tbody tr').count(),0);
    await page.locator('#postingFilter').selectOption('');
    await api('payments/'+usdPayment.id+'/advance-yen',{advance_jpy:'151000'});
    await page.locator('#voucherPreviewMonth').fill('2028-06');
    await sheet.locator('.voucher-mark.open').first().waitFor();
    await page.locator('#voucherPreviewMonth').fill('2028-07');
    await sheet.locator('.voucher-mark.changed').waitFor();
    await detail.check();
    assert.match(await sheet.innerText(), /転記時.*150,000 JPY/);
    await sheet.locator('.distribute').click();
    await page.locator('#distributionLines input').fill('149000');
    assert.match(await page.locator('#distributionTotals').innerText(),/残り 2,000 JPY/);
    await page.locator('#distributionForm button[type=submit]').click();
    await sheet.getByText(/差額 3,000 JPY/).waitFor();
    assert.equal((await api('payments/worksheet?include=arrivals&month=2028-07')).arrivals[0].prepaid_jpy,151000);
    await page.locator('#closeVoucher').click();
    await addAdvance('2028-05-12', '1000');
    assert.equal((await may()).arrivals[0].prepaid_minor, 150000);
    await addAdvance('2028-05-11', '1000');
    assert.equal((await may()).arrivals[0].prepaid_minor, 151000);
    await api('payments/' + firstAdvance.id + '/cancel', { reason: '取消確認' });
    assert.equal((await may()).arrivals[0].prepaid_minor, 51000);
    const later = await api('purchases/import', { text: 'T002\tSECOND\t2028-06-02\t200' });
    await api('invoices/' + prepaid.id + '/purchases', { purchase_ids: later.ids });
    assert.equal((await may()).arrivals[0].line_count, 2);
    const june = await api('payments/worksheet?include=arrivals&month=2028-06');
    assert.deepEqual(june.arrivals.map(x => x.amount_jpy), [200]);
    assert.equal(june.payments.find(p => p.id === usdPayment.id).advance_jpy,151000);

    await checkSettlement(api,advanceInvoice.supplier_id);
    await page.locator('[data-page="backup"]').click();
    assert.equal(await page.locator('#backup > .panel').first().locator('#shutdownApp').isVisible(), true);
    assert.equal((await fetch(base + '/api/shutdown', { method: 'POST' })).status, 403);
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.locator('#shutdownApp').click();
    assert.equal((await fetch(base + '/api/backups')).status, 200);
    const shutdown = once(server, 'exit');
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#shutdownApp').click();
    await page
      .locator('#shutdownStatus')
      .getByText(/アプリを終了しました/)
      .waitFor();
    assert.deepEqual(await shutdown, [0, null]);
    assert.deepEqual(issues, []);
    console.log('Browser selection, filtering, remittance history and suppliers passed');
  }
} finally {
  await browser?.close();
  if (server && server.exitCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
  rmSync(temp, { recursive: true, force: true });
}
