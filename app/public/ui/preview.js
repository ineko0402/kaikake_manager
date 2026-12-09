import { transferTable } from './presenter.js';
import { tabs } from './tabs.js';
import { Component } from './component.js';

const screen = document.getElementById('previewScreen');
const width = document.getElementById('previewWidth');
const state = document.getElementById('previewState');
const status = document.getElementById('previewStatus');
const frame = document.getElementById('previewFrame');
const scenarios = {
  invoices: { normal: '通常', invalid: '入力エラー' },
  transfers: { normal: '選択なし', selected: '送金を選択中', empty: '送金予定なし' },
};
const sampleTransfers = [
  {
    id: 1,
    payee_name: 'SAMPLE TRADING COMPANY',
    bank_beneficiary_code: 'SAMPLE-001',
    currency: 'USD',
    invoice_number: 'DEMO-INV-202701-001',
    supplier_name: 'サンプル貿易株式会社',
    due_date: '2027-01-20',
    remaining_minor: 125000,
  },
  {
    id: 2,
    payee_name: 'SAMPLE TRADING COMPANY',
    bank_beneficiary_code: 'SAMPLE-001',
    currency: 'USD',
    invoice_number: 'DEMO-INV-202701-002',
    supplier_name: 'サンプル貿易株式会社',
    due_date: '2027-01-25',
    remaining_minor: 84000,
  },
];

function measure() {
  const view = frame.contentDocument;
  const main = view.querySelector('main');
  const primary = view.querySelector('#saveInvoice, #transferReview:not([hidden]) .action');
  const activeTab = view.querySelector('.tabs .active');
  const area = view.getElementById('transferTable');
  if (!main || !activeTab) return;
  const contentFits = main.scrollWidth <= main.clientWidth && (!area || area.scrollWidth <= area.clientWidth);
  const buttonHeight = (element) => Math.round(element.getBoundingClientRect().height);
  status.textContent = [
    view.documentElement.clientWidth + ' px',
    contentFits ? '作業領域・表は画面内に収まっています' : '作業領域または表に横スクロールがあります',
    'タブ ' + buttonHeight(activeTab) + ' px',
    primary ? '主ボタン ' + buttonHeight(primary) + ' px' : '',
  ].filter(Boolean).join(' ／ ');
}

function renderInvoice(doc, invalid) {
  const scope = doc.getElementById('invoices');
  scope.querySelector('#invoiceSupplierSearch').setAttribute('value', 'D001 サンプル貿易株式会社');
  const form = scope.querySelector('form');
  form.elements.invoice_date.setAttribute('value', '2027-01-08');
  form.elements.total.setAttribute('value', '1250.00');
  if (invalid) {
    form.elements.invoice_number.setAttribute('aria-invalid', 'true');
    const message = scope.querySelector('#invoiceSaveStatus');
    message.classList.add('error');
    message.textContent = 'INVOICE番号を入力してください';
  } else {
    form.elements.invoice_number.setAttribute('value', 'DEMO-INV-202701-001');
  }
}

function renderTransfers(doc, example) {
  doc.getElementById('month').setAttribute('value', '2027-01');
  const grid = doc.getElementById('transferTable');
  if (example === 'empty') {
    grid.textContent = 'この月の送金予定はありません';
    return;
  }
  grid.innerHTML = transferTable(sampleTransfers);
  if (example === 'selected') {
    grid.querySelector('.transferCheck').setAttribute('checked', '');
    doc.getElementById('transferReview').hidden = false;
    doc.getElementById('transferSelectionSummary').textContent = '選択 1件 ／ 1250.00 USD';
    doc.getElementById('transferPaymentDate').setAttribute('value', '2027-01-20');
  }
}

function render(source) {
  const doc = source.cloneNode(true);
  if (screen.value === 'invoices') tabs(new Component(doc));
  doc.querySelectorAll('script, dialog').forEach((node) => node.remove());
  for (const page of doc.querySelectorAll('main > .page')) {
    if (page.id !== screen.value) page.remove();
    else page.classList.add('active');
  }
  for (const button of doc.querySelectorAll('[data-page]')) {
    button.classList.toggle('active', button.dataset.page === screen.value);
  }
  if (screen.value === 'invoices') renderInvoice(doc, state.value === 'invalid');
  else renderTransfers(doc, state.value);
  // A sandbox without scripts or form submission keeps examples independent of business actions.
  frame.srcdoc = '<!doctype html>' + doc.documentElement.outerHTML;
}

function resize() {
  // Include the two one-pixel frame borders outside the requested viewport width.
  frame.style.width = (Number(width.value) + 2) + 'px';
}

async function start() {
  try {
    const response = await fetch('/index.html');
    if (!response.ok) throw Error('画面のHTMLを取得できませんでした');
    const source = new DOMParser().parseFromString(await response.text(), 'text/html');
    frame.addEventListener('load', measure);
    new ResizeObserver(measure).observe(frame);
    function changeScreen() {
      state.replaceChildren(
        ...Object.entries(scenarios[screen.value]).map(([value, label]) => new Option(label, value)),
      );
      render(source);
    }
    screen.addEventListener('change', changeScreen);
    state.addEventListener('change', () => render(source));
    width.addEventListener('change', resize);
    resize();
    changeScreen();
    frame.hidden = false;
    document.getElementById('capturePreview').disabled = false;
  } catch (error) {
    status.textContent = 'プレビューを表示できません。' + error.message;
  }
}

start();
