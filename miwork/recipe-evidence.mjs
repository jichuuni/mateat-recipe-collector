import {separateCookingContext} from './cooking-context.mjs';
import {createHash} from 'node:crypto';
export const EVIDENCE_VERSION='recipe-evidence-3';
const ordered=x=>Array.isArray(x)?x.map(ordered):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,ordered(x[k])])):x;
const digest=x=>createHash('sha256').update(JSON.stringify(ordered(x))).digest('hex');
const finite=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
const quote=(text,value)=>{const start=typeof value==='string'&&value.trim()?text.indexOf(value):-1;return start<0?null:{text:value,start,end:start+value.length};};
const canonicalUnit=x=>({'큰술':'T','밥숟가락':'T','작은술':'t','찻스푼':'t','컵':'cup'}[x]||x);
function timeValuesMatch(e){
 const values=[];for(const m of e.evidence_text.matchAll(/(\d+(?:\.\d+)?)\s*(?:[~～–-]\s*(\d+(?:\.\d+)?)\s*)?(초|분|시간)/g)){const scale=m[3]==='초'?1/60:m[3]==='시간'?60:1;values.push([Number(m[1])*scale,Number(m[2]||m[1])*scale]);}
 return values.some(([a,b])=>Math.abs(a-e.minutes_min)<1e-6&&Math.abs(b-e.minutes_max)<1e-6);
}

// Only explicit one-unit definitions are convertible. No default tablespoon size.
export function sourceMeasurements(text){
 const found=[];const pattern=/(?:^|[^\w])(1\s*(T|t|큰술|작은술|밥숟가락|찻스푼|컵)\s*=\s*[^\n=0-9~～–−-]{0,35}?([0-9]+(?:\.[0-9]+)?)\s*[mM][lL])/g;
 for(const m of text.matchAll(pattern)){const volume=Number(m[3]);if(volume<=0||volume>10000)continue;const evidence=quote(text,m[1]);found.push({unit:canonicalUnit(m[2]),volume_ml:volume,evidence});}
 return found;
}
function sourceUnitLabels(text){
 const labels=[];for(const m of text.matchAll(/(?:^|\n)\s*(1\s*(T|t|큰술|작은술|컵)\s*=\s*(밥숟가락|찻스푼|큰술|작은술|컵))\s*(?=\n|$)/g))labels.push({unit:canonicalUnit(m[2]),label:m[3],volume_ml:null,evidence:quote(text,m[1])});return labels;
}

// A narrow text signal, not a claim that every pair of times contradicts.
export function ambiguousTimeEvidence(text){
 const found=[];let start=0;
 for(const line of text.split('\n')){const times=[...line.matchAll(/\d+(?:\.\d+)?\s*(?:초|분|시간)/g)];
  if(line.length<=600&&times.length>=2&&/(?:초|분|시간)\s*(?:뒤|후)/.test(line)&&!/(?:총|전체|합계|추가|더\s*데|더\s*끓)/.test(line))found.push({text:line,start,end:start+line.length});
  start+=line.length+1;
 }return found.slice(0,5);
}

