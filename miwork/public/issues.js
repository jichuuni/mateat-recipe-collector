const $=id=>document.getElementById(id),node=(tag,text)=>{const n=document.createElement(tag);n.textContent=text;return n;};
const names={hold:'사전 보류',exclude:'사전 제외',invalid:'출력 형식 오류',failed:'처리 실패'};
const errors={MODEL_HTTP_ERROR:'AI 서버가 오류 응답을 반환했어요.',MODEL_RESPONSE_UNCERTAIN:'AI 응답을 끝까지 확인하지 못했어요. 비용이 발생했을 수 있어요.',AI_RESULT_UNCERTAIN:'작업 중단으로 AI 결과를 확인하지 못했어요.',EXTRACTION_FAILED:'AI 응답 처리 또는 레시피 저장 단계에서 실패했어요.',MODEL_ACCESS_OR_LIMIT:'모델 접근 권한 또는 사용 한도를 확인해야 해요.',MODEL_FORMAT_UNSUPPORTED:'AI 서버가 요청한 JSON 출력 모드를 지원하지 않아요.'};
let page=1,busy=false;
async function api(path){const r=await fetch('/api/runs/issues'+path);if(r.status===401){location.assign('/login');throw Error('다시 로그인해 주세요.');}const data=await r.json();if(!r.ok)throw Error(data.error||'기록을 불러오지 못했어요.');return data;}
const json=value=>JSON.stringify(value,null,2);
function links(row,record){
 if(/^https:\/\/blog\.naver\.com\/[a-zA-Z0-9_.-]+\/\d+\/?$/.test(record.source_url||'')){const a=node('a','블로그 원문 열기');a.href=record.source_url;a.target='_blank';a.rel='noopener noreferrer';row.append(a);}
 if(record.post_id){const a=node('a','원문·추출 상세');a.href='/review'+'?run='+encodeURIComponent(record.run_id)+'&post='+encodeURIComponent(record.post_id);row.append(a);}
}
function card(record){
 const box=node('article','');box.className='panel issue-card';
 box.append(node('h2',record.title||'제목 미확보 · '+(record.source_url||'게시글 확인 필요')));
 box.append(node('p',`${names[record.category]} · ${record.blogger_name||record.author||record.author_handle||'작성자 미확인'} · 작성일 ${record.published_date||'미확인'}`));
 const filter=record.result?.source_filter;
 box.append(node('p',record.category==='failed'?(errors[record.error_code]||'수집 또는 추출 과정에서 실패했어요.')+' '+(record.error_code||''):record.category==='invalid'?'AI 응답이 JSON 또는 레시피 형식 검사를 통과하지 못했어요. 아래에서 구체적인 검증 사유를 확인하세요.':(filter?.label||'사전 필터 판정')+' · '+(filter?.reason||'사유 상세 참고')));
 for(const e of (filter?.evidence||[]).slice(0,8))box.append(node('blockquote',e.matched_text||e.text||json(e)));
 const action=node('div','');action.className='issue-links';links(action,record);box.append(action);
 box.append(node('small',`담당 ${record.assignee||'미기록'} · ${record.mode==='inspect'?'원문 전용':'AI 추출'} · 기록 시각 ${new Date(record.updated_at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})} · 작업 ${record.run_id}`));
 const button=node('button','사유·AI 응답 상세 보기'),content=node('div','');button.type='button';button.className='button secondary';
 button.onclick=async()=>{button.disabled=true;try{const data=await api('/'+encodeURIComponent(record.job_id));content.replaceChildren();
  for(const e of data.extractions){content.append(node('h3','형식 검증 사유'));for(const reason of e.validation_errors||[])content.append(node('p',reason));content.append(node('p',`모델 ${e.model} · 추출 규칙 ${e.prompt_version}`));const disclosure=node('details','');disclosure.append(node('summary','AI가 반환한 원응답 보기'),node('pre',json(e.response)));content.append(disclosure);}
  if(record.category==='invalid'&&!data.extractions.length)content.append(node('p','이 작업에 연결된 오류 응답을 찾지 못했어요. 원문·추출 상세 또는 작업 로그를 확인하세요.'));
  if(data.calls.length){content.append(node('h3','AI 요청 기록'));for(const call of data.calls)content.append(node('p',`요청 ${call.requested_model} · 응답 ${call.response_model||'미확인'} · 상태 ${call.status} · HTTP ${call.http_status??'미확인'} · ${call.error_code||''}`));}
  const disclosure=node('details','');disclosure.append(node('summary','판정·작업 기록 JSON'),node('pre',json(data.record)));content.append(disclosure);button.hidden=true;
 }catch(e){content.textContent=e.message;button.disabled=false;}};
 box.append(button,content);return box;
}
async function load(){if(busy)return;busy=true;for(const id of ['search','category','query','previous','next'])$(id).disabled=true;try{
 const q=new URLSearchParams({category:$('category').value,q:$('query').value.trim(),page:String(page)}),data=await api('?'+q);
 $('counts').textContent=['hold','exclude','invalid','failed'].map(k=>`${names[k]} ${data.counts[k]||0}건`).join(' · ');
 $('records').replaceChildren(...data.records.map(card));$('message').textContent=data.records.length?'원문 링크 또는 사유 상세를 열어 확인하세요.':'이 계정·검색 조건에 해당하는 기록이 없어요.';
 $('pageInfo').textContent=`${page}페이지 · 최대 50건씩`;if(!data.records.length&&page>1)$('message').textContent='현재 페이지에 기록이 없어요. 이전 페이지 또는 검색·새로고침을 눌러 주세요.';
 $('previous').disabled=page<=1;$('next').disabled=!data.has_more;
 }catch(e){$('message').textContent=e.message;}finally{busy=false;$('search').disabled=false;$('category').disabled=false;$('query').disabled=false;}}
function reset(){if(busy)return;page=1;load();}
$('search').onclick=reset;$('category').onchange=reset;$('query').onkeydown=e=>{if(e.key==='Enter')reset();};
$('previous').onclick=()=>{if(!busy&&page>1){page--;load();}};$('next').onclick=()=>{if(!busy){page++;load();}};
load();
