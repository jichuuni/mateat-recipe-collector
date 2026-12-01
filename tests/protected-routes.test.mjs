import test from 'node:test';
import assert from 'node:assert/strict';
import {createMiworkHandler} from '../miwork/http.mjs';
import {QueueError} from '../miwork/errors.mjs';
import {AUTH_ENV,USER} from './support.mjs';
const assets=Object.fromEntries(['/collector','/review','/review.js','/collector.js','/roster.json','/reference.json','/login.html','/auth.js','/styles.css'].map(path=>[path,{body:path,type:path.endsWith('.json')?'application/json':'text/html'}]));
const paths=['/collector','/review','/review.js','/collector.js','/roster.json','/reference.json','/api/config','/api/runs/config','/api/post?url=https://blog.naver.com/sample_blog_001/123'];
test('활성 담당 권한이 없으면 로그인했어도 화면·명단·보조 조회·작업 설정을 차단한다',async()=>{
 let checks=0,external=0;const handler=createMiworkHandler({assets,env:AUTH_ENV,store:{member:async()=>{checks++;throw new QueueError('NOT_MEMBER','등록된 수집 담당 계정이 아니에요.',403);}},model:{ready:false},net:async url=>{assert.ok(url.endsWith('/auth/v1/user'));external++;return Response.json(USER);}});
 for(const path of paths){const r=await handler(new Request('https://app.test'+path,{headers:{Cookie:'mateat_access=fixture'}}));assert.equal(r.status,403,path);assert.equal((await r.json()).code,'NOT_MEMBER');}
 assert.equal(checks,paths.length);assert.equal(external,paths.length);
});
test('로그아웃·만료 세션과 DB 미연결은 보호 경로를 열지 않으며 공개 로그인·상태 경로는 유지한다',async()=>{
 let calls=0;const handler=createMiworkHandler({assets,env:AUTH_ENV,store:null,model:{ready:false},net:async()=>{calls++;return Response.json(USER);}});
 for(const path of paths){const r=await handler(new Request('https://app.test'+path));assert.equal(r.status,['/collector','/review'].includes(path)?302:401,path);}
 assert.equal(calls,0);
 for(const path of ['/login','/auth.js','/styles.css','/healthz'])assert.equal((await handler(new Request('https://app.test'+path))).status,200,path);
 assert.equal(calls,0);
 assert.equal((await handler(new Request('https://app.test/review',{headers:{Cookie:'mateat_access=fixture'}}))).status,503);
});
test('활성 권한은 매 요청 확인하며 비활성 전환 후 같은 세션으로도 접근할 수 없다',async()=>{
 let active=true,checks=0;const handler=createMiworkHandler({assets,env:AUTH_ENV,store:{member:async()=>{checks++;if(!active)throw new QueueError('NOT_MEMBER','담당 권한이 없어요.',403);}},model:{ready:false,name:'gpt-5.6-luna'},net:async()=>Response.json(USER)});
 const request=path=>new Request('https://app.test'+path,{headers:{Cookie:'mateat_access=fixture'}});
 assert.equal((await handler(request('/review'))).status,200);assert.equal((await handler(request('/reference.json'))).status,200);
 active=false;assert.equal((await handler(request('/review'))).status,403);assert.equal((await handler(request('/reference.json'))).status,403);assert.equal(checks,4);
 assert.equal((await handler(new Request('https://app.test/api/runs',{method:'POST',headers:{Origin:'https://evil.test',Cookie:'mateat_access=fixture'},body:'{}'}))).status,403);assert.equal(checks,4);
});
