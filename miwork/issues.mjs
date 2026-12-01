import {QueueError} from './errors.mjs';

const categories=['hold','exclude','invalid','failed'];
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const base=`with issues as (
 select j.job_id,j.run_id,j.kind,j.status,j.payload,j.result,j.error_code,j.updated_at,
 coalesce(j.result->>'post_id',j.payload->>'post_id') post_id,
 r.config->>'assignee_label' assignee,r.config->>'mode' mode,
 case when j.status='failed' then 'failed'
 when j.kind='extract' and j.result->>'extraction_status'='invalid' then 'invalid'
 when j.kind='collect' and coalesce(j.result->'source_filter'->>'effective_decision',j.result->'source_filter'->>'decision')='hold' then 'hold'
 when j.kind='collect' and coalesce(j.result->'source_filter'->>'effective_decision',j.result->'source_filter'->>'decision')='exclude' then 'exclude' end category
 from mateat_mock.collection_jobs j join mateat_mock.collection_runs r using(run_id)
 where r.created_by=$1 and j.kind in ('collect','extract') and j.status in ('done','skipped','failed')
), candidates as (
 select i.*,p.source_url saved_url,p.author_handle,p.author,p.published_date::text,
 s.title,b.blogger_name,coalesce(p.source_url,i.payload->>'url') source_url
 from issues i left join mateat_mock.source_posts p on p.post_id=i.post_id
 left join lateral(select title from mateat_mock.source_snapshots where post_id=i.post_id order by fetched_at desc limit 1)s on true
 left join mateat_mock.blogger_roster b on b.blog_id=p.author_handle
 where i.category is not null
)`;

export class IssueStore{
 constructor(store){this.store=store;this.db=store.db;}
 async list(user,{category='all',page=1,q=''}={}){
  await this.store.member(user);page=Number(page);
  if(!['all',...categories].includes(category)||!Number.isInteger(page)||page<1||page>10000||typeof q!=='string'||q.length>80)throw new QueueError('ISSUE_INPUT','구분·검색어(80자 이내)·페이지를 확인해 주세요.');
  const data=(await this.db.query(`${base}, matched as (
   select * from candidates where $2='' or position(lower($2) in lower(concat_ws(' ',title,blogger_name,author_handle,source_url,assignee)))>0
  ), selected as (
   select * from matched where $3='all' or category=$3 order by updated_at desc,job_id desc limit 51 offset $4
  ) select jsonb_build_object('counts',(select coalesce(jsonb_object_agg(category,n),'{}'::jsonb) from (select category,count(*)::int n from matched group by category)c),
   'records',(select coalesce(jsonb_agg(to_jsonb(s)-'payload'-'saved_url' order by s.updated_at desc,s.job_id desc),'[]'::jsonb) from selected s)) data`,[user.id,q.trim(),category,(page-1)*50])).rows[0].data;
  return {counts:data.counts,records:data.records.slice(0,50),page,has_more:data.records.length>50,scope:'current_account',unit:'job_records'};
 }
 async detail(user,job){
  await this.store.member(user);if(!UUID.test(job))throw new QueueError('ISSUE_INPUT','작업 번호를 확인해 주세요.');
  const row=(await this.db.query(`${base} select * from candidates where job_id=$2`,[user.id,job])).rows[0];
  if(!row)throw new QueueError('NOT_FOUND','이 계정의 확인 대상 기록을 찾을 수 없어요.',404);
  const extractions=row.category==='invalid'?(await this.db.query(`select e.extraction_id,e.model,e.prompt_version,e.validation_errors,e.response,e.created_at from mateat_mock.extraction_records e
   where e.status='invalid' and e.post_id=$1 and (e.extraction_id::text=$2 or ($2::text is null and exists(
    select 1 from mateat_mock.model_calls m where m.job_id=$3 and m.requested_model=e.model
    and e.body_hash=$4 and e.created_at between m.started_at and m.finished_at+interval '10 seconds'
   ))) order by e.created_at desc limit 1`,[row.post_id,row.result?.extraction_id||null,job,row.payload?.body_hash||null])).rows:[];
  const calls=(await this.db.query('select requested_model,response_model,status,http_status,finish_reason,error_code,started_at,finished_at from mateat_mock.model_calls where job_id=$1 order by started_at desc limit 5',[job])).rows;
  const {payload,saved_url,...record}=row;
  return {record,extractions,calls,read_only:true};
 }
}
