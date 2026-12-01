import {TeamStore} from './team.mjs';
import {COLLECTOR_DEFAULT_MODEL} from '../src/models.js';
import {effectiveSourceFilter,canExtractSource} from '../src/content-filter.js';
import {isDeepStrictEqual} from 'node:util';
import {randomUUID,createHash} from 'node:crypto';
import {allowedSource,checkScope,sourceScope,assertExtractSource,publicationDecision,reachedSourceListCutoff,SOURCE_START} from '../src/scope.js';
import {canonicalUrl,dateOnly,inspect} from '../src/core.js';
import {newInventory,mergeBlogPage} from '../src/blog.js';
import {QueueError} from './errors.mjs';
import {UsageStore} from './usage.mjs';
import {ReviewStore} from './review.mjs';
import {RecipeReviewStore} from './recipe-review.mjs';
import {buildRecipeEvidence} from './recipe-evidence.mjs';
export {QueueError} from './errors.mjs';
const json=JSON.stringify;
const AUTO_BLOG_POST_LIMIT=20;
function cappedBlog(job){
 return job.config.collection_phase==='aug_sep_first'&&job.config.blog_ids?.length===1?job.config.blog_ids[0]:null;
}
import {PROMPT_VERSION} from './contract.mjs';
export {PROMPT_VERSION} from './contract.mjs';
export class QueueStore{
 constructor(db,roster){this.db=db;this.roster=roster;}
 async member(user,tx=this.db){const r=await tx.query('select 1 from public.collector_members where user_id=$1 and active',[user.id]);if(!r.rows.length)throw new QueueError('NOT_MEMBER','등록된 수집 담당 계정이 아니에요.',403);}
 async own(run,user,tx=this.db){await this.member(user,tx);const r=await tx.query('select *,date_from::text as date_from,date_to::text as date_to from mateat_mock.collection_runs where run_id=$1 and created_by=$2',[run,user.id]);if(!r.rows.length)throw new QueueError('NOT_FOUND','작업을 찾을 수 없어요.',404);return r.rows[0];}
 async event(tx,run,job,code,details={}){await tx.query('insert into mateat_mock.collection_events(run_id,job_id,code,details) values($1,$2,$3,$4::jsonb)',[run,job,code,json(details)]);}
 async enqueue(tx,run,key,kind,payload){await tx.query('insert into mateat_mock.collection_jobs(run_id,job_key,kind,payload,priority) values($1,$2,$3,$4::jsonb,$5) on conflict(run_id,job_key) do nothing',[run,key,kind,json(payload),kind==='collect'?0:kind==='extract'?1:2]);}
 async create(user,input){
  const scope=checkScope(input.scope||sourceScope());if(!['inspect','extract'].includes(input.mode))throw new QueueError('MODE','수집 방식을 선택해 주세요.');
  if(input.permission_confirmed!==true)throw new QueueError('PERMISSION','수집·이용 허락 범위를 확인해 주세요.');
  let urls=[],ids=[];
  if(Array.isArray(input.urls)&&input.urls.length){if(input.urls.length>1000)throw new QueueError('LIMIT','한 번에 직접 넣을 링크는 1,000개까지예요.');urls=[...new Set(input.urls.map(u=>allowedSource(u,this.roster)))];}
  else{ids=input.all_roster===true?this.roster.map(r=>r.id):[...new Set(input.blog_ids||[])];if(!ids.length||ids.some(id=>!this.roster.some(r=>r.id===id)))throw new QueueError('ROSTER','제공 명단의 블로거를 선택해 주세요.');}
  const run=randomUUID(),config={mode:input.mode,blog_ids:ids,...(typeof input.assignee_label==='string'?{assignee_label:input.assignee_label.trim()}:{}),permission:{status:'user_attested',basis:'수집 담당자가 자료 이용 허락 범위를 확인함',confirmed_by:user.id,confirmed_at:new Date().toISOString()}};
  await this.db.transaction(async tx=>{await this.member(user,tx);if(ids.length&&input.assignee_label)await new TeamStore(this).reserve(tx,user,ids,scope,input.mode,input.assignee_label);await tx.query('insert into mateat_mock.collection_runs(run_id,created_by,date_from,date_to,status,config) values($1,$2,$3,$4,$5,$6::jsonb)',[run,user.id,scope.from,scope.to,'queued',json(config)]);
   for(const url of urls)await this.enqueue(tx,run,'collect:'+url,'collect',{url});
   for(const id of ids){await tx.query('insert into mateat_mock.collection_blog_state(run_id,blog_id,inventory) values($1,$2,$3::jsonb)',[run,id,json(newInventory(id))]);await this.enqueue(tx,run,'list:'+id+':1','list',{blog_id:id,page:1});}
   await this.event(tx,run,null,'run_created',{mode:input.mode,blogs:ids.length,links:urls.length,scope});await this.refresh(tx,run);
  });return run;
 }
 async recent(user){await this.member(user);return (await this.db.query('select run_id,date_from::text,date_to::text,status,config,counts,created_at,updated_at from mateat_mock.collection_runs where created_by=$1 order by created_at desc limit 30',[user.id])).rows;}
 async status(run,user){const item=await this.own(run,user);const jobs=(await this.db.query("select job_id,kind,status,attempts,error_code,payload->>'url' as source_url,payload->>'blog_id' as blog_id,result,updated_at from mateat_mock.collection_jobs where run_id=$1 order by updated_at desc limit 100",[run])).rows;return {...item,jobs};}
 async control(run,user,action){return this.db.transaction(async tx=>{const r=await this.own(run,user,tx);if(!['pause','resume'].includes(action))throw new QueueError('ACTION','작업 동작을 확인해 주세요.');if(['complete','failed'].includes(r.status)&&action==='pause')throw new QueueError('FINISHED','이미 종료한 작업이에요.');await tx.query('update mateat_mock.collection_runs set status=$2,updated_at=now() where run_id=$1',[run,action==='pause'?'paused':'queued']);await this.event(tx,run,null,action);if(action==='resume')await this.refresh(tx,run);});}
 async retry(run,job,user,ackAI=false){return this.db.transaction(async tx=>{await this.own(run,user,tx);const r=await tx.query("select kind,ai_started,status from mateat_mock.collection_jobs where run_id=$1 and job_id=$2 for update",[run,job]);const row=r.rows[0];if(!row||row.status!=='failed')throw new QueueError('RETRY','실패한 작업만 재시도할 수 있어요.');if(row.ai_started&&!ackAI)throw new QueueError('AI_RETRY_ACK','이전 AI 요청의 비용이 발생했을 수 있어요. 재호출 여부를 확인해 주세요.');await tx.query("update mateat_mock.collection_jobs set status='queued',ai_started=false,error_code=null,lease_token=null,leased_until=null,available_at=now(),updated_at=now() where job_id=$1",[job]);await tx.query("update mateat_mock.collection_runs set status='queued',updated_at=now() where run_id=$1",[run]);await this.event(tx,run,job,row.ai_started?'manual_ai_retry_acknowledged':'manual_retry');});}
 async refresh(tx,run){
  await tx.query('select run_id from mateat_mock.collection_runs where run_id=$1 for update',[run]);
  const rows=(await tx.query('select status,count(*)::int as n from mateat_mock.collection_jobs where run_id=$1 group by status',[run])).rows;const counts=Object.fromEntries(rows.map(r=>[r.status,r.n]));
  counts.stored_posts=(await tx.query("select count(distinct result->>'post_id')::int as n from mateat_mock.collection_jobs where run_id=$1",[run])).rows[0].n;
  const unknown=(await tx.query("select coalesce(sum(unknown_dates),0)::int as n from mateat_mock.collection_blog_state where run_id=$1",[run])).rows[0].n;
  const unresolved=(await tx.query("select count(*) filter(where result->>'reason'='date_unknown')::int as dates,count(*) filter(where result->>'reason' in ('snapshot_unavailable','prior_ai_attempt_needs_review'))::int as snapshots,count(*) filter(where result->>'extraction_status'='invalid')::int as invalid from mateat_mock.collection_jobs where run_id=$1",[run])).rows[0];counts.unknown_dates=unknown+unresolved.dates;counts.invalid_extractions=unresolved.invalid;counts.unresolved=counts.unknown_dates+unresolved.snapshots+unresolved.invalid;
  const filters=(await tx.query("select count(distinct result->>'post_id') filter(where result->'source_filter'->>'effective_decision'='exclude')::int as excluded,count(distinct result->>'post_id') filter(where result->'source_filter'->>'effective_decision'='hold')::int as held from mateat_mock.collection_jobs where run_id=$1",[run])).rows[0];counts.source_filter_excluded=filters.excluded;counts.source_filter_held=filters.held;counts.unresolved+=filters.held;
  const status=counts.queued||counts.running?'running':counts.failed?counts.done||counts.skipped?'partial':'failed':counts.unresolved?'partial':'complete';
  await tx.query("update mateat_mock.collection_runs set counts=$2::jsonb,status=case when status='paused' then status when config->>'kind'='post_collection_followup' and config->>'followup_state'='waiting' then 'queued' else $3 end,updated_at=now() where run_id=$1",[run,json(counts),status]);
 }
 async claim({lane='serial',aiConcurrency=2}={}){
  if(!['serial','source','ai'].includes(lane)||![1,2].includes(aiConcurrency))throw new QueueError('WORKER_CONFIG','처리 경로·AI 동시 실행 수를 확인해 주세요.');
  return this.db.transaction(async tx=>{
  await tx.query('select pg_advisory_xact_lock(73194521)');
  const stale=(await tx.query("select job_id,run_id,ai_started from mateat_mock.collection_jobs where status='running' and leased_until<now() for update")).rows;
  for(const row of stale){await tx.query("update mateat_mock.collection_jobs set status=$2,error_code=$3,lease_token=null,leased_until=null,updated_at=now() where job_id=$1",[row.job_id,row.ai_started?'failed':'queued',row.ai_started?'AI_RESULT_UNCERTAIN':null]);if(row.ai_started)await tx.query("update mateat_mock.model_calls set status='uncertain',error_code='WORKER_INTERRUPTED',finished_at=now() where job_id=$1 and status='started'",[row.job_id]);await this.event(tx,row.run_id,row.job_id,row.ai_started?'ai_result_uncertain':'lease_recovered');await this.refresh(tx,row.run_id);}
  const capacity=lane==='ai'?aiConcurrency:1;
  const active=(await tx.query("select count(*)::int n from mateat_mock.collection_jobs where status='running' and leased_until>=now() and ($1='serial' or ($1='ai' and kind='extract') or ($1='source' and kind in ('list','collect')))",[lane])).rows[0].n;
  if(active>=capacity)return null;
  const r=await tx.query(`with periods as materialized (
    select distinct r.date_from,r.date_to from mateat_mock.collection_runs r join mateat_mock.collection_jobs j using(run_id)
    where r.status in ('queued','running') and j.status='queued' and j.available_at<=now()
    and (($1='source' and j.kind in ('list','collect')) or ($1='ai' and j.kind='extract'))
   ), source_coverage as materialized (
    select distinct d.date_from,d.date_to,p.author_handle from periods d join mateat_mock.source_posts p on p.published_date between d.date_from and d.date_to where $1='source'
   ), recipe_coverage as materialized (
    select distinct d.date_from,d.date_to,p.author_handle from periods d join mateat_mock.source_posts p on p.published_date between d.date_from and d.date_to join mateat_mock.recipes rc using(post_id) where $1='ai'
   ) select j.*,r.config,r.date_from::text as date_from,r.date_to::text as date_to from mateat_mock.collection_jobs j join mateat_mock.collection_runs r on r.run_id=j.run_id left join mateat_mock.source_posts cp on cp.post_id=j.payload->>'post_id'
   left join source_coverage sc on sc.date_from=r.date_from and sc.date_to=r.date_to and sc.author_handle=coalesce(j.payload->>'blog_id',substring(j.payload->>'url' from 'blog.naver.com/([^/]+)/'))
   left join recipe_coverage ac on ac.date_from=r.date_from and ac.date_to=r.date_to and ac.author_handle=cp.author_handle
   where j.status='queued' and j.available_at<=now() and r.status in ('queued','running')
   and ($1='serial' or ($1='ai' and j.kind='extract') or ($1='source' and j.kind in ('list','collect')))
   and (j.kind<>'extract' or not exists(select 1 from mateat_mock.collection_jobs x where x.kind='extract' and x.status='running' and x.leased_until>=now() and x.payload->>'post_id'=j.payload->>'post_id' and x.payload->>'body_hash'=j.payload->>'body_hash'))
   order by case when r.config->>'queue_order'='roster' then coalesce(array_position($2::text[],coalesce(j.payload->>'blog_id',substring(j.payload->>'url' from 'blog.naver.com/([^/]+)/'),cp.author_handle)),2147483647) else 2147483647 end,case when r.config->>'queue_order'='roster' then 0 when $1='source' and sc.author_handle is not null then 1 when $1='ai' and ac.author_handle is not null then 1 else 0 end,j.priority,j.created_at,j.job_id for update of j skip locked limit 1`,[lane,this.roster.map(r=>r.id)]);
  if(!r.rows.length)return null;const job=r.rows[0],token=randomUUID();
  await tx.query("update mateat_mock.collection_jobs set status='running',attempts=attempts+1,lease_token=$2,leased_until=now()+interval '6 minutes',updated_at=now() where job_id=$1",[job.job_id,token]);
  await this.refresh(tx,job.run_id);return {...job,lease_token:token,scope:{from:job.date_from,to:job.date_to}};
 });}
 async locked(tx,job){await tx.query('select pg_advisory_xact_lock(73194521)');const r=await tx.query("select 1 from mateat_mock.collection_jobs where job_id=$1 and status='running' and lease_token=$2 and leased_until>now() for update",[job.job_id,job.lease_token]);if(!r.rows.length)throw new QueueError('LEASE_LOST','작업 처리 권한이 만료됐어요.');}
 async finish(tx,job,status,result){await tx.query('update mateat_mock.collection_jobs set status=$3,result=$4::jsonb,lease_token=null,leased_until=null,updated_at=now() where job_id=$1 and lease_token=$2',[job.job_id,job.lease_token,status,json(result)]);await this.event(tx,job.run_id,job.job_id,status,result);await this.refresh(tx,job.run_id);}
 async fail(job,code){return this.db.transaction(async tx=>{await this.locked(tx,job);await tx.query("update mateat_mock.collection_jobs set status='failed',error_code=$3,lease_token=null,leased_until=null,updated_at=now() where job_id=$1 and lease_token=$2",[job.job_id,job.lease_token,String(code||'PROCESSING_FAILED').slice(0,80)]);await this.event(tx,job.run_id,job.job_id,'failed',{code:String(code||'PROCESSING_FAILED').slice(0,80)});await this.refresh(tx,job.run_id);});}
 async skip(job,reason,extra={}){return this.db.transaction(async tx=>{await this.locked(tx,job);await this.finish(tx,job,'skipped',{reason,...extra});});}
 async blogPostSlots(tx,blog,scope){
  const {rows:[{stored}]}=await tx.query(
   'select count(*)::int stored from mateat_mock.source_posts where author_handle=$1 and published_date between $2 and $3',
   [blog,scope.from,scope.to]);
  return Math.max(0,AUTO_BLOG_POST_LIMIT-stored);
 }
 async applyBlogPostLimit(tx,job,inventory){
  const blog=cappedBlog(job);
  if(!blog)return;
  const slots=await this.blogPostSlots(tx,blog,job.scope);
  const {rows:pending}=await tx.query(`
   select j.job_id from mateat_mock.collection_jobs j
   where j.run_id=$1 and j.kind='collect' and j.status in ('queued','running')
    and ($2::int=0 or not exists(select 1 from mateat_mock.source_posts p where p.source_url=j.payload->>'url'))
   order by (j.status='running') desc,j.priority,j.created_at,j.job_id`,[job.run_id,slots]);
  const skipped=pending.slice(slots).map(row=>row.job_id);
  if(slots===0){
   const {rows:list}=await tx.query("select job_id from mateat_mock.collection_jobs where run_id=$1 and kind='list' and status='queued'",[job.run_id]);
   skipped.push(...list.map(row=>row.job_id));
   if(!['complete','partial'].includes(inventory.status)){
    inventory.status='complete';
    inventory.reason='블로거당 원문 20개 상한에 도달했어요.';
   }
  }
  if(!skipped.length)return;
  const reason=json({reason:'blog_post_limit',limit:AUTO_BLOG_POST_LIMIT});
  const updated=await tx.query("update mateat_mock.collection_jobs set status='skipped',result=$2::jsonb,updated_at=now() where job_id=any($1::uuid[]) and status='queued' returning job_id",[skipped,reason]);
  await tx.query("insert into mateat_mock.collection_events(run_id,job_id,code,details) select $1,id,'skipped',$3::jsonb from unnest($2::uuid[]) as ids(id)",[job.run_id,updated.rows.map(row=>row.job_id),reason]);
 }
 async listPage(job,page){return this.db.transaction(async tx=>{
  await this.locked(tx,job);const row=(await tx.query('select inventory,unknown_dates from mateat_mock.collection_blog_state where run_id=$1 and blog_id=$2 for update',[job.run_id,job.payload.blog_id])).rows[0];if(!row)throw new QueueError('INVENTORY','목록 진행 기록이 없어요.');
  const inventory=row.inventory;
  const atCutoff=reachedSourceListCutoff(inventory,page);
  mergeBlogPage(inventory,page);
  if(atCutoff&&inventory.status==='collecting'){
   inventory.status='complete';
   inventory.reason='2026년 4월 1일 이전 목록에 도달해 조회를 마쳤어요.';
   inventory.stopDate=SOURCE_START;
  }
  let unknown=row.unknown_dates;
  const currentCount=(await tx.query("select count(*)::int as n from mateat_mock.collection_jobs where run_id=$1 and kind='collect'",[job.run_id])).rows[0].n;
  if(currentCount+page.posts.filter(p=>publicationDecision(p,job.scope).ok).length>50000)throw new QueueError('SOURCE_LIMIT','한 작업의 기간 내 글 50,000개 한도에 도달했어요.');
  for(const p of page.posts){const d=publicationDecision(p,job.scope);if(d.ok)await this.enqueue(tx,job.run_id,'collect:'+p.url,'collect',{url:p.url});else if(d.kind==='unknown')unknown++;}
  await this.applyBlogPostLimit(tx,job,inventory);
  await tx.query('update mateat_mock.collection_blog_state set inventory=$3::jsonb,unknown_dates=$4 where run_id=$1 and blog_id=$2',[job.run_id,job.payload.blog_id,json(inventory),unknown]);
  if(inventory.status==='collecting')await this.enqueue(tx,job.run_id,`list:${inventory.blogId}:${inventory.nextPage}`,'list',{blog_id:inventory.blogId,page:inventory.nextPage});
  if(inventory.status==='partial')unknown++;
  if(inventory.status==='partial')await tx.query('update mateat_mock.collection_blog_state set unknown_dates=$3 where run_id=$1 and blog_id=$2',[job.run_id,job.payload.blog_id,unknown]);
  await this.finish(tx,job,'done',{blog_id:inventory.blogId,page:page.page,scanned:inventory.posts.length,total:inventory.total,inventory_status:inventory.status,...(inventory.stopDate?{list_stop_date:inventory.stopDate}:{})});
 });}
 async existing(url,tx=this.db){return (await tx.query('select p.post_id,p.published_date::text as published_date,s.body_hash from mateat_mock.source_posts p join mateat_mock.source_snapshots s on s.post_id=p.post_id where p.source_url=$1 order by s.fetched_at desc limit 1',[canonicalUrl(url)])).rows[0]||null;}
 async collection(job,post,assessment){return this.db.transaction(async tx=>{
  await this.locked(tx,job);const url=allowedSource(job.payload.url,this.roster),date=assertExtractSource(url,post.published_date,this.roster,job.scope);const [,id,number]=new URL(url).pathname.split('/');
  const blog=cappedBlog(job);
  if(blog&&await this.blogPostSlots(tx,blog,job.scope)===0){
   await this.finish(tx,job,'skipped',{reason:'blog_post_limit',limit:AUTO_BLOG_POST_LIMIT});
   return;
  }
  const postId='P_'+id+'_'+number,hash=createHash('sha256').update(post.text).digest('hex');
  const inserted=await tx.query('insert into mateat_mock.source_posts(post_id,source_url,platform,author,author_handle,published_date,published_at_raw,is_naver_mate,likes,comments) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict(source_url) do nothing returning post_id',[postId,url,'Naver Blog',post.author||null,id,date,post.published_date,true,post.likes??null,post.comments??null]);
  const effective=inserted.rows[0]?.post_id||(await tx.query('select post_id from mateat_mock.source_posts where source_url=$1',[url])).rows[0].post_id;
  if(inserted.rows.length){await tx.query('insert into mateat_mock.source_snapshots(post_id,body_hash,title,raw_text,collection_method,image_count,image_ocr) values($1,$2,$3,$4,$5,$6,false)',[effective,hash,post.title||null,post.text,post.collection_method||'static_body_text',post.image_count??null]);
   await this.insertAssessment(tx,effective,assessment);
  }
  const snapshot=inserted.rows.length?{post_id:effective,body_hash:hash}:await this.existing(url,tx);
  if(job.config.mode==='extract'&&snapshot&&canExtractSource(assessment.evidence.pre_extraction_filter))await this.enqueue(tx,job.run_id,'extract:'+effective+':'+snapshot.body_hash,'extract',snapshot);
  if(blog){
   const {rows:[state]}=await tx.query('select inventory from mateat_mock.collection_blog_state where run_id=$1 and blog_id=$2 for update',[job.run_id,blog]);
   if(state){
    await this.applyBlogPostLimit(tx,job,state.inventory);
    await tx.query('update mateat_mock.collection_blog_state set inventory=$3::jsonb where run_id=$1 and blog_id=$2',[job.run_id,blog,json(state.inventory)]);
   }
  }
  await this.finish(tx,job,'done',{post_id:effective,duplicate:!inserted.rows.length,body_hash:snapshot?.body_hash||hash,source_filter:assessment.evidence.pre_extraction_filter,...(!snapshot?{reason:'snapshot_unavailable'}:{})});
 });}
 async useExisting(job,row){return this.db.transaction(async tx=>{
  await this.locked(tx,job);const source=await this.source({payload:row},tx),filter=effectiveSourceFilter(source);await this.saveSourceFilter(tx,row.post_id,filter);
  if(job.config.mode==='extract'&&canExtractSource(filter))await this.enqueue(tx,job.run_id,'extract:'+row.post_id+':'+row.body_hash,'extract',row);
  await this.finish(tx,job,'done',{post_id:row.post_id,duplicate:true,source_filter:filter});
 });}
 async saveSourceFilter(tx,post,filter){
  const previous=(await tx.query('select evidence,reviewed_by,review_status from mateat_mock.source_post_assessments where post_id=$1 for update',[post])).rows[0];
  if(isDeepStrictEqual(previous.evidence.pre_extraction_filter,filter))return;
  const status=previous.reviewed_by||previous.review_status==='approved'?previous.review_status:canExtractSource(filter)?'needs_review':filter.decision==='exclude'?'excluded':'held';
  await tx.query("update mateat_mock.source_post_assessments set evidence=jsonb_set(evidence,'{pre_extraction_filter}',$2::jsonb,true),review_status=$3,review_version=review_version+1 where post_id=$1",[post,json(filter),status]);
 }
 async recordSourceFilter(job,filter){return this.db.transaction(async tx=>{await this.locked(tx,job);await this.saveSourceFilter(tx,job.payload.post_id,filter);});}
 async filtered(job,filter){return this.db.transaction(async tx=>{await this.locked(tx,job);await this.saveSourceFilter(tx,job.payload.post_id,filter);await this.finish(tx,job,'skipped',{post_id:job.payload.post_id,reason:'source_filter_'+filter.decision,source_filter:filter});});}
 async releaseSourceFilter(run,post,user,input){return new ReviewStore(this).releaseFilter(run,post,user,input);}
 async insertAssessment(tx,id,a){await tx.query('insert into mateat_mock.source_post_assessments(post_id,content_type,sponsorship_status,ai_disclosure_status,review_status,reason_codes,evidence,collection_checks,usage_permission,assessed_at,assessment_version) values($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11)',[id,a.content_type,a.sponsorship_status,a.ai_disclosure_status,['needs_review','held','excluded'].includes(a.review_status)?a.review_status:'needs_review',json(a.reason_codes),json(a.evidence),json(a.collection_checks),json(a.usage_permission),a.assessed_at,a.assessment_version]);}
 async source(job,tx=this.db){return (await tx.query(`select p.*,p.published_date::text as published_date,s.body_hash,s.raw_text as text,s.title,s.image_count,s.collection_method,a.evidence->'pre_extraction_filter' as source_filter,exists(select 1 from mateat_mock.collection_events e where e.code='source_filter_released' and e.details->>'post_id'=p.post_id and e.details->>'body_hash'=s.body_hash and e.details->>'version'=a.evidence->'pre_extraction_filter'->'override'->>'review_version' and e.details->>'reviewer_id'=a.evidence->'pre_extraction_filter'->'override'->>'reviewer_id') as filter_override_verified from mateat_mock.source_posts p join mateat_mock.source_snapshots s on s.post_id=p.post_id join mateat_mock.source_post_assessments a on a.post_id=p.post_id where p.post_id=$1 and s.body_hash=$2`,[job.payload.post_id,job.payload.body_hash])).rows[0];}
 async extractionExists(job,model){if(job.config?.reuse_any_extraction)return (await this.db.query("select status,extraction_id from mateat_mock.extraction_records where post_id=$1 and body_hash=$2 order by (status='valid') desc,created_at desc limit 1",[job.payload.post_id,job.payload.body_hash])).rows[0];return (await this.db.query('select status,extraction_id from mateat_mock.extraction_records where post_id=$1 and body_hash=$2 and model=$3 and prompt_version=$4',[job.payload.post_id,job.payload.body_hash,model,PROMPT_VERSION])).rows[0];}
 async priorAIAttempt(job){return (await this.db.query("select 1 from mateat_mock.collection_jobs j where j.job_id<>$1 and j.kind='extract' and j.payload->>'post_id'=$2 and j.payload->>'body_hash'=$3 and (j.ai_started or exists(select 1 from mateat_mock.model_calls m where m.job_id=j.job_id)) limit 1",[job.job_id,job.payload.post_id,job.payload.body_hash])).rows.length>0;}
 async markAIStarted(job,model=COLLECTOR_DEFAULT_MODEL){return new UsageStore(this).begin(job,model);}
 async finishModelCall(id,observation){return new UsageStore(this).finish(id,observation);}
 async usage(user,run=null){return new UsageStore(this).summary(user,run);}
 async reviewDetail(run,post,user){return new ReviewStore(this).detail(run,post,user);}
 async reviewDecision(run,post,user,input){return new ReviewStore(this).decide(run,post,user,input);}
 async confirmRecipeIssue(run,post,user,input){return new RecipeReviewStore(this).confirm(run,post,user,input);}
 async extracted(job,{envelope,records,errors,model,assessment,fields=[]}){return this.db.transaction(async tx=>{
  await this.locked(tx,job);if(records.length){const checked=inspect(records,(await this.source(job,tx)).source_url,fields);if(checked.errors.length)throw new QueueError('INVALID_RECIPE','레시피 형식 검증에 실패했어요.');}
  const current=(await tx.query('select review_status from mateat_mock.source_post_assessments where post_id=$1 for update',[job.payload.post_id])).rows[0];
  const status=errors.length?'invalid':records.length?'valid':'not_recipe';
  const insertion=await tx.query('insert into mateat_mock.extraction_records(post_id,body_hash,model,prompt_version,status,response,validation_errors) values($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) on conflict(post_id,body_hash,model,prompt_version) do nothing returning extraction_id',[job.payload.post_id,job.payload.body_hash,model,PROMPT_VERSION,status,json(envelope),json(errors)]);
  if(insertion.rows.length&&!errors.length&&current.review_status==='needs_review'){
   const ids=records.map((_,i)=>`R_${job.payload.post_id.slice(2)}_${String(i+1).padStart(2,'0')}`);
   const obsolete=(await tx.query('select recipe_id from mateat_mock.recipes where post_id=$1 and not(recipe_id=any($2::text[]))',[job.payload.post_id,ids])).rows.map(r=>r.recipe_id);
   for(const table of ['recipe_ingredients','recipe_steps','recipe_tools','substitutions'])await tx.query('delete from mateat_mock.'+table+' where recipe_id=any($1::text[])',[obsolete]);
   await tx.query('delete from mateat_mock.recipes where recipe_id=any($1::text[])',[obsolete]);
   const source=await this.source(job,tx),call=(await tx.query('select call_id,requested_model,response_model from mateat_mock.model_calls where job_id=$1 order by started_at desc limit 1',[job.job_id])).rows[0];
   for(const [i,r]of records.entries()){
    const record={...r,extraction_provenance:{body_hash:job.payload.body_hash,model,requested_model:call?.requested_model||model,response_model:call?.response_model||null,model_call_id:call?.call_id||null,prompt_version:PROMPT_VERSION,extracted_at:new Date().toISOString()}};
    record.extraction_review=buildRecipeEvidence(record,source);
    await this.recipe(tx,job.payload.post_id,ids[i],record,true);
   }
   await tx.query("update mateat_mock.source_post_assessments set content_type=$2,reason_codes=$3::jsonb,evidence=$4::jsonb,assessed_at=$5,review_version=review_version+1,reviewed_by=null,reviewed_at=null where post_id=$1 and review_status='needs_review'",[job.payload.post_id,assessment.content_type,json(assessment.reason_codes),json(assessment.evidence),assessment.assessed_at]);}
  await this.finish(tx,job,'done',{post_id:job.payload.post_id,recipes:records.length,extraction_status:status,extraction_id:insertion.rows[0]?.extraction_id||null,duplicate:!insertion.rows.length});
 });}
 async recipe(tx,post,id,r,replace=false){
  const record={...r,post_id:post,recipe_id:id};
  if(replace){for(const table of ['recipe_ingredients','recipe_steps','recipe_tools','substitutions'])await tx.query('delete from mateat_mock.'+table+' where recipe_id=$1',[id]);await tx.query('delete from mateat_mock.recipes where recipe_id=$1 and post_id=$2',[id,post]);}
  await tx.query('insert into mateat_mock.recipes(recipe_id,post_id,recipe_name,summary,cuisine,category,total_time_min,time_raw,difficulty,servings_min,servings_max,original_record) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) on conflict(recipe_id) do nothing',[id,post,r.recipe_name,r.recipe_summary||null,r.cuisine||null,r.category||null,r.time.total_minutes,r.time.raw??null,r.difficulty.normalized??null,r.servings.min,r.servings.max,json(record)]);
  for(const [i,v]of r.ingredients.entries()){const name=v.normalized_name||v.name;await tx.query('insert into mateat_mock.ingredients(canonical_name) values($1) on conflict do nothing',[name]);await tx.query('insert into mateat_mock.recipe_ingredients(recipe_id,position,ingredient_name,original_name,amount_raw,amount_value,amount_min,amount_max,unit,role,component,is_optional) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) on conflict do nothing',[id,i+1,name,v.name,v.amount_raw??null,v.amount_value??null,v.amount_min??null,v.amount_max??null,v.unit??null,v.role??null,v.component??null,v.optional]);}
  for(const v of r.steps)await tx.query('insert into mateat_mock.recipe_steps(recipe_id,step_no,phase,instruction,duration_minutes,temperature_c,heat) values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing',[id,v.order,v.phase??null,v.text,v.duration_minutes??null,v.temperature_c??null,v.heat??null]);
  for(const [i,v]of r.cooking_tools.entries())await tx.query('insert into mateat_mock.recipe_tools(recipe_id,position,tool_name,specification,is_required) values($1,$2,$3,$4,$5) on conflict do nothing',[id,i+1,v.name,v.spec??null,v.required]);
  for(const [i,v]of r.substitutions.entries())await tx.query('insert into mateat_mock.substitutions(recipe_id,position,original_ingredient,alternatives,evidence_text,context) values($1,$2,$3,$4::jsonb,$5,$6) on conflict do nothing',[id,i+1,v.original_ingredient,json(v.substitutes),v.evidence_text,v.context??null]);
 }
 async seedRoster(){return this.db.transaction(async tx=>{
  for(const r of this.roster)await tx.query(`insert into mateat_mock.blogger_roster(blog_id,blogger_name,selected_months,selection_year,source_file,source_url,ai_briefing_citation_count,ai_briefing_citation_count_raw,ai_briefing_citation_metadata)
   values($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9::jsonb) on conflict(blog_id) do update set blogger_name=excluded.blogger_name,selected_months=excluded.selected_months,selection_year=excluded.selection_year,source_file=excluded.source_file,source_url=excluded.source_url,
   ai_briefing_citation_count=coalesce(excluded.ai_briefing_citation_count,blogger_roster.ai_briefing_citation_count),
   ai_briefing_citation_count_raw=case when excluded.ai_briefing_citation_count is not null then excluded.ai_briefing_citation_count_raw else blogger_roster.ai_briefing_citation_count_raw end,
   ai_briefing_citation_metadata=case when excluded.ai_briefing_citation_count is not null then excluded.ai_briefing_citation_metadata else blogger_roster.ai_briefing_citation_metadata end`,
   [r.id,r.name,json(r.selected_months),r.selection_year,r.source_file,r.source_url,r.ai_briefing_citation_count??null,r.ai_briefing_citation_count_raw??null,json({...r.ai_briefing_citation_metadata,imported_at:new Date().toISOString()})]);
 });}
}
