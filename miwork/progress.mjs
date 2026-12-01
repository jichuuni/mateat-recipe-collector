import {sourceScope} from '../src/scope.js';
export async function teamProgress(store,user){
 await store.member(user);const scope=sourceScope();
 const data=(await store.db.query(`with cohort as(
  select * from mateat_mock.collection_runs where (config->>'collection_phase'='aug_sep_first' and date_from=$2 and date_to=$3)
  or (config->>'kind'='post_collection_followup' and config->>'followup_state'<>'superseded' and config->'source_owner_ids' is not null)
 ), jobs as(select j.* from mateat_mock.collection_jobs j join cohort using(run_id)),
 stored as(select p.* from mateat_mock.source_posts p where p.published_date between $2 and $3 and p.author_handle=any($4::text[])),
 valid as(select distinct r.post_id,p.author_handle from mateat_mock.recipes r join stored p using(post_id)),
 phases as(select date_from,date_to,config->>'kind' kind,config->>'assignee_label' label,status,config->>'followup_state' followup_state,count(*)::int runs
  from cohort group by date_from,date_to,config->>'kind',config->>'assignee_label',status,config->>'followup_state'),
 active as(select j.kind,j.updated_at,j.leased_until,r.config->>'assignee_label' stage,j.leased_until>now() lease_valid,
  greatest(0,extract(epoch from now()-coalesce(m.started_at,j.updated_at)))::int elapsed_seconds,
  coalesce(p.author_handle,j.payload->>'blog_id',substring(j.payload->>'url' from 'blog.naver.com/([^/]+)/')) blog_id,
  b.blogger_name,case when r.created_by=$1 then s.title end title,
  case when r.created_by=$1 then r.run_id end run_id,case when r.created_by=$1 then p.post_id end post_id
  from jobs j join cohort r using(run_id) left join mateat_mock.source_posts p on p.post_id=coalesce(j.payload->>'post_id',j.result->>'post_id')
  left join lateral(select started_at from mateat_mock.model_calls where job_id=j.job_id order by started_at desc limit 1)m on true
  left join lateral(select title from mateat_mock.source_snapshots where post_id=p.post_id order by fetched_at desc limit 1)s on true
  left join mateat_mock.blogger_roster b on b.blog_id=coalesce(p.author_handle,j.payload->>'blog_id',substring(j.payload->>'url' from 'blog.naver.com/([^/]+)/'))
  where j.status='running' order by j.updated_at limit 10
 ) select jsonb_build_object('checked_at',now(),'scope',jsonb_build_object('from',$2::text,'to',$3::text),
  'roster_count',cardinality($4::text[]),'bloggers_with_source',(select count(distinct author_handle)::int from stored),
  'bloggers_with_recipe',(select count(distinct author_handle)::int from valid),
  'source_posts',(select count(*)::int from stored),'extracted_posts',(select count(*)::int from valid),
  'recipes',(select count(*)::int from mateat_mock.recipes r join stored using(post_id)),
  'source_queued',(select count(*)::int from jobs j join cohort r using(run_id) where j.kind in ('collect','list') and j.status='queued' and r.status in ('queued','running')),
  'ai_queued',(select count(*)::int from jobs j join cohort r using(run_id) where j.kind='extract' and j.status='queued' and r.status in ('queued','running')),
  'list_pages_done',(select count(*)::int from jobs where kind='list' and status='done'),
  'completed_jobs',(select count(*)::int from jobs where status in ('done','skipped')),
  'failed_jobs',(select count(*)::int from jobs where status='failed'),
  'invalid_outputs',(select count(*)::int from jobs where result->>'extraction_status'='invalid'),
  'latest_completed_at',(select max(updated_at) from jobs where status in ('done','skipped')),
  'phases',(select coalesce(jsonb_agg(to_jsonb(phases) order by date_from desc,kind nulls first),'[]'::jsonb) from phases),
  'active',(select coalesce(jsonb_agg(to_jsonb(active)),'[]'::jsonb) from active),
  'shared_summary',true,'private_details_owner_only',true,'remaining_total_known',false) data`,[user.id,scope.from,scope.to,store.roster.map(r=>r.id)])).rows[0].data;
 return data;
}