export function buildRecipeEvidence(record,source,{resolutions=[]}={}){
 record=separateCookingContext(record);
 const text=String(source.text||'');
 const fingerprint=digest({version:EVIDENCE_VERSION,body_hash:source.body_hash,provenance:record.extraction_provenance,recipe:record.recipe_name,time:record.time,ingredients:record.ingredients,steps:record.steps,measurement_standards:record.measurement_standards,review_notes:record.review_notes,reference_notes:record.reference_notes,context_policy:record.context_policy});
 const issues=[];
 function issue(code,field,explanation,evidence=[],canConfirm=true){
  const id=code+'_'+digest({field,explanation,evidence}).slice(0,16);
  const resolution=resolutions.find(r=>r.issue_id===id&&r.fingerprint===fingerprint&&r.body_hash===source.body_hash&&r.policy_version===EVIDENCE_VERSION);
  issues.push({id,code,field,explanation,evidence,can_confirm:canConfirm,status:resolution?'resolved':'pending',resolution:resolution||null});
 }
 for(const e of ambiguousTimeEvidence(text))issue('time_expression_ambiguous','time','순서가 있는 여러 시간 표현입니다. 추가 시간인지 전체 시간인지 원문과 추출된 조리 순서를 대조해 주세요.',[e]);
 const definitions=sourceMeasurements(text),unitLabels=sourceUnitLabels(text);
 const standards=definitions.filter((v,i,a)=>a.findIndex(x=>x.unit===v.unit&&x.volume_ml===v.volume_ml)===i);
 for(const unit of new Set(standards.map(x=>x.unit))){const same=standards.filter(x=>x.unit===unit);if(new Set(same.map(x=>x.volume_ml)).size>1)issue('measurement_conflict','measurement_standards',`${unit}의 용량 정의가 여러 개입니다. 단위 변환을 사용하지 않고 보류합니다.`,same.map(x=>x.evidence),false);}
 for(const s of standards){const declared=(Array.isArray(record.measurement_standards)?record.measurement_standards:[]).find(x=>x?.unit===s.unit&&x.volume_ml===s.volume_ml&&quote(text,x.evidence_text));
  if(!declared)issue('measurement_standard_missing','measurement_standards',`원문의 1${s.unit}=${s.volume_ml}mL 기준을 서버가 복원했습니다. 원문 기준을 확인해 주세요.`,[s.evidence]);
 }
 for(const s of Array.isArray(record.measurement_standards)?record.measurement_standards:[]){const labelOnly=s?.volume_ml===null&&unitLabels.some(x=>x.unit===s.unit&&x.evidence.text===s.evidence_text);if(!labelOnly&&(!s||!standards.some(x=>x.unit===s.unit&&x.volume_ml===s.volume_ml)||!quote(text,s.evidence_text)))issue('measurement_unverified','measurement_standards','AI의 계량 기준을 원문의 명시적 정의로 확인하지 못해 변환 대상에서 제외했습니다.',[],false);}
 const entries=Array.isArray(record.time?.timed_steps)?record.time.timed_steps:[],groups=new Map();
 for(const [i,e]of entries.entries()){
  const evidence=quote(text,e?.evidence_text);
  if(!e||!['segment','total','standalone'].includes(e.kind)||typeof e.group_id!=='string'||!/^[-a-zA-Z0-9_]{1,60}$/.test(e.group_id)||!Number.isInteger(e.step_order)||!record.steps?.some(s=>s.order===e.step_order)||!finite(e.minutes_min)||!finite(e.minutes_max)||e.minutes_min>e.minutes_max||!evidence||!timeValuesMatch(e)){
   issue('time_metadata_missing',`time.timed_steps.${i}`,'이 시간의 구간·전체 구분, 연결된 단계 또는 원문 근거가 없어 타이머로 사용하지 않습니다.',evidence?[evidence]:[],false);continue;
  }
  if(!groups.has(e.group_id))groups.set(e.group_id,[]);groups.get(e.group_id).push({...e,evidence});
 }
 const timers=[];
 for(const [id,values]of groups){const totals=values.filter(x=>x.kind==='total'),segments=values.filter(x=>x.kind==='segment'),standalone=values.filter(x=>x.kind==='standalone');
  if(totals.length>1||standalone.length&&(totals.length||segments.length))issue('time_group_conflict','time',`시간 묶음 ${id}의 전체 시간 또는 독립 구간이 중복되어 타이머로 사용하지 않습니다.`,values.map(x=>x.evidence),false);
  else for(const e of totals.length?totals:values)timers.push({group_id:id,kind:e.kind,step_order:e.step_order,label:e.label,minutes_min:e.minutes_min,minutes_max:e.minutes_max});
 }
 for(const [i,n]of (Array.isArray(record.review_notes)?record.review_notes:[]).slice(0,30).entries()){
  const refs=(Array.isArray(n?.evidence_texts)?n.evidence_texts:[]).map(v=>quote(text,v)).filter(Boolean);
  if(!n||!['time_ambiguity','time_conflict','quantity_conflict','measurement_conflict'].includes(n.type)||typeof n.explanation!=='string'||!n.explanation.trim()||!refs.length||refs.length!==n.evidence_texts.length){issue('review_evidence_unverified',`review_notes.${i}`,'검토 메모의 유형·설명 또는 원문 인용을 확인할 수 없습니다.',[],false);continue;}
  issue(n.type,n.type.startsWith('time')?'time':n.type.startsWith('measurement')?'measurement_standards':'ingredients',n.explanation.slice(0,1000),refs,n.type!=='measurement_conflict');
 }
 const referenceNotes=(record.reference_notes||[]).map((n,i)=>{
  const values=Array.isArray(n?.evidence_texts)?n.evidence_texts:[];
  const refs=values.map(v=>quote(text,v));
  const verified=values.length>0&&refs.every(Boolean);
  const kind=['ripening','storage','context_unknown'].includes(n?.kind)?n.kind:'context_unknown';
  if(kind==='context_unknown'||!verified)issue('context_review_required',`reference_notes.${i}`,'문맥 확인 필요: 조리 단계와 타이머에서 제외한 참고 정보입니다.',refs.filter(Boolean),false);
  return {...n,kind,evidence:refs.filter(Boolean),evidence_verified:verified,usable_asample_blog_183ing:false};
 });
 const pending=issues.filter(x=>x.status==='pending');
 const contextBlocked=pending.some(x=>x.code==='context_review_required');
 const timingBlocked=pending.some(x=>x.code==='review_evidence_unverified'||x.field==='time'||x.field.startsWith('time.'));
 const measurementBlocked=pending.some(x=>x.code==='review_evidence_unverified'||x.field==='measurement_standards');
 const converted=[];
 if(!measurementBlocked)for(const ingredient of record.ingredients||[]){const matches=standards.filter(s=>s.unit===ingredient.unit);if(matches.length===1&&finite(ingredient.amount_value)&&Number.isFinite(ingredient.amount_value*matches[0].volume_ml))converted.push({ingredient:ingredient.name,amount_raw:ingredient.amount_raw,volume_ml:ingredient.amount_value*matches[0].volume_ml,unit:ingredient.unit,basis:matches[0].evidence});}
 return {version:EVIDENCE_VERSION,body_hash:source.body_hash,fingerprint,issues,pending_count:pending.length,
  timing:{policy:'never_sum_entries',ready:!timingBlocked&&!contextBlocked&&timers.length>0,groups:[...groups].map(([group_id,entries])=>({group_id,entries})),timers:timingBlocked||contextBlocked?[]:timers},
  measurements:{ready:!measurementBlocked&&standards.length>0,standards,unit_labels:unitLabels,converted_ingredients:converted,conversion_policy:'explicit_source_only'},
  usage_policy:{version:'recipe-usage-1',reply_mode:pending.length?'explain_uncertainty_or_ask':'source_based_guidance',can_use_timers:!timingBlocked&&!contextBlocked&&timers.length>0,can_calculate_quantities:pending.length===0,can_auto_follow_steps:!contextBlocked,reference_notes_are_instructions:false},approval_blocked:pending.length>0,accuracy_verified:false,reference_notes:referenceNotes,context_policy:record.context_policy};
}

export function convertWithSourceStandard(review,value,unit){
 if(review?.version!==EVIDENCE_VERSION||!review.measurements?.ready||!finite(value))return null;
 const matches=review.measurements.standards.filter(x=>x.unit===unit);return matches.length===1?value*matches[0].volume_ml:null;
}
