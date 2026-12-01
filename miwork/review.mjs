import {separateCookingContext} from './cooking-context.mjs';
import {QueueError} from './errors.mjs';
import {effectiveSourceFilter,canExtractSource} from '../src/content-filter.js';
import {assertExtractSource} from '../src/scope.js';
import {RecipeReviewStore} from './recipe-review.mjs';
export class ReviewStore{
 constructor(store){this.store=store;this.db=store.db;}
 async access(tx,run,post,user){
  await this.store.own(run,user,tx);
  if(!(await tx.query("select 1 from mateat_mock.collection_jobs where run_id=$1 and coalesce(result->>'post_id',payload->>'post_id')=$2 limit 1",[run,post])).rows.length)throw new QueueError('NOT_FOUND','이 작업의 게시물을 찾을 수 없어요.',404);
 }
 async detail(run,post,user){
  await this.access(this.db,run,post,user);
  const source=(await this.db.query('select *,published_date::text as published_date from mateat_mock.source_posts where post_id=$1',[post])).rows[0];
  const assessment=(await this.db.query('select * from mateat_mock.source_post_assessments where post_id=$1',[post])).rows[0];
  const snapshot=(await this.db.query('select body_hash,title,left(raw_text,60000) as text,length(raw_text)>60000 as truncated,collection_method,image_count,image_ocr,fetched_at from mateat_mock.source_snapshots where post_id=$1 order by fetched_at desc limit 1',[post])).rows[0]||null;
  const recipes=(await this.db.query('select recipe_id,recipe_name,original_record from mateat_mock.recipes where post_id=$1 order by recipe_id',[post])).rows.map(r=>({...r,original_record:{...separateCookingContext(r.original_record),post_assessment:assessment}}));
  const extractions=(await this.db.query('select extraction_id,body_hash,model,prompt_version,status,validation_errors,created_at from mateat_mock.extraction_records where post_id=$1 order by created_at desc limit 20',[post])).rows;
  if(snapshot)for(const row of recipes)row.original_record.extraction_review=await new RecipeReviewStore(this.store).project(row.original_record,snapshot);
  const blogger=(await this.db.query('select blog_id,blogger_name,selected_months,selection_year,ai_briefing_citation_count::text,ai_briefing_citation_metadata from mateat_mock.blogger_roster where blog_id=$1',[source.author_handle])).rows[0]||null;
  const history=(await this.db.query('select previous_status,new_status,note,review_version,created_at from mateat_mock.review_events where run_id=$1 and post_id=$2 order by created_at desc limit 30',[run,post])).rows;
  return {source,assessment,snapshot,recipes,extractions,blogger,history};
 }
 async decide(run,post,user,input){
  const {status,version,confirmed}=input,note=typeof input.note==='string'?input.note.trim():'';
  if(!['needs_review','approved','held','excluded'].includes(status)||!Number.isSafeInteger(version)||version<0||!note||note.length>2000)throw new QueueError('REVIEW_INPUT','검토 상태·버전·사유(1~2,000자)를 확인해 주세요.');
  return this.db.transaction(async tx=>{
   await this.access(tx,run,post,user);
   const previous=(await tx.query('select * from mateat_mock.source_post_assessments where post_id=$1 for update',[post])).rows[0];
   if(previous.review_version!==version)throw new QueueError('REVIEW_CONFLICT','다른 검토나 재검사가 반영됐어요. 최신 내용을 다시 열어 주세요.',409);
   // Block decisions while an extraction may change the evidence being reviewed.
   if((await tx.query("select 1 from mateat_mock.collection_jobs where kind='extract' and payload->>'post_id'=$1 and status in ('queued','running') limit 1",[post])).rows.length)throw new QueueError('REVIEW_BUSY','AI 추출이 끝난 뒤 검토해 주세요.',409);
   if(status==='approved'){
    const snapshot=(await tx.query('select body_hash from mateat_mock.source_snapshots where post_id=$1 order by fetched_at desc limit 1',[post])).rows[0];
    const source=snapshot?await this.store.source({payload:{post_id:post,body_hash:snapshot.body_hash}},tx):null;
    if(previous.evidence.pre_extraction_filter&&(!source||!canExtractSource(effectiveSourceFilter(source))))throw new QueueError('SOURCE_FILTER_BLOCKED','먼저 직접 조리 레시피 여부를 확인하고 추출해 주세요.');
    const latest=(await tx.query('select e.status from mateat_mock.extraction_records e join mateat_mock.source_snapshots s on s.post_id=e.post_id and s.body_hash=e.body_hash where e.post_id=$1 and s.body_hash=(select body_hash from mateat_mock.source_snapshots where post_id=$1 order by fetched_at desc limit 1) order by e.created_at desc limit 1',[post])).rows[0];
    const canonical=(await tx.query("select count(*)::int as n,bool_and(coalesce(original_record->'extraction_provenance'->>'body_hash'=(select body_hash from mateat_mock.source_snapshots where post_id=$1 order by fetched_at desc limit 1),false)) as matching from mateat_mock.recipes where post_id=$1",[post])).rows[0];
    if(confirmed!==true||!['recipe','mixed'].includes(previous.content_type)||latest?.status!=='valid'||!canonical.n||!canonical.matching)throw new QueueError('REVIEW_APPROVAL','최신 원문에 대한 유효한 레시피와 확인 체크가 있어야 승인할 수 있어요.');
    const rows=(await tx.query('select original_record from mateat_mock.recipes where post_id=$1',[post])).rows;
    for(const row of rows)if((await new RecipeReviewStore(this.store).project(row.original_record,source,tx)).approval_blocked)throw new QueueError('RECIPE_ISSUES_PENDING','추출 확인 항목을 먼저 대조하고 확인 사유를 기록해 주세요.');
   }
   const a=(await tx.query('update mateat_mock.source_post_assessments set review_status=$2,review_version=review_version+1,reviewed_by=$3,reviewed_at=now() where post_id=$1 returning *',[post,status,user.id])).rows[0];
   await tx.query('insert into mateat_mock.review_events(post_id,run_id,reviewer_id,previous_status,new_status,note,review_version) values($1,$2,$3,$4,$5,$6,$7)',[post,run,user.id,previous.review_status,status,note,a.review_version]);
   await tx.query("update mateat_mock.recipes set original_record=jsonb_set(coalesce(original_record,'{}'::jsonb),'{post_assessment}',$2::jsonb,true) where post_id=$1",[post,JSON.stringify(a)]);
   await this.store.event(tx,run,null,'review_decision',{post_id:post,status,version:a.review_version});
   return {status,version:a.review_version};
  });
 }
 async releaseFilter(run,post,user,input){
  const note=typeof input.note==='string'?input.note.trim():'';
  if(input.confirmed!==true||!Number.isSafeInteger(input.version)||!note||note.length>1800||!/^[a-f0-9]{64}$/.test(input.body_hash||''))throw new QueueError('FILTER_INPUT','최신 원문·직접 조리 확인 체크·사유(1~1,800자)가 필요해요.');
  return this.db.transaction(async tx=>{
   await this.access(tx,run,post,user);await this.store.own(run,user,tx);
   const a=(await tx.query('select * from mateat_mock.source_post_assessments where post_id=$1 for update',[post])).rows[0];
   const snapshot=(await tx.query('select body_hash from mateat_mock.source_snapshots where post_id=$1 order by fetched_at desc limit 1',[post])).rows[0];
   if(a.review_version!==input.version||snapshot?.body_hash!==input.body_hash)throw new QueueError('REVIEW_CONFLICT','원문이나 판단이 변경됐어요. 최신 내용을 다시 열어 주세요.',409);
   if(a.review_status==='approved')throw new QueueError('FILTER_APPROVED','이미 승인한 자료는 다시 추출하지 않아요.',409);
   if((await tx.query("select 1 from mateat_mock.collection_jobs where kind='extract' and payload->>'post_id'=$1 and status in('queued','running') limit 1",[post])).rows.length)throw new QueueError('REVIEW_BUSY','추출 대기·처리 중에는 다시 요청할 수 없어요.',409);
   const source=await this.store.source({payload:{post_id:post,body_hash:snapshot.body_hash}},tx);
   const scope=(await tx.query('select date_from::text as "from",date_to::text as "to" from mateat_mock.collection_runs where run_id=$1',[run])).rows[0];
   assertExtractSource(source.source_url,source.published_date,this.store.roster,scope);
   const filter=effectiveSourceFilter(source);if(canExtractSource(filter))throw new QueueError('FILTER_NOT_BLOCKED','이미 추출 가능한 글이에요. 기존 작업의 진행 상황을 확인해 주세요.',409);
   filter.override={decision:'allow',body_hash:snapshot.body_hash,reviewer_id:user.id,reviewed_at:new Date().toISOString(),note,review_version:a.review_version+1};filter.effective_decision='allow';
   const version=a.review_version+1;
   await tx.query("update mateat_mock.source_post_assessments set evidence=jsonb_set(evidence,'{pre_extraction_filter}',$2::jsonb,true),review_status='needs_review',review_version=$3,reviewed_by=$4,reviewed_at=now() where post_id=$1",[post,JSON.stringify(filter),version,user.id]);
   await tx.query('insert into mateat_mock.review_events(post_id,run_id,reviewer_id,previous_status,new_status,note,review_version) values($1,$2,$3,$4,$5,$6,$7)',[post,run,user.id,a.review_status,'needs_review','사전 필터 해제·추출 요청: '+note,version]);
   await tx.query("update mateat_mock.collection_jobs set result=jsonb_set(result,'{source_filter}',$3::jsonb,true) where run_id=$1 and result->>'post_id'=$2",[run,post,JSON.stringify(filter)]);
   await this.store.enqueue(tx,run,'extract:filter-release:'+post+':'+snapshot.body_hash+':'+version,'extract',{post_id:post,body_hash:snapshot.body_hash});
   await tx.query("update mateat_mock.collection_runs set status='queued',updated_at=now() where run_id=$1",[run]);
   await this.store.event(tx,run,null,'source_filter_released',{post_id:post,version,body_hash:snapshot.body_hash,reviewer_id:user.id});await this.store.refresh(tx,run);
   return {status:'needs_review',version,extraction_queued:true};
  });
 }
}
