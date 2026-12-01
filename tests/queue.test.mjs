import test,{before,after,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {initializeDatabase,connectDatabase,checkedDatabaseUrl} from '../miwork/database.mjs';
import {QueueStore,PROMPT_VERSION} from '../miwork/store.mjs';
import {Processor} from '../miwork/processor.mjs';
import {createMiworkHandler} from '../miwork/http.mjs';
import {nodeServer} from '../miwork/server.mjs';
import {miworkModelConfig} from '../miwork/model.mjs';
import {rosterRows} from '../src/scope.js';
import {AUTH_ENV,USER} from './support.mjs';
const reference=JSON.parse(await readFile(new URL('../public/reference.json',import.meta.url),'utf8'));
const roster=rosterRows(JSON.parse(await readFile(new URL('../public/roster.json',import.meta.url),'utf8')));
const user={id:USER.id},other={id:'00000000-0000-4000-8000-000000000002'};
const url=n=>'https://blog.naver.com/sample_blog_001/'+n;
const post=(extra={})=>({text:'계란 두 개를 풀어 프라이팬에 익힙니다.',author:'테스트 작성자',published_date:'2026. 11. 22. 1:24',image_count:2,likes:null,comments:0,collection_method:'test_fixture',...extra});
let engine,db,store,index=50000;
async function enroll(target){await target.query('insert into auth.users(id) values($1),($2) on conflict do nothing',[user.id,other.id]);await target.query('insert into public.collector_members(user_id) values($1),($2) on conflict do nothing',[user.id,other.id]);}
function processor({source,model}={}){return new Processor(store,{source:source||{post:async()=>post()},model:model||{ready:false,name:'deepseek-v4-flash',extract:async()=>{throw Error('not configured');}},reference});}
const create=(urls,mode='inspect')=>store.create(user,{urls,mode,permission_confirmed:true,scope:{from:'2026-04-01',to:'2026-11-30'}});
test('추출 모델과 구조화 확인을 저장하고 원문 확인·버전·소유권을 검증한 뒤에만 승인한다',async()=>{
 const u=url(index++),text='쪽파 150g을 손질하고 냄비에 넣어 데쳐요.\n1T=밥숟가락(10ML)\n흰 대를 넣고 10초 뒤 잎을 넣고 20초 내외로 데쳐요.\n흰 대를 넣고 10초 기다려요. 잎을 넣고 10초 더 데쳐요. 총 20초 데쳐요.';
 const raw=structuredClone(reference.example);raw.measurement_standards=[];raw.review_notes=[];raw.time.timed_steps=[{label:'흰 대',kind:'segment',group_id:'blanch',step_order:1,minutes_min:1/6,minutes_max:1/6,evidence_text:'흰 대를 넣고 10초 기다려요.'},{label:'잎',kind:'segment',group_id:'blanch',step_order:1,minutes_min:1/6,minutes_max:1/6,evidence_text:'잎을 넣고 10초 더 데쳐요.'},{label:'전체',kind:'total',group_id:'blanch',step_order:1,minutes_min:1/3,minutes_max:1/3,evidence_text:'총 20초 데쳐요.'}];
 raw.extraction_review={approval_blocked:false,issues:[]};
 const run=await create([u],'extract');await drain(processor({source:{post:async()=>post({text})},model:{ready:true,name:'gpt-5.6-luna',extractWithUsage:async()=>({envelope:{content_type:'recipe',recipes:[raw]},observation:{status:'succeeded',response_model:'observed-model-alias',prompt_tokens:10,completion_tokens:5}})}}));
 const id=(await store.existing(u)).post_id;let d=await store.reviewDetail(run,id,user),record=d.recipes[0].original_record;
 assert.equal(record.extraction_provenance.requested_model,'gpt-5.6-luna');assert.equal(record.extraction_provenance.response_model,'observed-model-alias');assert.ok(record.extraction_provenance.model_call_id);assert.equal(record.extraction_provenance.prompt_version,PROMPT_VERSION);
 assert.equal(record.extraction_review.pending_count,2);await assert.rejects(()=>store.reviewDecision(run,id,user,{status:'approved',version:d.assessment.review_version,note:'전체 확인만으로 통과 시도',confirmed:true}),e=>e.code==='RECIPE_ISSUES_PENDING');
 const initialVersion=d.assessment.review_version;
 for(let i=0;i<2;i++){
  d=await store.reviewDetail(run,id,user);record=d.recipes[0].original_record;const issue=record.extraction_review.issues.find(x=>x.status==='pending');const input={recipe_id:record.recipe_id,body_hash:d.snapshot.body_hash,fingerprint:record.extraction_review.fingerprint,issue_id:issue.id,version:d.assessment.review_version,note:'원문과 제안한 시간·계량 기준을 대조함',confirmed:true};
  await assert.rejects(()=>store.confirmRecipeIssue(run,id,other,input),e=>e.code==='NOT_FOUND');
  await assert.rejects(()=>store.confirmRecipeIssue(run,id,user,{...input,confirmed:false}),e=>e.code==='ISSUE_INPUT');
  await store.confirmRecipeIssue(run,id,user,input);
 }
 d=await store.reviewDetail(run,id,user);assert.equal(d.recipes[0].original_record.extraction_review.pending_count,0);assert.equal(d.recipes[0].original_record.extraction_review.timing.timers.length,1);assert.equal(d.recipes[0].original_record.extraction_review.timing.timers[0].minutes_min*60,20);
 await assert.rejects(()=>store.reviewDecision(run,id,user,{status:'approved',version:initialVersion,note:'오래된 화면',confirmed:true}),e=>e.code==='REVIEW_CONFLICT');
 await store.reviewDecision(run,id,user,{status:'approved',version:d.assessment.review_version,note:'항목별 원문 확인 뒤 최종 승인',confirmed:true});
});
async function drain(p,limit=30){let n=0;while(n<limit&&await p.runOnce())n++;assert.ok(n<limit,'queue should finish');return n;}
before(async()=>{engine=new PGlite();await engine.waitReady;db={mode:'local_postgres',query:(s,p)=>engine.query(s,p),exec:s=>engine.exec(s),transaction:fn=>engine.transaction(tx=>fn({query:(s,p)=>tx.query(s,p)})),close:()=>engine.close()};await initializeDatabase(db,{localAuth:true});await enroll(db);store=new QueueStore(db,roster);});
afterEach(async()=>{await db.query("update mateat_mock.collection_runs set status='paused' where status not in ('complete','failed')");await db.query("update mateat_mock.collection_jobs set status='failed',lease_token=null,leased_until=null where status='running'");});
after(async()=>{await db.close();});

test('모델별 단가를 요청 시작 때 보관하고 저장된 단가로만 비용을 계산한다',async()=>{
 for(const [model,expected] of [['gpt-5.6-luna',0.00032],['deepseek-v4-flash',0.000077],['future-model',null]]){
  const run=await create([url(index++)],'extract');await processor().runOnce();const job=await store.claim();const call=await store.markAIStarted(job,model);
  await store.finishModelCall(call,{status:'succeeded',prompt_tokens:1000,completion_tokens:100,total_tokens:1100});
  const row=(await db.query('select requested_model,pricing,estimated_cost_usd::text cost from mateat_mock.model_calls where call_id=$1',[call])).rows[0];assert.equal(row.requested_model,model);if(expected===null)assert.equal(row.cost,null);else assert.ok(Math.abs(Number(row.cost)-expected)<1e-10);
  await store.skip(job,'model_pricing_test');
 }
 const run=await create([url(index++)],'extract');await processor().runOnce();const job=await store.claim(),call=await store.markAIStarted(job,'gpt-5.6-luna');
 // A previously captured price is preserved even if the current catalog differs.
 await db.query("update mateat_mock.model_calls set pricing=jsonb_set(pricing,'{input_per_million_usd}','0.1') where call_id=$1",[call]);await store.finishModelCall(call,{status:'succeeded',prompt_tokens:1000,completion_tokens:0});const row=(await db.query('select estimated_cost_usd::text cost from mateat_mock.model_calls where call_id=$1',[call])).rows[0];assert.ok(Math.abs(Number(row.cost)-0.0001)<1e-10);await store.skip(job,'snapshot_pricing_test');
});

test('모델이 바뀌면 동일 원문의 이전 추출 캐시를 재사용하지 않는다',async()=>{
 const u=url(index++);let deep=0,luna=0;await create([u],'extract');await drain(processor({model:{ready:true,name:'deepseek-v4-flash',extract:async()=>{deep++;return {content_type:'recipe',recipes:[structuredClone(reference.example)]};}}}));
 await create([u],'extract');await drain(processor({model:{ready:true,name:'gpt-5.6-luna',extract:async()=>{luna++;return {content_type:'recipe',recipes:[structuredClone(reference.example)]};}}}));
 assert.equal(deep,1);assert.equal(luna,1);const row=await store.existing(u),models=(await db.query('select model from mateat_mock.extraction_records where post_id=$1 order by model',[row.post_id])).rows.map(x=>x.model);assert.deepEqual(models,['deepseek-v4-flash','gpt-5.6-luna']);
});

test('사전 필터는 후기를 제외하고 애매한 글을 보류하며 직접 조리 후보만 AI를 호출한다',async()=>{
 const urls=[url(index++),url(index++),url(index++),url(index++)];let calls=0;
 const articles=[{title:'식당 맛집 방문 후기',text:'영업시간 11시. 전용 주차장. 점심특선 주문했습니다.'},{title:'냉동 제품 구매 후기',text:'구매한 냉동 제품을 개봉하고 전자레인지에 데워 먹었어요.'},post(),{title:'오늘의 식사',text:'사진으로 조리법을 보세요.'}];
 const run=await create(urls,'extract');await drain(processor({source:{post:async u=>post(articles[urls.indexOf(u)])},model:{ready:true,name:'deepseek-v4-flash',extract:async()=>{calls++;return {content_type:'recipe',recipes:[structuredClone(reference.example)]};}}}));
 assert.equal(calls,1);const state=await store.status(run,user);assert.equal(state.counts.source_filter_excluded,2);assert.equal(state.counts.source_filter_held,1);assert.equal(state.status,'partial');
 for(const [i,expected] of ['excluded','excluded','needs_review','held'].entries()){const row=await store.existing(urls[i]),d=await store.reviewDetail(run,row.post_id,user);assert.equal(d.assessment.review_status,expected);assert.equal(d.recipes.length,i===2?1:0);assert.ok(d.assessment.evidence.pre_extraction_filter.evidence);}
 assert.equal((await store.usage(user,run)).attempts,1);
});

test('기존 원문 재사용과 이미 예약된 추출도 사전 필터를 우회하지 못한다',async()=>{
 const u=url(index++),blocked=post({title:'맛집 방문 후기',text:'영업시간과 주차장 안내. 점심특선 주문했습니다.'});await create([u]);await drain(processor({source:{post:async()=>blocked}}));
 const run=await create([u],'extract');let calls=0;const p=processor({source:{post:async()=>{throw Error('must reuse');}},model:{ready:true,name:'deepseek-v4-flash',extract:async()=>{calls++;throw Error('must block');}}});await drain(p);assert.equal(calls,0);
 const source=await store.existing(u);await db.transaction(async tx=>{await store.enqueue(tx,run,'injected-old-extract','extract',source);await tx.query("update mateat_mock.collection_runs set status='queued' where run_id=$1",[run]);});await drain(p);assert.equal(calls,0);assert.equal((await store.status(run,user)).jobs.find(x=>x.kind==='extract').result.reason,'source_filter_exclude');
});

test('사람 확인 해제는 소유권·최신 원문·확인 체크를 요구하며 추출 1회만 예약한다',async()=>{
 const u=url(index++),run=await create([u],'extract');await drain(processor({source:{post:async()=>post({title:'애매한 글',text:'사진으로 만드는 방법을 설명해요.'})}}));const source=await store.existing(u),d=await store.reviewDetail(run,source.post_id,user);
 const input={version:d.assessment.review_version,body_hash:source.body_hash,confirmed:true,note:'원문에서 직접 조리 내용 확인'};
 await assert.rejects(()=>store.releaseSourceFilter(run,source.post_id,other,input),e=>e.code==='NOT_FOUND');
 await assert.rejects(()=>store.releaseSourceFilter(run,source.post_id,user,{...input,confirmed:false}),e=>e.code==='FILTER_INPUT');
 await assert.rejects(()=>store.releaseSourceFilter(run,source.post_id,user,{...input,body_hash:'0'.repeat(64)}),e=>e.code==='REVIEW_CONFLICT');
 await store.releaseSourceFilter(run,source.post_id,user,input);await assert.rejects(()=>store.releaseSourceFilter(run,source.post_id,user,input),e=>e.code==='REVIEW_CONFLICT');
 let calls=0;await drain(processor({model:{ready:true,name:'deepseek-v4-flash',extract:async()=>{calls++;return {content_type:'recipe',recipes:[structuredClone(reference.example)]};}}}));assert.equal(calls,1);
 const updated=await store.reviewDetail(run,source.post_id,user);assert.equal(updated.recipes.length,1);assert.equal(updated.assessment.review_status,'needs_review');assert.equal(updated.history.length,1);assert.equal((await store.status(run,user)).counts.source_filter_held,0);
 const text='사진만 있는 새 원문',hash=createHash('sha256').update(text).digest('hex');await db.query("insert into mateat_mock.source_snapshots(post_id,body_hash,raw_text,fetched_at) values($1,$2,$3,now()+interval '1 second')",[source.post_id,hash,text]);const next=await create([u],'extract');await drain(processor());assert.equal((await store.status(next,user)).counts.source_filter_held,1);
});

test('새 PostgreSQL 스키마·RLS·명단 254명의 실제 삽입을 검증한다',async()=>{
 await store.seedRoster();assert.equal((await db.query('select count(*)::int as n from mateat_mock.blogger_roster')).rows[0].n,254);
 const flags=(await db.query("select relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='mateat_mock' and c.relkind='r'")).rows;assert.equal(flags.length,18);assert.ok(flags.every(f=>f.relrowsecurity));
 await assert.rejects(()=>db.transaction(async tx=>{await tx.query('set local role anon');await tx.query('select * from mateat_mock.source_posts');}));
});
test('블로그 누적 인용수·캡처 출처를 저장하며 누락값으로 기존 값이나 실제 0을 지우지 않는다',async()=>{
 const first=roster[0];await store.seedRoster();
 const read=async()=>(await db.query('select ai_briefing_citation_count::text as count,ai_briefing_citation_metadata as metadata from mateat_mock.blogger_roster where blog_id=$1',[first.id])).rows[0];
 assert.equal((await read()).count,String(first.ai_briefing_citation_count));assert.equal((await read()).metadata.scope,'blog_channel_cumulative');
 await new QueueStore(db,[{...first,ai_briefing_citation_count:0,ai_briefing_citation_count_raw:'0'}]).seedRoster();assert.equal((await read()).count,'0');
 await new QueueStore(db,[{...first,ai_briefing_citation_count:null,ai_briefing_citation_count_raw:null}]).seedRoster();assert.equal((await read()).count,'0');
 await store.seedRoster();assert.equal((await read()).count,String(first.ai_briefing_citation_count));
});

test('한 개 글을 수집·검사해 DB에 넣고 검토 대기와 메이트 근거를 보존한다',async()=>{
 const u=url(index++),run=await create([u]);assert.equal(await drain(processor()),1);const state=await store.status(run,user);assert.equal(state.status,'complete');assert.equal(state.counts.done,1);
 const row=(await db.query('select p.*,a.review_status,a.evidence,a.collection_checks from mateat_mock.source_posts p join mateat_mock.source_post_assessments a using(post_id) where source_url=$1',[u])).rows[0];assert.equal(row.is_naver_mate,true);assert.equal(row.likes,null);assert.equal(row.comments,0);assert.equal(row.review_status,'needs_review');assert.equal(row.evidence.mate.verification_status,'roster_based');assert.equal(row.collection_checks.images_checked,false);
});
test('여러 글에서 URL 중복·기간 밖·날짜 미확인을 구분하고 부분 완료를 기록한다',async()=>{
 const urls=[url(index++),url(index++),url(index++),url(index++)],run=await create([...urls,urls[0]]);const p=processor({source:{post:async u=>post(u===urls[2]?{published_date:'2026-03-31'}:u===urls[3]?{published_date:null}:{})}});assert.equal(await drain(p),4);const state=await store.status(run,user);assert.equal(state.status,'partial');assert.equal(state.counts.done,2);assert.equal(state.counts.skipped,2);assert.equal(state.counts.unknown_dates,1);
 assert.equal((await db.query('select count(*)::int as n from mateat_mock.source_posts where source_url=any($1::text[])',[urls])).rows[0].n,2);
});
test('다른 실행의 동일 URL은 재수집하지 않고 기존 레코드를 연결한다',async()=>{
 const u=url(index++);await create([u]);await drain(processor());let fetched=0;const run=await create([u]);await drain(processor({source:{post:async()=>{fetched++;return post();}}}));assert.equal(fetched,0);assert.equal((await store.status(run,user)).jobs[0].result.duplicate,true);
 assert.equal((await db.query('select count(*)::int as n from mateat_mock.source_posts where source_url=$1',[u])).rows[0].n,1);
});
test('정지한 실행은 처리하지 않고 재개하면 DB의 대기 작업부터 이어간다',async()=>{
 const run=await create([url(index++),url(index++)]);await store.control(run,user,'pause');assert.equal(await processor().runOnce(),false);await store.control(run,user,'resume');assert.equal(await drain(processor()),2);assert.equal((await store.status(run,user)).status,'complete');
});
test('다른 담당 계정의 작업 접근과 명단 밖 URL은 차단한다',async()=>{
 const run=await create([url(index++)]);await assert.rejects(()=>store.status(run,other),e=>e.code==='NOT_FOUND');await assert.rejects(()=>create(['https://blog.naver.com/not_in_roster/1']));await assert.rejects(()=>store.create(user,{urls:[url(index++)],mode:'inspect',permission_confirmed:false}));
});
test('DB의 RLS도 다른 계정의 실행·작업 기록을 숨기고 브라우저 역할의 작업 변경을 차단한다',async()=>{
 const run=await create([url(index++)]);
 await db.transaction(async tx=>{await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[other.id]);await tx.query('set local role authenticated');assert.equal((await tx.query('select count(*)::int as n from mateat_mock.collection_runs where run_id=$1',[run])).rows[0].n,0);assert.equal((await tx.query('select count(*)::int as n from mateat_mock.collection_jobs where run_id=$1',[run])).rows[0].n,0);});
 await assert.rejects(()=>db.transaction(async tx=>{await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[user.id]);await tx.query('set local role authenticated');await tx.query("update mateat_mock.collection_runs set status='complete' where run_id=$1",[run]);}));
});
test('임대 중인 작업을 다른 실행기가 가져가지 않으며 만료 후 복구한다',async()=>{
 const run=await create([url(index++)]),job=await store.claim();assert.equal(job.run_id,run);assert.equal(await store.claim(),null);await db.query("update mateat_mock.collection_jobs set leased_until=now()-interval '1 second' where job_id=$1",[job.job_id]);const recovered=await store.claim();assert.equal(recovered.job_id,job.job_id);assert.notEqual(recovered.lease_token,job.lease_token);await assert.rejects(()=>store.skip(job,'stale'),e=>e.code==='LEASE_LOST');await store.skip(recovered,'test_recovered');
});
test('정상 AI 결과는 관련 테이블에 원자적으로 저장하며 실제 모델 호출은 모의 응답이다',async()=>{
 let calls=0;const u=url(index++),run=await create([u],'extract');const p=processor({model:{ready:true,name:'deepseek-v4-flash',extract:async()=>{calls++;return {content_type:'recipe',recipes:[structuredClone(reference.example)]};}}});assert.equal(await drain(p),2);assert.equal(calls,1);const state=await store.status(run,user);assert.equal(state.status,'complete');
 const recipes=(await db.query('select r.recipe_id,r.original_record,a.review_status from mateat_mock.recipes r join mateat_mock.source_posts p on r.post_id=p.post_id join mateat_mock.source_post_assessments a on a.post_id=p.post_id where p.source_url=$1',[u])).rows;assert.equal(recipes.length,1);assert.equal(recipes[0].review_status,'needs_review');assert.equal(recipes[0].original_record.source.url,u);
 for(const table of ['recipe_ingredients','recipe_steps','recipe_tools','substitutions'])assert.ok((await db.query('select count(*)::int as n from mateat_mock.'+table+' where recipe_id=$1',[recipes[0].recipe_id])).rows[0].n>0);
});
test('AI 호출 도중 서버 중단 시 자동 재호출 없이 실패로 남기고 명시적 재시도만 허용한다',async()=>{
 const run=await create([url(index++)],'extract'),p=processor();await p.runOnce();const job=await store.claim();assert.equal(job.kind,'extract');await store.markAIStarted(job);await db.query("update mateat_mock.collection_jobs set leased_until=now()-interval '1 second' where job_id=$1",[job.job_id]);assert.equal(await store.claim(),null);const failed=(await store.status(run,user)).jobs.find(j=>j.kind==='extract');assert.equal(failed.error_code,'AI_RESULT_UNCERTAIN');await assert.rejects(()=>store.retry(run,job.job_id,user),e=>e.code==='AI_RETRY_ACK');await store.retry(run,job.job_id,user,true);await store.skip(await store.claim(),'explicit_retry_test');
});
test('잘못된 AI 결과는 레시피 테이블에 넣지 않고 검토 자료와 부분 완료로 남긴다',async()=>{
 const u=url(index++),run=await create([u],'extract'),bad=structuredClone(reference.example);bad.ingredients[0].amount_value=-1;await drain(processor({model:{ready:true,name:'deepseek-v4-flash',extract:async()=>({content_type:'recipe',recipes:[bad]})}}));assert.equal((await store.status(run,user)).status,'partial');assert.equal((await db.query('select count(*)::int as n from mateat_mock.recipes r join mateat_mock.source_posts p using(post_id) where p.source_url=$1',[u])).rows[0].n,0);
});
test('레시피 저장 중 오류가 나면 재료·단계까지 모두 롤백한다',async()=>{
 const u=url(index++);await create([u]);await drain(processor());const id=(await store.existing(u)).post_id;
 await assert.rejects(()=>db.transaction(async tx=>{await store.recipe(tx,id,'rollback_recipe',reference.example);throw Error('injected failure');}));for(const table of ['recipes','recipe_ingredients','recipe_steps'])assert.equal((await db.query('select count(*)::int as n from mateat_mock.'+table+' where recipe_id=$1',['rollback_recipe'])).rows[0].n,0);
});
test('목록 페이지 확인과 기간 필터를 서버가 실행하고 다음 페이지를 DB에 예약한다',async()=>{
 const run=await store.create(user,{mode:'inspect',blog_ids:['sample_blog_001'],permission_confirmed:true,scope:{from:'2026-04-01',to:'2026-11-30'}});const ids=Array.from({length:31},()=>index++);const page=p=>({blogId:'sample_blog_001',page:p,pageSize:30,rawCount:p===1?30:1,skipped:0,total:31,posts:ids.slice((p-1)*30,p*30).map((id,i)=>({logNo:String(id),url:url(id),title:'요리',date:p===2?'2026-03-31':'2026-11-22',dateLabel:'2026.11.22'}))});await drain(processor({source:{list:async(_,p)=>page(p),post:async()=>post()}}),40);const state=await store.status(run,user);assert.equal(state.status,'complete');assert.equal(state.counts.done,32);
});
test('서버 목록은 4월 1일을 포함하고 4월 이전의 연속 두 페이지를 확인한 뒤 멈춘다',async()=>{
 const dates=['2026-08-01','2026-04-01','2026-03-31',null,'2026-03-30','2026-03-29','2026-03-28','2026-03-27'];
 const scope={from:'2026-04-01',to:'2026-09-30'};
 const run=await store.create(user,{mode:'inspect',blog_ids:['sample_blog_001'],permission_confirmed:true,scope});
 const posts=dates.map(date=>{const id=index++;return {logNo:String(id),url:url(id),title:'요리',date};});
 const pages=[];
 const source={
  list:async(blogId,page)=>{pages.push(page);return {blogId,page,pageSize:2,rawCount:2,skipped:0,total:20,posts:posts.slice((page-1)*2,page*2)};},
  post:async link=>({...post(),published_date:posts.find(item=>item.url===link).date})
 };
 await drain(processor({source}),12);
 const state=await store.status(run,user);
 assert.deepEqual(pages,[1,2,3,4]);
 assert.equal(state.counts.stored_posts,2);
 assert.equal(state.counts.unknown_dates,1);
 assert.equal(state.jobs.find(job=>job.result?.list_stop_date)?.result.list_stop_date,'2026-04-01');
});
test('자동 수집은 기존 원문 19개를 합산해 1개만 더 저장하고 목록을 마친다',async()=>{
 const scope={from:'2026-08-01',to:'2026-09-30'};
 const blogId='sample_blog_002';
 const blogUrl=id=>'https://blog.naver.com/'+blogId+'/'+id;
 for(let i=0;i<19;i++){
  const id=index++;
  await db.query('insert into mateat_mock.source_posts(post_id,source_url,author_handle,published_date) values($1,$2,$3,$4)',['fixture_'+id,blogUrl(id),blogId,scope.from]);
 }
 const run=await store.create(user,{mode:'inspect',blog_ids:[blogId],permission_confirmed:true,scope});
 await db.query("update mateat_mock.collection_runs set config=config||jsonb_build_object('collection_phase','aug_sep_first') where run_id=$1",[run]);
 const posts=Array.from({length:3},()=>{const id=index++;return {logNo:String(id),url:blogUrl(id),date:scope.from};});
 const pages=[];
 const source={
  list:async(id,page)=>{pages.push(page);return {blogId:id,page,pageSize:3,rawCount:3,skipped:0,total:30,posts};},
  post:async()=>post({published_date:scope.from})
 };
 await drain(processor({source}));
 const state=await store.status(run,user);
 assert.deepEqual(pages,[1]);
 assert.equal(state.counts.stored_posts,1);
 assert.equal(state.jobs.filter(job=>job.kind==='collect'&&job.result?.reason==='blog_post_limit').length,2);
 assert.equal((await db.query('select count(*)::int n from mateat_mock.source_posts where author_handle=$1',[blogId])).rows[0].n,20);
});
test('HTTP 요청이 끝난 뒤에도 등록된 작업을 서버 실행기가 DB에서 처리한다',async()=>{
 const env={...AUTH_ENV,COLLECTOR_WORKER_ENABLED:'true',COLLECTOR_LIVE_COLLECTION_ENABLED:'true'};const handler=createMiworkHandler({assets:{},env,store,model:{ready:false},net:async()=>Response.json(USER)}),server=nodeServer(handler);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let run;
 try{const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/runs',{method:'POST',headers:{Cookie:'mateat_access=test-session'},body:JSON.stringify({mode:'inspect',urls:[url(index++),url(index++)],permission_confirmed:true})});assert.equal(r.status,201);run=(await r.json()).run_id;}finally{await new Promise(resolve=>server.close(resolve));}
 await drain(processor());assert.equal((await store.status(run,user)).status,'complete');
});
test('파일 PostgreSQL을 닫고 다시 열어도 대기 작업이 남고 이어서 저장한다',async()=>{
 const path=new URL('../outputs/restart-'+randomUUID(),import.meta.url).pathname.replace(/^\/([A-Z]:)/,'$1');const env={COLLECTOR_DB_MODE:'pglite',COLLECTOR_LOCAL_DATA_DIR:decodeURIComponent(path)};
 let target=await connectDatabase(env);await initializeDatabase(target,{localAuth:true});await enroll(target);let repository=new QueueStore(target,roster);const run=await repository.create(user,{mode:'inspect',urls:[url(index++),url(index++)],permission_confirmed:true});await target.close();target=await connectDatabase(env);repository=new QueueStore(target,roster);try{const p=new Processor(repository,{source:{post:async()=>post()},model:{ready:false},reference});assert.equal(await drain(p),2);assert.equal((await repository.status(run,user)).status,'complete');}finally{await target.close();}
});
test('DB 주소와 MiWork 내부 모델 주소는 허용한 대상만 사용한다',()=>{
 assert.throws(()=>checkedDatabaseUrl('postgresql://postgres:secret@db.uvwxyzabcdefghijklmn.supabase.co/postgres'));
 assert.throws(()=>checkedDatabaseUrl('postgresql://postgres.other:secret@aws-0-ap-northeast-2.pooler.supabase.com/postgres'));
 assert.ok(checkedDatabaseUrl('postgresql://postgres.abcdefghijklmnopqrst:secret@aws-0-ap-northeast-2.pooler.supabase.com/postgres'));
 assert.ok(checkedDatabaseUrl('postgresql://postgres.uvwxyzabcdefghijklmn:secret@aws-1-ap-northeast-1.pooler.supabase.com/postgres','uvwxyzabcdefghijklmn'));
 assert.throws(()=>checkedDatabaseUrl('postgresql://postgres.abcdefghijklmnopqrst:secret@aws-0-ap-northeast-2.pooler.supabase.com/postgres','uvwxyzabcdefghijklmn'));
 assert.equal(miworkModelConfig({MINIAPP_LLM_BASE_URL:'http://internal-model/v1',MINIAPP_LLM_API_KEY:'test'}),null);
 assert.ok(miworkModelConfig({MINIAPP_APP_ID:'jichuun',COLLECTOR_MODEL_ALLOWED_HOSTS:'internal-model',MINIAPP_LLM_BASE_URL:'http://internal-model/v1',MINIAPP_LLM_API_KEY:'test'}));
});

test('검토는 본인 작업의 게시물만 허용하고 변경 버전·사유·추출 완료를 검증한다',async()=>{
 const u=url(index++),run=await create([u],'extract');await drain(processor({model:{ready:true,name:'deepseek-v4-flash',extract:async()=>({content_type:'recipe',recipes:[structuredClone(reference.example)]})}}));
 const id=(await store.existing(u)).post_id,d=await store.reviewDetail(run,id,user),version=d.assessment.review_version;
 assert.equal(d.recipes.length,1);assert.ok(d.snapshot.text);await assert.rejects(()=>store.reviewDetail(run,id,other),e=>e.status===404);
 const otherRun=await create([url(index++)]);await assert.rejects(()=>store.reviewDetail(otherRun,id,user),e=>e.status===404);
 await assert.rejects(()=>store.reviewDecision(run,id,user,{status:'approved',version,note:'확인',confirmed:false}),e=>e.code==='REVIEW_APPROVAL');
 await assert.rejects(()=>store.reviewDecision(run,id,user,{status:'held',version,note:' '}),e=>e.code==='REVIEW_INPUT');
 const result=await store.reviewDecision(run,id,user,{status:'approved',version,note:'테스트 원문·레시피 확인',confirmed:true});assert.equal(result.version,version+1);
 await assert.rejects(()=>store.reviewDecision(run,id,user,{status:'excluded',version,note:'이전 화면'}),e=>e.code==='REVIEW_CONFLICT');
 const updated=await store.reviewDetail(run,id,user);assert.equal(updated.assessment.review_status,'approved');assert.equal(updated.recipes[0].original_record.post_assessment.review_status,'approved');assert.equal(updated.history.length,1);
 await db.transaction(async tx=>{await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[other.id]);await tx.query('set local role authenticated');assert.equal((await tx.query('select * from mateat_mock.review_events where run_id=$1',[run])).rows.length,0);});
});
test('원문 수집만 한 글은 승인할 수 없으며 보류와 검토 대기로 되돌리기는 기록한다',async()=>{
 const u=url(index++),run=await create([u]);await drain(processor());const id=(await store.existing(u)).post_id;
 await assert.rejects(()=>store.reviewDecision(run,id,user,{status:'approved',version:0,note:'원문만 수집',confirmed:true}),e=>e.code==='REVIEW_APPROVAL');
 await store.reviewDecision(run,id,user,{status:'held',version:0,note:'레시피 추출 필요'});await store.reviewDecision(run,id,user,{status:'needs_review',version:1,note:'검토 재개'});
 assert.equal((await store.reviewDetail(run,id,user)).history.length,2);
});
test('AI 호출별 토큰·비용을 저장하며 캐시 사용은 재호출로 집계하지 않는다',async()=>{
 const u=url(index++),run=await create([u],'extract');let calls=0;
 const p=processor({model:{ready:true,name:'deepseek-v4-flash',extractWithUsage:async()=>{calls++;return {envelope:{content_type:'other',recipes:[]},observation:{status:'succeeded',prompt_tokens:1000,completion_tokens:100,total_tokens:1100,http_status:200,duration_ms:25}};}}});
 await drain(p);const usage=await store.usage(user,run);assert.equal(usage.attempts,1);assert.equal(usage.measured_calls,1);assert.equal(usage.prompt_tokens,'1000');assert.ok(Math.abs(Number(usage.estimated_cost_usd)-0.000077)<1e-10);assert.equal(usage.legacy_untracked_attempts,0);
 await assert.rejects(()=>store.usage(other,run),e=>e.status===404);
 const again=await create([u],'extract');await drain(p);assert.equal(calls,1);assert.equal((await store.usage(user,again)).attempts,0);
 await db.transaction(async tx=>{await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[other.id]);await tx.query('set local role authenticated');assert.equal((await tx.query('select * from mateat_mock.model_calls where run_id=$1',[run])).rows.length,0);});
});
test('AI 토큰 누락은 0 대신 null이며 중단한 호출은 불확실로 남긴다',async()=>{
 const run=await create([url(index++)],'extract');await processor().runOnce();const job=await store.claim(),call=await store.markAIStarted(job);
 await assert.rejects(()=>store.markAIStarted(job),e=>e.code==='MODEL_ATTEMPT_ALREADY_STARTED');
 await db.query("update mateat_mock.collection_jobs set leased_until=now()-interval '1 second' where job_id=$1",[job.job_id]);await store.claim();
 const usage=await store.usage(user,run);assert.equal(usage.calls[0].call_id,call);assert.equal(usage.calls[0].status,'uncertain');assert.equal(usage.prompt_tokens,null);assert.equal(usage.estimated_cost_usd,null);assert.equal(usage.missing_usage_calls,1);
});
test('검토·사용량 API는 인증·작업 소유권을 확인하고 학교 앱의 별도 AI 호출을 차단한다',async()=>{
 const u=url(index++),run=await create([u]);await drain(processor());const id=(await store.existing(u)).post_id;
 const h=createMiworkHandler({assets:{},env:AUTH_ENV,store,model:{ready:false},net:async()=>Response.json(USER)}),base='https://app.test/api/runs/'+run;
 const auth={Cookie:'mateat_access=fixture'};
 assert.equal((await h(new Request(base+'/posts/'+id))).status,401);
 assert.equal((await h(new Request(base+'/posts/'+id,{headers:auth}))).status,200);
 assert.equal((await h(new Request(base+'/usage',{headers:auth}))).status,200);
 assert.equal((await h(new Request(base+'/posts/'+id+'/review',{method:'POST',headers:{...auth,Origin:'https://evil.test'},body:'{}'}))).status,403);
 const result=await h(new Request(base+'/posts/'+id+'/review',{method:'POST',headers:auth,body:JSON.stringify({status:'held',version:0,note:'HTTP 검토 테스트'})}));assert.equal(result.status,200);
 assert.equal((await h(new Request('https://app.test/api/extract',{method:'POST',headers:auth,body:'{}'}))).status,410);
});
test('원문이 갱신되면 대기 레시피도 최신 추출로 교체하고 이전 승인 화면은 무효화한다',async()=>{
 const u=url(index++),run=await create([u],'extract');const example=structuredClone(reference.example);
 await drain(processor({model:{ready:true,name:'deepseek-v4-flash',extract:async()=>({content_type:'recipe',recipes:[example]})}}));const id=(await store.existing(u)).post_id,before=await store.reviewDetail(run,id,user);
 const text=post().text+' 원문 수정',hash=createHash('sha256').update(text).digest('hex');await db.query("insert into mateat_mock.source_snapshots(post_id,body_hash,raw_text,fetched_at) values($1,$2,$3,now()+interval '1 second')",[id,hash,text]);
 const next=await create([u],'extract'),changed=structuredClone(example);changed.recipe_name='갱신된 레시피';changed.ingredients=changed.ingredients.slice(0,1);
 await drain(processor({model:{ready:true,name:'deepseek-v4-flash',extract:async()=>({content_type:'recipe',recipes:[changed]})}}));const after=await store.reviewDetail(next,id,user);
 assert.equal(after.recipes[0].recipe_name,'갱신된 레시피');assert.equal(after.recipes[0].original_record.extraction_provenance.body_hash,hash);assert.equal(after.recipes[0].original_record.ingredients.length,1);
 assert.equal((await db.query('select count(*)::int as n from mateat_mock.recipe_ingredients where recipe_id=$1',[after.recipes[0].recipe_id])).rows[0].n,1);
 await assert.rejects(()=>store.reviewDecision(run,id,user,{status:'approved',version:before.assessment.review_version,note:'오래된 화면',confirmed:true}),e=>e.code==='REVIEW_CONFLICT');
});
test('실제처럼 AI가 요리명 배열만 반환하면 사용량은 남기되 레시피 저장·자동 재호출은 차단한다',async()=>{
 const u=url(index++),run=await create([u],'extract');let calls=0;const p=processor({model:{ready:true,name:'deepseek-v4-flash',extractWithUsage:async()=>{calls++;return {envelope:['도토리묵전'],observation:{status:'succeeded',prompt_tokens:5,completion_tokens:2,total_tokens:7}};}}});
 await drain(p);assert.equal(calls,1);assert.equal((await store.status(run,user)).status,'partial');
 const id=(await store.existing(u)).post_id,d=await store.reviewDetail(run,id,user);assert.equal(d.recipes.length,0);assert.equal(d.extractions[0].status,'invalid');assert.match(d.extractions[0].validation_errors[0],/최상위 JSON이 배열/);assert.equal((await store.usage(user,run)).attempts,1);
});
test('새 출력 계약은 이전 실패 캐시와 구분되어 재검증하고 실패 이력은 보존한다',async()=>{
 const u=url(index++);await create([u]);await drain(processor());const row=await store.existing(u);
 await db.query("insert into mateat_mock.extraction_records(post_id,body_hash,model,prompt_version,status,response,validation_errors) values($1,$2,'deepseek-v4-flash','collector-envelope-1','invalid',$3::jsonb,$4::jsonb)",[row.post_id,row.body_hash,JSON.stringify(['도토리묵전']),JSON.stringify(['이전 출력 형식 오류'])]);
 const run=await create([u],'extract');let calls=0;await drain(processor({model:{ready:true,name:'deepseek-v4-flash',extract:async()=>{calls++;return {content_type:'recipe',recipes:[structuredClone(reference.example)]};}}}));
 assert.equal(calls,1);assert.equal((await store.status(run,user)).status,'complete');
 const versions=(await db.query('select prompt_version,status from mateat_mock.extraction_records where post_id=$1 order by created_at',[row.post_id])).rows;
 assert.deepEqual(versions,[{prompt_version:'collector-envelope-1',status:'invalid'},{prompt_version:PROMPT_VERSION,status:'valid'}]);
 const d=await store.reviewDetail(run,row.post_id,user);assert.equal(d.recipes[0].original_record.extraction_provenance.prompt_version,PROMPT_VERSION);
});


