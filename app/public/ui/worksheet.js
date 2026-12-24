import { tableSort } from './sorting.js';
import { distribution } from './distribution.js';
import { api, post } from './api.js';
import { esc, invoiceReferenceRate, money, table } from './presenter.js';

function describe(row) {
  if (row.payment_date) {
    const invoices = row.allocations.map(a =>
      a.invoice_number + ' ' + money(a.amount_minor,row.currency) +
      (a.invoice_jpy == null ? '' : '（仕入 ' + money(a.invoice_jpy,'JPY') + '）'));
    return [row.payment_date,row.supplier_name,money(row.amount_minor,row.currency),
      row.advance_jpy && money(row.advance_jpy,'JPY'), ...invoices,
      ...row.expenses.map(x => x.reason + ' ' + money(x.amount_minor,row.currency)),
      row.remaining_minor && '未充当 ' + money(row.remaining_minor,row.currency)].filter(Boolean).join(' ／ ');
  }
  const yen = row.distribution_jpy ?? row.prepaid_jpy;
  return [row.purchase_date,row.supplier_name,row.invoice_number,row.order_number,
    '仕入 ' + money(row.amount_jpy,'JPY'), '前払日 ' + row.payment_dates,
    money(row.prepaid_minor,row.currency), yen != null && '前払配分 ' + money(yen,'JPY'),
    row.arrival_pending && '一部入荷', row.line_count + '明細'].filter(Boolean).join(' ／ ');
}

function markButton(row) {
  const kind = row.payment_date ? 'payments' : 'arrivals';
  const label = {open:'未転記',posted:'転記済',changed:'変更あり'}[row.posting];
  return `<button type="button" class="voucher-mark ${row.posting}" data-kind="${kind}" data-id="${row.id}">${label}</button>`;
}

function adjustments(payments, arrivals, removed, detailed) {
  const changed = [...payments,...arrivals].filter(x => x.previous);
  const diffs = detailed ? changed.map(x =>
    `<p>転記時　${esc(describe(x.previous))}<br>現在　${esc(describe(x))}</p>`).join('') : '';
  const old = removed.map(x =>
    `<p><strong>${esc(x.reason)}</strong>　${esc(describe(x.previous))}
      <button type="button" class="voucher-mark changed" data-kind="${x.kind}" data-id="${x.id}" data-removed="true">確認済みにする</button></p>`).join('');
  return diffs || old ? '<h3>転記後の変更</h3>' + diffs + old : '';
}

