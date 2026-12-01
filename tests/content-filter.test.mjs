import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyRecipeSource as classify,effectiveSourceFilter,SOURCE_FILTER_VERSION} from '../src/content-filter.js';
const restaurant={title:'해운대 점심 맛집 방문 후기',text:'영업시간 11시부터 22시. 전용 주차장 있어요. 점심특선 주문했습니다. 고등어와 김치전이 나와요. 먹고 온 후기입니다.'};
const product={title:'노브랜드 냉동 양밥 내돈내산 후기',text:'직접 구매한 냉동 제품을 개봉했어요. 포장지에 전자레인지 3분 30초라고 적혀 있어요. 데워 먹었어요.'};
const recipe={title:'양배추전 만드는 법',text:'재료: 양배추 100g, 계란 2개\n집에서 만들어 먹었어요. 양배추를 채 썰어 계란과 섞고 중약불로 부쳐 주세요.'};
test('명확한 식당 방문 후기와 완제품 가열법을 AI 추출 전에 제외한다',()=>{assert.equal(classify(restaurant).decision,'exclude');assert.equal(classify(restaurant).content_type,'restaurant_review');assert.equal(classify(product).decision,'exclude');assert.equal(classify(product).content_type,'product_review');});
test('직접 조리와 제품을 활용한 레시피는 후보로 통과시키며 광고만으로 제외하지 않는다',()=>{
 assert.equal(classify(recipe).decision,'allow');
 assert.equal(classify({...recipe,title:'제품 후기와 양배추전 레시피',text:'구매한 제품 포장지 확인. '+recipe.text}).decision,'allow');
 assert.equal(classify({...recipe,text:'제품을 제공받아 작성했습니다.\n'+recipe.text}).decision,'allow');
 assert.equal(classify({...recipe,title:'맛집처럼 집에서 만드는 양배추전'}).decision,'allow');
});
test('제목·해시태그·배너의 레시피 언급만으로는 통과하지 않는다',()=>{
 for(const p of [{title:'맛있는 레시피',text:'오늘 밥 먹었어요.'},{title:'요리',text:'#썰어 #섞고 #볶아\n오늘의 기록'},{title:'제품 후기',text:'[게시물 공개 문구]\n채 썰어 섞고 볶아 구매하면 수수료를 받습니다.\n\n[본문]\n오늘 구매한 냉동 제품을 개봉해 전자레인지에 돌려 먹었어요.'}])assert.notEqual(classify(p).decision,'allow');
 assert.equal(classify({text:''}).decision,'hold');assert.equal(classify({text:'조리 과정은 사진으로만 보세요.'}).decision,'hold');
});
test('식당·제품 후기 안에 불명확한 조리 서술이 섞이면 제외 확정 대신 보류한다',()=>{assert.equal(classify({...restaurant,text:restaurant.text+' 사장님이 채 썰어 섞고 볶아 주셨어요.'}).decision,'hold');});
test('판정 근거는 실제 제목·본문의 위치와 일치하며 배너를 요리 근거로 쓰지 않는다',()=>{
 const p={...recipe,text:'[게시물 공개 문구]\n판매 링크 구매 시 수수료\n\n[본문]\n'+recipe.text};const f=classify(p);assert.ok(f.evidence.length>0);for(const e of f.evidence)assert.equal((e.location==='title'?p.title:p.text).slice(e.start,e.end),e.matched_text);
});
test('사람의 해제는 같은 원문 해시·필터 버전·서버 이력 증명이 있을 때만 유효하다',()=>{
 const body_hash='a'.repeat(64),source={...product,body_hash,source_filter:{version:SOURCE_FILTER_VERSION,override:{decision:'allow',reviewer_id:'test',body_hash}}};
 assert.equal(effectiveSourceFilter(source).effective_decision,'exclude');assert.equal(effectiveSourceFilter({...source,filter_override_verified:true}).effective_decision,'allow');
 assert.equal(effectiveSourceFilter({...source,body_hash:'b'.repeat(64),filter_override_verified:true}).effective_decision,'exclude');
 assert.equal(effectiveSourceFilter({...source,source_filter:{...source.source_filter,version:'old'},filter_override_verified:true}).effective_decision,'exclude');
});
