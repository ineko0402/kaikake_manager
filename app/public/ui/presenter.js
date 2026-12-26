import { stages, reviewReason } from './workflow.js';

function invoiceActions(i) {
  const partial = i.stage === 'partial';
  const link = partial ? '追加入荷・完了' : i.stage === 'review' && reviewReason(i) === '仕入差額あり' ? '差額を確認'
    : i.stage === 'match' ? '照合する' : i.purchase_count ? '仕入を追加' : '仕入を探す';
  const pay = i.stage === 'payable' || (partial && i.settlement_method === 'advance' && i.remaining_minor > 0)
    ? '<button class="action recordPayment" data-id="' + i.id + '">支払を記録</button>' : '';
  return pay + '<button class="linkInvoicePurchases ' + (i.stage === 'match' ? 'action' : '') +
    '" data-id="' + i.id + '">' + link + '</button>';
}

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
function table(headers, rows, sortKeys = [], grouped = false) {
  return (
    '<table><thead><tr>' +
    headers
      .map((label, index) => {
        const key = sortKeys[index];
        return key
          ? `<th scope="col"><button type="button" class="column-sort" data-sort-key="${key}">${esc(label)} <span aria-hidden="true">↕</span></button></th>`
          : `<th scope="col">${esc(label)}</th>`;
      })
      .join('') +
    '</tr></thead>' +
    (grouped
      ? rows.map((group) => '<tbody>' + group + '</tbody>').join('')
      : '<tbody>' + rows.join('') + '</tbody>') +
    '</table>'
  );
}
function td(...vals) {
  return '<tr>' + vals.map((x) => '<td>' + esc(x) + '</td>').join('') + '</tr>';
}
function money(n, c) {
  return (
    (Number(n) / (c === 'JPY' ? 1 : 100)).toLocaleString('ja-JP', {
      minimumFractionDigits: c === 'JPY' ? 0 : 2,
      maximumFractionDigits: c === 'JPY' ? 0 : 2,
    }) +
    ' ' +
    c
  );
}
function minorText(n, c) {
  if (n == null) return '';
  return c === 'JPY' ? String(n) : (n / 100).toFixed(2);
}

export { esc, table, td, money, minorText };

export function purchaseTable(rows) {
  return table(
    ['ID', '仕入先', '発注番号', '枝番', '仕入日', '金額', 'INVOICE', '操作'],
    rows.map(
      (p) =>
        `<tr><td>${p.id}</td><td>${esc(p.supplier_code)}</td><td>${esc(p.order_number)}</td><td>${p.branch_number}</td><td>${p.purchase_date}</td><td>${money(p.amount_jpy, 'JPY')}</td><td>${esc(p.invoice_number || '未紐付け')}</td><td><button class="editPurchase" data-id="${p.id}">編集</button>${!p.invoice_id ? `<button class="cancelPurchase" data-id="${p.id}">取消</button>` : ''}</td></tr>`,
    ),
    ['id', 'supplier_code', 'order_number', 'branch_number', 'purchase_date', 'amount_jpy', 'invoice_number'],
  );
}

