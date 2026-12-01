import {parseLinks,canonicalUrl,normalizeRecords,parseModelResponse,inspect,buildPrompt,buildSql,safeFilename,restoreJobs} from '/core.js';
import {initBlogCollection} from '/blog-ui.js';
import {rosterRows,allowedSource,assertExtractSource} from '/scope.js';
import {assessPost,applyAssessment,assessmentSummary} from '/assessment.js';
const $=id=>document.getElementById(id);let STORAGE='mateat.batch.auth.v1',userId='';
let aiReady=false;
let jobs=[], reference, roster=[], running=false, pauseRequested=false, controller=null, selected=null, filter='all', storageFailed=false;
const labels={queued:'대기',fetching:'글 수집 중',extracting:'AI 추출 중',review:'검토 대기',approved:'승인 완료',failed:'실패'};
const notice=text=>{$('notice').textContent=text;};
function save(){try{localStorage.setItem(STORAGE,JSON.stringify({version:1,name:$('submitter').value,jobs}));}catch{if(!storageFailed){storageFailed=true;notice('브라우저 저장공간이 부족해요. 작업 JSON을 저장해 결과를 보관하세요.');}}window.dispatchEvent(new Event('mateat-queue-change'));}
function validateJob(job){if(job.post){job.assessment=assessPost(job.post,job.url,roster);if(Array.isArray(job.records))job.records=applyAssessment(job.records,job.assessment);}const r=inspect(job.records,job.url,reference.fields);try{const date=assertExtractSource(job.url,job.post?.published_date,roster);for(const rec of job.records||[])if(rec?.source?.published_date!==date)r.errors.push('JSON의 작성일은 수집한 원문 작성일과 같아야 해요.');}catch(e){r.errors.push(e.message);}job.errors=r.errors;job.warnings=r.warnings;return r;}
function node(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;}
function render(){
  const counts={queued:0,review:0,approved:0,failed:0};jobs.forEach(j=>{if(j.status in counts)counts[j.status]++;});
  $('total').textContent=jobs.length;$('pending').textContent=counts.queued;$('reviewCount').textContent=counts.review;$('approvedCount').textContent=counts.approved;$('failedCount').textContent=counts.failed;
  const completed=counts.review+counts.approved+counts.failed;$('progress').max=jobs.length||1;$('progress').value=completed;
  $('progressLabel').textContent=running?`${completed} / ${jobs.length}개 처리 · 탭을 열어 두세요`:jobs.length?`${completed} / ${jobs.length}개 처리`:'링크를 추가해 주세요';
  $('collectOnly').disabled=running||!counts.queued||!reference;$('start').disabled=running||!counts.queued||!reference||!aiReady;$('start').textContent=completed?'남은 글 계속하기':'순서대로 시작';$('pause').disabled=!running||pauseRequested;$('cancel').disabled=!running;
  const approved=jobs.filter(j=>j.approved&&!j.dirty&&j.status==='approved');$('export').disabled=!approved.length;
  $('exportSummary').textContent=approved.length?`글 ${approved.length}개 · 레시피 ${approved.reduce((n,j)=>n+j.records.length,0)}개를 저장할 수 있어요.`:'검토 승인한 글이 아직 없어요.';
  const box=$('jobs');box.replaceChildren();
  const visible=jobs.filter(j=>filter==='all'||j.status===filter);
  if(!visible.length){const n=node('div','empty');n.append(node('div','empty-symbol','＋'),node('h3','',jobs.length?'이 상태의 글이 없어요':'다음 레시피를 기다리고 있어요'),node('p','',jobs.length?'다른 필터를 선택해 주세요.':'글 주소를 넣고 목록에 추가하세요.'));box.append(n);}
  visible.forEach(job=>{
    const card=node('article','job'),top=node('div','job-top'),text=node('div');
    text.append(node('span','job-title',(Array.isArray(job.records)?job.records.map(r=>r?.recipe_name||'수정 필요').join(' · '):null)||`글 ${jobs.indexOf(job)+1}`),node('span','job-url',job.url));
    top.append(text,node('span',`status ${job.status}`,labels[job.status]));card.append(top);
    if(job.error||job.note)card.append(node('p','job-note',job.error||job.note));
    if(job.warnings?.length)card.append(node('p','job-note',`확인할 내용 ${job.warnings.length}개${job.errors?.length?` · 수정 필요 ${job.errors.length}개`:''}`));
    const actions=node('div','job-actions');
    if(job.post){const b=node('button','',job.approved?'승인 내용 보기':'검토하기');b.onclick=()=>openReview(job);actions.append(b);}
    if(job.assessment)card.append(node('p','job-note',assessmentSummary(job.assessment)));
    if(job.status==='failed'){const b=node('button','','이 글만 재시도');b.disabled=running;b.onclick=()=>{job.status='queued';job.error='';job.note='재시도 대기 · 시작을 누르면 새 요청을 보내요.';job.approved=false;save();render();};actions.append(b);}
    if(job.approved){const b=node('button','','승인 해제');b.onclick=()=>{job.approved=false;job.status='review';save();render();if(selected===job.id)openReview(job);};actions.append(b);}
    card.append(actions);box.append(card);
  });
}
async function request(path,init={}){
  let res;
  try{res=await fetch('/api'+path,{...init,signal:controller.signal,headers:{...(init.headers||{})}});}catch(e){if(e.name==='AbortError')throw e;throw new Error('연결이 끊겼어요. 자동 재호출하지 않았어요.');}
  if(!res.ok){const b=await res.json().catch(()=>({}));const e=new Error(b.error||`요청 실패 (${res.status})`);e.auth=res.status===401||res.status===403;if(res.status===401)notice('로그인이 만료됐어요. 작업을 저장한 뒤 다시 로그인해 주세요.');throw e;}return res;
}
async function delay(ms){await new Promise((resolve,reject)=>{const signal=controller.signal;if(signal.aborted)return reject(new DOMException('중단','AbortError'));const abort=()=>{clearTimeout(timer);reject(new DOMException('중단','AbortError'));};const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);signal.addEventListener('abort',abort,{once:true});});}
function fallbackPost(html){
  const doc=new DOMParser().parseFromString(html,'text/html');
  const pick=selectors=>{for(const s of selectors.split(',')){const v=doc.querySelector(s.trim())?.textContent.trim();if(v)return v;}return null;};
  const body=doc.querySelector('.se-main-container, .se_component_wrap, .post-view, #postViewArea');if(!body)throw new Error('원문 본문 영역을 찾지 못했어요.');
  const bannerNodes=[...body.querySelectorAll('.se-shopping-connect-line-banner')],previous=body.previousElementSibling;
  if(previous?.matches('.se-line-banner'))bannerNodes.push(...previous.querySelectorAll('.se-shopping-connect-line-banner'));
  const visible=n=>{for(let p=n;p;p=p.parentElement){if(p.matches('script,style,iframe,nav,footer,aside,button,[hidden],[aria-hidden="true"]')||/(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(p.getAttribute('style')||''))return false;}return true;};
  const disclosures=[...new Set(bannerNodes.filter(visible).map(n=>n.textContent.replace(/\s+/g,' ').trim().slice(0,2000)).filter(Boolean))].slice(0,5);
  const image_count=body.querySelectorAll('img').length;
  body.querySelectorAll('script,style,iframe,nav,footer,aside,button,.se-image,.se-imageStrip,.se-imageGroup,.se-video,.se-oglink,.se-sticker').forEach(n=>n.remove());
  const components=[...body.querySelectorAll('.se-text-paragraph,tr')];let text=components.length?components.map(n=>n.textContent.trim()).join('\n'):body.textContent.trim();
  if(disclosures.length)text='[게시물 공개 문구]\n'+disclosures.join('\n')+'\n\n[본문]\n'+text;
  const comments=pick('em#commentCount,#floating_bottom_commentCount');
  return {text,image_count,collection_method:'static_post_text_v2',author:pick('a.link.pcol2,.writer_info .nick,.nick'),published_date:doc.querySelector('meta[property="article:published_time"]')?.content||pick('.se_publishDate,._postAddDate,.post_date'),likes:null,comments:comments&&/^[\d,]+$/.test(comments)?Number(comments.replaceAll(',','')):null};
}
async function collect(job){return fallbackPost(await(await request('/post?url='+encodeURIComponent(job.url))).text());}
async function run(useAI=true){
  if(running)return;
  if(useAI&&!aiReady)return notice('전용 MiWork 모델 설정 후 AI 추출을 사용할 수 있어요. 원문·검사만 수집할 수 있어요.');
  if(!$('submitter').value.trim())return notice('제출자 이름을 입력해 주세요.');
  running=true;pauseRequested=false;notice('수집을 시작했어요. 글을 하나씩 처리합니다.');
  while(!pauseRequested){
    const job=jobs.find(j=>j.status==='queued');if(!job)break;
    controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),420000);
    job.status='fetching';job.approved=false;job.error='';job.note='원문과 작성자·공감·댓글을 수집하고 있어요.';render();save();
    try{
      allowedSource(job.url,roster);
      const post=await collect(job);if(post.text.length>60000)throw new Error('본문이 60,000자를 넘어 추출하지 않았어요.');
      job.post=post;assertExtractSource(job.url,post.published_date,roster);
      job.assessment=assessPost(post,job.url,roster);save();
      if(!useAI){job.records=null;job.status='review';job.note='원문·광고·AI 공개 문구 검사 완료. 레시피 AI 추출은 실행하지 않았어요.';continue;}
      job.post=post;job.status='extracting';job.note='AI가 재료와 조리 단계를 정리하고 있어요.';render();save();
      const res=await request('/extract',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:buildPrompt(post,job.url,reference),source_url:job.url,published_date:post.published_date})});
      const extracted=parseModelResponse(await res.text());
      const records=Array.isArray(extracted)&&extracted.length===0?[]:applyAssessment(normalizeRecords(extracted,post,job.url),job.assessment);
      job.records=records;job.status='review';job.dirty=false;job.note=`레시피 ${records.length}개 추출 완료 · 원문과 비교해 검토하세요.`;validateJob(job);
    }catch(e){job.status='failed';job.error=e.name==='AbortError'?'요청이 중단됐어요. 서버 작업이 계속될 수 있으므로 바로 반복 실행하지 마세요.':e.message;job.approved=false;if(e.auth){pauseRequested=true;notice('팀 암호를 확인해 주세요. 남은 글은 대기 상태로 유지했어요.');}}
    finally{clearTimeout(timeout);controller=null;save();render();}
  }
  running=false;render();save();if(!jobs.some(j=>j.status==='queued'))notice('목록 처리가 끝났어요. 검토하기에서 내용을 확인하고 승인해 주세요.');else notice('멈췄어요. 남은 글은 계속하기로 이어갈 수 있어요.');
}
function openReview(job){
  selected=job.id;$('reviewPanel').hidden=false;$('reviewTitle').textContent=Array.isArray(job.records)?job.records.map(r=>r?.recipe_name||'수정 필요').join(' · '):'레시피 형식을 수정해 주세요';$('sourceLink').href=job.url;$('sourceLink').textContent='네이버 원문 열기';$('sourceText').textContent=job.post?.text||'작업 파일에 원문이 없어요. 위 링크에서 확인해 주세요.';$('editor').value=JSON.stringify(job.records,null,2);$('confirmReview').checked=false;
  $('reviewInfo').textContent=`${job.post?.author||'작성자 미확인'} · 공감 ${job.post?.likes??'미확인'} · 댓글 ${job.post?.comments??'미확인'}`;
  validateJob(job);$('assessmentText').textContent=assessmentSummary(job.assessment)+'\n\n'+JSON.stringify(job.assessment,null,2);validation(job);$('reviewPanel').scrollIntoView({behavior:'smooth',block:'start'});
}
function validation(job){
  const box=$('validation');box.replaceChildren();
  if(job.errors.length)box.append(node('div','validation error','수정 필요\n'+job.errors.join('\n')));
  else box.append(node('div','validation ok','형식 검사 통과 · 내용이 원문과 맞는지 확인하세요.'));
  if(job.warnings.length)box.append(node('div','validation warn','확인할 내용\n'+job.warnings.join('\n')));
  $('approve').disabled=job.errors.length>0||job.dirty||!$('confirmReview').checked||job.approved;
}
function download(name,data,type){const blob=new Blob([data],{type});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),3000);}
$('add').onclick=()=>{
  try{const r=parseLinks($('links').value,jobs.map(j=>j.url));for(const u of r.urls)allowedSource(u,roster);const known=r.urls.filter(u=>reference.posts[u]);for(const url of r.urls){jobs.push({id:crypto.randomUUID(),url,status:reference.posts[url]?'failed':'queued',error:reference.posts[url]?`기준 목록에 이미 등록된 글이에요 (${reference.posts[url]}).`: '',records:null,post:null,approved:false,dirty:false,warnings:[],errors:[]});}
    $('links').value='';save();render();notice(`${r.urls.length}개 추가 · 중복 ${r.duplicates}개 제외${known.length?` · 기존 등록 ${known.length}개`:''}${r.rejected.length?'\n'+r.rejected.map(x=>`${x.line}줄: ${x.message}`).join('\n'):''}`);
  }catch(e){notice(e.message);}
};
$('start').onclick=()=>run(true);$('collectOnly').onclick=()=>run(false);$('logout').onclick=async()=>{if(running)return notice('수집을 먼저 멈춰 주세요.');await fetch('/api/auth/logout',{method:'POST'});location.assign('/login');};$('pause').onclick=()=>{pauseRequested=true;$('pause').disabled=true;notice('현재 글 처리를 마친 뒤 멈출게요.');};$('cancel').onclick=()=>{pauseRequested=true;controller?.abort();};
$('submitter').onchange=save;
document.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>{filter=b.dataset.filter;document.querySelectorAll('[data-filter]').forEach(x=>x.classList.toggle('active',x===b));render();});
$('editor').oninput=()=>{const job=jobs.find(j=>j.id===selected);if(!job)return;job.dirty=true;job.approved=false;job.status='review';$('confirmReview').checked=false;$('approve').disabled=true;save();render();};
$('validate').onclick=()=>{const job=jobs.find(j=>j.id===selected);if(!job)return;try{const rows=JSON.parse($('editor').value);job.records=rows;job.dirty=false;job.approved=false;job.status='review';validateJob(job);validation(job);save();render();}catch(e){$('validation').replaceChildren(node('div','validation error','JSON 문법을 확인해 주세요.'));$('approve').disabled=true;}};
$('confirmReview').onchange=()=>{const j=jobs.find(j=>j.id===selected);if(j)validation(j);};
$('approve').onclick=()=>{const job=jobs.find(j=>j.id===selected);if(!job||job.dirty||!$('confirmReview').checked||validateJob(job).errors.length)return;job.approved=true;job.status='approved';save();render();validation(job);notice('검토 승인했어요. 묶음 SQL에 포함됩니다.');};
$('closeReview').onclick=()=>{$('reviewPanel').hidden=true;selected=null;};
$('export').onclick=()=>{try{const rows=jobs.filter(j=>j.approved&&j.status==='approved');for(const job of rows)if(validateJob(job).errors.length)throw Error('수집 범위와 작성일을 다시 확인해 주세요.');const sql=buildSql(rows,$('submitter').value,reference.fields);download(`mateat_${safeFilename($('submitter').value)}_${new Date().toISOString().slice(0,10)}_${rows.length}posts.sql`,sql,'application/sql;charset=utf-8');notice(`검토 승인한 글 ${rows.length}개의 SQL을 저장했어요. DB에는 아직 등록되지 않았어요.`);}catch(e){notice(e.message);}};
$('backup').onclick=()=>{download('mateat_batch_work.json',JSON.stringify({version:1,name:$('submitter').value,jobs},null,2),'application/json');notice('작업 JSON을 저장했어요. 암호는 포함되지 않았어요.');};
$('assessmentExport').onclick=()=>{const rows=jobs.filter(j=>j.post).map(j=>{validateJob(j);return {source_url:j.url,published_date:j.post.published_date,assessment:j.assessment};});if(!rows.length)return notice('검사한 글이 아직 없어요.');download('mateat_post_assessments.json',JSON.stringify({version:1,records:rows},null,2),'application/json');notice('원문 전체와 암호를 제외한 게시물 검사 결과를 저장했어요. 검토 승인을 뜻하지 않아요.');};
$('restore').onchange=async()=>{const file=$('restore').files[0];if(!file)return;if(running){notice('진행 중에는 작업 파일을 불러올 수 없어요.');$('restore').value='';return;}try{if(file.size>8000000)throw new Error('작업 파일은 8MB 이하여야 해요.');const data=JSON.parse(await file.text());if(data.version!==1)throw new Error('지원하지 않는 작업 파일이에요.');const rows=restoreJobs(data.jobs);const current=new Set(jobs.map(j=>j.url));const fresh=rows.filter(j=>!current.has(j.url));if(jobs.length+fresh.length>100)throw new Error('최대 100개 글까지 불러올 수 있어요.');jobs.push(...fresh);if(!$('submitter').value)$('submitter').value=String(data.name||'').slice(0,30);save();render();notice('작업을 불러왔어요. 결과가 있는 글은 다시 검토해 주세요.');}catch(e){notice(e.message);}finally{$('restore').value='';}};
window.addEventListener('beforeunload',e=>{if(running){e.preventDefault();e.returnValue='';}});
try{const configResponse=await fetch('/api/config');if(configResponse.status===401){location.assign('/login');throw Error('로그인 필요');}if(!configResponse.ok)throw Error('연결 설정 미완료');const config=await configResponse.json();userId=config.user.id;STORAGE+='.'+userId;aiReady=config.ai_ready;$('connectionInfo').textContent=`독립 수집 · ${config.user.email} · 전용 AI ${aiReady?'설정됨':'미설정 (원문·검사 수집 가능)'}`;reference=await(await fetch('/reference.json')).json();roster=rosterRows(await(await fetch('/roster.json')).json());const data=JSON.parse(localStorage.getItem(STORAGE)||'null');if(data?.version===1){jobs=restoreJobs(data.jobs);$('submitter').value=String(data.name||'').slice(0,30);if(jobs.length)notice('보관된 작업을 불러왔어요. 이전 결과는 다시 검토하고, 대기 글은 계속 실행할 수 있어요.');}render();}
catch(e){notice('기준 자료 또는 저장된 작업을 읽지 못했어요. 새로고침하거나 작업 JSON을 확인해 주세요.');render();}
if(userId)await initBlogCollection({namespace:userId,getJobs:()=>jobs,notice,roster,enqueue:urls=>{if(!reference)throw Error('기준 자료를 불러온 뒤 추가해 주세요.');const parsed=parseLinks(urls.join('\n'),jobs.map(j=>j.url));for(const url of parsed.urls)allowedSource(url,roster);for(const url of parsed.urls)jobs.push({id:crypto.randomUUID(),url,status:reference.posts[url]?'failed':'queued',error:reference.posts[url]?`기준 목록에 이미 등록된 글이에요 (${reference.posts[url]}).`:'',records:null,post:null,approved:false,dirty:false,warnings:[],errors:[]});save();render();}});
