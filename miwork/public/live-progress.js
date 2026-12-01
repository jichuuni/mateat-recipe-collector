export function installLiveProgress({api,document:doc=document,setInterval:repeat=setInterval,now=()=>Date.now()}){
 const $=id=>doc.getElementById(id),node=(tag,text)=>{const n=doc.createElement(tag);n.textContent=text;return n;};let busy=false,lastSuccess=null;
 const time=v=>v?new Date(v).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour12:false}):'아직 없음';
 const states={queued:'대기',running:'진행 중',paused:'정지',complete:'완료',partial:'일부 확인 필요',failed:'실패'};
 async function refresh(){if(busy||doc.hidden)return;busy=true;const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),8000);try{
  const p=await api('/progress',undefined,controller.signal),live=p.active.filter(j=>j.lease_valid),expired=p.active.filter(j=>!j.lease_valid),source=live.filter(j=>j.kind!=='extract'),ai=live.filter(j=>j.kind==='extract');
  $('liveScope').textContent=`팀 자동 수집 · ${p.scope.from} ~ ${p.scope.to}`;
  $('liveSource').textContent=String(p.source_posts);$('liveExtracted').textContent=String(p.extracted_posts);$('liveRecipes').textContent=String(p.recipes);
  $('liveCoverage').textContent=`원문 확보 블로거 ${p.bloggers_with_source}/${p.roster_count}명 · 레시피 확보 블로거 ${p.bloggers_with_recipe}/${p.roster_count}명`;
  $('liveCoverageBar').max=p.roster_count||1;$('liveCoverageBar').value=p.bloggers_with_source;
  $('liveQueue').textContent=`목록 확인 ${p.list_pages_done??0}페이지 · 완료 작업 ${p.completed_jobs??0}건 · 원문·목록 처리 ${source.length}/1 · AI 처리 ${ai.length}/2 · 원문·목록 대기 ${p.source_queued} · AI 대기 ${p.ai_queued} · 형식 오류 ${p.invalid_outputs} · 처리 실패 ${p.failed_jobs}`;
  $('liveActive').replaceChildren();for(const j of p.active){const row=node('p',`${j.kind==='extract'?'AI 추출':j.kind==='list'?'블로그 목록':'원문 수집'} · ${j.blogger_name||j.blog_id||'블로거 확인 중'} · ${j.stage||''} · ${j.elapsed_seconds}초 경과${j.lease_valid?'':' · 실행 기록 만료 확인 필요'}`);if(j.title)row.append(node('small',j.title));if(j.run_id&&j.post_id){const a=node('a',' 원문·추출 상세');a.href='/review'+'?run='+encodeURIComponent(j.run_id)+'&post='+encodeURIComponent(j.post_id);row.append(a);}$('liveActive').append(row);}
  if(!p.active.length)$('liveActive').append(node('p',p.source_queued+p.ai_queued?'다음 작업 배정을 기다리는 중이에요.':'현재 실행 중인 요청이 없어요. 단계별 상태를 확인하세요.'));
  const grouped=new Map();for(const s of p.phases){const key=s.kind==='post_collection_followup'?s.label:'8~9월 원문 수집·AI 추출';if(!grouped.has(key))grouped.set(key,[]);grouped.get(key).push(`${states[s.status]||s.status} ${s.runs}건`);}
  $('livePhases').replaceChildren();for(const [label,parts]of grouped)$('livePhases').append(node('li',label+' · '+parts.join(' / ')));
  $('liveLastDone').textContent='최근 작업 완료: '+time(p.latest_completed_at);
  const lag=p.latest_completed_at?(new Date(p.checked_at)-new Date(p.latest_completed_at))/1000:null;
  $('liveState').textContent=expired.length?'만료된 실행 기록 확인 필요':live.length?(lag>300?'요청 처리 중 · 최근 5분간 완료 기록 없음':'처리 중'):p.source_queued+p.ai_queued?(lag>300?'대기 작업 있음 · 최근 5분간 완료 없음 · 진행 확인 필요':'다음 작업 대기'):p.phases.some(s=>s.status==='paused')?'일시정지된 작업 있음':p.phases.length&&p.phases.every(s=>['complete','partial','failed'].includes(s.status))?'단계 처리 종료 · 오류 여부 확인':'단계별 상태 확인';
  lastSuccess=now();$('liveUpdated').textContent=`2초마다 자동 갱신 · DB 확인 ${time(p.checked_at)}`;$('liveUpdated').className='';
 }catch(e){$('liveUpdated').textContent=`진행 현황 갱신 실패 · ${lastSuccess===null?'아직 성공한 조회 없음':`마지막 성공 ${time(lastSuccess)}`} · 잠시 후 자동 재시도`;$('liveUpdated').className='live-stale';}finally{clearTimeout(timeout);busy=false;}}
 $('liveRefresh').onclick=refresh;doc.addEventListener?.('visibilitychange',()=>{if(!doc.hidden)refresh();});globalThis.addEventListener?.('focus',refresh);repeat(refresh,2000);refresh();return {refresh};
}
