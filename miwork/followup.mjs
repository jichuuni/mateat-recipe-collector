import {randomUUID} from 'node:crypto';
import {sourceScope,checkScope} from '../src/scope.js';
import {canExtractSource,effectiveSourceFilter} from '../src/content-filter.js';
import {QueueError} from './errors.mjs';
const KIND='post_collection_followup',LOCK=73194524;
export class FollowupStore{
 constructor(store){this.store=store;this.db=store.db;}
 async plan(user,{scope=sourceScope(),parentRunIds=null,sourceOwnerIds=[user.id],label='자동 수집 누락 점검'}={}){scope=checkScope(scope);return this.db.transaction(async tx=>{
  await this.store.member(user,tx);await tx.query('select pg_advisory_xact_lock($1)',[LOCK]);
  const prior=(await tx.query("select run_id from mateat_mock.collection_runs where created_by=$1 and date_from=$2 and date_to=$3 and config->>'kind'=$4 order by created_at desc limit 1",[user.id,scope.from,scope.to,KIND])).rows[0];if(prior)return prior.run_id;
  const parents=parentRunIds?[...new Set(parentRunIds)]:(await tx.query("select run_id from mateat_mock.collection_runs where created_by=$1 and date_from=$2 and date_to=$3 and config->>'mode'='extract' and config->>'assignee_label'='자동 수집'",[user.id,scope.from,scope.to])).rows.map(r=>r.run_id);
  if(parents.length&&(await tx.query('select count(*)::int n from mateat_mock.collection_runs where run_id=any($1::uuid[]) and created_by=$2',[parents,user.id])).rows[0].n!==parents.length)throw new QueueError('FOLLOWUP_INPUT','현재 계정의 부모 작업이 필요해요.');if(!parents.length)throw new QueueError('FOLLOWUP_INPUT','기준 자동 수집 작업이 필요해요.');
  const run=randomUUID(),config={mode:'extract',kind:KIND,blog_ids:[],assignee_label:label,parent_run_ids:parents,source_owner_ids:[...new Set([user.id,...sourceOwnerIds])],stored_source_only:true,followup_state:'waiting',permission:{status:'user_attested',basis:'사용자가 수집 종료 후 AI 미호출 직접 조리 후보의 보충 추출을 요청함',confirmed_by:user.id,confirmed_at:new Date().toISOString()}};
  await tx.query('insert into mateat_mock.collection_runs(run_id,created_by,date_from,date_to,status,config) values($1,$2,$3,$4,\'queued\',$5::jsonb)',[run,user.id,scope.from,scope.to,JSON.stringify(config)]);
  await this.store.event(tx,run,null,'followup_planned',{parents:parents.length,scope,automatic_error_retry:false});return run;
 });}
 async tick(){return this.db.transaction(async tx=>{
  // Share the worker's claim lock: no request starts while the gap scan is scheduling.
  await tx.query('select pg_advisory_xact_lock(73194521)');await tx.query('select pg_advisory_xact_lock($1)',[LOCK]);
  const watch=(await tx.query("select *,date_from::text as date_from,date_to::text as date_to from mateat_mock.collection_runs where config->>'kind'=$1 and config->>'followup_state'='waiting' and status in ('queued','running') and not exists(select 1 from jsonb_array_elements_text(config->'parent_run_ids') p(id) where not exists(select 1 from mateat_mock.collection_runs parent where parent.run_id::text=p.id and parent.created_by=mateat_mock.collection_runs.created_by and parent.status in ('complete','partial','failed') and not exists(select 1 from mateat_mock.collection_jobs j where j.run_id=parent.run_id and j.status in ('queued','running')))) order by created_at,run_id limit 1 for update",[KIND])).rows[0];if(!watch)return false;
  const ids=watch.config.parent_run_ids;
  const parents=(await tx.query('select run_id,status from mateat_mock.collection_runs where run_id=any($1::uuid[]) and created_by=$2',[ids,watch.created_by])).rows;
  if(parents.length!==ids.length||parents.some(r=>!['complete','partial','failed'].includes(r.status)))return false;
  if((await tx.query("select 1 from mateat_mock.collection_jobs where run_id=any($1::uuid[]) and status in ('queued','running') limit 1",[ids])).rows.length)return false;
  await this.store.member({id:watch.created_by},tx);
  const candidates=(await tx.query(`select p.post_id,s.body_hash from mateat_mock.source_posts p
   join lateral(select body_hash from mateat_mock.source_snapshots where post_id=p.post_id order by fetched_at desc limit 1)s on true
   join mateat_mock.source_post_assessments a using(post_id)
   where p.published_date between $1 and $2 and p.author_handle=any($3::text[]) and a.review_status='needs_review'
   and exists(select 1 from mateat_mock.collection_jobs j join mateat_mock.collection_runs r using(run_id) where r.created_by=any($4::uuid[]) and coalesce(j.result->>'post_id',j.payload->>'post_id')=p.post_id)
   and not exists(select 1 from mateat_mock.extraction_records e where e.post_id=p.post_id and e.body_hash=s.body_hash)
   and not exists(select 1 from mateat_mock.collection_jobs j where j.kind='extract' and j.payload->>'post_id'=p.post_id and j.payload->>'body_hash'=s.body_hash and (j.ai_started or j.status in ('queued','running','failed') or exists(select 1 from mateat_mock.model_calls m where m.job_id=j.job_id)))
   order by p.post_id`,[watch.date_from,watch.date_to,this.store.roster.map(r=>r.id),watch.config.source_owner_ids||[watch.created_by]])).rows;
  let queued=0,filtered=0;
  for(const row of candidates){const source=await this.store.source({payload:row},tx);if(!canExtractSource(effectiveSourceFilter(source))){filtered++;continue;}await this.store.enqueue(tx,watch.run_id,'extract:gap:'+row.post_id+':'+row.body_hash,'extract',row);queued++;}
  await tx.query("update mateat_mock.collection_runs set config=config||$2::jsonb,updated_at=now() where run_id=$1",[watch.run_id,JSON.stringify({followup_state:'scheduled',gap_scan:{queued,filtered,checked_at:new Date().toISOString()}})]);
  await this.store.event(tx,watch.run_id,null,'followup_scheduled',{queued,filtered,automatic_error_retry:false});await this.store.refresh(tx,watch.run_id);return true;
 });}
}
