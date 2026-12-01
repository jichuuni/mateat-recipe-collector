import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {initializeDatabase} from '../miwork/database.mjs';
import {QueueStore} from '../miwork/store.mjs';
import {teamProgress} from '../miwork/progress.mjs';
import {rosterRows} from '../src/scope.js';
import {createMiworkHandler} from '../miwork/http.mjs';
import {AUTH_ENV,USER} from './support.mjs';
let engine,db,store,run;const user={id:USER.id},other={id:'00000000-0000-4000-8000-000000000002'};
before(async()=>{engine=new PGlite();await engine.waitReady;db={mode:'local_postgres',query:(s,p)=>engine.query(s,p),exec:s=>engine.exec(s),transaction:fn=>engine.transaction(tx=>fn({query:(s,p)=>tx.query(s,p)}))};await initializeDatabase(db,{localAuth:true});for(const u of [user,other]){await db.query('insert into auth.users(id) values($1)',[u.id]);await db.query('insert into public.collector_members(user_id) values($1)',[u.id]);}const roster=rosterRows(JSON.parse(await readFile(new URL('../public/roster.json',import.meta.url),'utf8')));store=new QueueStore(db,roster);await store.seedRoster();
 run=await store.create(user,{mode:'extract',urls:['https://blog.naver.com/sample_blog_001/123456'],permission_confirmed:true});await db.query("update mateat_mock.collection_runs set config=config||'{\"collection_phase\":\"aug_sep_first\"}'::jsonb where run_id=$1",[run]);
 await db.query("insert into mateat_mock.source_posts(post_id,source_url,author_handle,published_date) values('P_progress','https://blog.naver.com/sample_blog_001/999999','sample_blog_001','2026-08-10'),('P_old','https://blog.naver.com/sample_blog_001/999998','sample_blog_001','2026-04-10')");await db.query("insert into mateat_mock.source_snapshots(post_id,body_hash,title,raw_text) values('P_progress','hash','<script>private-title</script>','private body')");await db.query("insert into mateat_mock.recipes(recipe_id,post_id,recipe_name) values('R_progress','P_progress','계란 요리')");
 await db.query("insert into mateat_mock.collection_jobs(run_id,job_key,kind,payload,status,leased_until) values($1,'active','extract',$2::jsonb,'running',now()+interval '5 minutes')",[run,JSON.stringify({post_id:'P_progress',body_hash:'hash'})]);
});
after(async()=>engine.close());
test('팀 진행 요약은 현재 기간의 확보량·진행 요청·단계를 읽고 과거 자료를 섞지 않는다',async()=>{
 const p=await teamProgress(store,user);assert.equal(p.source_posts,1);assert.equal(p.extracted_posts,1);assert.equal(p.recipes,1);assert.equal(p.bloggers_with_source,1);assert.equal(p.roster_count,254);assert.equal(p.active.length,1);assert.equal(p.active[0].title,'<script>private-title</script>');assert.equal(p.active[0].lease_valid,true);assert.equal(p.remaining_total_known,false);assert.ok(!JSON.stringify(p).includes('private body'));
});
test('다른 활성 담당자는 공유 집계만 보고 개인 원문 제목·상세 식별자는 받지 않는다',async()=>{
 const p=await teamProgress(store,other);assert.equal(p.recipes,1);assert.equal(p.active[0].title,null);assert.equal(p.active[0].run_id,null);assert.equal(p.active[0].post_id,null);assert.ok(!JSON.stringify(p).includes('private-title'));await assert.rejects(()=>teamProgress(store,{id:'00000000-0000-4000-8000-000000000003'}),e=>e.code==='NOT_MEMBER');
});
test('진행 API도 인증을 확인하고 조회로 대기 작업을 실행하지 않는다',async()=>{
 const before=(await db.query('select count(*)::int n from mateat_mock.model_calls')).rows[0].n;const h=createMiworkHandler({assets:{},env:AUTH_ENV,store,model:{ready:true},net:async()=>Response.json(USER)});
 assert.equal((await h(new Request('https://test/api/runs/progress'))).status,401);const response=await h(new Request('https://test/api/runs/progress',{headers:{Cookie:'mateat_access=test'}}));assert.equal(response.status,200);assert.equal((await response.json()).source_posts,1);assert.equal((await db.query('select count(*)::int n from mateat_mock.model_calls')).rows[0].n,before);
});
