// Conservative text triage, not a factual-accuracy or authorship detector.
export const SOURCE_FILTER_VERSION='recipe-source-1';
export const FILTER_LABELS={allow:'직접 조리 후보 · 추출 가능',exclude:'후기 중심 · 추출 제외',hold:'글 유형 확인 필요 · 추출 보류'};
const rules={
 preparation:/(?:채\s*썰|썰어|썰고|다져|다지고|손질|씻어|헹궈|껍질을?\s*벗)/u,
 mixing:/(?:풀어|풀고|반죽|버무|무쳐|무치고|섞어|섞고|으깨|갈아)/u,
 heating:/(?:볶아|볶고|볶는|구워|굽고|부쳐|삶아|삶고|데쳐|데치고|끓여|끓이고|쪄|졸여|익혀|익히|익힙)/u,
 ingredients:/(?:재료\s*[:：]|(?:^|\n)\s*(?:[\[【<*#▶●✓✔]+\s*)?(?:필요한\s*|준비\s*|주재료와\s*)?(?:재료|준비물|양념\s*재료|주재료|부재료)(?:\s|[:：\]】>]|$))/u,
 quantity:/\d+(?:[./~∼-]\d+)?\s*(?:g|kg|ml|mL|L|개|큰술|작은술|컵|스푼|티스푼|장|꼬집|모|T|t)(?![a-zA-Z])/u,
 recipe_heading:/(?:만드는\s*(?:법|방법|과정)|조리\s*(?:순서|과정)|요리\s*과정|레시피)/u,
 authored:/(?:직접\s*(?:만들|요리|조리|구워|끓)|만들어\s*(?:봤|보았|먹|볼|주|보세요)|해\s*먹|집에서[^\n.!?]{0,25}(?:만들|요리)|홈\s*베이킹)/u,
 restaurant_title:/(?:맛집|식당|카페|레스토랑|방문\s*후기|먹방)/u,
 restaurant_logistics:/(?:영업\s*시간|브레이크\s*타임|라스트\s*오더|전용\s*주차|주차장|웨이팅|메뉴판|예약\s*(?:방법|가능)|주소\s*[:：])/u,
 restaurant_visit:/(?:방문했|방문한|방문해서|방문\s*후기|주문했|주문한|주문해서|주문했습니다|점심\s*특선|식사하고|먹고\s*온)/u,
 product_title:/(?:제품|상품|리뷰|후기|내돈내산|구매|밀키트|냉동|즉석|편의점|노브랜드)/u,
 product_purchase:/(?:구매했|구입했|구매한|샀어요|내돈내산|판매\s*가격|가격은|구매\s*가격|배송|편의점에서)/u,
 product_package:/(?:개봉|포장지|패키지|영양\s*정보|영양\s*성분|원재료명|내용량|유통\s*기한|동봉|냉동\s*제품|완제품)/u,
 package_heating:/(?:전자레인지|렌지에|에어프라이어|포장지에[^\n]{0,20}조리|봉지째|데워\s*먹|돌려\s*먹)/u
};
function hit(text,key,location){const m=rules[key].exec(text);return m?{kind:key,location,start:m.index,end:m.index+m[0].length,matched_text:m[0]}:null;}
export function classifyRecipeSource(post){
 const title=String(post?.title||'').slice(0,2000),raw=String(post?.text||'');
 // Disclosures and hashtag-only lines must not supply evidence of cooking.
 const marker='\n\n[본문]\n',start=raw.startsWith('[게시물 공개 문구]\n')&&raw.includes(marker)?raw.indexOf(marker)+marker.length:0;
 const body=raw.slice(start).split('\n').map(line=>/^\s*#\S/.test(line)?' '.repeat(line.length):line).join('\n');
 const evidence=[];const found=(key,location='body')=>{const h=hit(location==='title'?title:body,key,location);if(h){if(location==='body'){h.start+=start;h.end+=start;}evidence.push(h);}return Boolean(h);};
 const preparation=found('preparation'),mixing=found('mixing'),heating=found('heating');
 const operations=Number(preparation)+Number(mixing)+Number(heating);
 const ingredients=found('ingredients'),quantity=found('quantity'),heading=found('recipe_heading')||found('recipe_heading','title'),authored=found('authored');
 const restaurantTitle=found('restaurant_title','title'),logistics=found('restaurant_logistics'),visit=found('restaurant_visit');
 const productTitle=found('product_title','title'),purchase=found('product_purchase'),packaging=found('product_package'),packageHeating=found('package_heating');
 const restaurant=restaurantTitle&&(logistics||visit)||logistics&&visit;
 const product=productTitle&&(purchase||packaging)&&(packaging||packageHeating)||purchase&&packaging&&packageHeating;
 const recipe=operations>=2||operations>=1&&ingredients&&quantity&&heading;
 const ownRecipe=recipe&&ingredients&&quantity&&authored&&heading;
 let decision,content_type,reason;
 if((restaurant||product)&&ownRecipe){decision='allow';content_type='mixed';reason='review_with_home_cooking_evidence';}
 else if((restaurant||product)&&recipe){decision='hold';content_type='mixed';reason='review_and_cooking_mixed_uncertain';}
 else if(restaurant||product){decision='exclude';content_type=restaurant?'restaurant_review':'product_review';reason=restaurant?'restaurant_visit_without_recipe_process':'product_review_or_package_heating_only';}
 else if(recipe){decision='allow';content_type='recipe';reason='cooking_process_evidence';}
 else{decision='hold';content_type='unknown';reason=raw.trim()?'insufficient_recipe_evidence':'empty_body';}
 return {version:SOURCE_FILTER_VERSION,decision,content_type,reason,label:FILTER_LABELS[decision],evidence,text_only:true,accuracy_verified:false};
}
export function effectiveSourceFilter(source){
 const result=classifyRecipeSource(source),saved=source.source_filter;
 // Only a server-recorded human decision for this exact snapshot can release it.
 if(source.filter_override_verified===true&&saved?.override?.body_hash===source.body_hash&&source.body_hash&&saved.version===SOURCE_FILTER_VERSION&&saved.override?.decision==='allow'&&saved.override?.reviewer_id){return {...result,override:saved.override,effective_decision:'allow'};}
 return {...result,effective_decision:result.decision};
}
export const canExtractSource=f=>(f?.effective_decision||f?.decision)==='allow';
export function applySourceFilter(assessment,filter){
 const allowed=canExtractSource(filter);
 return {...assessment,content_type:assessment.content_type==='unknown'?filter.content_type:assessment.content_type,
  review_status:allowed?'needs_review':filter.decision==='exclude'?'excluded':'held',
  reason_codes:[...assessment.reason_codes.filter(x=>x!=='content_type_unreviewed'),...(!allowed?['source_filter_'+filter.decision]:[])],
  evidence:{...assessment.evidence,pre_extraction_filter:filter}};
}