export function invoiceTable(rows) {
  return table(
    ['ID', '仕入先', '番号', '仕入', '請求日', '総額', '残高', '予定日', '進捗・操作'],
    rows.map(
      (i) =>
        `<tr><td>${i.id}</td><td><span${i.has_unlinked_purchases ? ' class="supplier-code-unlinked" title="未紐付け仕入あり"' : ''}>${esc(i.supplier_code)}</span> ${esc(i.supplier_name)}</td><td>${esc(i.invoice_number)}<small class="subtext">${({transfer:'通常',advance:'前払',offset:'相殺'})[i.settlement_method]}</small></td><td>${i.usage_class !== 'purchase' ? (i.usage_class === 'undetermined' ? '用途未確定' : '対象外') : i.purchase_count ? `${i.purchase_count}件` : '<strong class="pill">未紐付け</strong>'}</td><td>${i.invoice_date}</td><td>${money(i.total_minor, i.currency)}${i.difference_reason ? '<small class="subtext">' + esc(i.difference_reason) + '</small>' : ''}</td><td>${i.remaining_minor ? money(i.remaining_minor, i.currency) : '決済済'}</td><td>${i.due_date || '未設定'}</td><td><div class="row-tools"><div class="row-state"><strong class="progressLabel ${i.stage}">${stages[i.stage]}</strong>${i.stage === 'review' ? '<small class="subtext">' + reviewReason(i) + '</small>' : ''}${i.stage === 'partial' && reviewReason(i) === '仕入差額あり' ? '<small class="subtext">仕入差額あり</small>' : ''}</div>${invoiceActions(i)}<button class="editInvoice line-button" aria-label="編集" title="編集" data-id="${i.id}"><svg class="line-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-edit"/></svg></button><button class="cancelInvoice line-button" aria-label="取消" title="取消" data-id="${i.id}"><svg class="line-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-cancel"/></svg></button></div></td></tr>`,
    ),
    [
      'id',
      'supplier_name',
      'invoice_number',
      'purchase_count',
      'invoice_date',
      'total_minor',
      'remaining_minor',
      'due_date',
    ],
  );
}

export function paymentTable(rows) {
  return table(
    ['ID', '仕入先', '方法', '決済日', '金額', '未充当', '状態', '操作'],
    rows.map(
      (p) =>
        `<tr><td>${p.id}</td><td>${esc(p.supplier_name)}</td><td>${esc(p.method)}</td><td>${p.payment_date}</td><td>${money(p.amount_minor, p.currency)}${p.advance_jpy ? '<small class="subtext">' + money(p.advance_jpy,'JPY') + '</small>' : ''}</td><td>${money(p.remaining_minor, p.currency)}</td><td>${p.status}</td><td>${p.status === 'active' ? `${p.method === 'advance' && p.currency !== 'JPY' ? `<button class="editYen" data-id="${p.id}">${p.advance_jpy ? '円額変更' : '円額登録'}</button>` : ''}${p.method === 'advance' && (p.currency === 'JPY' || p.advance_jpy) ? `<button class="distribute" data-id="${p.id}">円額配分</button>` : ''}<button class="cancelPayment"  data-id="${p.id}">取消</button>` : ''}</td></tr>`,
    ),
    ['id', 'supplier_name', 'method', 'payment_date', 'amount_minor', 'remaining_minor', 'status'],
  );
}

export function adjustmentTable(rows) {
  return table(
    ['ID', 'INVOICE', '調整額', '理由', '状態', '操作'],
    rows.map(
      (a) =>
        `<tr><td>${a.id}</td><td>${esc(a.invoice_number)}</td><td>${money(a.amount_minor, a.currency)}</td><td>${esc(a.reason)}</td><td>${esc(a.status)}</td><td>${a.status === 'active' ? `<button class="cancelAdjustment" data-id="${a.id}">取消</button>` : ''}</td></tr>`,
    ),
    ['id', 'invoice_number', 'amount_minor', 'reason', 'status'],
  );
}

export function dashboardTable(rows) {
  return table(
    ['ID', '仕入先', '番号', '支払予定日', '残高'],
    rows.map((i) =>
      td(i.id, i.supplier_name, i.invoice_number, i.due_date, money(i.remaining_minor, i.currency)),
    ),
    ['id', 'supplier_name', 'invoice_number', 'due_date', 'remaining_minor'],
  );
}

export function feedbackTable(rows) {
  return table(
    ['日時', '分類', '画面', '内容', '版', '対応'],
    rows.map(
      (x) =>
        `<tr><td>${esc(x.created_at)}</td><td>${esc(x.category)}</td><td>${esc(x.page)}</td><td class="preserve-lines">${esc(x.content)}</td><td>${esc(x.version)}</td><td><input type="checkbox" data-feedback="${x.id}" ${x.done ? 'checked' : ''}></td></tr>`,
    ),
    ['created_at', 'category', 'page', 'content', 'version', 'done'],
  );
}