test('조리·보관 분리 결과를 JSON과 단계 테이블에 일치하게 저장하고 재조회한다',async()=>{
 const u=url(index++),text='고구마 찌는법 레시피\n재료: 고구마 300g, 물 500ml\n계란 두 개를 풀어 프라이팬에 익힙니다.\n고구마를 씻고 냄비에 넣어 2분 찐다.\n완성한 반찬은 냉장 보관한다.';
 const raw=structuredClone(reference.example);raw.steps=[{...raw.steps[0],order:1,text:'고구마를 씻고 냄비에 넣어 2분 찐다.',context:'cooking',evidence_text:'고구마를 씻고 냄비에 넣어 2분 찐다.'},{...raw.steps[0],order:2,text:'완성한 반찬은 냉장 보관한다.',context:'storage',evidence_text:'완성한 반찬은 냉장 보관한다.'}];raw.time.timed_steps=[];raw.review_notes=[];raw.measurement_standards=[];
 const run=await create([u],'extract');await drain(processor({source:{post:async()=>post({text})},model:{ready:true,name:'gpt-5.6-luna',extract:async()=>({content_type:'recipe',recipes:[raw]})}}));
 const id=(await store.existing(u)).post_id,d=await store.reviewDetail(run,id,user);assert.equal(d.recipes.length,1,JSON.stringify({assessment:d.assessment,extractions:d.extractions}));const r=d.recipes[0].original_record;
 assert.equal(r.steps.length,1);assert.equal(r.reference_notes[0].kind,'storage');assert.equal(r.extraction_review.reference_notes[0].evidence_verified,true);
 const rows=(await db.query('select instruction from mateat_mock.recipe_steps where recipe_id=$1',[r.recipe_id])).rows;
 assert.equal(rows.length,1);assert.ok(!rows[0].instruction.includes('보관'));assert.equal(r.time.total_minutes,null);
});
