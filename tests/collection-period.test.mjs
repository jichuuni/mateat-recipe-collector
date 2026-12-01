import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceScope,publicationDecision} from '../src/scope.js';
import {createMiworkHandler} from '../miwork/http.mjs';
import {AUTH_ENV,USER} from './support.mjs';
test('새 수집의 기본 기간은 8월 1일부터 9월 30일까지 양 끝을 포함한다',()=>{
 const scope=sourceScope(new Date('2026-11-30T00:00:00Z'));
 assert.deepEqual(scope,{from:'2026-08-01',to:'2026-09-30'});
 for(const date of ['2026-08-01','2026-09-30'])assert.equal(publicationDecision({date},scope).ok,true);
 for(const date of ['2026-04-01','2026-07-31','2026-10-01','2026-11-29'])assert.equal(publicationDecision({date},scope).ok,false);
});
test('화면 설정과 작업 기본 기간이 같고 범위 밖 새 작업은 DB 등록 전에 거절한다',async()=>{
 const inputs=[];
 const handler=createMiworkHandler({assets:{},env:{...AUTH_ENV,COLLECTOR_LIVE_COLLECTION_ENABLED:'true'},model:{ready:true},store:{db:{mode:'test'},member:async()=>{},create:async(user,input)=>{inputs.push(input);return 'test-run';}},net:async()=>Response.json(USER)});
 const headers={Cookie:'mateat_access=fixture',Origin:'https://app.test'};
 const config=await(await handler(new Request('https://app.test/api/runs/config',{headers}))).json();
 const send=input=>handler(new Request('https://app.test/api/runs',{method:'POST',headers,body:JSON.stringify(input)}));
 assert.equal((await send({mode:'inspect',assignee_label:'테스트 담당'})).status,201);assert.deepEqual(inputs[0].scope,config.scope);
 for(const scope of [{from:'2026-04-01',to:'2026-09-30'},{from:'2026-07-31',to:'2026-09-30'},{from:'2026-04-01',to:'2026-10-01'},{from:'2026-03-31',to:'2026-09-30'}])assert.equal((await send({mode:'inspect',scope,assignee_label:'테스트 담당'})).status,400);
 assert.equal(inputs.length,1);
});
