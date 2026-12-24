import { stages } from './workflow.js';
import { compareRows, markSort, tableSort } from './sorting.js';
import { supplierPicker } from './supplierpicker.js';
import { inPeriod, updatePeriodControls } from './filters.js';
import { Selection } from './selection.js';
import { api, post } from './api.js';
import { esc, table, td, money, minorText, invoiceTable, invoiceReferenceRate } from './presenter.js';
export function invoices(component, model, today, filterStates) {
  const view = component.view;
  const selection = component.child('purchaseSelection', view.find('purchaseChoices'));
  const $ = (id) => view.find(id);
  const values = (form) => view.readForm(form);
  const form = $('invoiceForm');
  for (const stage of ['', ...Object.keys(stages)]) {
    const button = view.create('button');
    button.dataset.stage = stage;
    component.on(button, 'click', 'selectStage', () => {
      const st = filterStates.invoiceTable;
      st.status.value = stage;
      st.period.value = 'all';
      st.search.value = st.method.value = '';
      component.emit('filter');
    });
    $('stageButtons').append(button);
  }
  const supplier = supplierPicker(
    component,
    $('invoiceSupplierPicker'),
    () => model.suppliers,
    (option, row, view) => {
      const code = view.create('span');
      code.textContent = row.code;
      code.classList.toggle('supplier-code-unlinked', Boolean(row.has_unlinked_purchases));
      if (row.has_unlinked_purchases) code.title = '未紐付け仕入あり';
      option.append(code, ' ' + row.name);
    },
  );
  const changeSupplier = () => {
    const supplier = model.suppliers.find((row) => row.id === Number(form.elements.supplier_id.value));
    if (
      supplier?.currency &&
      Array.from(form.elements.currency.options).some((option) => option.value === supplier.currency)
    ) {
      form.elements.currency.value = supplier.currency;
    }
    renderPurchaseChoices();
  };
  component.on(form.elements.supplier_id, 'change', 'invoiceSupplier', changeSupplier);
  const msg = (text, error = false) => component.emit('status', { text, error });
  const refresh = () => component.emit('refresh');
  let invalidField;
  function clearFieldError() {
    invalidField?.removeAttribute('aria-invalid');
    invalidField = undefined;
    saveStatus('');
  }
  function clearCorrectedFieldError() {
    if (invalidField?.validity.valid) clearFieldError();
  }
  component.on(form, 'input', 'clearCorrectedInvoiceFieldError', clearCorrectedFieldError);
  component.on(form.elements.supplier_id, 'change', 'clearCorrectedInvoiceSupplierError', clearCorrectedFieldError);
  function saveStatus(text, error = false) {
    view.render({ invoiceSaveStatus: { text, className: error ? 'error' : '' } });
  }
  for (const field of form.elements) {
    if (!field.required) continue;
    component.on(field, 'invalid', 'showMissingInvoiceField', () => {
      if (form.querySelector(':invalid') !== field) return;
      invalidField?.removeAttribute('aria-invalid');
      invalidField = field;
      field.setAttribute('aria-invalid', 'true');
      const names = {
        supplier_id: '仕入先',
        invoice_number: 'INVOICE番号',
        invoice_date: 'INVOICE日付',
        total: '請求総額',
      };
      const name = names[field.name];
      saveStatus(
        field === supplier.input
          ? field.validationMessage
          : name
            ? name + (field.tagName === 'SELECT' ? 'を選択してください' : 'を入力してください')
            : field.validationMessage,
        true,
      );
    });
  }
  component.on($('invoiceForm'), 'submit', 'saveInvoice', async (e) => {
    clearFieldError();
    try {
      let v = values(e.target);
      v.arrival_pending = $('newPending').checked;
      v.purchase_ids = [...chosenPurchases.ids()];
      let d = await post('/api/invoices', v);
      if (d.needs_confirmation) {
        if (!view.confirm(d.warnings.join('\n') + '\n登録しますか？')) return;
        d = await post('/api/invoices', { ...v, override: true });
      }
      saveStatus('INVOICE #' + d.id + ' を登録しました');
      e.target.reset();
      form.elements.supplier_id.value = v.supplier_id;
      supplier.restoreSelection();
      e.target.elements.invoice_date.value = today;
      chosenPurchases.clear();
      choiceSupplier = null;
      e.target.elements.supplier_id.dispatchEvent(new Event('change'));
      await refresh();
      choiceSupplier = null;
      renderPurchaseChoices();
      updateDifference(e.target, e.target.elements.currency.value);
    } catch (e) {
      saveStatus(e.message, true);
    }
  });
  component.on($('closeInvoiceEdit'), 'click', 'closeInvoiceEdit', () => {
    $('invoiceEditPanel').hidden = true;
    $('invoiceEditActions').hidden = true;
  });
  component.on($('invoiceEditForm'), 'submit', 'saveInvoiceEdit', async (e) => {
    try {
      const v = values(e.target);
      const id = v.id;
      let d = await api('/api/invoices/' + id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(v),
      });
      if (d.needs_confirmation) {
        if (!view.confirm(d.warnings.join('\n') + '\n変更しますか？')) return;
        d = await api('/api/invoices/' + id, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...v, override: true }),
        });
      }
      msg('INVOICEを更新しました');
      $('invoiceEditPanel').hidden = true;
      $('invoiceEditActions').hidden = true;
      await refresh();
    } catch (e) {
      msg(e.message, true);
    }
  });
  function renderArrivalChoices(invoice, checked = new Set()) {
    const rows = model.purchases.filter((row) => row.supplier_id === invoice.supplier_id && !row.invoice_id);
    const html = table(
      ['選択', '発注番号', '枝番', '仕入日', '仕入額'],
      arrivalSort.rows(rows).map(
        (
          row,
        ) => `<tr><td><input type="checkbox" name="purchase_ids" value="${row.id}" ${checked.has(String(row.id)) ? 'checked' : ''}
        aria-label="${esc(row.order_number)} 枝番${row.branch_number}"></td>
        <td>${esc(row.order_number)}</td><td>${row.branch_number}</td>
        <td>${esc(row.purchase_date)}</td><td>${money(row.amount_jpy, 'JPY')}</td></tr>`,
      ),
      [null, 'order_number', 'branch_number', 'purchase_date', 'amount_jpy'],
    );
    view.render({
      invoiceArrivalChoices: rows.length
        ? { html }
        : { text: 'この仕入先に未紐付けの仕入明細はありません。' },
      linkArrival: { disabled: !rows.length && !invoice.purchase_count,
        text: invoice.purchase_count ? '紐付け・入荷状況を保存' : '選択した仕入を紐付ける' },
    });
    arrivalSort.mark();
    showMatch(invoice);
  }
  function showMatch(invoice) {
    const selected = new Set(Array.from($('invoiceArrivalChoices').querySelectorAll('input:checked'), x => Number(x.value)));
    const sum = model.purchases.reduce((n, p) => n + (selected.has(p.id) ? p.amount_jpy : 0), invoice.purchase_jpy ?? 0);
    const target = invoice.goods_minor ?? invoice.total_minor;
    const label = invoice.goods_minor == null ? '請求総額' : '商品代金';
    const comparison = invoice.currency === 'JPY'
      ? '差額（書類 − 仕入） ' + money(target - sum, 'JPY')
      : '通貨が異なるため、明細を確認してください';
    $('matchSummary').textContent = invoice.supplier_name + ' ｜ ' + label + ' ' + money(target, invoice.currency)
      + ' ｜ 仕入合計（紐付け済みを含む） ' + money(sum, 'JPY') + ' ｜ ' + comparison;
  }
  component.on($('invoiceArrivalChoices'), 'change', 'comparePurchases', () => {
    const invoice = model.invoices.find(i => i.id === arrivalId);
    if (invoice) showMatch(invoice);
  });
  function syncNumberField() {
    const advance = form.elements.settlement_method.value === 'advance';
    $('temporaryNumber').hidden = !advance;
    form.elements.invoice_number.placeholder = advance ? '書類番号または仮番号' : '';
    form.elements.due_date.required = advance;
    form.elements.due_date.title = advance ? '前払予定日を指定してください' : '';
  }
  component.on($('temporaryNumber'), 'click', 'temporaryNumber', () => {
    if (form.elements.invoice_number.value && !view.confirm('入力済みの番号を仮番号に置き換えますか？')) return;
    form.elements.invoice_number.value = '仮-' + Date.now();
    saveStatus('正式な番号が届いたら、登録済みINVOICEの編集で変更できます');
  });
  component.on(form.elements.settlement_method, 'change', 'syncNumberField', syncNumberField);


  let arrivalId;
  const arrivalDialog = $('invoiceArrivalDialog');
  const arrivalSort = tableSort(component, $('invoiceArrivalChoices'), () => {
    const invoice = model.invoices.find((row) => row.id === arrivalId);
    const checked = new Set(
      Array.from($('invoiceArrivalForm').querySelectorAll('[name=purchase_ids]:checked'), (input) => input.value),
    );
    if (invoice) renderArrivalChoices(invoice, checked);
  });
  function openArrival(id) {
    const invoice = model.invoices.find((row) => row.id === id);
    if (!invoice) return;
    arrivalId = id;
    $('pendingArrival').checked = Boolean(invoice.arrival_pending);
    view.render({
      invoiceArrivalTitle: { text: '仕入を紐付け — ' + invoice.invoice_number },
      invoiceArrivalStatus: { text: '' },
    });
    renderArrivalChoices(invoice);
    arrivalDialog.showModal();
  }
  component.on($('closeArrival'), 'click', 'closeArrival', () => arrivalDialog.close());
  component.on($('openArrivalFromEdit'), 'click', 'openArrivalFromEdit', () =>
    openArrival(Number($('invoiceEditForm').elements.id.value)),
  );
  component.on($('invoiceArrivalForm'), 'submit', 'linkArrival', async ({ target }) => {
    const id = arrivalId;
    const purchaseIds = Array.from(target.querySelectorAll('[name=purchase_ids]:checked'), (input) =>
      Number(input.value),
    );
    const pending = $('pendingArrival').checked;
    if (!purchaseIds.length && pending === Boolean(model.invoices.find(i => i.id === id)?.arrival_pending)) {
      view.render({ invoiceArrivalStatus: { text: '紐付ける仕入明細を選択してください' } });
      return;
    }
    try {
      const result = await post('/api/invoices/' + id + '/purchases', { purchase_ids: purchaseIds, arrival_pending: pending });
      await refresh();
      if (arrivalDialog.open && arrivalId === id) arrivalDialog.close();
      msg(result.linked ? `仕入明細 ${result.linked}件を紐付けました` : '入荷状況を更新しました');
    } catch (error) {
      if (arrivalDialog.open && arrivalId === id)
        view.render({ invoiceArrivalStatus: { text: error.message } });
    }
  });

  component.on($('applyInvoiceTemplate'), 'click', 'applyInvoiceTemplate', () => {
    const f = $('invoiceForm'),
      s = model.suppliers.find((x) => x.id === Number(f.elements.supplier_id.value));
    if (!s?.invoice_number_template) return msg('この仕入先には番号テンプレートがありません', true);
    const selected = selectedPurchases();
    const d = selected.map((x) => x.purchase_date).sort()[0] || f.elements.invoice_date.value;
    if (!d) return msg('INVOICE日付を入力してください', true);
    const [yyyy, mm, dd] = d.split('-'),
      yy = yyyy.slice(2);
    const tokens = {
      yyyy,
      yy,
      mm,
      dd,
      yymm: yy + mm,
      yymmdd: yy + mm + dd,
      yyyymmdd: yyyy + mm + dd,
      yyyymm: yyyy + mm,
    };
    f.elements.invoice_number.value = s.invoice_number_template.replace(
      /\{(yyyy|yy|mm|dd|yymm|yymmdd|yyyymmdd|yyyymm)\}/g,
      (m, k) => tokens[k],
    );
    clearCorrectedFieldError();
    msg((selected.length ? '最も早い仕入日 ' : 'INVOICE日付 ') + d + ' を基準に番号を作成しました');
  });
  function updateDifference(f, c) {
    const g = f.elements.goods.value.replace(/,/g, ''),
      t = f.elements.total.value.replace(/,/g, '');
    f.querySelector('.difference').textContent =
      g && t && Number.isFinite(Number(g)) && Number.isFinite(Number(t))
        ? money(Math.round((Number(t) - Number(g)) * (c === 'JPY' ? 1 : 100)), c)
        : '—';
  }
  for (const f of [$('invoiceForm'), $('invoiceEditForm')])
    component.on(f, 'input', 'calculateInvoiceDifference', () =>
      updateDifference(
        f,
        f.elements.currency?.value ||
          model.invoices.find((i) => i.id === Number(f.elements.id?.value))?.currency ||
          'USD',
      ),
    );
  let workflowMethod;
  component.on(form.elements.settlement_method, 'change', 'changeInvoiceMethod', () => {
    workflowMethod = undefined;
  });
  component.on($('invoiceForm').elements.supplier_id, 'change', 'applySupplierMethod', () => {
    const s = model.suppliers.find((x) => x.id === Number($('invoiceForm').elements.supplier_id.value));
    $('invoiceForm').elements.settlement_method.value =
      workflowMethod ?? s?.default_settlement_method ?? 'transfer';
    syncNumberField();
    workflowMethod = undefined;
  });
  const chosenPurchases = new Selection();
  let choiceSupplier = null;
  let hadPurchaseCandidates = false;
  function selectedPurchases() {
    return model.purchases.filter(
      (p) =>
        chosenPurchases.has(p.id) &&
        !p.invoice_id &&
        p.supplier_id === Number($('invoiceForm').elements.supplier_id.value),
    );
  }
  function renderPurchaseChoices() {
    const sid = Number($('invoiceForm').elements.supplier_id.value),
      st = filterStates.purchaseChoices;
    const candidates = model.purchases.filter((p) => !p.invoice_id && p.supplier_id === sid);
    const details = $('invoicePurchaseDetails');
    details.hidden = !sid;
    view.render({
      invoicePurchaseShortcut: { hidden: !sid },
      invoicePurchaseAvailable: { text: `未紐付け仕入 ${candidates.length}件` },
      openInvoicePurchases: { disabled: !candidates.length },
    });
    const hasCandidates = candidates.length > 0;
    if (choiceSupplier !== sid || (!hadPurchaseCandidates && hasCandidates)) details.open = hasCandidates;
    hadPurchaseCandidates = hasCandidates;
    if (choiceSupplier !== sid) {
      choiceSupplier = sid;
      $('newPending').checked = false;
      chosenPurchases.clear();
      $('onlyChosen').checked = false;
      st.period.value = 'month';
      st.sort.value = 'asc';
      st.sortKey = 'purchase_date';
      st.search.value = '';
      st.month.value =
        candidates
          .map((p) => p.purchase_date)
          .sort()[0]
          ?.slice(0, 7) || today.slice(0, 7);
    }
    const only = $('onlyChosen').checked;
    updatePeriodControls(st, only);
    const rows = candidates
      .filter((p) =>
        only
          ? chosenPurchases.has(p.id)
          : inPeriod(p.purchase_date, st) &&
            String(p.order_number).toLowerCase().includes(st.search.value.toLowerCase()),
      )
      .sort(
        (a, b) =>
          compareRows(a, b, st.sortKey, st.sort.value === 'asc' ? 1 : -1) ||
          (st.sort.value === 'asc' ? 1 : -1) * (a.id - b.id),
      );
    $('purchaseChoices').innerHTML = table(
      ['選択', '発注番号', '枝番', '仕入日', '金額'],
      rows.map(
        (p) =>
          `<tr><td><input type="checkbox" class="purchaseChoice" value="${p.id}" ${chosenPurchases.has(p.id) ? 'checked' : ''}></td><td>${esc(p.order_number)}</td><td>${p.branch_number}</td><td>${p.purchase_date}</td><td>${money(p.amount_jpy, 'JPY')}</td></tr>`,
      ),
      [null, 'order_number', 'branch_number', 'purchase_date', 'amount_jpy'],
    );
    markSort($('purchaseChoices'), st.sortKey, st.sort.value);
    chosenPurchases.update(candidates, rows, [
      sid,
      only,
      st.period.value,
      st.month.value,
      st.day.value,
      st.search.value,
      st.sort.value,
      st.sortKey,
    ]);
    const root = $('purchaseChoices');
    const header = root.querySelector('th');
    header.innerHTML = '<input type="checkbox" id="chooseVisibleHeader" aria-label="表示中の仕入を一括選択">';
    function syncSelection() {
      root
        .querySelectorAll('.purchaseChoice')
        .forEach((x) => (x.checked = chosenPurchases.has(Number(x.value))));
      const { total, selected: count, outside } = chosenPurchases.summary();
      const all = $('chooseVisibleHeader');
      all.checked = total > 0 && count === total;
      all.indeterminate = count > 0 && count < total;
      all.disabled = !total;
      $('chooseVisible').disabled = !total || count === total;
      $('chooseVisible').textContent = `表示中の${total}件を選択`;
      $('clearVisible').disabled = !count;
      $('clearAllChoices').disabled = !chosenPurchases.size;
      $('outsideChoices').textContent = outside ? `表示範囲外にも ${outside}件 選択中` : '';
      updatePurchaseSummary();
    }
    function bulk(checked) {
      chosenPurchases.bulk(checked);
      renderPurchaseChoices();
    }
    selection.on($('chooseVisibleHeader'), 'change', 'bulkPurchaseHeader', (e) => bulk(e.target.checked));
    selection.on($('chooseVisible'), 'click', 'selectVisiblePurchases', () => bulk(true));
    selection.on($('clearVisible'), 'click', 'clearVisiblePurchases', () => bulk(false));
    selection.on($('clearAllChoices'), 'click', 'clearPurchaseSelection', () => {
      chosenPurchases.clear();
      renderPurchaseChoices();
    });
    root.querySelectorAll('.purchaseChoice').forEach((x) =>
      selection.on(x, 'click', 'togglePurchase', (e) => {
        chosenPurchases.toggle(Number(x.value), x.checked, e.shiftKey);
        if (only) renderPurchaseChoices();
        else syncSelection();
      }),
    );
    st.count.textContent = rows.length + '件';
    syncSelection();
  }
  function updatePurchaseSummary() {
    const rows = selectedPurchases(),
      sum = rows.reduce((n, p) => n + p.amount_jpy, 0),
      date = rows.map((p) => p.purchase_date).sort()[0],
      f = $('invoiceForm');
    $('chosenSummary').textContent = `選択 ${rows.length}件 ／ ${money(sum, 'JPY')}`;
    $('applyPurchaseDate').disabled = !date;
    $('applyPurchaseDate').textContent = date ? `仕入日 ${date} を適用` : '仕入日を適用';
    const raw = f.elements.total.value.trim().replace(/,/g, '');
    const currency = f.elements.currency.value;
    const validForeignTotal = /^-?\d+(?:\.\d{1,2})?$/.test(raw);
    const rate =
      rows.length && validForeignTotal
        ? invoiceReferenceRate(sum, Math.round(Number(raw) * 100), currency)
        : '';
    view.render({
      invoiceReferenceRate: {
        hidden: !rate,
        text: rate ? '参考レート（紐付け仕入合計 ÷ 請求総額） ' + rate : '',
      },
    });
    $('purchaseDifference').textContent =
      f.elements.currency.value === 'JPY' &&
      rows.length &&
      /^-?\d+$/.test(raw) &&
      Number.isSafeInteger(Number(raw))
        ? '請求総額 − 仕入合計：' + money(Number(raw) - sum, 'JPY')
        : '';
  }
  component.on($('openInvoicePurchases'), 'click', 'openInvoicePurchases', () => {
    const details = $('invoicePurchaseDetails');
    details.open = true;
    const summary = details.querySelector('summary');
    summary.focus({ preventScroll: true });
    summary.scrollIntoView({ block: 'start' });
  });
  component.on($('onlyChosen'), 'change', 'showSelectedPurchases', renderPurchaseChoices);
  component.on($('invoiceForm'), 'input', 'updatePurchaseSummary', updatePurchaseSummary);
  component.on($('invoiceForm').elements.currency, 'change', 'updateInvoiceRate', updatePurchaseSummary);
  component.on($('applyPurchaseDate'), 'click', 'applyPurchaseDate', () => {
    const d = selectedPurchases()
      .map((p) => p.purchase_date)
      .sort()[0];
    if (!d) return;
    $('invoiceForm').elements.invoice_date.value = d;
    $('onlyChosen').checked = true;
    renderPurchaseChoices();
    msg('仕入日 ' + d + ' を適用しました');
  });
  function render() {
    syncNumberField();
    supplier.refresh();
    view.render({ invoiceTable: { html: invoiceTable(model.invoices) } });
    for (const button of view.all('.recordPayment')) {
      component.on(button, 'click', 'openPaymentForm', () => {
        const invoice = model.invoices.find(i => i.id === Number(button.dataset.id));
        if (invoice?.stage === 'payable' || (invoice?.arrival_pending && invoice.settlement_method === 'advance' && invoice.remaining_minor > 0)) component.emit('recordPayment', invoice);
      });
    }
    for (const button of view.all('.linkInvoicePurchases')) {
      component.on(button, 'click', 'linkInvoicePurchases', () => openArrival(Number(button.dataset.id)));
    }
    view.all('.editInvoice').forEach((b) =>
      component.on(b, 'click', 'editInvoice', () => {
        const i = model.invoices.find((x) => x.id === Number(b.dataset.id));
        if (!i) return;
        const f = $('invoiceEditForm');
        for (const k of [
          'id',
          'invoice_number',
          'invoice_date',
          'due_date',
          'due_reason',
          'usage_class',
          'difference_reason',
          'settlement_method',
        ])
          f.elements[k].value = i[k] ?? (k === 'due_reason' ? '' : '');
        f.elements.due_reason.value = i.due_override_reason || '';
        f.elements.goods.value = minorText(i.goods_minor, i.currency);
        f.elements.total.value = minorText(i.total_minor, i.currency);
        f.elements.reason.value = '';
        f.querySelector('details').open =
          i.goods_minor != null ||
          !!i.difference_reason ||
          !!i.due_override_reason ||
          i.usage_class !== 'purchase';
        $('invoiceEditPanel').hidden = false;
        $('invoiceEditActions').hidden = false;
        updateDifference(f, i.currency);
        $('invoiceEditPanel').scrollIntoView({ behavior: 'smooth' });
      }),
    );
    view.all('.cancelInvoice').forEach((b) =>
      component.on(b, 'click', 'cancelInvoice', async () => {
        const reason = view.prompt('INVOICE取消理由を入力してください');
        if (!reason?.trim()) return;
        if (!view.confirm('INVOICEを取り消しますか？紐付けた仕入明細は未紐付けに戻ります。')) return;
        try {
          await post('/api/invoices/' + b.dataset.id + '/cancel', { reason });
          msg('INVOICEを取り消しました');
          await refresh();
        } catch (e) {
          msg(e.message, true);
        }
      }),
    );
    renderPurchaseChoices();
  }
  return {
    render,
    filter: renderPurchaseChoices,
    setMethod(method) {
      workflowMethod = method;
      form.elements.settlement_method.value = method;
      syncNumberField();
    },
  };
}