export function transferTable(rows) {
  let groups = new Map();
  for (const x of rows) {
    const key = JSON.stringify([x.payee_name, x.bank_beneficiary_code || '', x.currency]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(x);
  }
  const sections = [];
  for (const [key, items] of groups) {
    const [payee, bank, currency] = JSON.parse(key);
    const total = items.reduce((n, x) => n + x.remaining_minor, 0);
    let html = `<tr class="transfer-group" data-currency="${esc(currency)}"><td><input type="checkbox" class="groupCheck" data-ids="${items.map((x) => x.id).join(',')}"></td><td data-sort-value="${esc(payee)}"><strong>${esc(payee)}</strong></td><td data-sort-value="${esc(bank)}">${esc(bank)}</td><td data-sort-value="${esc(currency)}">${esc(currency)}</td><td data-sort-value="${total}">${money(total, currency)}</td></tr>`;
    for (const i of items)
      html += `<tr data-currency="${esc(i.currency)}"><td><input type="checkbox" class="transferCheck" data-id="${i.id}"></td><td data-sort-value="${esc(i.invoice_number)}">${esc(i.invoice_number)}${i.needsReview ? ` <strong class="progressLabel review">${esc(i.needsReview)}</strong>` : ''}</td><td data-sort-value="${esc(i.supplier_name)}">${esc(i.supplier_name)}</td><td data-sort-value="${esc(i.due_date)}">${i.due_date || '未設定'}</td><td data-sort-value="${i.remaining_minor}">${money(i.remaining_minor, i.currency)} <input class="transferAmount compact transfer-amount-input" data-id="${i.id}" aria-label="${esc(i.invoice_number)}の送金額" placeholder="全額（変更可）"></td></tr>`;
    sections.push(html);
  }
  return table(
    ['選択', '支払先・INVOICE', '受取人コード／仕入先', '通貨／予定日', '残高'],
    sections,
    [null, 'payee_name', 'bank_beneficiary_code', 'currency', 'remaining_minor'],
    true,
  );
}

export function transferHistory(actualRows) {
  const totals = new Map();
  for (const r of actualRows) totals.set(r.currency, (totals.get(r.currency) || 0) + r.amount_minor);
  const text = actualRows.length + '件 ／ ' + [...totals].map(([c, n]) => money(n, c)).join(' ／ ');
  const html = actualRows.length
    ? table(
        ['送金日', '支払先', '仕入先', '区分', '通貨', '送金額', 'INVOICE明細', '送金メッセージ'],
        actualRows.map(
          (r) =>
            `<tr><td>${esc(r.payment_date)}</td><td>${esc(r.payee_name)}</td><td>${esc(r.supplier_name)}</td><td>${r.method === 'advance' ? '前払' : '通常送金'}</td><td>${esc(r.currency)}</td><td>${money(r.amount_minor, r.currency)}</td><td><details><summary>${r.allocations.length}件</summary>${r.allocations.map((a) => `<div>${esc(a.invoice_number)}：${money(a.amount_minor, r.currency)}</div>`).join('') || '未充当'}</details></td><td>${r.remittance_message == null ? '未記録' : `<details><summary>表示</summary><pre class="preserve-lines">${esc(r.remittance_message)}</pre></details>`}</td></tr>`,
        ),
        [
          'payment_date',
          'payee_name',
          'supplier_name',
          'method',
          'currency',
          'amount_minor',
          'allocation_count',
          'remittance_message',
        ],
      )
    : '対象月の送金実績はありません。';
  return {
    actualTotals: { text },
    actualTable: { html },
    copyActual: { disabled: !actualRows.length },
  };
}

export function invoiceReferenceRate(yen, totalMinor, currency) {
  if (
    currency === 'JPY' ||
    !Number.isSafeInteger(yen) ||
    !Number.isSafeInteger(totalMinor) ||
    !yen ||
    !totalMinor ||
    Math.sign(yen) !== Math.sign(totalMinor)
  )
    return '';
  const rate = yen / (totalMinor / 100);
  return new Intl.NumberFormat('ja-JP', { maximumSignificantDigits: 8 }).format(rate) + ' 円 / ' + currency;
}
