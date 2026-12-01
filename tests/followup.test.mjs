import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {initializeDatabase} from '../miwork/database.mjs';
import {QueueStore} from '../miwork/store.mjs';
import {FollowupStore} from '../miwork/followup.mjs';
import {collectionTotals} from '../miwork/totals.mjs';
import {assessPost} from '../src/assessment.js';
import {classifyRecipeSource,applySourceFilter} from '../src/content-filter.js';
import {rosterRows} from '../src/scope.js';
let engine,db,store,followup,parent,watch;
const user={id:'00000000-0000-4000-8000-000000000001'},other={id:'00000000-0000-4000-8000-000000000002'};
before(async()=>{
 engine=new PGlite();await engine.waitReady;db={mode:'local_postgres',query:(s,p)=>engine.query(s,p),exec:s=>engine.exec(s),transaction:fn=>engine.transaction(tx=>fn({query:(s,p)=>tx.query(s,p)}))};await initializeDatabase(db,{localAuth:true});
 for(const u of [user,other]){await db.query('insert into auth.users(id) values($1)',[u.id]);await db.query('insert into public.collector_members(user_id) values($1)',[u.id]);}
 const roster=rosterRows(JSON.parse(await readFile(new URL('../public/roster.json',import.meta.url),'utf8')));store=new QueueStore(db,roster);followup=new FollowupStore(store);
 parent=await store.create(user,{mode:'extract',assignee_label:'자동 수집',permission_confirmed:true,urls:['https://blog.naver.com/sample_blog_001/88100']});
 for(let i=0;i<6;i++){
  const id='P_fixture_'+i,url='https://blog.naver.com/sample_blog_001/'+(88100+i),source={title:'계란 레시피',text:i===1?'오늘 맛집 방문했어요. 영업시간 9시 주소: 서울':'재료\n계란 2개\n직접 만들어 먹는 레시피. 계란을 풀어 섞고 프라이팬에 익힙니다.',published_date:'2026-08-01'};
  await db.query("insert into mateat_mock.source_posts(post_id,source_url,author_handle,published_date) values($1,$2,'sample_blog_001','2026-08-01')",[id,url]);
  await db.query("insert into mateat_mock.source_snapshots(post_id,body_hash,title,raw_text) values($1,$2,$3,$4)",[id,String(i).repeat(64),source.title,source.text]);
  const a=applySourceFilter(assessPost(source,url,roster),classifyRecipeSource(source));await db.transaction(tx=>store.insertAssessment(tx,id,a));
  await db.query("insert into mateat_mock.collection_jobs(run_id,job_key,kind,payload,status,result) values($1,$2,'collect','{}','done',$3::jsonb)",[parent,'fixture:'+i,JSON.stringify({post_id:id})]);
 }
 await db.query("insert into mateat_mock.recipes(recipe_id,post_id,recipe_name) values('R_one','P_fixture_2','첫 요리'),('R_two','P_fixture_2','변형 요리')");
 // One valid result, one invalid result, one failed request, one active request: none may be re-requested.
 for(const [i,status]of [[2,'valid'],[3,'invalid']])await db.query("insert into mateat_mock.extraction_records(post_id,body_hash,model,prompt_version,status,response) values($1,$2,'test','old',$3,'{}')",['P_fixture_'+i,String(i).repeat(64),status]);
 await db.query("insert into mateat_mock.collection_jobs(run_id,job_key,kind,payload,status,ai_started) values($1,'failed','extract',$2::jsonb,'failed',true)",[parent,JSON.stringify({post_id:'P_fixture_4',body_hash:'4'.repeat(64)})]);
 const external=await store.create(other,{mode:'inspect',permission_confirmed:true,urls:['https://blog.naver.com/sample_blog_001/99999']});
 await db.query("insert into mateat_mock.collection_jobs(run_id,job_key,kind,payload,status) values($1,'active','extract',$2::jsonb,'queued')",[external,JSON.stringify({post_id:'P_fixture_5',body_hash:'5'.repeat(64)})]);
});
after(async()=>engine.close());
test('보충 추출은 부모 수집이 끝날 때까지 기다리고 중복 예약하지 않는다',async()=>{
 watch=await followup.plan(user);await store.control(watch,user,'pause');await store.control(watch,user,'resume');assert.equal((await store.own(watch,user)).status,'queued');assert.equal(await followup.plan(user),watch);assert.equal(await followup.tick(),false);
 assert.equal((await db.query('select count(*)::int n from mateat_mock.collection_jobs where run_id=$1',[watch])).rows[0].n,0);
});
test('수집 종료 후 미호출 직접 조리 글만 한 번 등록하고 오류·보류·진행 중 요청은 제외한다',async()=>{
 await db.query("update mateat_mock.collection_jobs set status='done' where run_id=$1 and status='queued'",[parent]);await db.transaction(tx=>store.refresh(tx,parent));
 assert.equal(await followup.tick(),true);const jobs=(await db.query('select payload from mateat_mock.collection_jobs where run_id=$1',[watch])).rows;assert.equal(jobs.length,1);assert.equal(jobs[0].payload.post_id,'P_fixture_0');assert.equal(await followup.tick(),false);
 const state=(await db.query('select config from mateat_mock.collection_runs where run_id=$1',[watch])).rows[0].config;assert.equal(state.followup_state,'scheduled');
});
test('총계는 작업 중복을 제거하고 계정 소유권을 지키며 예약 상태를 표시한다',async()=>{
 const t=await collectionTotals(store,user);assert.equal(t.source_posts,6);assert.equal(t.extracted_posts,1);assert.equal(t.recipes,2);assert.equal((await collectionTotals(store,other)).recipes,0);assert.equal(t.followup_state,'scheduled');assert.equal((await collectionTotals(store,other)).source_posts,1);
 await assert.rejects(()=>collectionTotals(store,{id:'00000000-0000-4000-8000-000000000003'}),e=>e.code==='NOT_MEMBER');
});
test('앞 단계가 끝나야 월별 저장 원문만 추출하고 대기 중인 다른 예약이 순서를 막지 않는다',async()=>{
 await db.query("update mateat_mock.collection_jobs set status='done' where run_id=$1",[watch]);await db.transaction(tx=>store.refresh(tx,watch));
 const id='P_july_fixture',url='https://blog.naver.com/sample_blog_001/777777',body='재료\n계란 2개\n직접 만들어 먹는 레시피. 계란을 풀어 섞고 프라이팬에 익힙니다.';
 await db.query("insert into mateat_mock.source_posts(post_id,source_url,author_handle,published_date) values($1,$2,'sample_blog_001','2026-07-10')",[id,url]);
 await db.query("insert into mateat_mock.source_snapshots(post_id,body_hash,title,raw_text) values($1,$2,'계란 레시피',$3)",[id,'7'.repeat(64),body]);
 const source={title:'계란 레시피',text:body,published_date:'2026-07-10'};await db.transaction(tx=>store.insertAssessment(tx,id,applySourceFilter(assessPost(source,url,store.roster),classifyRecipeSource(source))));
 const history=await store.create(user,{mode:'inspect',permission_confirmed:true,scope:{from:'2026-04-01',to:'2026-09-30'},urls:[url]});await db.query("update mateat_mock.collection_jobs set status='done',result=$2::jsonb where run_id=$1",[history,JSON.stringify({post_id:id})]);await store.control(history,user,'pause');
 await followup.plan(user,{scope:{from:'2026-04-01',to:'2026-04-30'},parentRunIds:[history]});
 const july=await followup.plan(user,{scope:{from:'2026-07-01',to:'2026-07-31'},parentRunIds:[watch]}),june=await followup.plan(user,{scope:{from:'2026-06-01',to:'2026-06-30'},parentRunIds:[july]});
 assert.equal(await followup.tick(),true);let jobs=(await db.query('select kind,payload from mateat_mock.collection_jobs where run_id=$1',[july])).rows;assert.equal(jobs.length,1);assert.equal(jobs[0].kind,'extract');assert.equal(jobs[0].payload.post_id,id);
 assert.equal((await db.query('select count(*)::int n from mateat_mock.collection_jobs where run_id=$1',[june])).rows[0].n,0);assert.equal(await followup.tick(),false);
 await db.query("update mateat_mock.collection_jobs set status='done' where run_id=$1",[july]);await db.transaction(tx=>store.refresh(tx,july));assert.equal(await followup.tick(),true);assert.equal((await store.own(june,user)).status,'complete');
 assert.equal((await db.query("select count(*)::int n from mateat_mock.collection_jobs where run_id=any($1::uuid[]) and kind in ('list','collect')",[[july,june]])).rows[0].n,0);
});
