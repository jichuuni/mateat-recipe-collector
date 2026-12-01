import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {inspect,normalizeRecords} from '../src/core.js';
import {extractionMessages,PROMPT_VERSION,envelopeErrors} from '../miwork/contract.mjs';
const ref=JSON.parse(await readFile(new URL('../public/reference.json',import.meta.url),'utf8'));
const url='https://blog.naver.com/sample_blog_001/123';
const sample=()=>normalizeRecords([structuredClone(ref.example)],{published_date:'2026-11-30'},url)[0];
const errors=r=>inspect([r],url,ref.fields).errors;

test('재료 총량과 단계의 분할 투입량을 보존하고 양쪽을 임의로 합산하지 않는다',()=>{
 const r=sample();r.ingredients=[{...r.ingredients[0],name:'간장',normalized_name:'간장',amount_raw:'총 1큰술',amount_value:1,amount_min:null,amount_max:null,unit:'T'}];
 r.steps=[{...r.steps[0],order:1,text:'간장 1/2큰술을 넣고 섞는다.'},{...r.steps[0],order:2,text:'남은 간장 1/2큰술을 넣는다.'}];
 assert.deepEqual(errors(r),[]);const [out]=normalizeRecords([r],{},url);assert.equal(out.ingredients.length,1);assert.equal(out.ingredients[0].amount_value,1);assert.equal(out.steps[1].text,r.steps[1].text);
});

test('단일 분량과 범위는 함께 저장하지 않으며 뒤집힌 범위·한쪽 끝 누락을 거절한다',()=>{
 for(const amounts of [{amount_value:1,amount_min:1,amount_max:2},{amount_value:null,amount_min:2,amount_max:1},{amount_value:null,amount_min:1,amount_max:null}]){const r=sample();Object.assign(r.ingredients[0],amounts);assert.ok(errors(r).some(e=>e.includes('재료 단일 분량')));}
 const r=sample();Object.assign(r.ingredients[0],{amount_value:null,amount_min:1,amount_max:2});assert.deepEqual(errors(r),[]);
 Object.assign(r.ingredients[0],{amount_raw:'총량 표기가 서로 다름',amount_value:null,amount_min:null,amount_max:null});r.quality_flags=['동일 재료의 총량 표기 충돌'];r.completeness={status:'complete_with_conflict',notes:'두 원문 수치를 확인해야 함'};assert.deepEqual(errors(r),[]);
});

test('총 시간 범위·단계 시간 범위·시작 조건과 미표기 총 시간을 그대로 보존한다',()=>{
 const r=sample();r.time={raw:'10~15분',total_minutes:null,explicit:true,timed_steps:[{label:'끓기 시작한 뒤 볶기',minutes_min:2,minutes_max:3}]};r.steps[0].duration_minutes=null;r.steps[0].text='끓기 시작한 뒤 2~3분 볶는다.';
 assert.deepEqual(errors(r),[]);const [out]=normalizeRecords([r],{},url);assert.deepEqual(out.time,r.time);assert.equal(out.steps[0].duration_minutes,null);
 r.time={...r.time,raw:null,explicit:false};assert.deepEqual(errors(r),[]);assert.equal(r.time.total_minutes,null);
 r.time={raw:'준비 포함 10분',total_minutes:10,explicit:true,timed_steps:[{label:'찬물 가열 시작부터',minutes_min:6,minutes_max:6},{label:'불 끄고 뜸',minutes_min:3,minutes_max:3}]};assert.deepEqual(errors(r),[]);
});

test('잘못된 단계 시간 범위와 숫자 문자열을 거절한다',()=>{
 for(const entry of [{label:'볶기',minutes_min:3,minutes_max:2},{label:'볶기',minutes_min:'2',minutes_max:3},{label:'볶기',minutes_min:-1,minutes_max:2},{label:'',minutes_min:2,minutes_max:2}]){const r=sample();r.time.timed_steps=[entry];assert.ok(errors(r).some(e=>e.includes('단계 시간')));}
 const r=sample();r.steps[0].duration_minutes=-1;assert.ok(errors(r).some(e=>e.includes('단계의 단일 시간')));r.steps[0].duration_minutes=null;r.time.explicit=false;assert.ok(errors(r).some(e=>e.includes('총 시간')));
});

test('변형은 이름·변경점·근거를 요구하며 완성도 네 상태와 확인 사항 배열을 검사한다',()=>{
 const r=sample();r.variations=[{name:'치즈 추가',changes:['완성 후 치즈를 올린다.'],evidence_text:'남은 볶음밥에 치즈를 올려도 좋아요.'}];assert.deepEqual(errors(r),[]);
 r.variations[0].evidence_text='';assert.ok(errors(r).some(e=>e.includes('변형')));r.variations=[];
 for(const status of ['complete','complete_with_conflict','partial','partial_external_dependency']){r.completeness={status,notes:'검증용 설명'};assert.deepEqual(errors(r),[]);}
 r.completeness.status='approved';assert.ok(errors(r).some(e=>e.includes('완성도')));r.completeness.status='complete';r.quality_flags=[{}];assert.ok(errors(r).some(e=>e.includes('확인 사항')));
});

test('보강 후에도 객체 출력·모델 ID null·서버 ID 부여 계약을 유지한다',()=>{
 assert.equal(PROMPT_VERSION,'collector-envelope-6');const messages=extractionMessages({text:'검증 원문'},url,ref),system=messages[0].content;
 const example=JSON.parse(system.split('[레시피가 있는 경우의 전체 출력 구조 예시]\n')[1].split('\n[레시피가 없는 경우의 출력 예시]')[0]);assert.deepEqual(Object.keys(example),['content_type','recipes']);assert.equal(example.recipes[0].post_id,null);assert.equal(example.recipes[0].recipe_id,null);assert.equal(typeof example.recipes[0].ingredients[0].optional,'boolean');assert.deepEqual(envelopeErrors(example),[]);
 const r=sample();r.post_id='MODEL_POST';r.recipe_id='MODEL_RECIPE';const [out]=normalizeRecords([r],{},url);assert.equal(out.post_id,null);assert.equal(out.recipe_id,null);
});
