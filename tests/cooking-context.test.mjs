import test from 'node:test';
import assert from 'node:assert/strict';
import {separateCookingContext} from '../miwork/cooking-context.mjs';
import {buildRecipeEvidence} from '../miwork/recipe-evidence.mjs';
const timer=(step_order,label,evidence_text)=>({step_order,label,evidence_text,group_id:'g'+step_order,kind:'standalone',minutes_min:2,minutes_max:2});
test('후숙을 메모로 이동하고 단계·타이머 연결을 재배치하며 원본과 멱등성을 유지한다',()=>{
 const x={steps:[{order:1,text:'수확 후 고구마를 2일 후숙한다.',evidence_text:'수확 후 고구마를 2일 후숙한다.'},{order:2,text:'고구마를 2분 찐다.'}],time:{total_minutes:2882,raw:'2일 2분',explicit:true,timed_steps:[timer(1,'후숙','2일 후숙한다.'),timer(2,'찌기','고구마를 2분 찐다.')]}};
 const r=separateCookingContext(x);assert.equal(r.steps.length,1);assert.equal(r.steps[0].order,1);assert.equal(r.time.timed_steps.length,1);assert.equal(r.time.timed_steps[0].step_order,1);assert.equal(r.time.total_minutes,null);assert.equal(r.reference_notes[0].kind,'ripening');assert.equal(x.steps.length,2);assert.deepEqual(separateCookingContext(r),r);
});
test('보관은 분리하고 조리·후숙 혼합 문장은 보류하며 발효·뜸은 유지한다',()=>{
 const r=separateCookingContext({steps:[{order:1,text:'완성한 반찬은 냉장 보관한다.'},{order:2,text:'익은 고구마를 1~2일 큐어링한다.'},{order:3,text:'반죽을 발효하고 뜸을 들인다.'}],time:{timed_steps:[]}});
 assert.equal(r.steps.length,1);assert.equal(r.reference_notes[0].kind,'storage');assert.equal(r.reference_notes[1].kind,'context_unknown');assert.equal(r.reference_notes[1].status,'needs_context_review');
});
test('타이머에만 잘못 들어온 후숙도 제외하고 조리 단계는 보존한다',()=>{
 const r=separateCookingContext({steps:[{order:1,text:'고구마를 찐다.'}],time:{timed_steps:[timer(1,'후숙','2일 후숙한다.')]}});assert.equal(r.steps.length,1);assert.equal(r.time.timed_steps.length,0);assert.equal(r.reference_notes.length,1);
});
test('명시된 문맥 미확인은 조리에서 제외하고 검토 항목으로 제공한다',()=>{
 const text='식재료를 잠시 둔다.';
 const r=buildRecipeEvidence({steps:[{order:1,text,context:'context_unknown',evidence_text:text}],ingredients:[],time:{timed_steps:[]}},{text,body_hash:'x'});assert.ok(r.issues.some(i=>i.code==='context_review_required'&&!i.can_confirm));assert.equal(r.reference_notes[0].evidence_verified,true);assert.equal(r.reference_notes[0].usable_asample_blog_183ing,false);
});
test('여러 인용 중 일부만 일치하면 근거 미확인으로 처리한다',()=>{
 const r=buildRecipeEvidence({steps:[],ingredients:[],time:{timed_steps:[]},review_notes:[{type:'quantity_conflict',explanation:'분량 확인',evidence_texts:['간장 1T','없는 문장']}]},{text:'간장 1T',body_hash:'x'});assert.ok(r.issues.some(i=>i.code==='review_evidence_unverified'));assert.ok(!r.issues.some(i=>i.code==='quantity_conflict'));
});
