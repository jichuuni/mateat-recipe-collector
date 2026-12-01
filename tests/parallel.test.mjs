import test,{before,after,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {initializeDatabase} from '../miwork/database.mjs';
import {QueueStore,QueueError} from '../miwork/store.mjs';
import {Processor,startWorker} from '../miwork/processor.mjs';
import {FollowupStore} from '../miwork/followup.mjs';
import {workerConfig} from '../miwork/worker-config.mjs';
import {rosterRows} from '../src/scope.js';
const reference=JSON.parse(await readFile(new URL('../public/reference.json',import.meta.url),'utf8'));
const roster=rosterRows(JSON.parse(await readFile(new URL('../public/roster.json',import.meta.url),'utf8')));
const user={id:'00000000-0000-4000-8000-000000000001'},wait=ms=>new Promise(r=>setTimeout(r,ms));
let engine,db,store,index=980000;
const source={post:async()=>({text:'재료\n계란 2개\n직접 만들어 먹는 레시피. 계란을 풀어 섞고 프라이팬에 익힙니다.',title:'계란 레시피',published_date:'2026-08-01',author:'시험',collection_method:'test_fixture'})};
before(async()=>{engine=new PGlite();await engine.waitReady;db={mode:'local_postgres',query:(s,p)=>engine.query(s,p),exec:s=>engine.exec(s),transaction:fn=>engine.transaction(tx=>fn({query:(s,p)=>tx.query(s,p)}))};await initializeDatabase(db,{localAuth:true});await db.query('insert into auth.users(id) values($1)',[user.id]);await db.query('insert into public.collector_members(user_id) values($1)',[user.id]);store=new QueueStore(db,roster);});
afterEach(async()=>{await db.query("update mateat_mock.collection_runs set status='paused' where status in ('queued','running')");await db.query("update mateat_mock.collection_jobs set status='failed',leased_until=null where status='running'");});
after(async()=>engine.close());
async function create(n=3,extra={}){return store.create(user,{mode:'extract',permission_confirmed:true,urls:Array.from({length:n},()=>`https://blog.naver.com/sample_blog_001/${index++}`),...extra});}
async function seed(n=3){const run=await create(n),p=new Processor(store,{source,reference,model:{ready:false}});for(let i=0;i<n;i++)await p.runOnce(undefined,{lane:'source'});return run;}
async function pending(runs){return (await db.query("select count(*)::int n from mateat_mock.collection_jobs j join mateat_mock.collection_runs r using(run_id) where j.run_id=any($1::uuid[]) and r.status in ('queued','running') and j.status in ('queued','running')",[runs])).rows[0].n;}
async function drive(processor,runs,split){const deadline=Date.now()+20000;const lanes=split?[{lane:'source'},{lane:'ai',aiConcurrency:2},{lane:'ai',aiConcurrency:2}]:[undefined];await Promise.all(lanes.map(async lane=>{while(await pending(runs)){if(Date.now()>deadline)throw Error('Local queue timed out');await processor.runOnce(undefined,lane);await wait(2);}}));}
test('기본 설정은 단일 처리이며 명시적 설정에서만 원문 1·AI 2개로 작동한다',async()=>{
 assert.equal(workerConfig({}).mode,'serial');assert.equal(workerConfig({}).maxParallelJobs,1);assert.equal(workerConfig({COLLECTOR_WORKER_MODE:'split'}).maxParallelJobs,3);assert.throws(()=>workerConfig({COLLECTOR_AI_CONCURRENCY:'3'}));
 const lanes=[];const worker=startWorker({runOnce:async(signal,options)=>{lanes.push(options.lane);await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));}},{mode:'split',aiConcurrency:2});assert.deepEqual(lanes,['source','ai','ai']);worker.stop();await worker.done;
});
test('여러 실행기가 경쟁해도 DB가 원문 1개·AI 2개 제한과 작업 소유권을 지킨다',async()=>{
 await seed(4);await create(2);
 const claims=await Promise.all(Array.from({length:6},()=>store.claim({lane:'ai',aiConcurrency:2})));const active=claims.filter(Boolean);assert.equal(active.length,2);assert.equal(new Set(active.map(j=>j.job_id)).size,2);
 assert.ok(await store.claim({lane:'source'}));assert.equal(await store.claim({lane:'source'}),null);assert.equal(await store.claim(),null);
 const counts=(await db.query("select kind,count(*)::int n from mateat_mock.collection_jobs where status='running' group by kind")).rows;assert.equal(counts.find(r=>r.kind==='extract').n,2);assert.equal(counts.filter(r=>r.kind!=='extract').reduce((n,r)=>n+r.n,0),1);
});
test('동일 원문의 중복 추출은 동시에 배정하지 않고 완료 후 캐시를 재사용한다',async()=>{
 const url=`https://blog.naver.com/sample_blog_001/${index++}`,a=await create(0,{urls:[url]}),b=await create(0,{urls:[url]});let calls=0;
 const p=new Processor(store,{source,reference,model:{ready:true,name:'gpt-5.6-luna',extract:async()=>{calls++;await wait(80);return {content_type:'recipe',recipes:[structuredClone(reference.example)]};}}});
 await drive(p,[a,b],true);assert.equal(calls,1);assert.equal((await db.query("select count(*)::int n from mateat_mock.collection_jobs where run_id=any($1::uuid[]) and result->>'reason'='existing_extraction'",[[a,b]])).rows[0].n,1);
});
test('정지된 작업의 새 요청은 막고 만료된 AI 요청은 자동 재호출하지 않는다',async()=>{
 const run=await seed(3),a=await store.claim({lane:'ai'}),b=await store.claim({lane:'ai'});await store.markAIStarted(a,'gpt-5.6-luna');await store.control(run,user,'pause');assert.equal(await store.claim({lane:'ai'}),null);
 await db.query("update mateat_mock.collection_jobs set leased_until=now()-interval '1 second' where job_id=$1",[a.job_id]);assert.equal(await store.claim({lane:'ai'}),null);const stale=(await db.query('select status,error_code from mateat_mock.collection_jobs where job_id=$1',[a.job_id])).rows[0];assert.equal(stale.status,'failed');assert.equal(stale.error_code,'AI_RESULT_UNCERTAIN');assert.equal((await db.query('select status from mateat_mock.collection_jobs where job_id=$1',[b.job_id])).rows[0].status,'running');
});
test('두 AI 결과를 저장해도 재료·단계·작업 수가 맞고 형식 오류·HTTP 실패는 다른 글 처리를 막지 않는다',async()=>{
 const run=await create(6),jobs=(await db.query('select payload from mateat_mock.collection_jobs where run_id=$1 order by created_at,job_id',[run])).rows,urls=jobs.map(j=>j.payload.url);let live=0,peak=0;
 const p=new Processor(store,{source,reference,model:{ready:true,name:'gpt-5.6-luna',extractWithUsage:async s=>{live++;peak=Math.max(peak,live);try{await wait(100);const i=urls.indexOf(s.source_url);if(i===5){const e=new QueueError('MODEL_HTTP_ERROR','fixture');e.modelCall={status:'failed',http_status:500};throw e;}return {envelope:i===4?{content_type:'other',recipes:[]}:i===3?{content_type:'recipe',recipes:[{}]}:{content_type:'recipe',recipes:[structuredClone(reference.example)]},observation:{status:'succeeded',http_status:200}};}finally{live--;}}}});
 await drive(p,[run],true);assert.equal(peak,2);
 const totals=(await db.query("select count(*)::int jobs,count(*) filter(where status='failed')::int failed,count(*) filter(where result->>'extraction_status'='valid')::int valid,count(*) filter(where result->>'extraction_status'='invalid')::int invalid from mateat_mock.collection_jobs where run_id=$1",[run])).rows[0];assert.equal(totals.valid,3);assert.equal(totals.invalid,1);assert.equal(totals.failed,1);const status=await store.status(run,user);assert.equal(status.counts.done+status.counts.failed,12);assert.equal(status.status,'partial');
 const mismatch=(await db.query("select count(*)::int n from mateat_mock.recipes r where r.post_id in(select result->>'post_id' from mateat_mock.collection_jobs where run_id=$1) and (jsonb_array_length(original_record->'ingredients')<>(select count(*) from mateat_mock.recipe_ingredients x where x.recipe_id=r.recipe_id) or jsonb_array_length(original_record->'steps')<>(select count(*) from mateat_mock.recipe_steps x where x.recipe_id=r.recipe_id))",[run])).rows[0].n;assert.equal(mismatch,0);
});
test('모의 응답으로 단일 처리와 원문 1·AI 2 처리 시간을 같은 조건에서 비교한다',async t=>{
 const results=[];
 for(const split of [false,true]){const run=await create(6,{assignee_label:'자동 수집'});let sourceLive=0,aiLive=0,sourcePeak=0,aiPeak=0,overlap=0,calls=0;
  const p=new Processor(store,{reference,source:{post:async()=>{sourceLive++;sourcePeak=Math.max(sourcePeak,sourceLive);if(aiLive)overlap++;try{await wait(40);return source.post();}finally{sourceLive--;}}},model:{ready:true,name:'gpt-5.6-luna',extract:async()=>{calls++;aiLive++;aiPeak=Math.max(aiPeak,aiLive);try{await wait(250);return {content_type:'recipe',recipes:[structuredClone(reference.example)]};}finally{aiLive--;}}}});
  const start=performance.now();await drive(p,[run],split);const elapsed_ms=Math.round(performance.now()-start);assert.equal(calls,6);assert.equal(sourcePeak,1);assert.equal(aiPeak,split?2:1);if(split)assert.ok(overlap>0);
  results.push({mode:split?'source1_ai2':'serial',posts:6,ai_calls:calls,source_peak:sourcePeak,ai_peak:aiPeak,source_calls_overlapping_ai:overlap,elapsed_ms});
  if(split){const followup=new FollowupStore(store),watch=await followup.plan(user);await Promise.all([followup.tick(),followup.tick(),followup.tick()]);assert.equal((await store.own(watch,user)).status,'complete');assert.equal((await db.query("select count(*)::int n from mateat_mock.collection_events where run_id=$1 and code='followup_scheduled'",[watch])).rows[0].n,1);}
 }
 const report={environment:'local_in_memory_pglite_with_mock_sources_and_mock_ai',real_miwork_calls:0,production_changed:false,source_delay_ms:40,ai_delay_ms:250,poll_delay_ms:2,production_poll_delay_ms:1500,results,speedup:Math.round(results[0].elapsed_ms/results[1].elapsed_ms*100)/100};
 const dir=new URL('../outputs/parallel-test-20261201/',import.meta.url);await mkdir(dir,{recursive:true});await writeFile(new URL('benchmark.json',dir),JSON.stringify(report,null,2));t.diagnostic(JSON.stringify(report));
});
test('새 기간에는 저장 원문과 기존 AI 결과를 재사용하고 이전 실패를 자동 재호출하지 않는다',async()=>{
 for(const failed of [false,true]){
  const url=`https://blog.naver.com/sample_blog_001/${index++}`;let calls=0;const first=await create(0,{urls:[url]});
  const p=new Processor(store,{reference,source,model:{ready:true,name:'gpt-5.6-luna',extract:async()=>{calls++;if(failed)throw new QueueError('MODEL_RESPONSE_UNCERTAIN','fixture');return {content_type:'recipe',recipes:[structuredClone(reference.example)]};}}});await drive(p,[first],true);
  if(!failed)await db.query("update mateat_mock.extraction_records set prompt_version='older-prompt' where post_id in(select result->>'post_id' from mateat_mock.collection_jobs where run_id=$1)",[first]);
  const next=await create(0,{urls:[url]});await db.query("update mateat_mock.collection_runs set config=config||'{\"reuse_any_extraction\":true}'::jsonb where run_id=$1",[next]);await drive(p,[next],true);assert.equal(calls,1);
  const row=(await db.query("select result from mateat_mock.collection_jobs where run_id=$1 and kind='extract'",[next])).rows[0];assert.equal(row.result.reason,failed?'prior_ai_attempt_needs_review':'existing_extraction');
 }
});
test('아직 해당 기간 자료가 없는 블로거의 원문·AI 작업을 먼저 배정한다',async()=>{
 const known=await seed(1),post=(await db.query("select result->>'post_id' id from mateat_mock.collection_jobs where run_id=$1 and kind='collect'",[known])).rows[0].id;await db.query("insert into mateat_mock.recipes(recipe_id,post_id,recipe_name) values('R_coverage',$1,'기존 요리')",[post]);
 const fresh=`https://blog.naver.com/sample_blog_059/${index++}`,covered=`https://blog.naver.com/sample_blog_001/${index++}`,run=await create(0,{urls:[covered,fresh]});
 const claim=await store.claim({lane:'source'});assert.equal(claim.payload.url,fresh);await new Processor(store,{source,reference,model:{ready:false}}).process(claim);const ai=await store.claim({lane:'ai'});assert.match(ai.payload.post_id,/sample_blog_059/);
});

 test('명단 순서 모드에서는 기존 자료 유무와 등록 시간보다 블로거 순위를 우선한다',async()=>{
 const second=await create(0,{urls:[`https://blog.naver.com/sample_blog_002/${index++}`]});
 const first=await create(1);
 await db.query("update mateat_mock.collection_runs set config=config||'{\"queue_order\":\"roster\"}'::jsonb where run_id=any($1::uuid[])",[[first,second]]);
 const p=new Processor(store,{source,reference,model:{ready:false}});
 const a=await store.claim({lane:'source'});assert.equal(a.run_id,first);await p.process(a);
 const b=await store.claim({lane:'source'});assert.equal(b.run_id,second);await p.process(b);
 const ai=await store.claim({lane:'ai'});assert.equal(ai.run_id,first);
 const ai2=await store.claim({lane:'ai'});assert.equal(ai2.run_id,second);
 assert.equal(await store.claim({lane:'ai'}),null);
 });
