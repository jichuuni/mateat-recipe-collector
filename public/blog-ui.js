import {newRosterRun,mergeRosterPage,restoreRosterRun,skipRosterBlog,scopedCsv,sourceScope} from '/scope.js';
export async function initBlogCollection({enqueue,getJobs,notice,roster,namespace}){
  const $=id=>document.getElementById(id),PAGE=50;
  let state=null,busy=false,stop=false,abort=null,viewPage=1,selected=new Set(),saved=true,storageWarning=false;
  const database=new Promise((resolve,reject)=>{const r=indexedDB.open('mateat-roster-auth-v1.'+namespace,1);r.onupgradeneeded=()=>r.result.createObjectStore('work');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('다른 탭의 저장 작업을 확인해 주세요.'));});
  database.catch(()=>{});
  async function persist(){if(!state)return;try{const db=await database;await new Promise((resolve,reject)=>{const tx=db.transaction('work','readwrite');tx.objectStore('work').put(structuredClone(state),'current');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});saved=true;}catch{saved=false;if(!storageWarning){storageWarning=true;notice('링크 작업을 브라우저에 보관하지 못했어요. 링크 작업 JSON을 저장해 주세요.');}}}
  const filtered=()=>{const q=$('blogKeyword').value.trim().toLocaleLowerCase();return state?.posts.filter(p=>!q||p.title.toLocaleLowerCase().includes(q)||p.blogger.toLocaleLowerCase().includes(q))||[];};
  function download(name,text,type){const a=document.createElement('a'),url=URL.createObjectURL(new Blob([text],{type}));a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),3000);}
  function render(){
    $('blogTarget').disabled=busy;$('blogStop').disabled=!busy;$('blogStart').disabled=busy;
    $('blogStart').textContent=state&&['paused','error'].includes(state.status)?'명단 수집 이어서 하기':'명단의 글 링크 수집';
    $('blogInventory').hidden=!state?.posts.length;$('blogBackup').disabled=!state;$('blogReset').disabled=!state||busy;$('blogSkip').disabled=busy||!state?.inventory;
    const scope=state?.scope||sourceScope();$('scopeInfo').textContent=`게시글 작성일: ${scope.from} ~ ${scope.to} (한국 시간, 양 끝 날짜 포함)`;
    $('blogProgress').max=state?.targets.length||1;$('blogProgress').value=state?.index||0;
    if(!state){$('blogStatus').textContent='명단 전체 또는 블로거 한 명을 선택해 시작하세요.';return;}
    const labels={collecting:'수집 중 · 탭을 열어 두세요',paused:'일시 정지',error:'수집 중단',complete:'명단 검사 완료',partial:'일부 검사 · 전체 확인 필요'};
    const current=state.targets[state.index],inv=state.inventory;
    $('blogStatus').textContent=`${labels[state.status]} · 블로거 ${state.index}/${state.targets.length}명 검사 종료 · 기간 내 고유 링크 ${state.posts.length.toLocaleString()}개\n${current?`현재 ${current.name} (${current.id}) · ${inv.nextPage-1}페이지 확인 · 공개 목록 ${inv.total??'확인 중'}개`:''}\n${state.reason||''}${saved?'':' · 브라우저 저장 실패, JSON으로 보관하세요.'}`;
    const all=filtered(),max=Math.max(1,Math.ceil(all.length/PAGE));viewPage=Math.min(viewPage,max);const queued=new Set(getJobs().map(j=>j.url));
    $('blogSelection').textContent=`조건에 맞는 글 ${state.posts.length.toLocaleString()}개 · 검색 ${all.length.toLocaleString()}개 · 선택 ${selected.size.toLocaleString()}개 · 추출 목록 여유 ${100-getJobs().length}개`;
    $('blogEnqueue').disabled=!selected.size||getJobs().length>=100;$('blogPosts').replaceChildren();
    for(const p of all.slice((viewPage-1)*PAGE,viewPage*PAGE)){
      const row=document.createElement('article');row.className='blog-post';const label=document.createElement('label');label.className='blog-check';const check=document.createElement('input');check.type='checkbox';check.checked=selected.has(p.url);check.disabled=queued.has(p.url);check.setAttribute('aria-label',p.title+' 선택');check.onchange=()=>{check.checked?selected.add(p.url):selected.delete(p.url);render();};label.append(check);
      const text=document.createElement('div'),link=document.createElement('a');link.href=p.url;link.target='_blank';link.rel='noopener noreferrer';link.textContent=p.title||p.logNo;const meta=document.createElement('small');meta.textContent=`${p.blogger} · ${p.dateLabel||p.date||'게시일 미확인'} · ${queued.has(p.url)?'추출 목록에 있음':p.url}`;text.append(link,meta);row.append(label,text);$('blogPosts').append(row);
    }
    $('blogPage').textContent=`${viewPage} / ${max} 쪽`;$('blogPrev').disabled=viewPage===1;$('blogNext').disabled=viewPage===max;
  }
  function targets(){const value=$('blogTarget').value;return value==='*'?roster:value==='__saved'?state.targets:roster.filter(r=>r.id===value);}
  async function collect(reset=false){
    if(busy)return;
    try{
      const chosen=targets();
      if(!state||reset||chosen.map(r=>r.id).join()!==state.targets.map(r=>r.id).join()){
        if(state?.posts.length&&!confirm('현재 링크 작업을 바꿀까요? 보관하려면 취소한 뒤 링크 작업 JSON을 저장하세요.'))return;
        state=newRosterRun(chosen);selected.clear();viewPage=1;
      }else if(!state.inventory){notice('검사를 마친 작업이에요. 새 글을 포함하려면 처음부터 다시 수집하세요.');return;}
      busy=true;stop=false;state.status='collecting';state.reason='';await persist();render();
      while(!stop&&state.status==='collecting'){
        abort=new AbortController();const res=await fetch(`/api/blog/posts?blogId=${encodeURIComponent(state.inventory.blogId)}&page=${state.inventory.nextPage}`,{signal:abort.signal});const data=await res.json();if(!res.ok)throw Error(data.error||'목록을 가져오지 못했어요.');
        mergeRosterPage(state,data);await persist();render();
        if(state.status==='collecting'&&!stop)await new Promise(resolve=>setTimeout(resolve,1100));
      }
      if(stop&&state.status==='collecting'){state.status='paused';state.reason='현재 블로거의 다음 페이지부터 이어서 검사할 수 있어요.';}
    }catch(e){if(state){state.status=e.name==='AbortError'?'paused':'error';state.reason=e.name==='AbortError'?'멈췄어요. 마지막 체크포인트부터 재개할 수 있어요.':e.message;}else notice(e.message);}
    finally{busy=false;abort=null;await persist();render();}
  }
  $('rosterInfo').textContent=`수정한 CSV의 블로거 ${roster.length}명만 대상으로 합니다. 닉네임 대신 고유 블로그 아이디로 확인해요. 명단에 없는 주소는 직접 입력해도 추출되지 않습니다.`;
  $('blogTarget').replaceChildren();for(const r of [{id:'*',name:`명단 전체 ${roster.length}명`},...roster]){const o=document.createElement('option');o.value=r.id;o.textContent=r.id==='*'?r.name:`${r.name} (${r.id})`;$('blogTarget').append(o);}
  $('blogStart').onclick=()=>collect();$('blogReset').onclick=()=>collect(true);$('blogStop').onclick=()=>{stop=true;abort?.abort();};
  $('blogSkip').onclick=async()=>{if(busy||!state?.inventory)return;skipRosterBlog(state);await persist();render();};
  $('blogKeyword').oninput=()=>{viewPage=1;render();};$('blogSelect').onclick=()=>{const queued=new Set(getJobs().map(j=>j.url));filtered().forEach(p=>{if(!queued.has(p.url))selected.add(p.url);});render();};$('blogDeselect').onclick=()=>{selected.clear();render();};$('blogPrev').onclick=()=>{viewPage--;render();};$('blogNext').onclick=()=>{viewPage++;render();};
  $('blogEnqueue').onclick=()=>{const queued=new Set(getJobs().map(j=>j.url)),urls=state.posts.filter(p=>selected.has(p.url)&&!queued.has(p.url)).slice(0,100-getJobs().length).map(p=>p.url);if(!urls.length)return notice('추가할 새 링크가 없거나 추출 목록이 가득 찼어요.');try{enqueue(urls);urls.forEach(u=>selected.delete(u));render();notice(`${urls.length}개를 추출 목록에 추가했어요. AI 추출은 아래에서 따로 시작하세요. 나머지 선택 ${selected.size}개는 유지했어요.`);}catch(e){notice(e.message);}};
  const filename=()=>`mateat_roster_${state.scope.from}_${state.scope.to}_${state.status==='complete'?'checked':'partial'}_${state.posts.length}`;
  $('blogTxt').onclick=()=>download(filename()+'_links.txt',state.posts.map(p=>p.url).join('\n')+'\n','text/plain;charset=utf-8');$('blogCsv').onclick=()=>download(filename()+'_posts.csv',scopedCsv(state),'text/csv;charset=utf-8');$('blogBackup').onclick=()=>download(filename()+'_work.json',JSON.stringify(state,null,2),'application/json');
  function selectSaved(){if(![...$('blogTarget').options].some(o=>o.value==='__saved')){const o=document.createElement('option');o.value='__saved';o.textContent='불러온 작업의 블로거';$('blogTarget').append(o);}$('blogTarget').value='__saved';}
  $('blogRestore').onchange=async()=>{const input=$('blogRestore'),file=input.files[0];if(!file)return;try{if(busy)throw Error('수집을 멈춘 뒤 불러와 주세요.');if(file.size>32000000)throw Error('링크 작업 파일은 32MB 이하여야 해요.');const imported=restoreRosterRun(JSON.parse(await file.text()),roster);if(state?.posts.length&&!confirm('현재 작업을 불러온 파일로 바꿀까요?'))return;state=imported;selectSaved();selected.clear();viewPage=1;await persist();render();notice('명단과 날짜를 검사한 작업만 불러왔어요.');}catch(e){notice(e.message);}finally{input.value='';}};
  window.addEventListener('beforeunload',e=>{if(busy){e.preventDefault();e.returnValue='';}});window.addEventListener('mateat-queue-change',render);
  try{const db=await database;const data=await new Promise((resolve,reject)=>{const r=db.transaction('work').objectStore('work').get('current');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});if(data){state=restoreRosterRun(data,roster);selectSaved();}}catch{notice('보관된 명단 작업을 읽지 못했어요. JSON을 불러오거나 새로 수집할 수 있어요.');}render();
}
