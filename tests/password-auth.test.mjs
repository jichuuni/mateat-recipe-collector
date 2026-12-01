import test from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../src/worker.js';
import {mountedHandler} from '../miwork/mount.mjs';
import {AUTH_ENV,USER} from './support.mjs';
const request=(data,origin='https://app.test')=>new Request('https://app.test/api/auth/password',{method:'POST',headers:{Origin:origin},body:JSON.stringify(data)});
test('비밀번호 로그인은 허용 계정·같은 출처만 Supabase에 보내며 공백을 보존한다',async()=>{
 const calls=[];const handler=createHandler({},async(url,init)=>{calls.push({url,init});return Response.json({user:USER,access_token:'test-access',refresh_token:'never-return',expires_in:3600});},AUTH_ENV);
 assert.equal((await handler(request({email:'other@example.com',password:'test-password'}))).status,403);
 assert.equal((await handler(request({email:USER.email,password:'test-password'},'https://evil.test'))).status,403);
 for(const password of ['',null,{},'x'.repeat(257)])assert.equal((await handler(request({email:USER.email,password}))).status,400);
 assert.equal(calls.length,0);
  for(const payload of [null,[],42])assert.equal((await handler(request(payload))).status,400);
 const response=await handler(request({email:USER.email,password:' password with spaces '}));assert.equal(response.status,200);
 assert.equal(calls[0].url,AUTH_ENV.SUPABASE_URL+'/auth/v1/token?grant_type=password');assert.equal(JSON.parse(calls[0].init.body).password,' password with spaces ');
 assert.equal(await response.text(),'{"ok":true}');assert.match(response.headers.get('Set-Cookie'),/HttpOnly; Secure; SameSite=Strict/);
});
test('비밀번호 인증의 실패·미확인 계정·잘못된 토큰에는 세션 쿠키를 주지 않는다',async()=>{
 for(const data of [{user:{...USER,email_confirmed_at:null},access_token:'test'},{user:{...USER,email:'other@example.com'},access_token:'test'},{user:USER,access_token:'bad;token'},{user:USER}]){
  const handler=createHandler({},async()=>Response.json(data),AUTH_ENV);const response=await handler(request({email:USER.email,password:'test-password'}));assert.equal(response.status,403);assert.equal(response.headers.get('Set-Cookie'),null);
 }
 for(const status of [400,429]){const handler=createHandler({},async()=>Response.json({message:'private details'},{status}),AUTH_ENV);const response=await handler(request({email:USER.email,password:'test-password'}));assert.equal(response.status,status===429?429:401);assert.doesNotMatch(await response.text(),/private details/);assert.equal(response.headers.get('Set-Cookie'),null);}
});
test('비밀번호 로그인도 collector 전용 쿠키 경로로 격리한다',async()=>{
 const handler=mountedHandler(createHandler({},async()=>Response.json({user:USER,access_token:'test-access'}),AUTH_ENV),'/collector');
 const response=await handler(new Request('https://app.test/collector/api/auth/password',{method:'POST',headers:{Origin:'https://app.test'},body:JSON.stringify({email:USER.email,password:'test-password'})}));
 assert.equal(response.status,200);assert.match(response.headers.get('Set-Cookie'),/^mateat_collector_access=test-access; Path=\/collector\/;/);
});