function presentArrivals(arrivals, detailed) {
  if (!arrivals.length) return '';
  const rows = arrivals.map(row => {
    const manual = row.distribution_jpy != null;
    const single = manual || (row.line_count === 1 && !row.arrival_pending);
    const foreign = row.currency !== 'JPY';
    const yen = manual ? row.distribution_jpy : foreign ? row.prepaid_jpy : row.prepaid_minor;
    const difference = single && yen != null ? row.amount_jpy - yen : null;
    const prepaid = manual ? (yen ? money(yen,'JPY') : '—') : money(row.prepaid_minor,row.currency) +
      (foreign && yen != null ? '<small class="voucher-rate">' + money(yen,'JPY') + '</small>' : '');
    const check = !single || row.incomplete ? '配分確認'
      : !manual && foreign && row.needs_split ? '円額配分を確認'
      : difference ? '差額 ' + money(difference, 'JPY')
      : !manual && row.prepaid_minor !== row.total_minor ? '充当額を確認'
      : difference == null ? '前払円額を確認' : '';
    const controls = !detailed && !check && !manual ? '' : row.parts.map(x =>
      `<button type="button" class="distribute" data-id="${x.payment_id}">配分 #${x.payment_id}</button>`).join('');
    if (!detailed) {
      const warning = check;
      return `<tr><td>${Number(row.purchase_date.slice(-2))}日${markButton(row)}</td>
        <td>${esc(row.supplier_code)}</td><td>${esc(row.supplier_name)}<small class="voucher-rate">${esc(row.invoice_number)}</small></td>
        <td class="voucher-amount">${money(row.amount_jpy, 'JPY')}</td>
        <td class="voucher-amount">${single ? prepaid : '—'}</td>
        <td class="voucher-alert">${warning}${controls}</td></tr>`;
    }
    const dates = row.payment_dates.split(',').sort().map(esc).join('<br>');
    return `<tr>
      <td>${Number(row.purchase_date.slice(-2))}日${markButton(row)}</td>
      <td>${esc(row.supplier_code)}</td><td>${esc(row.supplier_name)}<br>${esc(row.invoice_number)}</td>
      <td>${esc(row.order_number)}（枝番${row.branch_number}）</td>
      <td class="voucher-nowrap">${dates}</td>
      <td class="voucher-amount">${money(row.amount_jpy, 'JPY')}</td>
      <td>${single ? prepaid : '配分未確定'}<br>${check}${controls}</td>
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
        <td>${Number(payment.payment_date.slice(-2))}日${markButton(payment)}</td>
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
      <td class="voucher-nowrap">${Number(payment.payment_date.slice(-2))}日<small class="voucher-rate">#${payment.id}</small>${markButton(payment)}</td>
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

  const filter = view.find('postingFilter');
  let removed = [];
  distribution(root,loadMonth);
  function render() {
    const show = row => !filter.value || row.posting === filter.value;
    const payments = sort.rows(rows.filter(show));
    const purchases = arrivals.filter(show);
    const old = removed.filter(show);
    const label = filter.value ? '<strong>' + esc(filter.selectedOptions[0].textContent) + 'のみ</strong>' : '';
    const content = presentWorksheet(month.value,payments,purchases,detail.checked)
      + adjustments(payments,purchases,old,detail.checked);
    view.render({voucherSheet:{html:label + content}});
    sort.mark();
  }
  sheet.on(filter,'change','filterPosting',() => { if (!print.disabled) render(); });
  sheet.on(view.find('voucherSheet'),'click','changePosting', async ({target}) => {
    const button = target.closest('.voucher-mark');
    if (!button || button.disabled) return;
    const {kind,id,removed:gone} = button.dataset;
    const list = gone ? removed : kind === 'payments' ? rows : arrivals;
    const row = list.find(x => x.id === Number(id) && (!gone || x.kind === kind));
    const action = gone ? 'ack' : row.posting === 'posted' ? 'undo' : 'post';
    if (gone && !view.confirm('元の月の転記を確認し、この通知を消しますか？')) return;
    if (!gone && row.previous && !view.confirm('転記時　' + describe(row.previous) + '\n現在　' + describe(row) + '\n変更後の内容で転記済みにしますか？')) return;
    button.disabled = true;
    const top = dialog.scrollTop;
    const currentMonth = month.value;
    try {
      await post('/api/voucher-mark',{month:currentMonth,kind,id:Number(id),action,version:row.version});
      if (dialog.open && month.value === currentMonth) {
        await loadMonth();
        dialog.scrollTop = top;
      }
    } catch (err) {
      view.find('postingError').textContent = err.message;
      button.disabled = false;
    }
  });

  async function loadMonth() {
    const current = ++request;
    const targetMonth = month.value;
    print.disabled = true;
    view.find('postingError').textContent = '';
    view.render({ voucherSheet: { text: targetMonth ? '読み込み中…' : '対象月を指定してください' } });
    if (!targetMonth) return;
    try {
      const result = await api('/api/payments/worksheet?include=arrivals&month=' + encodeURIComponent(targetMonth));
      if (request !== current || !dialog.open) return;
      const payments = result.payments;
      arrivals = result.arrivals;
      removed = result.removed;
      if (!payments.length && !arrivals.length && !removed.length) {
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
      filter.value = '';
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
