import {canonicalUrl,dateOnly} from './core.js';
import {blogIdFrom,newInventory,mergeBlogPage,restoreInventory} from './blog.js';
export const SOURCE_START='2026-04-01',CURRENT_SOURCE_START='2026-08-01',SOURCE_END='2026-09-30',SCOPED_MAX_POSTS=50000;
export function reachedSourceListCutoff(inventory,page){
  // Confirm two full, distinct pages before stopping at the global date boundary.
  if(page.page<2||page.skipped||page.rawCount!==page.pageSize||page.posts.length!==page.pageSize||inventory.posts.length<page.pageSize)return false;
  const posts=[...inventory.posts.slice(-page.pageSize),...page.posts];
  if(new Set(posts.map(post=>post.url)).size!==posts.length)return false;
  const dates=posts.map(post=>dateOnly(post.date));
  return dates.every((date,index)=>date&&date<SOURCE_START&&(index===0||date<=dates[index-1]));
}
export function koreaDay(now=new Date()){return new Date(new Date(now).getTime()+9*3600000).toISOString().slice(0,10);}
export function sourceScope(now=new Date()){return {from:CURRENT_SOURCE_START,to:[SOURCE_END,koreaDay(now)].sort()[0]};}
export function checkScope(scope,now=new Date()){
  if(!scope||dateOnly(scope.from)!==scope.from||dateOnly(scope.to)!==scope.to||scope.from<SOURCE_START||scope.from>scope.to||scope.to>koreaDay(now))throw Error('작성일 범위는 2026-04-01부터 현재까지 안에서 지정해 주세요.');
  return {from:scope.from,to:scope.to};
}
export function rosterRows(data){
  if(!Array.isArray(data?.rows)||!data.rows.length||data.rows.length>2000)throw Error('블로거 명단을 읽지 못했어요.');
  const seen=new Set();return data.rows.map(r=>{
    const id=blogIdFrom(r.id);if(seen.has(id))throw Error('명단에 중복 아이디가 있어요.');seen.add(id);
    const count=r.ai_briefing_citation_count??null;
    if(count!==null&&(!Number.isSafeInteger(count)||count<0))throw Error('블로그 누적 인용수는 0 이상의 정확한 정수여야 해요.');
    return {id,name:String(r.name||id).slice(0,200),selected_months:Array.isArray(r.selected_months)?r.selected_months.filter(m=>Number.isInteger(m)&&m>=1&&m<=12):[],selection_year:Number.isInteger(r.selection_year)?r.selection_year:null,source_file:String(data.source_file||''),source_url:String(data.source_url||''),
      ai_briefing_citation_count:count,ai_briefing_citation_count_raw:typeof r.ai_briefing_citation_count_raw==='string'?r.ai_briefing_citation_count_raw.slice(0,80):null,
      ai_briefing_citation_metadata:{scope:'blog_channel_cumulative',captured_on:dateOnly(data.citation_metadata?.captured_on),measured_as_of:dateOnly(data.citation_metadata?.measured_as_of),verification_status:'user_provided_unverified',source_sha256:/^[a-f0-9]{64}$/.test(data.citation_metadata?.source_sha256||'')?data.citation_metadata.source_sha256:null}};
  });
}
export function allowedSource(url,roster){const canonical=canonicalUrl(url),id=new URL(canonical).pathname.split('/')[1];if(!roster.some(r=>r.id===id))throw Error('CSV 명단에 없는 블로그는 수집·추출 대상에서 제외돼요.');return canonical;}
export function publicationDecision(post,scope,now=new Date()){
  const fixed=dateOnly(post?.date||post?.published_date);
  let from=fixed,to=fixed,basis='게시일';
  if(!fixed){
    const label=String(post?.dateLabel||'').trim(),m=label.match(/^(\d+)\s*(분|시간|일)\s*전$/);
    const unit=m?({'분':60000,'시간':3600000,'일':86400000}[m[2]]):label==='방금 전'||label==='방금전'?60000:null;
    if(!unit)return {ok:false,kind:'unknown',reason:'작성일 미확인'};
    const n=m?Number(m[1]):0;if(n>10000)return {ok:false,kind:'unknown',reason:'작성일 미확인'};
    // A relative label denotes an interval, not an exact publication date.
    const stamp=new Date(now).getTime();from=koreaDay(new Date(stamp-(n+1)*unit));to=koreaDay(new Date(stamp-n*unit));basis='상대 게시일 범위';
  }
  if(from>=scope.from&&to<=scope.to)return {ok:true,kind:'included',from,to,basis};
  return {ok:false,kind:to<scope.from||from>scope.to?'outside':'unknown',from,to,basis,reason:to<scope.from||from>scope.to?'작성일 범위 밖':'작성일 경계 확인 필요'};
}
export function assertExtractSource(url,publishedDate,roster,scope=sourceScope()){
  allowedSource(url,roster);const date=dateOnly(publishedDate);
  if(!date)throw Error('원문 작성일이 확인되지 않아 AI 추출하지 않았어요.');
  if(!publicationDecision({date},scope).ok)throw Error(`작성일 ${date}은 수집 범위(${scope.from}~${scope.to}) 밖이라 AI 추출하지 않았어요.`);
  return date;
}
export function newRosterRun(roster,scope=sourceScope()){
  checkScope(scope);if(!roster.length)throw Error('수집할 블로거를 선택해 주세요.');
  return {version:2,scope:{...scope},targets:roster.map(r=>({...r})),index:0,inventory:newInventory(roster[0].id),posts:[],summaries:[],status:'paused',reason:'',startedAt:new Date().toISOString()};
}
export function mergeRosterPage(run,page,now=new Date()){
  const target=run.targets[run.index];if(!target||target.id!==page.blogId)throw Error('수집 대상과 응답이 달라요.');
  // Validate and compute candidates before mutating the checkpoint.
  const seen=new Set(run.posts.map(p=>p.url));const fresh=page.posts.filter(p=>!seen.has(p.url)&&publicationDecision(p,run.scope,now).ok);
  if(run.posts.length+fresh.length>SCOPED_MAX_POSTS)throw Error('기간 내 링크 50,000개 보관 한도에 도달했어요. 파일을 저장해 주세요.');
  mergeBlogPage(run.inventory,page);
  run.posts.push(...fresh.map(p=>({...p,blogId:target.id,blogger:target.name,observedAt:new Date(now).toISOString()})));
  run.status='collecting';run.reason='';
  if(['complete','partial'].includes(run.inventory.status)){
    const stats={included:0,outside:0,unknown:0};for(const p of run.inventory.posts)stats[publicationDecision(p,run.scope,now).kind]++;
    run.summaries.push({id:target.id,name:target.name,status:stats.unknown?'partial':run.inventory.status,total:run.inventory.total,scanned:run.inventory.posts.length,...stats});
    run.index++;run.inventory=run.index<run.targets.length?newInventory(run.targets[run.index].id):null;
    if(run.index===run.targets.length){run.status=run.summaries.every(s=>s.status==='complete')?'complete':'partial';run.reason='지정한 명단의 공개 목록 검사를 마쳤어요. 날짜가 확인되는 범위 내 글만 포함했어요.';}
  }
  return run;
}
export function skipRosterBlog(run){
  if(!run.inventory)return;const t=run.targets[run.index];run.summaries.push({id:t.id,name:t.name,status:'skipped',reason:run.reason,scanned:run.inventory.posts.length});run.index++;run.inventory=run.index<run.targets.length?newInventory(run.targets[run.index].id):null;run.status=run.inventory?'paused':'partial';run.reason='건너뛴 블로그는 완료로 처리하지 않아요.';
}
export function restoreRosterRun(data,roster){
  if(data?.version!==2||!Array.isArray(data.targets)||!Array.isArray(data.posts)||data.posts.length>SCOPED_MAX_POSTS||!Number.isInteger(data.index)||data.index<0||data.index>data.targets.length)throw Error('지원하지 않는 명단 수집 파일이에요.');
  const targets=rosterRows({rows:data.targets});for(const t of targets)if(!roster.some(r=>r.id===t.id))throw Error('현재 CSV에 없는 블로그가 포함되어 있어요.');
  const scope=checkScope(data.scope),run=newRosterRun(targets,scope);run.index=data.index;const seen=new Set();
  run.posts=data.posts.map(p=>{
    const url=allowedSource(p.url,targets),blogId=new URL(url).pathname.split('/')[1];if(seen.has(url))throw Error('중복 링크가 있어요.');seen.add(url);
    const clean={url,logNo:new URL(url).pathname.split('/')[2],blogId,blogger:targets.find(t=>t.id===blogId).name,title:String(p.title||'').slice(0,1000),date:dateOnly(p.date),dateLabel:String(p.dateLabel||'').slice(0,80),categoryNo:String(p.categoryNo||'').slice(0,20),observedAt:String(p.observedAt||'')};
    if(!Number.isFinite(Date.parse(clean.observedAt))||!publicationDecision(clean,scope,clean.observedAt).ok)throw Error('기간 밖이거나 작성일을 확인할 수 없는 링크가 있어요.');return clean;
  });
  run.summaries=Array.isArray(data.summaries)?data.summaries.slice(0,run.index).map(s=>({id:String(s.id),name:String(s.name||''),status:s.status==='complete'?'complete':'partial',scanned:Number(s.scanned)||0})):[];
  run.inventory=run.index<targets.length?restoreInventory(data.inventory):null;
  if(run.inventory&&run.inventory.blogId!==targets[run.index].id)throw Error('재개할 블로그 아이디가 일치하지 않아요.');
  run.status=run.inventory?'paused':'partial';run.reason=run.inventory?'마지막 체크포인트부터 이어서 검사할 수 있어요.':'불러온 결과예요. 전체 완료 여부는 다시 수집해 확인할 수 있어요.';return run;
}
export function scopedCsv(run){
  const safe=v=>'"'+String(v??'').replace(/^[=+@\-\t\r]/,"'$&").replaceAll('"','""')+'"';
  return '\ufeff'+[['블로거명','블로그아이디','게시글URL','제목','게시일표시','확인된게시일','수집시각','대상시작일','대상종료일'],...run.posts.map(p=>[p.blogger,p.blogId,p.url,p.title,p.dateLabel,p.date,p.observedAt,run.scope.from,run.scope.to])].map(r=>r.map(safe).join(',')).join('\r\n');
}
