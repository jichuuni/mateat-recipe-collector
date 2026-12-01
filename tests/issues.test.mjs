import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {initializeDatabase} from '../miwork/database.mjs';
import {QueueStore} from '../miwork/store.mjs';
import {IssueStore} from '../miwork/issues.mjs';
import {rosterRows} from '../src/scope.js';
import {createMiworkHandler} from '../miwork/http.mjs';
import {mountedHandler} from '../miwork/mount.mjs';
import {loadAssets} from '../miwork/server.mjs';
import {USER,AUTH_ENV} from './support.mjs';
let engine,db,store,issues,run,invalidJob,failedJob;
const user={id:USER.id},other={id:'00000000-0000-4000-8000-000000000002'};
before(async()=>{
 engine=new PGlite();await engine.waitReady;db={mode:'local_postgres',query:(s,p)=>engine.query(s,p),exec:s=>engine.exec(s),transaction:fn=>engine.transaction(tx=>fn({query:(s,p)=>tx.query(s,p)}))};await initializeDatabase(db,{localAuth:true});
 for(const u of [user,other]){await db.query('insert into auth.users(id) values($1)',[u.id]);await db.query('insert into public.collector_members(user_id) values($1)',[u.id]);}
 const roster=rosterRows(JSON.parse(await readFile(new URL('../public/roster.json',import.meta.url),'utf8')));store=new QueueStore(db,roster);issues=new IssueStore(store);
 const urls=Array.from({length:54},(_,i)=>'https://blog.naver.com/sample_blog_001/'+(700000+i));run=await store.create(user,{urls,mode:'extract',permission_confirmed:true});
 await db.query(`update mateat_mock.collection_jobs set status='done',result=$2::jsonb where run_id=$1`,[run,JSON.stringify({source_filter:{decision:'hold',label:'유형 확인 필요',evidence:[{matched_text:'후기'}]}})]);
 const jobs=(await db.query('select job_id from mateat_mock.collection_jobs where run_id=$1 order by job_id',[run])).rows;
 failedJob=jobs[0].job_id;invalidJob=jobs[1].job_id;
 await db.query("update mateat_mock.collection_jobs set status='failed',result=null,error_code='SOURCE_HTTP_ERROR' where job_id=$1",[failedJob]);
 await db.query("insert into mateat_mock.source_posts(post_id,source_url,author_handle) values('P_test','https://blog.naver.com/sample_blog_001/700999','sample_blog_001')");
 const extraction=(await db.query(`insert into mateat_mock.extraction_records(post_id,body_hash,model,prompt_version,status,response,validation_errors) values('P_test',$1,'test-model','v6','invalid',$2::jsonb,$3::jsonb) returning extraction_id`,['a'.repeat(64),JSON.stringify({raw:'{"broken":'}),JSON.stringify(['단계 시간이 필요해요.'])])).rows[0];
 await db.query("update mateat_mock.collection_jobs set kind='extract',payload=$2::jsonb,result=$3::jsonb where job_id=$1",[invalidJob,JSON.stringify({post_id:'P_test',body_hash:'a'.repeat(64)}),JSON.stringify({post_id:'P_test',extraction_status:'invalid',extraction_id:extraction.extraction_id})]);
 await db.query('update mateat_mock.collection_jobs set result=$2::jsonb where job_id=$1',[jobs[2].job_id,JSON.stringify({source_filter:{decision:'exclude',effective_decision:'exclude'}})]);
 const foreign=await store.create(other,{urls:[urls[0]],mode:'inspect',permission_confirmed:true});await db.query("update mateat_mock.collection_jobs set status='failed',error_code='FOREIGN_PRIVATE' where run_id=$1",[foreign]);
});
after(async()=>engine.close());
test('확인 대상 네 유형을 집계하고 50건 이후 페이지도 빠짐없이 조회한다',async()=>{
 const data=await issues.list(user);assert.deepEqual(data.counts,{hold:51,exclude:1,invalid:1,failed:1});assert.equal(data.records.length,50);assert.equal(data.has_more,true);
 const second=await issues.list(user,{page:2});assert.equal(second.records.length,4);assert.equal(second.has_more,false);assert.equal(new Set([...data.records,...second.records].map(r=>r.job_id)).size,54);
 assert.equal((await issues.list(user,{category:'invalid'})).records[0].job_id,invalidJob);assert.equal((await issues.list(user,{q:'700999'})).records.length,1);
 assert.ok(data.records.every(r=>r.error_code!=='FOREIGN_PRIVATE'&&!('payload' in r)));
});
test('실패 원문의 링크와 오류 사유·AI 원응답은 조회할 수 있고 다른 계정에는 숨긴다',async()=>{
 const failure=await issues.detail(user,failedJob);assert.match(failure.record.source_url,/blog.naver.com/);assert.equal(failure.record.post_id,null);assert.equal(failure.read_only,true);
 const detail=await issues.detail(user,invalidJob);assert.equal(detail.extractions[0].response.raw,'{"broken":');assert.equal(detail.extractions[0].validation_errors[0],'단계 시간이 필요해요.');
 await assert.rejects(()=>issues.detail(other,invalidJob),e=>e.code==='NOT_FOUND');await assert.rejects(()=>issues.list({id:'00000000-0000-4000-8000-000000000003'}),e=>e.code==='NOT_MEMBER');
});
test('잘못된 유형·페이지·긴 검색어는 거절하며 인증 없는 조회를 차단한다',async()=>{
 for(const input of [{category:'sql'},{page:0},{q:'x'.repeat(81)}])await assert.rejects(()=>issues.list(user,input),e=>e.code==='ISSUE_INPUT');
 const handler=createMiworkHandler({assets:await loadAssets(),env:AUTH_ENV,store,model:{ready:true},net:async()=>Response.json(USER)});
 assert.equal((await handler(new Request('https://app.test/api/runs/issues'))).status,401);
 const response=await handler(new Request('https://app.test/api/runs/issues?category=invalid',{headers:{Cookie:'mateat_access=test'}}));assert.equal(response.status,200);assert.equal((await response.json()).records.length,1);
});
test('학교 앱의 하위 경로에서도 확인 화면·API·원문 상세 링크가 연결된다',async()=>{
 const assets=await loadAssets(),h=mountedHandler(async r=>{const a=assets[new URL(r.url).pathname];return new Response(a?.body||'',{headers:{'Content-Type':a?.type||'text/plain'}});},'/collector');
 const html=await(await h(new Request('https://app.test/collector/issues'))).text();assert.match(html,/src="\/collector\/issues.js"/);assert.match(html,/href="\/collector\/collector"/);
 const js=await(await h(new Request('https://app.test/collector/issues.js'))).text();assert.match(js,/fetch\('\/collector\/api\/runs\/issues'/);assert.match(js,/href='\/collector\/review'/);
});
