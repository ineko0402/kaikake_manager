import assert from 'node:assert/strict';
import { stageOf } from '../app/public/ui/workflow.js';

export async function checkSettlement(api,supplier_id) {
  const add = async (date,amount) => (await api('purchases/import',{
    text:'T002\tARR-'+amount+'\t'+date+'\t'+amount
  })).ids[0];
  const check = async (name,method,usage_class,purchase_ids=[]) => {
    const {id} = await api('invoices',{supplier_id,invoice_number:name,invoice_date:'2030-01-01',
      total:'100',settlement_method:method,usage_class,purchase_ids,
      ...(method==='advance' ? {due_date:'2030-03-11'} : {})});
    const row = (await api('transfers?month=2030-03')).find(x=>x.id===id);
    if(row.needsReview) await assert.rejects(api('transfers/confirm',{payment_date:'2030-03-11',
      items:[{invoice_id:id,reviewed:'',expected_balance:100}]}),/照合状況/);
    await api('invoices/'+id+'/cancel',{reason:'確認終了'});
    return row.needsReview;
  };
  assert.equal(await check('UNTIED','transfer','purchase'),'未照合');
  assert.equal(await check('ADV','advance','purchase'),'');
  assert.equal(await check('FEE','transfer','freight'),'');
  assert.equal(await check('UNKNOWN','transfer','undetermined'),'用途未確定');
  const mismatch = await add('2030-01-02',120);
  assert.equal(await check('DIFF','transfer','purchase',[mismatch]),'仕入差額あり');
  await api('purchases/'+mismatch+'/cancel',{reason:'テスト終了'});
  const may = await add('2031-05-01',600000);
  const june = await add('2031-06-03',400000);
  const inv = await api('invoices',{supplier_id,invoice_number:'ADV-SPLIT',
    invoice_date:'2031-04-01',due_date:'2031-04-10',total:'1000000',settlement_method:'advance',
    arrival_pending:true,purchase_ids:[may]});
  const pay = await api('payments',{supplier_id,method:'advance',payment_date:'2031-04-10',
    amount:'1000000',allocations:[{invoice_id:inv.id,amount:'1000000'}]});
  const stage = async () => stageOf((await api('invoices')).find(x=>x.id===inv.id));
  assert.equal(await stage(),'partial');
  const sheet = m => api('payments/worksheet?include=arrivals&month=2031-'+m);
  const mark = (month,kind,row,action='post') => api('voucher-mark',{
    month:'2031-'+month,kind,id:row.id,version:row.version,action});
  const path = 'payments/'+pay.id+'/distribution';
  const save = async (...amounts) => {
    const plan = await api(path);
    return api(path,{version:JSON.stringify(plan),lines:plan.lines.map((x,i)=>({id:x.id,yen:amounts[i]}))});
  };
  assert.equal((await save(600000)).remaining,400000);
  await api('invoices/'+inv.id+'/purchases',{purchase_ids:[june],arrival_pending:false});
  assert.equal(await stage(),'done');
  assert.equal((await api(path)).remaining,400000);
  await assert.rejects(save(600000,400001),/超え/);
  assert.equal((await api(path)).used,600000);
  assert.equal((await save(600000,400000)).remaining,0);
  const a = (await sheet('04')).payments[0];
  await mark('04','payments',a);
  const b = (await sheet('05')).arrivals[0];
  assert.equal(b.posting,'open');
  assert.equal(b.distribution_jpy,600000);
  assert.equal((await sheet('06')).arrivals[0].distribution_jpy,400000);
  await mark('05','arrivals',b);
  assert.equal((await sheet('05')).arrivals[0].posting,'posted');
  await save(500000,400000);
  assert.equal((await sheet('05')).arrivals[0].posting,'changed');
  await assert.rejects(mark('05','arrivals',b),/対象が変わり/);
  const move = purchase_date => api('purchases/'+may,{order_number:'ARR-600000',
    amount_jpy:600000,purchase_date,reason:'日付訂正'},'PUT');
  await assert.rejects(move('2031-04-01'),/配分/);
  await move('2031-07-01');
  const old = (await sheet('05')).removed[0];
  assert.match(old.reason,/2031-07/);
  assert.equal((await sheet('07')).arrivals[0].posting,'open');
  await mark('05','arrivals',old,'ack');
  assert.equal((await sheet('05')).removed.length,0);
  await api('payments/'+pay.id+'/cancel',{reason:'取消テスト'});
  assert.equal((await sheet('04')).removed[0].id,pay.id);
  assert.equal((await sheet('06')).arrivals.length,0);
  await api('invoices/'+inv.id+'/cancel',{reason:'テスト終了'});
  for(const id of [may,june]) await api('purchases/'+id+'/cancel',{reason:'テスト終了'});
}
