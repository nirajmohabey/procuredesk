import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {Worker} from 'node:worker_threads';
import {createPostgresDatabase} from '../src/server/postgres.ts';
import * as service from '../src/server/service.ts';
import {publishDispatchBatch} from '../src/server/queue-dispatch.ts';
// A date in the future, whatever day this runs.
const NEEDED_BY = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

try{process.loadEnvFile?.('.env.local');}catch(error){if(error.code!=='ENOENT')throw error;}
const connectionString=process.env.POSTGRES_TEST_DATABASE_URL||process.env.DATABASE_URL_UNPOOLED||process.env.DATABASE_URL;
if(!connectionString)throw new Error('Set POSTGRES_TEST_DATABASE_URL or the dedicated ProcureDesk DATABASE_URL before running PostgreSQL integration tests.');
const db=createPostgresDatabase(connectionString),owners=new Set();
const key=()=>randomUUID();
after(async()=>{try{for(const owner of owners)await db.prepare('DELETE FROM workspaces WHERE owner=?').bind(owner).run();}finally{await db.close();}});

test('PG11: outbox publication survives interrupted sends, partial acceptance and explicit requeue', async () => {
  // The relay scans all workspaces. Give it a fresh schema containing only this test's jobs.
  const schema = 'pd_relay_' + randomUUID().replaceAll('-', '');
  const target = new URL(connectionString);
  target.searchParams.set('options', '-csearch_path=' + schema);
  const isolated = createPostgresDatabase(target.toString());
  await db.pool.query('CREATE SCHEMA ' + schema);
  try {
    for (const migration of ['0001_initial.sql', '0002_outbox_publication.sql']) {
      await isolated.pool.query(await readFile(new URL('../postgres/' + migration, import.meta.url), 'utf8'));
    }
    const atlas = await service.ensureWorkspace(isolated, 'relay-owner', 'atlas');
    const nova = await service.ensureWorkspace(isolated, 'relay-owner', 'nova');
    const acceptAll = async entries => entries.map(item => item.Id);
    const batch = fn => publishDispatchBatch(isolated, fn);
    const marker = scope => isolated.prepare('SELECT queue_generation,queue_published_at FROM outbox WHERE scope=? AND id=?').bind(scope, 'JOB-1039').first();
    let initialMessages;
    await assert.rejects(batch(async entries => {
      initialMessages = entries.map(x => x.MessageBody);
      throw new Error('Lost response after transport accepted the batch');
    }), /Lost response/);
    assert.equal((await marker(atlas)).queue_published_at, null);
    assert.equal((await marker(nova)).queue_published_at, null);
    assert.deepEqual(await batch(async entries => {
      assert.deepEqual(entries.map(x => x.MessageBody), initialMessages);
      return [entries.find(x => JSON.parse(x.MessageBody).scope === atlas).Id];
    }), { candidates: 2, published: 1, failed: 1 });
    assert.ok((await marker(atlas)).queue_published_at);
    assert.equal((await marker(nova)).queue_published_at, null);
    assert.deepEqual(await batch(acceptAll), { candidates: 1, published: 1, failed: 0 });
    assert.deepEqual(await batch(() => assert.fail('Delivered publications must stop polling')), { candidates: 0, published: 0, failed: 0 });
    await isolated.prepare("UPDATE outbox SET status='failed',attempts=5 WHERE scope=? AND id='JOB-1039'").bind(atlas).run();
    const retry = () => service.executeAction(isolated, 'relay-owner', { action: 'retry', actor: 'alex', org: 'atlas', jobId: 'JOB-1039' }, randomUUID());
    await retry();
    assert.deepEqual(await marker(atlas), { queue_generation: 1, queue_published_at: null });
    await batch(async entries => {
      await isolated.prepare("UPDATE outbox SET status='failed',attempts=5 WHERE scope=? AND id='JOB-1039'").bind(atlas).run();
      await retry();
      return entries.map(item => item.Id);
    });
    assert.deepEqual(await marker(atlas), { queue_generation: 2, queue_published_at: null });
    assert.deepEqual(await batch(acceptAll), { candidates: 1, published: 1, failed: 0 });
  } finally {
    await isolated.close();
    await db.pool.query('DROP SCHEMA ' + schema + ' CASCADE');
  }
});

