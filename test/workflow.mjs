import assert from 'node:assert/strict';
import { stageOf } from '../app/public/ui/workflow.js';

const normal = {
  usage_class: 'purchase', currency: 'JPY', total_minor: 11000,
  settlement_method: 'transfer', remaining_minor: 11000, purchase_count: 0,
};
const advance = { ...normal, settlement_method: 'advance' };
const linked = { ...normal, purchase_count: 1, purchase_jpy: 10000 };
assert.equal(stageOf(normal), 'waiting');
assert.equal(stageOf({ ...normal, has_unlinked_purchases: true }), 'match');
assert.equal(stageOf(linked), 'review');
assert.equal(stageOf({ ...linked, goods_minor: 10000 }), 'payable');
assert.equal(stageOf({ ...linked, goods_minor: 10000, remaining_minor: 0 }), 'done');
assert.equal(stageOf(advance), 'payable');
assert.equal(stageOf({ ...advance, remaining_minor: 0 }), 'waiting');
assert.equal(stageOf({ ...advance, remaining_minor: 0, has_unlinked_purchases: true }), 'match');
assert.equal(stageOf({ ...advance, remaining_minor: 0, purchase_count: 1, purchase_jpy: 11000 }), 'done');
assert.equal(stageOf({ ...normal, usage_class: 'freight' }), 'payable');
assert.equal(stageOf({ ...normal, usage_class: 'undetermined' }), 'review');
assert.equal(stageOf({ ...normal, remaining_minor: -500 }), 'review');
