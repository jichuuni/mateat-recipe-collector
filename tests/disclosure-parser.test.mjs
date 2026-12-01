import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePostHtml} from '../miwork/source.mjs';
import {assessPost} from '../src/assessment.js';
const disclosure='이 글에는 쇼핑 커넥트 상품이 포함되어 있으며, 상품 판매 시 크리에이터는 수수료를 받습니다.';
const banner=`<div class="se-line-banner"><div class="se-shopping-connect-line-banner"><p>${disclosure}</p></div></div>`;
const article='<div class="se-main-container"><p class="se-text-paragraph">도토리묵 300g을 썰어 전분을 입혀 부칩니다.</p></div>';
const assess=post=>assessPost(post,'https://blog.naver.com/test_blog/123',[]);
test('레시피 본문 앞 쇼핑 커넥트 공개 배너를 수집하고 판매 수수료 제휴로 판정한다',async()=>{
 const post=await parsePostHtml('<article>'+banner+article+'</article>');const result=assess(post);
 assert.ok(post.text.includes(disclosure));assert.equal(result.sponsorship_status,'disclosed');assert.deepEqual(result.evidence.relationship_types,['affiliate']);
 assert.equal(result.evidence.sponsorship[0].location,'post_disclosure_banner');assert.equal(result.collection_checks.post_disclosure_banners_checked,true);assert.equal(result.review_status,'needs_review');
 for(const evidence of result.evidence.sponsorship)assert.equal(post.text.slice(evidence.start,evidence.end),evidence.matched_text);
});
test('같은 문구가 사이트 사이드바·별도 게시물에 있어도 현재 게시물에 붙이지 않는다',async()=>{
 const post=await parsePostHtml('<aside>'+banner+'</aside><article>'+article+'</article><article>'+banner+'</article>');
 assert.equal(post.text.includes(disclosure),false);assert.equal(assess(post).sponsorship_status,'not_found');
});
test('본문 안의 비문단 공개 배너도 검사하고 숨겨진 배너는 제외한다',async()=>{
 const inside=await parsePostHtml('<div class="se-main-container">'+banner+'<p class="se-text-paragraph">요리법</p></div>');assert.equal(assess(inside).sponsorship_status,'disclosed');
 const hidden=await parsePostHtml('<article><div class="se-line-banner" style="display: none"><div class="se-shopping-connect-line-banner">'+disclosure+'</div></div>'+article+'</article>');assert.equal(hidden.text.includes(disclosure),false);
});
test('본문 내 비광고 주장으로 상단의 판매 수수료 공개를 취소하지 않는다',async()=>{
 const post=await parsePostHtml('<article>'+banner+'<div class="se-main-container"><p class="se-text-paragraph">협찬받지 않았습니다. 직접 샀습니다.</p></div></article>');assert.equal(assess(post).sponsorship_status,'disclosed');
 const legacy=assess({text:'광고 표시가 없는 레시피',collection_method:'static_body_text'});assert.equal(legacy.collection_checks.post_disclosure_banners_checked,false);
});
