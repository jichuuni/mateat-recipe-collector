import {canonicalUrl} from './core.js';

export const ASSESSMENT_VERSION='2026-11-30.2';
// These are observable disclosures/signals, never proof that an undisclosed post is organic.
const DISCLOSURE_RULES=[
  ['paid',/(?:유료\s*광고|원고료|광고료|제작비)(?:[^\n.!?]{0,45})/gu],
  ['provided',/(?:제품|상품|식사|서비스|이용권|소정의\s*대가)[^\n.!?]{0,30}(?:제공받|제공\s*받|지원받|지원\s*받)/gu],
  ['provided',/(?:제공받|제공\s*받|지원받|지원\s*받)[^\n.!?]{0,30}(?:제품|상품|작성|리뷰|포스팅)/gu],
  ['affiliate',/(?:구매|판매|링크)[^\n.!?]{0,35}(?:수수료|커미션)|(?:쿠팡\s*파트너스)[^\n.!?]{0,65}/gu],
  ['sponsored',/(?:협찬(?:받|\s*받|으로)|광고를?\s*포함|#광고|#협찬)/gu]
];
function signals(text,rule,kind,location='body_text'){
  const result=[];rule.lastIndex=0;
  for(const m of text.matchAll(rule)){
    const start=m.index,end=start+m[0].length;
    const line=text.slice(text.lastIndexOf('\n',start-1)+1,Math.min(text.indexOf('\n',end)<0?text.length:text.indexOf('\n',end),end+90));
    const negated=/(?:제공받|제공\s*받|협찬|광고)[^.!?\n]{0,18}(?:않|아니|없)|(?:원고료|광고료)[^.!?\n]{0,12}(?:없|않)/u.test(line);
    result.push({kind,location:typeof location==='function'?location(start):location,start,end,matched_text:m[0].slice(0,100),negated});
    if(result.length>=20)break;
  }return result;
}
export function assessPost(post,url,roster=[],options={}){
  const canonical=canonicalUrl(url),id=new URL(canonical).pathname.split('/')[1];
  const row=roster.find(r=>r.id===id),text=String(post?.text||'');
  const expanded=post?.collection_method==='static_post_text_v2';
  const headerEnd=expanded&&text.startsWith('[게시물 공개 문구]\n')?text.indexOf('\n\n[본문]\n'):-1;
  const location=start=>headerEnd>=0&&start<headerEnd?'post_disclosure_banner':'body_text';
  const sponsorship=DISCLOSURE_RULES.flatMap(([kind,re])=>signals(text,re,kind,location));
  const claims=signals(text,/(?:내돈내산|직접\s*(?:구매|결제)|사비로\s*구매)/gu,'self_purchase_claim');
  const weak=signals(text,/(?:체험단|#서포터즈|#제품제공|#협찬|#광고)/gu,'commercial_signal');
  const ai=signals(text,/(?:ChatGPT|챗\s*GPT|생성형\s*AI|인공지능|AI)[^\n.!?]{0,45}(?:활용하여|활용해|이용하여|이용해|사용하여|사용해|작성했|작성되|생성했|생성되|도움받|도움을\s*받)/giu,'ai_use_disclosure');
  const positive=sponsorship.filter(x=>!x.negated),aiPositive=ai.filter(x=>!x.negated);
  const textChecked=Boolean(text.trim());
  const status=!textChecked?'unknown':positive.length?'disclosed':weak.length?'suspected':'not_found';
  const coverage={text_checked:textChecked,text_characters:text.length,text_scope:expanded?'article_body_and_post_disclosures':'article_body_only',post_disclosure_banners_checked:expanded,disclosure_banner_found:headerEnd>=0,images_present:Number.isInteger(post?.image_count)?post.image_count>0:null,image_count:Number.isInteger(post?.image_count)?post.image_count:null,images_checked:false,image_ocr:false,linked_material_checked:false,collection_method:post?.collection_method||'upstream_text',body_complete:'unverified'};
  const reasons=[];
  if(!textChecked)reasons.push('empty_body');
  if(status==='disclosed')reasons.push('commercial_disclosure_review');
  if(status==='suspected')reasons.push('commercial_signal_review');
  if(coverage.images_present!==false)reasons.push('images_unchecked');
  if(!row)reasons.push('mate_not_in_supplied_roster');
  const type=['recipe','product_review','restaurant_review','mixed','other'].includes(options.content_type)?options.content_type:'unknown';
  if(type!=='recipe')reasons.push(type==='unknown'?'content_type_unreviewed':'non_general_recipe_review');
  return {assessment_version:ASSESSMENT_VERSION,source_url:canonical,assessed_at:new Date(options.now||Date.now()).toISOString(),content_type:type,sponsorship_status:status,ai_disclosure_status:!textChecked?'unknown':aiPositive.length?'declared':'not_found',review_status:'needs_review',reason_codes:reasons,
    evidence:{method:'deterministic_disclosure_rules',sponsorship,commercial_signals:weak,self_purchase_claims:claims,ai_disclosures:ai,relationship_types:[...new Set(positive.map(x=>x.kind))],ai_authorship_verified:false,mate:{is_naver_mate:row?true:null,basis:row?'user_supplied_roster':'not_found_in_supplied_roster',blog_id:id,selected_months:row?.selected_months||[],selection_year:row?.selection_year??null,source_file:row?.source_file||null,source_url:row?.source_url||null,verification_status:row?'roster_based':'unknown',current_selection_verified:false}},collection_checks:coverage,
    usage_permission:{status:options.permission?.status||'unverified',basis:options.permission?.basis||null}};
}
export function applyAssessment(records,assessment){
  return records.map(r=>({...r,source:{...r.source,is_naver_mate:assessment.evidence.mate.is_naver_mate},commercial_context:{...r.commercial_context,sponsorship_status:assessment.sponsorship_status},post_assessment:assessment}));
}
export function assessmentSummary(a){
  if(!a)return '게시물 검사 전';
  const ad={disclosed:'광고·협찬·제휴 표시 확인',suspected:'광고·협찬 신호 검토',not_found:'수집 범위에서 광고·협찬 표시 미발견',unknown:'광고·협찬 확인 불가'};
  return `${ad[a.sponsorship_status]||'확인 불가'} · AI 사용 공개 ${a.ai_disclosure_status==='declared'?'확인':a.ai_disclosure_status==='not_found'?'미발견':'확인 불가'} · 메이트 ${a.evidence?.mate?.is_naver_mate===true?'제공 명단 일치':'명단 미확인'} · 이미지 미검사`;
}