async function race(argsList,options={}){
 const barrier=new SharedArrayBuffer(4),signal=new Int32Array(barrier);let ready=0;
 const workers=[],promises=argsList.map(args=>new Promise((resolve,reject)=>{
  const worker=new Worker(new URL('./postgres-race-worker.mjs',import.meta.url),{workerData:{connectionString,barrier,args,...options}});workers.push(worker);
  const timer=setTimeout(()=>reject(new Error('PostgreSQL race worker timed out')),90000);
  worker.on('message',message=>{if(message.type==='ready'){ready++;if(ready===argsList.length){Atomics.store(signal,0,1);Atomics.notify(signal,0,argsList.length);}}else if(message.type==='result'){clearTimeout(timer);resolve(message);}});
  worker.once('error',error=>{clearTimeout(timer);reject(error);});
  worker.once('exit',code=>{if(code!==0){clearTimeout(timer);reject(new Error('PostgreSQL race worker exited '+code));}});
 }));
 try{return await Promise.all(promises);}finally{await Promise.all(workers.map(worker=>worker.terminate()));}
}
async function fixture({keepSeeds=false}={}){
 const owner='pg-integration-'+randomUUID();owners.add(owner);const org='atlas';
 await service.ensureWorkspace(db,owner,org);const scope=await service.scopeFor(owner,org);
 const f={db,owner,org,scope};if(!keepSeeds)await clear(f);return f;
}
async function clear(f){await db.batch([
 db.prepare('DELETE FROM requests WHERE scope=?').bind(f.scope),
 db.prepare('DELETE FROM audit WHERE scope=?').bind(f.scope),
 db.prepare('DELETE FROM idempotency WHERE scope=?').bind(f.scope),
 db.prepare('UPDATE budgets SET reserved_cents=0,spent_cents=0,limit_cents=10000 WHERE scope=?').bind(f.scope),
]);}
const action=(f,actionName,fields={},actor='maya',idempotencyKey=key())=>service.executeAction(db,f.owner,{action:actionName,actor,org:f.org,...fields},idempotencyKey);
async function submitted(f,amountCents=7000,actor='maya'){
 const result=await action(f,'create',{title:'PostgreSQL test purchase',vendor:'Test vendor',amountCents,department:'Engineering',category:'Equipment',neededBy:NEEDED_BY,description:'An isolated PostgreSQL acceptance fixture.'},actor);
 await action(f,'submit',{requestId:result.requestId},actor);return result.requestId;
}
async function approved(f,amount=7000){const requestId=await submitted(f,amount);const result=await action(f,'approve',{requestId},'alex');return {requestId,orderId:result.orderId};}
/** The vendor has the order, and no worker has acknowledged it yet. */
async function accepted(f,amount=7000){const order=await approved(f,amount);await db.prepare('INSERT INTO vendor_orders(scope,order_id,amount_cents,accepted_at) VALUES(?,?,?,?)').bind(f.scope,order.orderId,amount,new Date().toISOString()).run();return order;}
const budget=f=>db.prepare("SELECT * FROM budgets WHERE scope=? AND id='eng'").bind(f.scope).first();
const count=async(f,table)=>(await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE scope=?`).bind(f.scope).first()).n;
async function rejected(promise,code){try{await promise;assert.fail('Expected '+code);}catch(error){if(error.code==='ERR_ASSERTION')throw error;assert.equal(error.code,code,error.message);}}
async function receipt(f,orderId,options={}){
 const secret=(await db.prepare('SELECT secret FROM workspaces WHERE scope=?').bind(f.scope).first()).secret;
 const raw=JSON.stringify({eventId:'evt-'+randomUUID(),orderId,amountCents:7000,currency:'USD',...options}),timestamp=String(Math.floor(Date.now()/1000));
 return [f.scope,raw,timestamp,await service.signReceipt(secret,raw,timestamp)];
}

test('PG12: older approvals remain visible after 489 drafts push the workspace above 500 requests', async () => {
  const f = await fixture({keepSeeds: true});
  const snapshot = () => service.snapshot(db, f.owner, f.org, 'alex');
  const pendingIds = ['REQ-1031', 'REQ-1032', 'REQ-1040', 'REQ-1041', 'REQ-1042'];
  function checkPending(state, ids, cents) {
    const pending = state.requests.filter(r => r.status === 'submitted');
    assert.deepEqual(pending.map(r => r.id).sort(), ids);
    assert.equal(pending.reduce((sum, r) => sum + r.amountCents, 0), cents);
  }

  const initial = await snapshot();
  assert.equal(initial.requests.length, 12);
  checkPending(initial, pendingIds, 1292900);
  // Clone the seed draft in one statement. REQ-1031 now falls exactly one row past 500.
  await db.prepare(`
    INSERT INTO requests(scope,id,number,title,vendor,amount_cents,budget_id,department,category,
                         needed_by,description,status,requester_id,requester_name,event_actor,created_at,updated_at)
    SELECT scope,'REQ-' || n,n,title,vendor,amount_cents,budget_id,department,category,
           needed_by,description,status,requester_id,requester_name,event_actor,
           '2026-11-24T10:00:00.000Z','2026-11-24T10:00:00.000Z'
    FROM requests CROSS JOIN generate_series(1043,1531) AS drafts(n)
    WHERE scope=? AND id='REQ-1033' AND status='draft'
  `).bind(f.scope).run();
  assert.equal(await count(f, 'requests'), 501);
  checkPending(await snapshot(), pendingIds, 1292900);

  const before = await budget(f);
  const approval = await action(f, 'approve', {requestId: 'REQ-1031'}, 'alex');
  assert.equal(approval.orderId, 'PO-1031');
  const approvedState = await snapshot();
  checkPending(approvedState, pendingIds.slice(1), 1082900);
  const request = approvedState.requests.find(r => r.id === 'REQ-1031');
  assert.equal(request?.status, 'approved');
  assert.equal(request.orderId, approval.orderId);
  assert.equal((await budget(f)).reserved_cents, before.reserved_cents + 210000);

  const resetKey = key();
  await action(f, 'reset', {}, 'admin', resetKey);
  const restored = await snapshot();
  assert.equal(restored.requests.length, 12);
  checkPending(restored, pendingIds, 1292900);
  assert.deepEqual(await budget(f), before);
  const saved = await submitted(f);
  const replay = await action(f, 'reset', {}, 'admin', resetKey);
  assert.equal(replay.replayed, true);
  assert.ok((await snapshot()).requests.some(row => row.id === saved));
});

test('PG01: 25 independent-connection approval races preserve one reservation',{timeout:600000},async()=>{
 const f=await fixture();
 for(let repetition=0;repetition<25;repetition++){
  if(repetition)await clear(f);
  const ids=[await submitted(f),await submitted(f)];
  const outcomes=await race(ids.map(requestId=>[f.owner,{action:'approve',actor:'alex',org:f.org,requestId},key()]));
  assert.equal(outcomes.filter(x=>x.ok).length,1,JSON.stringify(outcomes));
  assert.equal(outcomes.find(x=>!x.ok).error.code,'BUDGET_EXCEEDED');
  const b=await budget(f);assert.equal(b.reserved_cents,7000);assert.equal(b.spent_cents,0);assert.equal(b.limit_cents-b.reserved_cents-b.spent_cents,3000);
  assert.equal(await count(f,'purchase_orders'),1);assert.equal(await count(f,'outbox'),1);
 }
});
test('PG02: first-use seeding and request-number allocation survive concurrent connections',{timeout:180000},async()=>{
 const owner='pg-integration-'+randomUUID();owners.add(owner);
 const seeded=await race([[owner,'atlas'],[owner,'atlas']],{ensure:true});assert.ok(seeded.every(x=>x.ok),JSON.stringify(seeded));
 const scope=await service.scopeFor(owner,'atlas');assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM requests WHERE scope=?').bind(scope).first()).n,12);
 const input={action:'create',actor:'maya',org:'atlas',title:'Concurrent draft allocation',vendor:'Test vendor',amountCents:100,department:'Engineering',category:'Equipment',neededBy:NEEDED_BY,description:'Both valid creates must get different request numbers.'};
 const creates=await race([[owner,input,key()],[owner,input,key()]]);assert.ok(creates.every(x=>x.ok),JSON.stringify(creates));
 const numbers=await db.prepare('SELECT number FROM requests WHERE scope=? AND id IN (?,?)').bind(scope,...creates.map(x=>x.value.requestId)).all();assert.equal(new Set(numbers.results.map(x=>x.number)).size,2);
});
test('PG03: concurrent approval keys and input collisions roll back atomically',{timeout:180000},async()=>{
 const f=await fixture(),requestId=await submitted(f),sharedKey=key();
 const args=[f.owner,{action:'approve',actor:'alex',org:f.org,requestId},sharedKey];
 const outcomes=await race([args,args]);assert.ok(outcomes.every(x=>x.ok),JSON.stringify(outcomes));assert.equal(await count(f,'purchase_orders'),1);assert.equal((await budget(f)).reserved_cents,7000);
 const otherId=await submitted(f,1000);await rejected(action(f,'approve',{requestId:otherId},'alex',sharedKey),'IDEMPOTENCY_CONFLICT');assert.equal((await budget(f)).reserved_cents,7000);
});
test('PG04: tenant isolation and persona authorization remain server-side',{timeout:180000},async()=>{
 const f=await fixture(),requestId=await submitted(f);
 await rejected(action(f,'approve',{requestId},'jordan'),'FORBIDDEN');await rejected(action(f,'approve',{requestId},'maya'),'FORBIDDEN');
 await service.ensureWorkspace(db,f.owner,'nova');
 await rejected(service.executeAction(db,f.owner,{action:'approve',actor:'alex',org:'nova',requestId},key()),'NOT_FOUND');
 const otherOwner='pg-integration-'+randomUUID();owners.add(otherOwner);
 await service.ensureWorkspace(db,otherOwner,'atlas');
 await rejected(service.executeAction(db,otherOwner,{action:'approve',actor:'alex',org:'atlas',requestId},key()),'NOT_FOUND');
 const own=await submitted(f,1000,'alex');await rejected(action(f,'approve',{requestId:own},'alex'),'SELF_APPROVAL');
 assert.equal((await budget(f)).reserved_cents,0);
});
test('PG05: concurrent early signed receipts transfer once; acknowledgement cannot regress',{timeout:180000},async()=>{
 const f=await fixture(),{requestId,orderId}=await accepted(f),args=await receipt(f,orderId);
 const outcomes=await race([args,args],{receipt:true});assert.ok(outcomes.every(x=>x.ok),JSON.stringify(outcomes));assert.equal(await count(f,'receipts'),1);
 assert.equal((await budget(f)).reserved_cents,0);assert.equal((await budget(f)).spent_cents,7000);
 await service.processDispatch(db,f.scope);
 assert.equal((await db.prepare('SELECT status FROM requests WHERE scope=? AND id=?').bind(f.scope,requestId).first()).status,'received');
 const altered=[...args];altered[3]='0'.repeat(64);await rejected(service.handleReceipt(db,...altered),'WEBHOOK_SIGNATURE_INVALID');
 const collision=await receipt(f,orderId,{eventId:JSON.parse(args[1]).eventId,amountCents:6999});await rejected(service.handleReceipt(db,...collision),'EVENT_CONFLICT');assert.equal((await budget(f)).spent_cents,7000);
});
test('PG06: different receipt events racing on one order cannot double-transfer',{timeout:180000},async()=>{
 const f=await fixture(),{orderId}=await accepted(f),one=await receipt(f,orderId),two=await receipt(f,orderId);
 const outcomes=await race([one,two],{receipt:true});assert.ok(outcomes.every(x=>x.ok),JSON.stringify(outcomes));assert.equal(await count(f,'receipts'),2);assert.equal((await budget(f)).reserved_cents,0);assert.equal((await budget(f)).spent_cents,7000);
});
test('PG07: receipt key reuse for two orders commits only one movement',{timeout:180000},async()=>{
 const f=await fixture(),a=await accepted(f,3000),b=await accepted(f,3000),sharedKey=key();
 const outcomes=await race([a,b].map(({orderId})=>[f.owner,{action:'receive',actor:'alex',org:f.org,orderId},sharedKey]));assert.equal(outcomes.filter(x=>x.ok).length,1,JSON.stringify(outcomes));assert.equal(outcomes.find(x=>!x.ok).error.code,'IDEMPOTENCY_CONFLICT');assert.equal(await count(f,'receipts'),1);assert.equal((await budget(f)).spent_cents,3000);assert.equal((await budget(f)).reserved_cents,3000);
});
test('PG08: crashed delivery, stale leases, exhaustion, requeue and separate dispatch stay safe',{timeout:180000},async()=>{
 const f=await fixture(),{requestId,orderId}=await approved(f),now=Date.now();
 const first=await service.claimDispatch(db,f.scope,now),second=await service.claimDispatch(db,f.scope,now+31000);assert.ok(first&&second);assert.notEqual(first.leaseToken,second.leaseToken);
 await db.prepare('INSERT INTO vendor_orders(scope,order_id,amount_cents,accepted_at) VALUES(?,?,?,?)').bind(f.scope,orderId,7000,new Date(now).toISOString()).run();
 await service.acknowledgeDispatch(db,f.scope,second.id,second.leaseToken,now+32000);assert.equal((await service.acknowledgeDispatch(db,f.scope,first.id,first.leaseToken,now+33000)).acknowledged,false);
 assert.equal(await count(f,'vendor_orders'),1);assert.equal((await db.prepare('SELECT status FROM requests WHERE scope=? AND id=?').bind(f.scope,requestId).first()).status,'ordered');
 await clear(f);const fresh=await approved(f);
 for(let attempt=0;attempt<5;attempt++)await service.processDispatch(db,f.scope,{crashAfterAccept:true,nowMs:now+attempt*31000});
 await service.processDispatch(db,f.scope,{nowMs:now+5*31000});const failed=await db.prepare('SELECT * FROM outbox WHERE scope=? AND order_id=?').bind(f.scope,fresh.orderId).first();assert.equal(failed.status,'failed');assert.equal(failed.attempts,5);
 const before=await budget(f);await action(f,'retry',{jobId:failed.id},'alex');assert.equal((await db.prepare('SELECT status FROM outbox WHERE scope=? AND id=?').bind(f.scope,failed.id).first()).status,'pending');assert.deepEqual(await budget(f),before);assert.equal(await count(f,'vendor_orders'),1);
 const sent=await action(f,'dispatch',{},'alex');assert.equal(sent.orderId,fresh.orderId);assert.equal(await count(f,'vendor_orders'),1);assert.deepEqual(await budget(f),before);
});
test('PG09: database constraints and transaction-local row-count guard roll back',{timeout:180000},async()=>{
 const f=await fixture();await assert.rejects(db.prepare("UPDATE budgets SET reserved_cents=10001 WHERE scope=? AND id='eng'").bind(f.scope).run());
 await assert.rejects(db.batch([db.prepare("UPDATE budgets SET spent_cents=100 WHERE scope=? AND id='eng'").bind(f.scope),db.prepare('UPDATE requests SET reason=? WHERE scope=? AND id=?').bind('No record',f.scope,'missing'),db.prepare('INSERT INTO operation_guards(id,ok) VALUES(?,CASE WHEN changes()=1 THEN 1 ELSE 0 END)').bind(key())]));
 assert.equal((await budget(f)).spent_cents,0);assert.equal((await budget(f)).reserved_cents,0);
});
test('PG10: receipt races with another approval and with dispatch preserve the ledger',{timeout:180000},async()=>{
 const f=await fixture(),first=await accepted(f),waiting=await submitted(f);
 const outcomes=await race([
  [f.owner,{action:'receive',actor:'alex',org:f.org,orderId:first.orderId},key()],
  [f.owner,{action:'approve',actor:'alex',org:f.org,requestId:waiting},key()],
 ]);
 assert.equal(outcomes[0].ok,true,JSON.stringify(outcomes));assert.equal(outcomes[1].ok,false);assert.equal(outcomes[1].error.code,'BUDGET_EXCEEDED');
 assert.equal((await budget(f)).reserved_cents,0);assert.equal((await budget(f)).spent_cents,7000);assert.equal(await count(f,'purchase_orders'),1);
 await clear(f);const second=await accepted(f);
 const dispatchAndReceipt=await race([
  [f.owner,{action:'dispatch',actor:'alex',org:f.org},key()],
  [f.owner,{action:'receive',actor:'alex',org:f.org,orderId:second.orderId},key()],
 ]);
 assert.ok(dispatchAndReceipt.every(x=>x.ok),JSON.stringify(dispatchAndReceipt));
 assert.equal((await db.prepare('SELECT status FROM requests WHERE scope=? AND id=?').bind(f.scope,second.requestId).first()).status,'received');
 assert.equal((await db.prepare('SELECT status FROM outbox WHERE scope=? AND order_id=?').bind(f.scope,second.orderId).first()).status,'delivered');
 assert.equal((await budget(f)).reserved_cents,0);assert.equal((await budget(f)).spent_cents,7000);assert.equal(await count(f,'vendor_orders'),1);
});
