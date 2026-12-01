import test from 'node:test';
import assert from 'node:assert/strict';
import {buildRecipeEvidence,sourceMeasurements,convertWithSourceStandard} from '../miwork/recipe-evidence.mjs';
const text='1T=밥숟가락(10ML)\n냄비에 물을 끓인다. 흰 대를 넣고 10초 기다린다. 잎을 넣고 10초 더 데친다. 총 20초 데친다.';
const source={text,body_hash:'a'.repeat(64)};
function recipe(){return {recipe_name:'쪽파무침',measurement_standards:[{unit:'T',volume_ml:10,evidence_text:'1T=밥숟가락(10ML)'}],review_notes:[],ingredients:[{name:'참기름',amount_raw:'2/3T',unit:'T',amount_value:2/3}],steps:[{order:1,text:'데치기'}],time:{timed_steps:[
 {label:'흰 대',minutes_min:1/6,minutes_max:1/6,kind:'segment',group_id:'blanch',step_order:1,evidence_text:'흰 대를 넣고 10초 기다린다.'},
 {label:'잎',minutes_min:1/6,minutes_max:1/6,kind:'segment',group_id:'blanch',step_order:1,evidence_text:'잎을 넣고 10초 더 데친다.'},
 {label:'전체 데치기',minutes_min:1/3,minutes_max:1/3,kind:'total',group_id:'blanch',step_order:1,evidence_text:'총 20초 데친다.'}]}};}

test('명시적인 대소문자 단위·용량과 원문 위치만 보존하며 기본 15mL를 만들지 않는다',()=>{
 const d=sourceMeasurements('1T=밥숟가락(10ML)\n1t=5ml\n1컵=200mL');assert.deepEqual(d.map(x=>[x.unit,x.volume_ml]),[['T',10],['t',5],['cup',200]]);
 for(const e of d)assert.ok(e.evidence.end>e.evidence.start);
 assert.deepEqual(sourceMeasurements('간장 1T와 소금 1t를 넣어요. 물 10mL.'),[]);
 assert.deepEqual(sourceMeasurements('1T=0ml'),[]);
 assert.deepEqual(sourceMeasurements('1T=-10ml\n1T=10~15ml'),[]);
});
test('구간 10+10과 전체 20이 같은 묶음이면 전체 한 개만 타이머 후보로 사용한다',()=>{
 const r=buildRecipeEvidence(recipe(),source);assert.equal(r.pending_count,0);assert.equal(r.timing.policy,'never_sum_entries');assert.equal(r.timing.groups[0].entries.length,3);assert.equal(r.timing.timers.length,1);assert.equal(r.timing.timers[0].minutes_min*60,20);
 assert.ok(Math.abs(convertWithSourceStandard(r,2/3,'T')-20/3)<1e-9);assert.equal(convertWithSourceStandard(r,1,'t'),null);
});
test('계량 기준 누락은 서버가 원문을 복원하되 사람 확인 전 변환·승인을 막는다',()=>{
 const x=recipe();x.measurement_standards=[];const r=buildRecipeEvidence(x,source);assert.ok(r.approval_blocked);assert.equal(r.measurements.standards[0].volume_ml,10);assert.equal(convertWithSourceStandard(r,1,'T'),null);
 const issue=r.issues.find(x=>x.code==='measurement_standard_missing');const checked=buildRecipeEvidence(x,source,{resolutions:[{issue_id:issue.id,fingerprint:r.fingerprint,body_hash:source.body_hash,policy_version:r.version,note:'원문 기준 확인'}]});assert.equal(checked.pending_count,0);assert.equal(convertWithSourceStandard(checked,1,'T'),10);
 const reorderedTime={...x,time:Object.fromEntries(Object.entries(x.time).reverse())};assert.equal(buildRecipeEvidence(reorderedTime,source).fingerprint,r.fingerprint);
});
test('본문·추출값·정책이 바뀌면 사람 확인 기록을 재사용하지 않으며 AI의 해결 주장도 무시한다',()=>{
 const x=recipe();x.measurement_standards=[];let r=buildRecipeEvidence(x,source);const resolution={issue_id:r.issues[0].id,fingerprint:r.fingerprint,body_hash:source.body_hash,policy_version:r.version};
 x.extraction_review={issues:[{status:'resolved'}],approval_blocked:false};assert.ok(buildRecipeEvidence(x,source).approval_blocked);
 assert.ok(buildRecipeEvidence(x,{...source,body_hash:'b'.repeat(64)},{resolutions:[resolution]}).approval_blocked);
 x.ingredients[0].amount_value=2;assert.ok(buildRecipeEvidence(x,source,{resolutions:[resolution]}).approval_blocked);
});
test('앞부분의 순차 시간은 모호함으로 표시하며 총·추가라고 명시된 시간은 같은 경고를 만들지 않는다',()=>{
 const ambiguous={...source,text:'흰 대를 넣고 10초 뒤 잎을 넣고 20초 내외로 데쳐요.\n'+text};
 const r=buildRecipeEvidence(recipe(),ambiguous);assert.ok(r.issues.some(x=>x.code==='time_expression_ambiguous'));assert.equal(r.timing.ready,false);assert.deepEqual(r.timing.timers,[]);
 assert.equal(buildRecipeEvidence(recipe(),source).issues.some(x=>x.code==='time_expression_ambiguous'),false);
});
test('전체 시간 중복·미확인 근거·구분 없는 구형 시간은 확인 체크만으로 타이머를 열지 않는다',()=>{
 for(const mutate of [x=>x.time.timed_steps.push({...x.time.timed_steps[2]}),x=>delete x.time.timed_steps[0].kind,x=>x.time.timed_steps[0].evidence_text='원문에 없는 인용',x=>{x.time.timed_steps[0].minutes_min=10;x.time.timed_steps[0].minutes_max=10;}]){
  const x=recipe();mutate(x);const r=buildRecipeEvidence(x,source);assert.equal(r.timing.ready,false);assert.ok(r.issues.some(x=>!x.can_confirm));
 }
});
test('서로 다른 계량 정의나 AI가 꾸민 기준은 사람 확인만으로 변환을 허용하지 않는다',()=>{
 for(const [x,s]of [[recipe(),{...source,text:text+'\n1T=15ml'}],[{...recipe(),measurement_standards:[{unit:'T',volume_ml:15,evidence_text:'1T=15ml'}]},source]]){const r=buildRecipeEvidence(x,s);assert.equal(r.measurements.ready,false);assert.equal(convertWithSourceStandard(r,1,'T'),null);assert.ok(r.issues.some(x=>!x.can_confirm));}
});
test('원문에 있는 용량 없는 작은술 설명은 보존하되 0mL로 변환하거나 오류로 차단하지 않는다',()=>{
 const x=recipe();x.measurement_standards.push({unit:'t',volume_ml:null,evidence_text:'1t=찻스푼'});const s={...source,text:text+'\n1t=찻스푼'},r=buildRecipeEvidence(x,s);
 assert.equal(r.pending_count,0);assert.equal(r.measurements.unit_labels[0].label,'찻스푼');assert.equal(convertWithSourceStandard(r,1,'t'),null);assert.equal(convertWithSourceStandard(r,1,'T'),10);
 x.measurement_standards[1].evidence_text='원문에 없는 설명';assert.ok(buildRecipeEvidence(x,s).issues.some(i=>i.code==='measurement_unverified'));
});
