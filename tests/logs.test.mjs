import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {initializeDatabase} from '../miwork/database.mjs';
import {QueueStore} from '../miwork/store.mjs';
import {LogStore} from '../miwork/logs.mjs';
import {Processor} from '../miwork/processor.mjs';
import {usageDiagnosis} from '../miwork/usage.mjs';
import {rosterRows} from '../src/scope.js';
import {createMiworkHandler} from '../miwork/http.mjs';
import {AUTH_ENV,USER} from './support.mjs';
let engine,db,store,logs,run;
const user={id:USER.id},other={id:'00000000-0000-4000-8000-000000000002'};
before(async()=>{engine=new PGlite();await engine.waitReady;db={mode:'local_postgres',query:(s,p)=>engine.query(s,p),exec:s=>engine.exec(s),transaction:fn=>engine.transaction(tx=>fn({query:(s,p)=>tx.query(s,p)}))};await initializeDatabase(db,{localAuth:true});for(const u of [user,other]){await db.query('insert into auth.users(id) values($1)',[u.id]);await db.query('insert into public.collector_members(user_id) values($1)',[u.id]);}const roster=rosterRows(JSON.parse(await readFile(new URL('../public/roster.json',import.meta.url),'utf8')));store=new QueueStore(db,roster);logs=new LogStore(store);run=await store.create(user,{mode:'inspect',permission_confirmed:true,urls:['https://blog.naver.com/sample_blog_001/224496894844']});await db.query("insert into mateat_mock.collection_events(run_id,code,details) select $1,'test_event','{}'::jsonb from generate_series(1,1005)",[run]);});
after(async()=>engine.close());
test('661건 같은 원문 전용 작업의 0회는 연결 실패와 구분하고 출력 검증 실패는 통신 오류로 표시하지 않는다',()=>{
 assert.equal(usageDiagnosis('inspect',{attempts:0},{}).code,'source_only');assert.equal(usageDiagnosis('extract',{attempts:0},{cache_hits:3}).code,'cache_reused');assert.equal(usageDiagnosis('extract',{attempts:5,failed_or_uncertain:0},{invalid_records:2}).code,'connected_output_invalid');assert.equal(usageDiagnosis('extract',{attempts:1,failed_or_uncertain:1},{}).code,'request_errors');
});
test('본인 작업의 전체 이벤트를 수치 순서·중복 없이 페이지별로 내보낸다',async()=>{
 const manifest=await logs.exportPage(run,user);assert.equal(manifest.run.mode,'inspect');assert.equal(manifest.usage.attempts,0);assert.equal(manifest.usage.code,'source_only');assert.equal(manifest.secrets_included,false);
 const ids=[];let after=null,pages=0;for(;;){const page=await logs.exportPage(run,user,{section:'events',until:manifest.until,after});ids.push(...page.rows.map(x=>BigInt(x.event_id)));pages++;if(!page.has_more)break;after=page.next_cursor;}assert.equal(ids.length,1006);assert.equal(new Set(ids).size,1006);assert.equal(pages,3);assert.ok(ids.every((x,i)=>!i||x>ids[i-1]));
});
test('기준 시각 이후의 이벤트와 다른 계정 작업은 내보내지 않는다',async()=>{
 const m=await logs.exportPage(run,user);await db.query("insert into mateat_mock.collection_events(run_id,code,created_at) values($1,'future',now()+interval '1 minute')",[run]);
 let after=null,rows=[];for(;;){const p=await logs.exportPage(run,user,{section:'events',until:m.until,after});rows.push(...p.rows);if(!p.has_more)break;after=p.next_cursor;}assert.ok(!rows.some(r=>r.code==='future'));await assert.rejects(()=>logs.exportPage(run,other),e=>e.code==='NOT_FOUND');
});
test('허용되지 않은 로그 구분·커서·시각은 DB 조회에 삽입하지 않는다',async()=>{
 for(const input of [{section:'auth.users'},{section:'jobs',after:'x'},{section:'events',after:'99999999999999999999'},{until:'not-a-date'}])await assert.rejects(()=>logs.exportPage(run,user,input),e=>e.code==='LOG_CURSOR');
});
test('다운로드 API에도 기존 인증·작업 소유권을 적용한다',async()=>{
 const handler=createMiworkHandler({assets:{},env:AUTH_ENV,store,model:{ready:true},net:async()=>Response.json(USER)}),url='https://app.test/api/runs/'+run+'/logs';assert.equal((await handler(new Request(url))).status,401);const r=await handler(new Request(url,{headers:{Cookie:'mateat_access=test'}}));assert.equal(r.status,200);assert.equal((await r.json()).schema_version,'collector-diagnostics-1');
});

test('실패 AI 원응답은 본인 작업에서 선택한 경우에만 내보내고 새 추출 ID로 연결한다',async()=>{
 const reference=JSON.parse(await readFile(new URL('../public/reference.json',import.meta.url),'utf8'));
 const target=await store.create(user,{mode:'extract',permission_confirmed:true,urls:['https://blog.naver.com/sample_blog_001/224496894845']});
 const p=new Processor(store,{reference,source:{post:async()=>({text:'계란 두 개를 풀어 프라이팬에 익힙니다.',author:'테스트',published_date:'2026-09-01',image_count:0})},model:{ready:true,name:'gpt-5.6-luna',extractWithUsage:async()=>({envelope:{parse_error:true,raw_output:'{잘못된 응답'},observation:{status:'succeeded',http_status:200}})}});
 let n=0;while(n++<10&&await p.runOnce()){}assert.ok(n<10);
 const safe=await logs.exportPage(target,user,{section:'invalid_extractions'});assert.equal(safe.rows.length,1);assert.ok(!('response' in safe.rows[0]));const full=await logs.exportPage(target,user,{section:'invalid_extractions',include_responses:true});assert.equal(full.rows[0].response.raw_output,'{잘못된 응답');
 const j=(await db.query("select result from mateat_mock.collection_jobs where run_id=$1 and kind='extract'",[target])).rows[0];assert.equal(j.result.extraction_id,full.rows[0].extraction_id);
});
