import { api, post } from './api.js';
import { esc, money } from './presenter.js';

export function distribution(root, reload) {
  const dialog = root.view.find('distributionDialog');
  const component = root.child('distribution', dialog);
  const view = component.view;
  const find = id => view.find(id);
  const yen = value => money(value, 'JPY');
  let plan;
  let endpoint;

  function read() {
    return Array.from(view.all('[data-purchase]'), input => ({
      id: Number(input.dataset.purchase),
      yen: input.value ? Number(input.value) : 0,
    }));
  }
  function update() {
    const sum = read().reduce((n,x) => n + x.yen, 0);
    const left = plan.total - sum;
    find('distributionTotals').textContent =
      `前払 ${yen(plan.total)}　配分 ${yen(sum)}　残り ${yen(left)}`;
    find('distributionStatus').textContent = left < 0 ? '前払金を超えています' : '';
    find('distributionForm').querySelector('[type=submit]').disabled = left < 0 || !plan.lines.length;
  }
  root.on(root.view.scope, 'click', 'openDistribution', async ({target}) => {
    const button = target.closest('.distribute');
    if (!button || dialog.open) return;
    endpoint = '/api/payments/' + button.dataset.id + '/distribution';
    find('distributionTitle').textContent = '前払金の配分　決済 #' + button.dataset.id;
    find('distributionTotals').textContent = '';
    find('distributionLines').replaceChildren();
    find('distributionStatus').textContent = '読み込み中…';
    find('distributionForm').querySelector('[type=submit]').disabled = true;
    dialog.showModal();
    const url = endpoint;
    try {
      const result = await api(url);
      if (!dialog.open || url !== endpoint) return;
      plan = result;
      find('distributionLines').innerHTML = plan.lines.map(line =>
        `<label>${line.purchase_date}　${esc(line.invoice_number)}<br>
        ${esc(line.order_number)}（枝番${line.branch_number}）　仕入 ${yen(line.amount_jpy)}
        <input type="number" min="0" step="1" inputmode="numeric" placeholder="配分額（円）"
          data-purchase="${line.id}" value="${line.yen || ''}"></label>`).join('') ||
        '前払日より後の仕入をインボイスに紐付けてください。';
      update();
    } catch (err) {
      find('distributionStatus').textContent = err.message;
    }
  });
  component.on(find('distributionLines'),'input','calculateDistribution',update);
  component.on(find('closeDistribution'),'click','closeDistribution',() => dialog.close());
  component.on(find('distributionForm'),'submit','saveDistribution',async () => {
    try {
      const lines = read();
      if (plan.used && !lines.some(x => x.yen) && !view.confirm('この決済の手動配分を解除しますか？')) return;
      await post(endpoint,{version:JSON.stringify(plan), lines});
      dialog.close();
      if (root.view.find('voucherDialog').open) await reload();
      else {
        await component.emit('refresh');
        component.emit('status',{text:'前払金の配分を保存しました'});
      }
    } catch (err) {
      find('distributionStatus').textContent = err.message;
    }
  });
}
