import { tableSort } from './sorting.js';
import { api } from './api.js';
import { esc, invoiceReferenceRate, money, table } from './presenter.js';

function presentArrivals(arrivals, detailed) {
  if (!arrivals.length) return '';
  const rows = arrivals.map(row => {
    const single = row.line_count === 1;
    const foreign = row.currency !== 'JPY';
    const yen = foreign ? row.prepaid_jpy : row.prepaid_minor;
    const difference = single && yen != null ? row.amount_jpy - yen : null;
    const prepaid = money(row.prepaid_minor, row.currency) +
      (foreign && yen != null ? '<small class="voucher-rate">' + money(yen, 'JPY') + '</small>' : '');
    const check = !single ? '複数明細・配分確認'
      : foreign && row.needs_split ? '円額配分を確認'
      : difference ? '差額 ' + money(difference, 'JPY')
      : row.prepaid_minor !== row.total_minor ? '充当額を確認'
      : difference == null ? '前払円額を確認' : '差額なし';
    if (!detailed) {
      const warning = !single ? '配分確認' : difference === 0 && row.prepaid_minor === row.total_minor ? '' : check;
      return `<tr><td>${Number(row.purchase_date.slice(-2))}日</td>
        <td>${esc(row.supplier_code)}</td><td>${esc(row.supplier_name)}<small class="voucher-rate">${esc(row.invoice_number)}</small></td>
        <td class="voucher-amount">${money(row.amount_jpy, 'JPY')}</td>
        <td class="voucher-amount">${single ? prepaid : '—'}</td>
        <td class="voucher-alert">${warning}</td></tr>`;
    }
    const dates = row.payment_dates.split(',').sort().map(esc).join('<br>');
    return `<tr>
      <td>${Number(row.purchase_date.slice(-2))}日</td>
      <td>${esc(row.supplier_code)}</td><td>${esc(row.supplier_name)}<br>${esc(row.invoice_number)}</td>
      <td>${esc(row.order_number)}（枝番${row.branch_number}）</td>
      <td class="voucher-nowrap">${dates}</td>
      <td class="voucher-amount">${money(row.amount_jpy, 'JPY')}</td>
      <td>${single ? prepaid : '配分未確定'}<br>${check}</td>
    </tr>`;
  });
  if (!detailed) return `<h3>前払振替候補　${arrivals.length}件</h3>
    <p>借方　買掛金　／　貸方　前払金</p>
    ${table(['仕入日', 'コード', '仕入先', '仕入額', '前払充当額', '確認'], rows)}`;
  return `<h3>前払振替候補　${rows.length}件（仕入日基準）</h3>
    <p>借方　買掛金 ／ 貸方　前払金　　当月の決済額合計には含みません。</p>
    ${table(['仕入日', 'コード', '仕入先・INVOICE', '発注番号', '前払日', '仕入額', '前払充当額・確認'], rows)}
    <p>仕入日より前の前払分を表示。仕入額は元帳の金額です。振替額は前払金の帳簿残高と照合し、差額は発注内容と追加出金の有無を確認してください。</p>`;
}

