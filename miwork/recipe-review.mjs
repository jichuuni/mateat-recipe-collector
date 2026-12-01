import {QueueError} from './errors.mjs';
import {buildRecipeEvidence,EVIDENCE_VERSION} from './recipe-evidence.mjs';

export class RecipeReviewStore{
 constructor(store){this.store=store;this.db=store.db;}
 async resolutions(tx,recipeId){return (await tx.query("select details,created_at from mateat_mock.collection_events where code='recipe_issue_reviewed' and details->>'recipe_id'=$1 order by event_id",[recipeId])).rows.map(r=>({...r.details,reviewed_at:r.created_at}));}
 async project(record,source,tx=this.db){return buildRecipeEvidence(record,source,{resolutions:await this.resolutions(tx,record.recipe_id)});}
 async confirm(run,post,user,input){
  const note=typeof input.note==='string'?input.note.trim():'';
  if(input.confirmed!==true||!note||note.length>1500||!Number.isSafeInteger(input.version)||typeof input.recipe_id!=='string'||typeof input.issue_id!=='string'||!/^[a-f0-9]{64}$/.test(input.body_hash||'')||!/^[a-f0-9]{64}$/.test(input.fingerprint||''))throw new QueueError('ISSUE_INPUT','최신 원문·검토 항목·확인 체크·구체적인 확인 사유가 필요해요.');
  return this.db.transaction(async tx=>{
   await this.store.own(run,user,tx);
   if(!(await tx.query("select 1 from mateat_mock.collection_jobs where run_id=$1 and result->>'post_id'=$2",[run,post])).rows.length)throw new QueueError('NOT_FOUND','이 작업의 게시물이 아니에요.',404);
   const a=(await tx.query('select * from mateat_mock.source_post_assessments where post_id=$1 for update',[post])).rows[0];
   if(a.review_version!==input.version)throw new QueueError('REVIEW_CONFLICT','검토 내용이 변경됐어요. 새로고침해 주세요.',409);
   if(!['needs_review','held'].includes(a.review_status))throw new QueueError('REVIEW_LOCKED','검토 대기 또는 보류 상태에서 확인해 주세요.');
   if((await tx.query("select 1 from mateat_mock.collection_jobs where kind='extract' and payload->>'post_id'=$1 and status in ('queued','running')",[post])).rows.length)throw new QueueError('REVIEW_BUSY','AI 추출이 끝난 뒤 확인해 주세요.',409);
   const snapshot=(await tx.query('select body_hash,raw_text as text from mateat_mock.source_snapshots where post_id=$1 order by fetched_at desc limit 1',[post])).rows[0];
   const row=(await tx.query('select original_record from mateat_mock.recipes where recipe_id=$1 and post_id=$2 for update',[input.recipe_id,post])).rows[0];
   if(!row||snapshot?.body_hash!==input.body_hash||row.original_record.extraction_provenance?.body_hash!==snapshot.body_hash)throw new QueueError('REVIEW_CONFLICT','최신 원문과 레시피가 일치하지 않아요.',409);
   const record=row.original_record,review=await this.project(record,snapshot,tx),issue=review.issues.find(i=>i.id===input.issue_id);
   if(review.fingerprint!==input.fingerprint)throw new QueueError('REVIEW_CONFLICT','추출 내용이나 검사 기준이 바뀌었어요.',409);
   if(!issue||issue.status!=='pending'||!issue.can_confirm)throw new QueueError('ISSUE_NOT_CONFIRMABLE','이미 확인했거나 재추출·보완이 필요한 항목이에요.');
   const resolution={recipe_id:input.recipe_id,issue_id:issue.id,fingerprint:review.fingerprint,body_hash:snapshot.body_hash,policy_version:EVIDENCE_VERSION,reviewer_id:user.id,note,action:'accept_extraction',reviewed_at:new Date().toISOString()};
   await this.store.event(tx,run,null,'recipe_issue_reviewed',resolution);
   const next=await this.project(record,snapshot,tx);
   await tx.query("update mateat_mock.recipes set original_record=jsonb_set(original_record,'{extraction_review}',$2::jsonb,true) where recipe_id=$1",[input.recipe_id,JSON.stringify(next)]);
   await tx.query('update mateat_mock.source_post_assessments set review_version=review_version+1,reviewed_by=$2,reviewed_at=now() where post_id=$1',[post,user.id]);
   await tx.query('insert into mateat_mock.review_events(post_id,run_id,reviewer_id,previous_status,new_status,note,review_version) values($1,$2,$3,$4,$4,$5,$6)',[post,run,user.id,a.review_status,'추출 확인 ['+issue.code+']: '+note,input.version+1]);
   return {version:input.version+1,pending_count:next.pending_count,status:a.review_status};
  });
 }
}
