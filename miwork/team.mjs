import {QueueError} from './errors.mjs';
import {checkScope,sourceScope} from '../src/scope.js';
const LOCK=73194522;
export function teamProgress(row){
 if(!row)return 'not_started';
 if(Number(row.queued)||Number(row.running))return row.run_status==='paused'?'paused':'in_progress';
 if(Number(row.failed)||Number(row.invalid)||Number(row.unknown_dates)||row.inventory_status==='partial')return 'attention';
 return row.inventory_status==='complete'?'complete':'partial';
}
const label=x=>typeof x==='string'&&x.trim().length<=60&&x.trim().length>0?x.trim():null;
export class TeamStore{
 constructor(store){this.store=store;this.db=store.db;}
 async snapshot(user,{scope=sourceScope(),mode='extract'}={}){
  await this.store.member(user);scope=checkScope(scope);if(!['extract','inspect'].includes(mode))throw new QueueError('MODE','수집 방식을 확인해 주세요.');
  const assignments=(await this.db.query('select blog_id,assignee_label,claimed_by,updated_at from mateat_mock.blog_assignments where date_from=$1 and date_to=$2 and mode=$3',[scope.from,scope.to,mode])).rows;
  const stats=(await this.db.query(`with job_blogs as (
   select j.*,coalesce(j.payload->>'blog_id',substring(j.payload->>'url' from 'blog.naver.com/([^/]+)/'),p.author_handle) blog_id
   from mateat_mock.collection_jobs j join mateat_mock.collection_runs r using(run_id)
   left join mateat_mock.source_posts p on p.post_id=coalesce(j.payload->>'post_id',j.result->>'post_id')
   where r.date_from=$1 and r.date_to=$2 and r.config->>'mode'=$3 and coalesce(r.config->>'kind','')<>'post_collection_followup'
  ), progress as (
   select run_id,blog_id,count(*) filter(where status='queued')::int queued,count(*) filter(where status='running')::int running,
   count(*) filter(where status='failed')::int failed,count(*) filter(where result->>'extraction_status'='invalid')::int invalid,
   count(distinct result->>'post_id')::int stored_posts,count(*) filter(where kind='extract' and result->>'extraction_status'='valid')::int extracted_posts,
   count(*) filter(where result->'source_filter'->>'effective_decision'='hold')::int held_posts
   from job_blogs where blog_id is not null group by run_id,blog_id
  ) select x.*,r.status run_status,r.config->>'assignee_label' assignee_label,r.created_at,r.updated_at,
   s.inventory->>'status' inventory_status,s.inventory->>'reason' inventory_reason,coalesce(s.unknown_dates,0) unknown_dates
   from progress x join mateat_mock.collection_runs r using(run_id)
   left join mateat_mock.collection_blog_state s on s.run_id=x.run_id and s.blog_id=x.blog_id order by r.created_at desc,r.run_id desc`,[scope.from,scope.to,mode])).rows;
  const latest=new Map();for(const row of stats)if(!latest.has(row.blog_id))latest.set(row.blog_id,row);
  const records=this.store.roster.map(r=>{const a=assignments.find(x=>x.blog_id===r.id),p=latest.get(r.id);return {blog_id:r.id,name:r.name,assignee:a?.assignee_label||p?.assignee_label||null,mine:a?.claimed_by===user.id,status:teamProgress(p),stored_posts:p?.stored_posts||0,extracted_posts:p?.extracted_posts||0,held_posts:p?.held_posts||0,failed:p?.failed||0,inventory_status:p?.inventory_status||null,inventory_reason:p?.inventory_reason||null,unknown_dates:p?.unknown_dates||0,invalid:p?.invalid||0,updated_at:p?.updated_at||a?.updated_at||null};});
  return {scope,mode,records,completion_basis:'full_inventory_and_terminal_processing_not_content_approval',common_account_note:'공용 계정의 담당자 이름은 작업 구분용이며 개인 인증이 아닙니다.'};
 }
 async assign(user,input){
  const scope=checkScope(input.scope||sourceScope()),mode=input.mode||'extract',name=label(input.assignee_label);
  if(!this.store.roster.some(r=>r.id===input.blog_id)||!['extract','inspect'].includes(mode)||!['claim','release'].includes(input.action)||!name)throw new QueueError('TEAM_INPUT','블로거·수집 방식·담당자 이름을 확인해 주세요.');
  return this.db.transaction(async tx=>{
   await this.store.member(user,tx);await tx.query('select pg_advisory_xact_lock($1)',[LOCK]);
   const args=[input.blog_id,scope.from,scope.to,mode],a=(await tx.query('select * from mateat_mock.blog_assignments where blog_id=$1 and date_from=$2 and date_to=$3 and mode=$4 for update',args)).rows[0];
   if(a&&(a.claimed_by!==user.id||a.assignee_label!==name))throw new QueueError('TEAM_CONFLICT','다른 담당자가 배정돼 있어요. 기존 담당자가 배정을 해제한 뒤 다시 배정해 주세요.',409);
   if(input.action==='release'){
    const active=(await tx.query("select 1 from mateat_mock.collection_runs where date_from=$1 and date_to=$2 and config->>'mode'=$3 and config->'blog_ids' ? $4 and status in ('queued','running','paused') limit 1",[scope.from,scope.to,mode,input.blog_id])).rows;
    if(active.length)throw new QueueError('TEAM_ACTIVE','대기·진행·정지 중인 수집 작업이 있어 배정을 해제할 수 없어요.',409);
    await tx.query('delete from mateat_mock.blog_assignments where blog_id=$1 and date_from=$2 and date_to=$3 and mode=$4',args);
   }else await tx.query('insert into mateat_mock.blog_assignments(blog_id,date_from,date_to,mode,assignee_label,claimed_by) values($1,$2,$3,$4,$5,$6) on conflict(blog_id,date_from,date_to,mode) do nothing',[...args,name,user.id]);
   return {ok:true};
  });
 }
 async reserve(tx,user,ids,scope,mode,name){
  name=label(name);if(!name)throw new QueueError('TEAM_INPUT','작업 담당자 이름(1~60자)이 필요해요.');
  await tx.query('select pg_advisory_xact_lock($1)',[LOCK]);
  for(const id of ids){
   const a=(await tx.query('select * from mateat_mock.blog_assignments where blog_id=$1 and date_from=$2 and date_to=$3 and mode=$4 for update',[id,scope.from,scope.to,mode])).rows[0];
   if(a&&(a.claimed_by!==user.id||a.assignee_label!==name))throw new QueueError('TEAM_CONFLICT','선택한 블로거 중 다른 담당자에게 배정된 블로거가 있어요.',409);
   const active=(await tx.query("select 1 from mateat_mock.collection_runs where date_from=$1 and date_to=$2 and config->>'mode'=$3 and config->'blog_ids' ? $4 and status in ('queued','running','paused') limit 1",[scope.from,scope.to,mode,id])).rows;
   if(active.length)throw new QueueError('TEAM_ACTIVE','이미 대기·진행·정지 중인 블로거예요. 기존 작업을 먼저 확인해 주세요.',409);
   await tx.query('insert into mateat_mock.blog_assignments(blog_id,date_from,date_to,mode,assignee_label,claimed_by) values($1,$2,$3,$4,$5,$6) on conflict do nothing',[id,scope.from,scope.to,mode,name,user.id]);
  }
 }
}
