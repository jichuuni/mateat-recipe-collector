import test from 'node:test';
import assert from 'node:assert/strict';
import {MiWorkModel,miworkModelConfig} from '../miwork/model.mjs';
import {modelConfig} from '../src/direct-worker.js';
import {usageObservation} from '../miwork/usage.mjs';
const env={MINIAPP_LLM_BASE_URL:'https://llm.ai.hy.miwork.ai/v1',MINIAPP_LLM_API_KEY:'fixture-not-a-key'};
const ref={example:{},fields:[]};

test('GPT Luna를 기본 모델로 보내고 지원하지 않는 별칭은 호출 전에 거절한다',async()=>{
 let sent;const m=new MiWorkModel(env,ref,async(_,options)=>{sent=JSON.parse(options.body);return Response.json({model:'provider-luna-route',usage:{prompt_tokens:10,completion_tokens:20},choices:[{finish_reason:'stop',message:{content:'{"content_type":"other","recipes":[]}'}}]});});
 await m.extractWithUsage({text:'본문'},'https://blog.naver.com/test/1');assert.equal(sent.model,'gpt-5.6-luna');assert.equal(sent.stream,false);assert.equal(Object.hasOwn(sent,'temperature'),false);
 for(const name of ['gpt-luna','other','constructor','__proto__']){assert.equal(miworkModelConfig({...env,COLLECTOR_AI_MODEL:name}),null);assert.equal(modelConfig({...env,MINIAPP_LLM_MODEL:name}),null);}
 for(const name of ['deepseek-v4-flash','gpt-5.6-luna']){assert.equal(miworkModelConfig({...env,COLLECTOR_AI_MODEL:name}).model,name);assert.equal(modelConfig({...env,MINIAPP_LLM_MODEL:name}).model,name);}
});
test('모델 응답의 실제 토큰만 집계하고 미반환·음수·비밀 필드는 보관하지 않는다',()=>{
 assert.equal(usageObservation({}).total_tokens,null);
 assert.equal(usageObservation({usage:{prompt_tokens:-1,completion_tokens:'20'}}).prompt_tokens,null);
 const u=usageObservation({model:'actual-route',usage:{prompt_tokens:100,completion_tokens:20,secret:'do-not-store'}});
 assert.equal(u.total_tokens,120);assert.deepEqual(u.provider_usage,{prompt_tokens:100,completion_tokens:20,total_tokens:120});
});
test('MiWork 응답 JSON과 사용량을 분리하며 호출은 한 번만 한다',async()=>{
 let calls=0;const m=new MiWorkModel(env,ref,async()=>{calls++;return Response.json({model:'actual-route',usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120},choices:[{finish_reason:'stop',message:{content:'{"content_type":"other","recipes":[]}'}}]});});
 const r=await m.extractWithUsage({text:'본문'},'https://blog.naver.com/test/1');assert.equal(calls,1);assert.equal(r.envelope.content_type,'other');assert.equal(r.observation.total_tokens,120);assert.equal(r.observation.response_model,'actual-route');assert.equal(r.observation.http_status,200);
});
test('권한 오류·네트워크 실패는 원문 오류나 키를 노출하지 않고 자동 재호출하지 않는다',async()=>{
 for(const [net,status]of [[async()=>new Response('secret upstream detail',{status:401}),'failed'],[async()=>{throw Error('secret network detail');},'uncertain']]){
  const m=new MiWorkModel(env,ref,net);await assert.rejects(()=>m.extractWithUsage({text:'본문'},'https://blog.naver.com/test/1'),e=>e.modelCall.status===status&&!e.message.includes('secret'));
 }
});
test('중단된 출력에도 반환된 토큰을 남기고 성공한 레시피로 취급하지 않는다',async()=>{
 const m=new MiWorkModel(env,ref,async()=>Response.json({usage:{prompt_tokens:3,completion_tokens:7},choices:[{finish_reason:'length',message:{content:'{'}}]}));
 await assert.rejects(()=>m.extractWithUsage({text:'본문'},'https://blog.naver.com/test/1'),e=>e.modelCall.status==='uncertain'&&e.modelCall.total_tokens===10);
});

test('JSON 출력 모드를 요청하고 지원하지 않는 경로는 재호출 없이 분명한 오류로 남긴다',async()=>{
 let sent,calls=0;const good=new MiWorkModel(env,ref,async(_,o)=>{sent=JSON.parse(o.body);return Response.json({choices:[{finish_reason:'stop',message:{content:'{"content_type":"other","recipes":[]}'}}]});});await good.extractWithUsage({text:'본문'},'https://blog.naver.com/test/1');assert.deepEqual(sent.response_format,{type:'json_object'});
 const bad=new MiWorkModel(env,ref,async()=>{calls++;return Response.json({error:{message:'response_format json_object unsupported'}},{status:400});});await assert.rejects(()=>bad.extractWithUsage({text:'본문'},'https://blog.naver.com/test/1'),e=>e.code==='MODEL_FORMAT_UNSUPPORTED'&&e.modelCall.status==='failed');assert.equal(calls,1);
});

test('HTTP 오류 본문이 JSON이거나 HTML이어도 실패 상태를 불확실·수집 오류와 구분한다',async()=>{
 for(const response of [Response.json({error:{message:'provider failure'}},{status:500}),new Response('<html>upstream failure</html>',{status:502})]){const m=new MiWorkModel(env,ref,async()=>response);await assert.rejects(()=>m.extractWithUsage({text:'본문'},'https://blog.naver.com/test/1'),e=>e.code==='MODEL_HTTP_ERROR'&&e.modelCall.status==='failed'&&e.modelCall.http_status===response.status);}
});
