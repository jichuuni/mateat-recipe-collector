import {COLLECTOR_DEFAULT_MODEL,supportedCollectorModel} from '../src/models.js';
import {extractionMessages,parseExtractionOutput} from './contract.mjs';
import {limitedText} from './source.mjs';
import {QueueError} from './store.mjs';
import {usageObservation} from './usage.mjs';
export function miworkModelConfig(env){
 try{
  const base=new URL(env.MINIAPP_LLM_BASE_URL),allowed=String(env.COLLECTOR_MODEL_ALLOWED_HOSTS||'').split(',').map(x=>x.trim()).filter(Boolean);
  const standard=base.protocol==='https:'&&base.hostname.endsWith('.miwork.ai');
  const managedInternal=Boolean(env.MINIAPP_APP_ID)&&allowed.includes(base.hostname)&&['http:','https:'].includes(base.protocol);
  if((!standard&&!managedInternal)||base.username||base.password||base.search||base.hash||!env.MINIAPP_LLM_API_KEY)return null;
  const model=env.COLLECTOR_AI_MODEL||COLLECTOR_DEFAULT_MODEL;if(!supportedCollectorModel(model))return null;
  return {url:base.href.replace(/\/$/,'')+'/chat/completions',key:env.MINIAPP_LLM_API_KEY,model};
 }catch{return null;}
}
export class MiWorkModel{
 constructor(env,reference,net=fetch){this.config=miworkModelConfig(env);this.reference=reference;this.net=net;this.name=this.config?.model||env.COLLECTOR_AI_MODEL||COLLECTOR_DEFAULT_MODEL;}
 get ready(){return Boolean(this.config);}
 async extract(post,url,signal){return (await this.extractWithUsage(post,url,signal)).envelope;}
 async extractWithUsage(post,url,signal){
  if(!this.config)throw new QueueError('MODEL_NOT_CONFIGURED','MiWork 모델 연결 설정이 필요해요.',503);
  const messages=extractionMessages(post,url,this.reference);
  const started=Date.now();let observation=usageObservation({}, {status:'uncertain'});
  try{
   const r=await this.net(this.config.url,{method:'POST',headers:{Authorization:'Bearer '+this.config.key,'Content-Type':'application/json'},body:JSON.stringify({model:this.config.model,stream:false,response_format:{type:'json_object'},messages}),redirect:'error',signal:AbortSignal.any([signal||new AbortController().signal,AbortSignal.timeout(240000)])});
   observation.http_status=r.status;
   if([401,403,429].includes(r.status)){observation.status='failed';throw new QueueError('MODEL_ACCESS_OR_LIMIT','모델 접근 권한·사용 한도를 확인해 주세요.',503);}
   let data;try{data=JSON.parse(await limitedText(r,3000000,{allowHttpError:true}));}catch{if(!r.ok){observation.status='failed';throw new QueueError('MODEL_HTTP_ERROR','모델 요청이 실패했어요. 자동 재호출하지 않아요.',503);}throw new QueueError('MODEL_RESPONSE_UNCERTAIN','모델 응답을 확인하지 못했어요. 자동 재호출하지 않아요.');}
   const c=data.choices?.[0];observation=usageObservation(data,{http_status:r.status,finish_reason:c?.finish_reason,status:r.ok?'succeeded':'failed'});
   if(r.status===400&&/response_format|json_object/.test(JSON.stringify(data.error||{})))throw new QueueError('MODEL_FORMAT_UNSUPPORTED','현재 MiWork 모델 경로가 JSON 출력 형식 요청을 지원하지 않아요. 자동 재호출하지 않아요.',503);
   if(!r.ok)throw new QueueError('MODEL_HTTP_ERROR','모델 요청이 실패했어요. 자동 재호출하지 않아요.',503);
   if(c?.finish_reason!=='stop'||typeof c?.message?.content!=='string')throw new QueueError('MODEL_RESPONSE_UNCERTAIN','모델 응답이 중단됐어요. 자동 재호출하지 않아요.');
   const envelope=parseExtractionOutput(c.message.content);
   return {envelope,observation:{...observation,duration_ms:Date.now()-started}};
  }catch(error){
   const e=error instanceof QueueError?error:new QueueError('MODEL_RESPONSE_UNCERTAIN','모델 응답을 확인하지 못했어요. 자동 재호출하지 않아요.');
   e.modelCall={...observation,status:observation.status==='failed'?'failed':'uncertain',error_code:e.code,duration_ms:Date.now()-started};throw e;
  }
 }
}
