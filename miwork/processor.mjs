import {FollowupStore} from './followup.mjs';
import {separateCookingContext} from './cooking-context.mjs';
import {effectiveSourceFilter,canExtractSource,applySourceFilter} from '../src/content-filter.js';
import {assessPost,applyAssessment} from '../src/assessment.js';
import {normalizeRecords,inspect,dateOnly} from '../src/core.js';
import {allowedSource,publicationDecision,assertExtractSource} from '../src/scope.js';
import {QueueError} from './store.mjs';
import {envelopeErrors} from './contract.mjs';
export class Processor{
 constructor(store,{source,model,reference}){this.store=store;this.source=source;this.model=model;this.reference=reference;}
 async runOnce(signal,claimOptions){
  const job=await this.store.claim(claimOptions);if(!job){if(this.model.ready&&this.store.db?.transaction)await new FollowupStore(this.store).tick();return false;}
  try{await this.process(job,signal);}
  catch(e){try{await this.store.fail(job,e instanceof QueueError?e.code:job.kind==='extract'?'EXTRACTION_FAILED':'COLLECTION_FAILED');if(['MODEL_ACCESS_OR_LIMIT','MODEL_NOT_CONFIGURED','MODEL_FORMAT_UNSUPPORTED','SOURCE_POLICY_DENIED','SOURCE_RATE_LIMIT','SOURCE_ACCESS_DENIED','SOURCE_LIMIT'].includes(e.code))await this.store.db.query("update mateat_mock.collection_runs set status='paused',updated_at=now() where run_id=$1",[job.run_id]);}catch(f){if(f.code!=='LEASE_LOST')throw f;}}
  return true;
 }
 async process(job,signal){
  if(job.kind==='list'){if(!this.store.roster.some(r=>r.id===job.payload.blog_id))throw new QueueError('ROSTER','명단에 없는 블로그예요.');return this.store.listPage(job,await this.source.list(job.payload.blog_id,job.payload.page,signal));}
  if(job.kind==='collect'){
   const url=allowedSource(job.payload.url,this.store.roster),existing=await this.store.existing(url);if(existing){if(!publicationDecision({date:existing.published_date},job.scope).ok)return this.store.skip(job,'outside_date_range');return this.store.useExisting(job,existing);}
   const post=await this.source.post(url,signal);if(!dateOnly(post.published_date))return this.store.skip(job,'date_unknown');
   if(!publicationDecision({date:dateOnly(post.published_date)},job.scope).ok)return this.store.skip(job,'outside_date_range');
   const assessment=applySourceFilter(assessPost(post,url,this.store.roster,{permission:job.config.permission}),effectiveSourceFilter(post));return this.store.collection(job,post,assessment);
  }
  if(job.kind==='extract'){
   const source=await this.store.source(job);if(!source)throw new QueueError('SOURCE_MISSING','수집 본문 기록을 찾을 수 없어요.');
   assertExtractSource(source.source_url,source.published_date,this.store.roster,job.scope);
   const filter=effectiveSourceFilter(source);if(!canExtractSource(filter))return this.store.filtered(job,filter);
   await this.store.recordSourceFilter(job,filter);
   const cached=await this.store.extractionExists(job,this.model.name);if(cached)return this.store.skip(job,'existing_extraction',{post_id:job.payload.post_id,extraction_status:cached.status,extraction_id:cached.extraction_id||null});
   if(job.config?.reuse_any_extraction&&await this.store.priorAIAttempt(job))return this.store.skip(job,'prior_ai_attempt_needs_review',{post_id:job.payload.post_id});
   if(!this.model.ready)throw new QueueError('MODEL_NOT_CONFIGURED','MiWork 모델 연결 설정이 필요해요.',503);
   if(source.text.length>60000)throw new QueueError('BODY_TOO_LONG','본문이 AI 추출 한도를 넘었어요.');
   const call=await this.store.markAIStarted(job,this.model.name);let envelope;
   try{
    if(this.model.extractWithUsage){const result=await this.model.extractWithUsage(source,source.source_url,signal);envelope=result.envelope;await this.store.finishModelCall(call,result.observation);}
    else{envelope=await this.model.extract(source,source.source_url,signal);await this.store.finishModelCall(call,{status:'succeeded'});}
   }catch(e){await this.store.finishModelCall(call,e.modelCall||{status:'uncertain',error_code:e.code||'MODEL_RESPONSE_UNCERTAIN'});throw e;}
   const errors=envelopeErrors(envelope);let records=[];
   const assessment=applySourceFilter(assessPost(source,source.source_url,this.store.roster,{content_type:envelope?.content_type,permission:job.config.permission}),filter);
   if(!errors.length&&envelope.recipes.length){try{records=applyAssessment(normalizeRecords(envelope.recipes,source,source.source_url).map(separateCookingContext),assessment);errors.push(...inspect(records,source.source_url,this.reference.fields).errors);}catch{errors.push('레시피 정규화 실패');}}
   if(!errors.length&&envelope.content_type==='recipe'&&!records.length)errors.push('레시피 분류에 조리 정보가 없음');
   await this.store.extracted(job,{envelope:envelope||{},records:errors.length?[]:records,errors,model:this.model.name,assessment,fields:this.reference.fields});return;
  }
  throw new QueueError('JOB_KIND','지원하지 않는 작업이에요.');
 }
}
export function startWorker(processor,{delayMs=1500,onError=()=>{},mode='serial',aiConcurrency=2}={}){
 if(!['serial','split'].includes(mode)||![1,2].includes(aiConcurrency))throw new QueueError('WORKER_CONFIG','처리 설정을 확인해 주세요.');
 const abort=new AbortController(),lanes=mode==='split'?[{lane:'source'},...Array.from({length:aiConcurrency},()=>({lane:'ai',aiConcurrency}))]:[undefined];
 const done=Promise.all(lanes.map(async options=>{while(!abort.signal.aborted){try{await processor.runOnce(abort.signal,options);}catch(e){onError(e.code||'DATABASE_UNAVAILABLE');}if(abort.signal.aborted)break;await new Promise(resolve=>{let sleeping;const wake=()=>{clearTimeout(sleeping);abort.signal.removeEventListener('abort',wake);resolve();};sleeping=setTimeout(wake,Math.max(1100,delayMs));abort.signal.addEventListener('abort',wake,{once:true});});}}));
 return {stop:()=>abort.abort(),done};
}
