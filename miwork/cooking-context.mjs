// Conservative routing: preserve excluded instructions, never invent replacement cooking steps.
export const CONTEXT_VERSION='cooking-context-1';
const NON_COOKING=/(?:후숙|큐어링|수확\s*후|보관|저장|냉장고에\s*(?:넣어|넣고|두)|냉동실에\s*(?:넣어|넣고|두))/;
const COOKING=/(?:찌(?:기|고|는|면|세요)|찐|삶|끓|굽|구워|볶|데치|데친|섞|썰|익힌|익은|무치|무친|뜸|반죽|발효|씻|손질|분리|체에|담아|먹을|고명)/;
const KINDS=['ripening','storage','context_unknown'];
export function cookingContextKind(value){
 const text=String(value||'');
 if(!NON_COOKING.test(text))return 'cooking';
 if(COOKING.test(text))return 'context_unknown';
 return /후숙|큐어링|수확\s*후/.test(text)?'ripening':'storage';
}
export function separateCookingContext(record){
 const result=structuredClone(record),originalTime=record.context_policy?.withheld_total_time??{raw:record.time?.raw??null,total_minutes:record.time?.total_minutes??null,explicit:record.time?.explicit??false},notes=Array.isArray(result.reference_notes)?result.reference_notes:[],steps=[],orders=new Map(),removed=new Set();
 for(const step of result.steps||[]){
  const signal=cookingContextKind(step.text),declared=step.context;
  const kind=signal!=='cooking'?signal:declared==='cooking'||declared==null?'cooking':KINDS.includes(declared)?declared:'context_unknown';
  if(kind==='cooking'){orders.set(step.order,steps.length+1);steps.push({...step,order:steps.length+1,context:'cooking'});}
  else{removed.add(step.order);notes.push({kind,text:step.text,evidence_texts:typeof step.evidence_text==='string'?[step.evidence_text]:[],status:kind==='context_unknown'?'needs_context_review':'reference_only',original_step:step});}
 }
 const timers=[];let removedTimers=0;
 for(const entry of result.time?.timed_steps||[]){
  const signal=cookingContextKind([entry.label,entry.evidence_text].filter(Boolean).join(' '));
  if(removed.has(entry.step_order)||signal!=='cooking'){
   removedTimers++;notes.push({kind:signal==='cooking'?'context_unknown':signal,text:entry.label||entry.evidence_text||'문맥 확인 필요',evidence_texts:typeof entry.evidence_text==='string'?[entry.evidence_text]:[],status:signal==='context_unknown'||signal==='cooking'?'needs_context_review':'reference_only',original_timer:entry});
  }else timers.push({...entry,step_order:orders.get(entry.step_order)??entry.step_order});
 }
 result.steps=steps;
 if(result.time){result.time.timed_steps=timers;if(removed.size||removedTimers){result.time.total_minutes=null;result.time.explicit=false;result.time.raw=null;}}
 result.reference_notes=notes;
 result.context_policy={version:CONTEXT_VERSION,withheld_total_time:removed.size||removedTimers||result.context_policy?.total_time_withheld?originalTime:null,removed_step_count:(result.context_policy?.removed_step_count||0)+removed.size,removed_timer_count:(result.context_policy?.removed_timer_count||0)+removedTimers,total_time_withheld:!!result.context_policy?.total_time_withheld||removed.size>0||removedTimers>0};
 return result;
}
