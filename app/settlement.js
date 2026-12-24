'use strict';

module.exports = function settlement({ get, all, run, fail, integer, log, tx }) {
  const distributed = id => get('SELECT COALESCE(SUM(yen),0) total FROM advance_distribution WHERE payment_id=?', id).total;
  const shares = id => all('SELECT purchase_id, yen FROM advance_distribution WHERE payment_id=? ORDER BY purchase_id', id);

  function transferWarning(i) {
    if (i.total_minor < 0) return '';
    if (i.usage_class === 'undetermined') return '用途未確定';
    if (i.usage_class !== 'purchase') return '';
    if (i.arrival_pending && i.settlement_method !== 'advance') return '一部入荷';
    const purchase = get("SELECT SUM(amount_jpy) yen FROM purchases WHERE invoice_id=? AND status='active'",i.id);
    if (purchase.yen == null) return i.settlement_method === 'advance' ? '' : '未照合';
    return i.currency === 'JPY' && purchase.yen !== (i.goods_minor ?? i.total_minor) ? '仕入差額あり' : '';
  }

  function cancel(id) {
    const old = shares(id);
    if (!old.length) return;
    run('DELETE FROM advance_distribution WHERE payment_id=?', id);
    log('payment', id, 'distribution_cancel', old, []);
  }

  function checkDate(id, day) {
    if (get(`SELECT 1 FROM advance_distribution d JOIN payments p ON p.id=d.payment_id
        WHERE d.purchase_id=? AND p.payment_date>=?`, id, day))
      fail(409, '前払日以前に変更するには先に配分を解除してください');
  }

  function plan(id) {
    const p = get("SELECT * FROM payments WHERE id=? AND method='advance' AND status='active'", id);
    if (!p) fail(404, '有効な前払がありません');
    const total = p.currency === 'JPY' ? p.amount_minor : p.advance_jpy;
    if (total == null) fail(409, '決済履歴から前払円額を登録してください');
    const lines = all(`SELECT DISTINCT u.id,u.purchase_date,u.order_number,u.branch_number,u.amount_jpy,
          i.id invoice_id,i.invoice_number,COALESCE(d.yen,0) yen,
          (SELECT SUM(amount_minor) FROM allocations WHERE payment_id=a.payment_id
            AND invoice_id=i.id AND status='active') allocated
        FROM allocations a JOIN invoices i ON i.id=a.invoice_id
        JOIN purchases u ON u.invoice_id=i.id
        LEFT JOIN advance_distribution d ON d.purchase_id=u.id AND d.payment_id=a.payment_id
        WHERE a.payment_id=? AND a.status='active' AND i.status='active' AND u.status='active'
          AND i.usage_class NOT IN ('freight','non_purchase') AND u.purchase_date>?
        ORDER BY u.purchase_date,u.id`, id, p.payment_date);
    const used = distributed(id);
    return {id,total,used,remaining:total-used,currency:p.currency,lines};
  }

  function distribution(id, body) {
    if (!body) return plan(id);
    return tx(() => {
      const current = plan(id);
      if (body.version !== JSON.stringify(current)) fail(409, '配分対象が変わりました。開き直してください');
      if (!Array.isArray(body.lines) || body.lines.length !== current.lines.length) fail(400, '配分対象が不正です');
      const old = shares(id);
      run('DELETE FROM advance_distribution WHERE payment_id=?', id);
      let left = current.total;
      const byInvoice = new Map();
      for (const [index, line] of body.lines.entries()) {
        if (current.lines[index].id !== line.id || !Number.isSafeInteger(line.yen) || line.yen < 0)
          fail(400, '配分額は0以上の整数で入力してください');
        const target = current.lines[index];
        const sum = (byInvoice.get(target.invoice_id) || 0) + line.yen;
        byInvoice.set(target.invoice_id, sum);
        if (current.currency === 'JPY' && sum > target.allocated)
          fail(400, 'インボイスへの充当額を超えています');
        left -= line.yen;
        if (left < 0) fail(400, '前払円額を超えています');
        if (line.yen) run('INSERT INTO advance_distribution VALUES(?,?,?)', id, line.id, line.yen);
      }
      log('payment', id, 'distribution', old, shares(id));
      return plan(id);
    });
  }

  function annotate(month, payments, arrivals) {
    // When any part of a payment is manually distributed, never reuse its full amount.
    const sources = all(`SELECT DISTINCT u.id,p.id payment_id,d.yen,
        EXISTS(SELECT 1 FROM advance_distribution x WHERE x.payment_id=p.id) manual
      FROM purchases u JOIN allocations a ON a.invoice_id=u.invoice_id
      JOIN payments p ON p.id=a.payment_id
      LEFT JOIN advance_distribution d ON d.payment_id=p.id AND d.purchase_id=u.id
      WHERE u.purchase_date BETWEEN ? AND ? AND p.payment_date<u.purchase_date
        AND p.method='advance' AND p.status='active' AND a.status='active'
      ORDER BY u.id,p.id`,month+'-01',month+'-31');
    const map = new Map();
    for (const source of sources) {
      if (!map.has(source.id)) map.set(source.id, []);
      map.get(source.id).push(source);
    }
    for (const row of arrivals) {
      const parts = map.get(row.id) || [];
      row.parts = parts;
      if (parts.some(p => p.manual)) {
        row.distribution_jpy = parts.reduce((n,p) => n + (p.yen || 0),0);
        row.incomplete = parts.some(p => !p.yen);
      }
    }
    const marks = new Map(all('SELECT * FROM voucher_marks WHERE month=?',month)
      .map(m => [m.kind + m.row_id, m]));
    for (const [kind, rows] of Object.entries({payments,arrivals})) {
      for (const row of rows) {
        const key = kind + row.id;
        const saved = marks.get(key)?.snapshot;
        marks.delete(key);
        const version = JSON.stringify(row);
        row.posting = !saved ? 'open' : saved === version ? 'posted' : 'changed';
        if (row.posting === 'changed') row.previous = JSON.parse(saved);
        row.version = version;
      }
    }
    const removed = [...marks.values()].map(m => {
      const previous = JSON.parse(m.snapshot);
      const purchase = m.kind === 'arrivals' && get("SELECT purchase_date FROM purchases WHERE id=? AND status='active'",m.row_id);
      const moved = purchase && !purchase.purchase_date.startsWith(month);
      return {id:m.row_id,kind:m.kind,previous,version:m.snapshot,posting:'changed',
        reason:moved ? '仕入日変更 ' + purchase.purchase_date : '取消・対象外'};
    });
    return { payments, arrivals, removed };
  }

  function mark(body, worksheet) {
    return tx(() => {
      const {month,kind,action,version} = body;
      const id = integer(body.id,'明細ID',true);
      if (!['payments','arrivals'].includes(kind) || !['post','undo','ack'].includes(action))
        fail(400,'転記操作が不正です');
      const data = worksheet(month,true);
      const current = action === 'ack' ? data.removed.find(x => x.kind===kind && x.id===id)
        : data[kind].find(x => x.id===id);
      if (!current || current.version !== version) fail(409,'対象が変わりました。用紙を開き直してください');
      const prior = get('SELECT snapshot FROM voucher_marks WHERE month=? AND kind=? AND row_id=?',month,kind,id);
      if (action === 'post')
        run('INSERT OR REPLACE INTO voucher_marks VALUES(?,?,?,?)',month,kind,id,version);
      else run('DELETE FROM voucher_marks WHERE month=? AND kind=? AND row_id=?',month,kind,id);
      log('voucher',id,action,{kind,month,old:prior?.snapshot},{kind,month,version});
      return {ok:true};
    });
  }

  return { transferWarning, distributed, checkDate, cancel, distribution, annotate, mark };
};