function presentWorksheet(month, payments, arrivals, detailed) {
  const methods = { transfer: '通常送金', advance: '前払', offset: '売掛相殺' };
  const totals = new Map();
  const rows = payments.map((payment) => {
    const amount = (minor) => money(minor, payment.currency);
    const booked = payment.method === 'advance' && payment.currency !== 'JPY'
      ? '<small class="voucher-rate">' + (payment.advance_jpy ? money(payment.advance_jpy, 'JPY') : '円額未登録') + '</small>'
      : '';
    totals.set(payment.currency, (totals.get(payment.currency) ?? 0) + payment.amount_minor);
    if (!detailed) {
      const numbers = [...new Set(payment.allocations.map(a => a.invoice_number))];
      const unallocated = payment.method === 'advance' && payment.remaining_minor
        ? `<small class="voucher-rate voucher-alert">未充当 ${amount(payment.remaining_minor)}</small>` : '';
      const flags = [payment.expenses.length && '費用あり', payment.note && '備考あり'].filter(Boolean).join('・');
      return `<tr>
        <td>${Number(payment.payment_date.slice(-2))}日</td>
        <td>${esc(payment.supplier_code)}</td><td>${esc(payment.supplier_name)}<small class="voucher-rate">${numbers.map(esc).join(' ／ ')}</small>
          ${payment.payee_name !== payment.supplier_name ? '<small class="voucher-rate">支払先 ' + esc(payment.payee_name) + '</small>' : ''}
          ${flags ? '<small class="voucher-rate">' + flags + '</small>' : ''}</td>
        <td class="voucher-nowrap">${methods[payment.method]}</td>
        <td class="voucher-amount">${amount(payment.amount_minor)}${booked}${unallocated}</td>
        <td class="voucher-amount">${payment.purchase_jpy == null ? '—' : money(payment.purchase_jpy, 'JPY')}</td>
      </tr>`;
    }
    const allocations = payment.allocations.map((row) => {
      const rate = invoiceReferenceRate(row.invoice_jpy, row.invoice_total_minor, row.invoice_currency);
      return `<div>${esc(row.invoice_number)}　${esc(row.allocation_date)}　${esc(amount(row.amount_minor))}${
        rate ? `<small class="voucher-rate">参考 ${esc(rate)}</small>` : ''
      }</div>`;
    });
    const expenses = payment.expenses.map(
      (row) => `<div>費用処理　${esc(row.reason)}　${esc(amount(row.amount_minor))}</div>`,
    );
    const remaining =
      payment.method === 'advance' ? `<div>未充当　${esc(amount(payment.remaining_minor))}</div>` : '';
    const details = allocations.concat(expenses).join('') || '充当明細なし';
    const payee =
      payment.payee_name !== payment.supplier_name
        ? `<small class="voucher-rate">支払先 ${esc(payment.payee_name)}</small>`
        : '';
    const note = payment.note ? `<small class="voucher-rate voucher-note">${esc(payment.note)}</small>` : '';
    const purchaseAmount = payment.purchase_jpy == null ? '—' : money(payment.purchase_jpy, 'JPY');
    return `<tr>
      <td class="voucher-nowrap">${Number(payment.payment_date.slice(-2))}日<small class="voucher-rate">#${payment.id}</small></td>
      <td>${esc(payment.supplier_code)}</td><td>${esc(payment.supplier_name)}${payee}${note}</td>
      <td class="voucher-nowrap">${esc(methods[payment.method])}</td>
      <td class="voucher-nowrap voucher-amount">${esc(amount(payment.amount_minor))}${booked}</td>
      <td class="voucher-nowrap voucher-amount">${esc(purchaseAmount)}</td>
      <td>${details}${remaining}</td>
    </tr>`;
  });
  const totalText = [...totals].map(([currency, total]) => money(total, currency)).join(' ／ ');
  const [year, mm] = month.split('-');
  if (!detailed) return `
    <h3>${esc(year)}年${Number(mm)}月　決済 ${payments.length}件</h3>
    ${payments.length ? table(['日', 'コード', '仕入先', '区分', '決済額', '仕入額（参考）'], rows,
      ['payment_date', 'supplier_code', 'supplier_name', 'method', 'amount_minor', 'purchase_jpy']) +
      '<p class="voucher-amount">合計（相殺含む）　' + esc(totalText) + '</p>' : ''}
    ${presentArrivals(arrivals, false)}`;
  return `
    <p>${esc(year)}年${Number(mm)}月　決済 ${payments.length}件</p>
    ${payments.length ? `<p>記録通貨別の決済額合計（相殺を含む）　${esc(totalText)}</p>
    ${table(['決済日・ID', 'コード', '仕入先', '方法', '決済額', '仕入額（円）', 'INVOICE・充当額'], rows, [
      'payment_date',
      'supplier_code',
      'supplier_name',
      'method',
      'amount_minor',
      'purchase_jpy',
      'first_invoice',
    ])}
    <p>仕入額は充当先のINVOICEに紐付く円合計です。分割決済では同じ仕入額が別の決済行にも載ります。</p>` : ''}
    ${presentArrivals(arrivals, true)}
`;
}

export function voucherWorksheet(root, today) {
  const dialog = root.view.find('voucherDialog');
  const sheet = root.child('voucherWorksheet', dialog);
  const view = sheet.view;
  const month = view.find('voucherPreviewMonth');
  const detail = view.find('voucherDetail');
  const print = view.find('printVoucher');
  const currentMonth = today.slice(0, 7);
  root.view.find('voucherMonth').value = currentMonth;
  let request = 0;
  let rows = [];
  let arrivals = [];
  const sort = tableSort(sheet, view.find('voucherSheet'), render, 'payment_date');

  function render() {
    view.render({ voucherSheet: { html: presentWorksheet(month.value, sort.rows(rows), arrivals, detail.checked) } });
    sort.mark();
  }

  async function loadMonth() {
    const current = ++request;
    const targetMonth = month.value;
    print.disabled = true;
    view.render({ voucherSheet: { text: targetMonth ? '読み込み中…' : '対象月を指定してください' } });
    if (!targetMonth) return;
    try {
      const result = await api('/api/payments/worksheet?include=arrivals&month=' + encodeURIComponent(targetMonth));
      if (request !== current || !dialog.open) return;
      const payments = result.payments;
      arrivals = result.arrivals;
      if (!payments.length && !arrivals.length) {
        view.render({ voucherSheet: { text: '対象月に有効な決済・前払振替候補はありません' } });
        return;
      }
      rows = payments.map((payment) => {
        const purchases = new Map(
          payment.allocations
            .filter((row) => row.invoice_jpy != null)
            .map((row) => [row.invoice_id, row.invoice_jpy]),
        );
        return {
          ...payment,
          purchase_jpy: purchases.size ? [...purchases.values()].reduce((sum, yen) => sum + yen, 0) : null,
          first_invoice: payment.allocations[0]?.invoice_number,
        };
      });
      render();
      print.disabled = false;
    } catch (error) {
      if (request === current && dialog.open) view.render({ voucherSheet: { text: error.message } });
    }
  }

  for (const open of root.view.all('[data-voucher]')) {
    sheet.on(open, 'click', 'openVoucher', () => {
      const monthSource = open.dataset.voucher;
      month.value = (monthSource && root.view.find(monthSource).value) || currentMonth;
      dialog.showModal();
      return loadMonth();
    });
  }
  sheet.on(detail, 'change', 'toggleVoucherDetail', () => {
    if (!print.disabled) render();
  });
  sheet.on(month, 'change', 'changeVoucherMonth', loadMonth);
  sheet.on(view.find('closeVoucher'), 'click', 'closeVoucher', () => dialog.close());
  sheet.on(print, 'click', 'printVoucher', () => view.print());
}
