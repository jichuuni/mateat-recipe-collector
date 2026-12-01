import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {initializeDatabase} from '../miwork/database.mjs';
import {QueueStore} from '../miwork/store.mjs';
import {TeamStore,teamProgress} from '../miwork/team.mjs';
import {rosterRows} from '../src/scope.js';
import {createMiworkHandler} from '../miwork/http.mjs';
import {AUTH_ENV,USER} from './support.mjs';
const scope={from:'2026-08-01',to:'2026-09-30'},user={id:USER.id},other={id:'00000000-0000-4000-8000-000000000002'},outsider={id:'00000000-0000-4000-8000-000000000003'};
const roster=rosterRows(JSON.parse(await readFile(new URL('../public/roster.json',import.meta.url),'utf8'))).slice(0,3);
let engine,db,store,team;
before(async()=>{engine=new PGlite();await engine.waitReady;db={mode:'local_postgres',query:(s,p)=>engine.query(s,p),exec:s=>engine.exec(s),transaction:fn=>engine.transaction(tx=>fn({query:(s,p)=>tx.query(s,p)}))};await initializeDatabase(db,{localAuth:true});for(const u of [user,other,outsider])await db.query('insert into auth.users(id) values($1)',[u.id]);for(const u of [user,other])await db.query('insert into public.collector_members(user_id) values($1)',[u.id]);store=new QueueStore(db,roster);await store.seedRoster();team=new TeamStore(store);});
after(async()=>engine.close());
test('공개 목록 전체 확인과 처리 종료를 완료로 구분하고 일부 링크·오류를 완료로 만들지 않는다',()=>{
 assert.equal(teamProgress(null),'not_started');assert.equal(teamProgress({queued:1}),'in_progress');assert.equal(teamProgress({run_status:'paused',queued:1}),'paused');assert.equal(teamProgress({inventory_status:'complete'}),'complete');assert.equal(teamProgress({inventory_status:'complete',run_status:'paused'}),'complete');assert.equal(teamProgress({inventory_status:'complete',failed:1}),'attention');assert.equal(teamProgress({inventory_status:'complete',unknown_dates:1}),'attention');assert.equal(teamProgress({}),'partial');
});
test('담당 배정은 모든 활성 담당자가 요약을 보고 다른 담당자가 덮어쓰지 못한다',async()=>{
 const input={scope,mode:'extract',blog_id:roster[0].id,assignee_label:'지춘',action:'claim'};await team.assign(user,input);
 const row=(await team.snapshot(other)).records.find(r=>r.blog_id===roster[0].id);assert.equal(row.assignee,'지춘');assert.equal(row.mine,false);assert.equal(row.status,'not_started');assert.ok(!('claimed_by' in row));assert.ok(!('run_id' in row));
 await assert.rejects(()=>team.assign(other,{...input,assignee_label:'민석'}),e=>e.code==='TEAM_CONFLICT');await assert.rejects(()=>team.assign(user,{...input,assignee_label:'다른 이름'}),e=>e.code==='TEAM_CONFLICT');await assert.rejects(()=>team.snapshot(outsider),e=>e.code==='NOT_MEMBER');
 await team.assign(user,{...input,action:'release'});assert.equal((await team.snapshot(user)).records[0].assignee,null);
});
test('블로거 수집을 시작하면 배정을 저장하고 중복 시작·진행 중 배정 해제를 막는다',async()=>{
 const input={mode:'extract',blog_ids:[roster[0].id],scope,permission_confirmed:true,assignee_label:'지춘'};
 const run=await store.create(user,input);assert.equal((await team.snapshot(other)).records[0].status,'in_progress');
 await assert.rejects(()=>store.create(user,input),e=>e.code==='TEAM_ACTIVE');await assert.rejects(()=>store.create(other,{...input,assignee_label:'민석'}),e=>e.code==='TEAM_CONFLICT');
 await assert.rejects(()=>team.assign(user,{scope,mode:'extract',blog_id:roster[0].id,assignee_label:'지춘',action:'release'}),e=>e.code==='TEAM_ACTIVE');
 await db.query("update mateat_mock.collection_jobs set status='done',result='{}' where run_id=$1",[run]);await db.query("update mateat_mock.collection_blog_state set inventory=jsonb_set(inventory,'{status}','\"complete\"') where run_id=$1",[run]);await db.transaction(tx=>store.refresh(tx,run));
 const row=(await team.snapshot(other)).records[0];assert.equal(row.status,'complete');assert.equal(row.assignee,'지춘');await assert.rejects(()=>store.status(run,other),e=>e.code==='NOT_FOUND');
});
test('공용 계정의 작업 이름을 구분하고 다중 배정 충돌은 전체 롤백한다',async()=>{
 await team.assign(other,{scope,mode:'extract',blog_id:roster[2].id,assignee_label:'민석',action:'claim'});
 const before=(await db.query('select count(*)::int n from mateat_mock.collection_runs')).rows[0].n;
 await assert.rejects(()=>store.create(user,{scope,mode:'extract',blog_ids:[roster[1].id,roster[2].id],assignee_label:'지춘',permission_confirmed:true}),e=>e.code==='TEAM_CONFLICT');
 assert.equal((await db.query('select count(*)::int n from mateat_mock.collection_runs')).rows[0].n,before);assert.equal((await team.snapshot(user)).records[1].assignee,null);
});
test('팀 요약 API도 계정 인증·담당 권한이 필요하고 블로거 시작에는 담당자 이름이 필요하다',async()=>{
 const handler=createMiworkHandler({assets:{},env:{...AUTH_ENV,COLLECTOR_LIVE_COLLECTION_ENABLED:'true'},store,model:{ready:true},net:async()=>Response.json(USER)});
 const req=(path,body,auth=true)=>new Request('https://collector.test'+path,{method:body?'POST':'GET',headers:{...(auth?{Cookie:'mateat_access=test'}:{}),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 assert.equal((await handler(req('/api/runs/team',undefined,false))).status,401);const r=await handler(req('/api/runs/team'));assert.equal(r.status,200);assert.equal((await r.json()).records.length,3);assert.equal((await handler(req('/api/runs',{mode:'extract',blog_ids:[roster[1].id],permission_confirmed:true}))).status,400);
});
test('RLS는 비담당자 조회와 브라우저 역할의 담당 배정 변경을 차단한다',async()=>{
 await db.transaction(async tx=>{await tx.query('set local role authenticated');await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[outsider.id]);assert.equal((await tx.query('select count(*)::int n from mateat_mock.blog_assignments')).rows[0].n,0);});
 await db.transaction(async tx=>{await tx.query('set local role authenticated');await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[other.id]);assert.ok((await tx.query('select count(*)::int n from mateat_mock.blog_assignments')).rows[0].n>0);});
 await assert.rejects(()=>db.transaction(async tx=>{await tx.query('set local role authenticated');await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[other.id]);await tx.query("update mateat_mock.blog_assignments set assignee_label='바꾸기'");}),/permission denied/);
});
