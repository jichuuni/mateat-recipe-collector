import test from 'node:test';
import assert from 'node:assert/strict';
import {mountedHandler} from '../miwork/mount.mjs';
import {loadAssets} from '../miwork/server.mjs';
test('수집 전용 경로에서 화면·스크립트 주소를 바꾸고 다른 앱 경로를 노출하지 않는다',async()=>{
 const assets=await loadAssets();const h=mountedHandler(async r=>{const path=new URL(r.url).pathname;const a=assets[path];return new Response(a?.body||'',{headers:{'Content-Type':a?.type||'text/plain'}});},'/collector');
 const html=await(await h(new Request('https://app.test/collector/'))).text();assert.match(html,/src="\/collector\/collector.js"/);assert.match(html,/href="\/collector\/styles.css"/);
 const js=await(await h(new Request('https://app.test/collector/collector.js'))).text();assert.match(js,/fetch\('\/collector\/api\/runs'/);assert.match(js,/assign\('\/collector\/login'/);assert.match(js,/from '\/collector\/live-progress.js'/);
 const core=await(await h(new Request('https://app.test/collector/core.js'))).text();assert.ok(core.includes(".split('/')"));
 const review=await(await h(new Request('https://app.test/collector/review'))).text();assert.match(review,/src="\/collector\/review.js"/);assert.match(review,/href="\/collector\/review.css"/);
 const reviewJS=await(await h(new Request('https://app.test/collector/review.js'))).text();assert.match(reviewJS,/fetch\('\/collector\/api\/runs'/);
 assert.equal((await h(new Request('https://app.test/api/chat'))).status,404);
});
test('수집 세션 쿠키와 로그인 복귀 경로는 기존 앱과 분리한다',async()=>{
 let seen;const h=mountedHandler(async request=>{seen=request.headers.get('Cookie');return new Response(null,{status:302,headers:{Location:'/login','Set-Cookie':'mateat_access=session; Path=/; HttpOnly; Secure; SameSite=Strict'}});},'/collector');
 const r=await h(new Request('https://app.test/collector/api/runs',{headers:{Cookie:'mateat_access=primary-app; mateat_collector_access=collector-only; primary_session=other'}}));
 assert.equal(seen,'mateat_access=collector-only');assert.equal(r.headers.get('Location'),'/collector/login');assert.match(r.headers.get('Set-Cookie'),/^mateat_collector_access=session; Path=\/collector\/;/);
});
test('POST 본문은 보존하고 API 응답의 원문 데이터를 경로 치환하지 않는다',async()=>{
 let seen;const h=mountedHandler(async r=>{seen=await r.json();return Response.json({text:"'/api/private'"});},'/collector');
 const r=await h(new Request('https://app.test/collector/api/runs',{method:'POST',body:JSON.stringify({mode:'inspect'})}));assert.equal(seen.mode,'inspect');assert.equal((await r.json()).text,"'/api/private'");
});
