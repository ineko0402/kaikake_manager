export const stages = {
  waiting: '仕入待ち',
  match: '照合待ち',
  partial: '一部入荷',
  payable: '送金待ち',
  review: '要確認',
  done: '完了',
};

export function stageOf(i) {
  if (i.arrival_pending) return 'partial';
  if (i.usage_class === 'undetermined' || i.remaining_minor < 0) return 'review';
  if (i.usage_class === 'purchase') {
    if (!i.purchase_count) {
      if (i.settlement_method === 'advance' && i.remaining_minor > 0) return 'payable';
      return i.has_unlinked_purchases ? 'match' : 'waiting';
    }
    if (i.currency === 'JPY' && i.purchase_jpy !== (i.goods_minor ?? i.total_minor)) return 'review';
  }
  if (!i.remaining_minor) return 'done';
  return i.settlement_method === 'offset' ? 'review' : 'payable';
}

export function reviewReason(i) {
  if (i.usage_class === 'undetermined') return '用途未確定';
  if (i.remaining_minor < 0) return '返品・値引';
  if (i.currency === 'JPY' && i.usage_class === 'purchase' && i.purchase_count &&
      i.purchase_jpy !== (i.goods_minor ?? i.total_minor)) return '仕入差額あり';
  return '相殺待ち';
}
