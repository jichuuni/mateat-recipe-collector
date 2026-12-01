import {MODEL_PRICING,COLLECTOR_DEFAULT_MODEL,supportedCollectorModel} from '../src/models.js';
import {QueueError} from './errors.mjs';
// Public MiWork model list verified 2026-11-30. Estimates do not include routing,
// cached-token discounts, taxes or other platform billing adjustments.
export const PRICING=MODEL_PRICING[COLLECTOR_DEFAULT_MODEL];
const count=x=>Number.isSafeInteger(x)&&x>=0?x:null;
export function usageObservation(data={},extra={}){
 const u=data?.usage||{},prompt=count(u.prompt_tokens??u.input_tokens),completion=count(u.completion_tokens??u.output_tokens);
 const total=count(u.total_tokens)??(prompt!==null&&completion!==null?prompt+completion:null);
 const provider_usage={};for(const [key,value]of Object.entries({prompt_tokens:prompt,completion_tokens:completion,total_tokens:total,cached_tokens:count(u.prompt_tokens_details?.cached_tokens),reasoning_tokens:count(u.completion_tokens_details?.reasoning_tokens)}))if(value!==null)provider_usage[key]=value;
 return {status:'succeeded',prompt_tokens:prompt,completion_tokens:completion,total_tokens:total,provider_usage,response_model:typeof data?.model==='string'?data.model.slice(0,160):null,...extra};
}
export function usageDiagnosis(mode,stats,flow){
 if(mode==='inspect'&&stats.attempts===0)return {code:'source_only',explanation:'원문·검사 저장 모드라 AI를 호출하지 않았어요.'};
 if(stats.attempts===0&&flow.cache_hits>0)return {code:'cache_reused',explanation:'기존 추출 결과를 재사용해 새 AI 요청이 없어요.'};
 if(stats.attempts===0&&flow.configuration_failures>0)return {code:'configuration_error',explanation:'모델 설정·접근 권한 오류로 AI 요청을 시작하지 못했어요.'};
 if(stats.attempts===0)return {code:'not_called_yet',explanation:'아직 이 범위에서 AI를 호출하지 않았어요. 원문 수집·필터·추출 대기 상태를 확인해 주세요.'};
 if(stats.failed_or_uncertain>0)return {code:'request_errors',explanation:'AI 요청 실패 또는 결과 미확인이 있어요. 호출별 HTTP 상태와 오류 코드를 로그에서 확인해 주세요.'};
 if(flow.invalid_records>0)return {code:'connected_output_invalid',explanation:'AI 통신은 기록됐지만 일부 출력이 JSON·레시피 형식 검사를 통과하지 못했어요.'};
 return {code:'calls_recorded',explanation:'AI 요청 이력이 있어요. 요청 성공과 레시피 검증 통과는 별개예요.'};
}
export class UsageStore{
 constructor(store){this.store=store;this.db=store.db;}
 async begin(job,model){return this.db.transaction(async tx=>{
  await this.store.locked(tx,job);const row=(await tx.query('select attempts from mateat_mock.collection_jobs where job_id=$1',[job.job_id])).rows[0];
  const call=(await tx.query('insert into mateat_mock.model_calls(run_id,job_id,attempt_no,requested_model,pricing) values($1,$2,$3,$4,$5::jsonb) on conflict(job_id,attempt_no) do nothing returning call_id',[job.run_id,job.job_id,row.attempts,model,JSON.stringify(supportedCollectorModel(model)?MODEL_PRICING[model]:{})])).rows[0];
  if(!call)throw new QueueError('MODEL_ATTEMPT_ALREADY_STARTED','이미 시작한 AI 요청은 자동으로 다시 호출하지 않아요.');
  await tx.query('update mateat_mock.collection_jobs set ai_started=true where job_id=$1',[job.job_id]);
  await this.store.event(tx,job.run_id,job.job_id,'ai_started',{call_id:call.call_id});return call.call_id;
 });}
 async finish(id,observation){
  const o=usageObservation({},observation),prompt=count(o.prompt_tokens),completion=count(o.completion_tokens),total=count(o.total_tokens);
  const status=['succeeded','failed','uncertain'].includes(o.status)?o.status:'uncertain';
  await this.db.query(`update mateat_mock.model_calls set status=$2,response_model=$3,prompt_tokens=$4,completion_tokens=$5,total_tokens=$6,
   provider_usage=$7::jsonb,http_status=$8,finish_reason=$9,error_code=$10,duration_ms=$11,
   estimated_cost_usd=case when pricing->>'model'=requested_model and jsonb_typeof(pricing->'input_per_million_usd')='number' and jsonb_typeof(pricing->'output_per_million_usd')='number' and $4::bigint is not null and $5::bigint is not null then ($4::numeric*(pricing->>'input_per_million_usd')::numeric+$5::numeric*(pricing->>'output_per_million_usd')::numeric)/1000000 else null end,finished_at=now() where call_id=$1 and status='started'`,
   [id,status,o.response_model||null,prompt,completion,total,JSON.stringify(o.provider_usage||{}),count(o.http_status),typeof o.finish_reason==='string'?o.finish_reason.slice(0,60):null,typeof o.error_code==='string'?o.error_code.slice(0,80):null,count(o.duration_ms)]);
 }
 async summary(user,run=null){
  const selected=run?await this.store.own(run,user):null;if(!run)await this.store.member(user);
  const params=run?[user.id,run]:[user.id],filter='r.created_by=$1'+(run?' and r.run_id=$2':'');
  const stats=(await this.db.query(`select count(*)::int as attempts,count(*) filter(where m.status='started')::int as in_flight,
   count(*) filter(where m.status in ('failed','uncertain'))::int as failed_or_uncertain,
   count(*) filter(where m.prompt_tokens is not null and m.completion_tokens is not null)::int as measured_calls,
   sum(m.prompt_tokens)::text as prompt_tokens,sum(m.completion_tokens)::text as completion_tokens,sum(m.total_tokens)::text as total_tokens,
   sum(m.estimated_cost_usd)::text as estimated_cost_usd from mateat_mock.model_calls m join mateat_mock.collection_runs r using(run_id) where ${filter}`,params)).rows[0];
  const legacy=(await this.db.query(`select count(*)::int as n from mateat_mock.collection_events e join mateat_mock.collection_runs r using(run_id) where ${filter} and e.code='ai_started' and not(e.details ? 'call_id')`,params)).rows[0].n;
  const calls=(await this.db.query(`select m.call_id,m.job_id,m.attempt_no,m.requested_model,m.response_model,m.status,m.prompt_tokens::text,m.completion_tokens::text,m.total_tokens::text,m.estimated_cost_usd::text,m.duration_ms::text,m.http_status,m.finish_reason,m.error_code,m.started_at,m.finished_at from mateat_mock.model_calls m join mateat_mock.collection_runs r using(run_id) where ${filter} order by m.started_at desc limit 50`,params)).rows;
  const flow=(await this.db.query(`select count(*) filter(where j.kind='collect')::int as source_jobs,count(*) filter(where j.kind='extract')::int as extraction_jobs,
   count(*) filter(where j.result->>'reason'='existing_extraction')::int as cache_hits,
   count(*) filter(where j.result->>'extraction_status'='invalid')::int as invalid_records,
   count(*) filter(where j.error_code in ('MODEL_NOT_CONFIGURED','MODEL_ACCESS_OR_LIMIT','MODEL_FORMAT_UNSUPPORTED'))::int as configuration_failures
   from mateat_mock.collection_jobs j join mateat_mock.collection_runs r using(run_id) where ${filter}`,params)).rows[0];
  const mode=selected?.config?.mode||null;
  return {...stats,scope:run?'run':'account',mode,flow,...usageDiagnosis(mode,stats,flow),calls_limit:50,calls_truncated:stats.attempts>50,legacy_untracked_attempts:legacy,missing_usage_calls:stats.attempts-stats.measured_calls,calls,pricing:PRICING,pricing_by_model:MODEL_PRICING,cost_is_estimate:true,billing_verified:false};
 }
}
