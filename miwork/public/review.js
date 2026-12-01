const $=id=>document.getElementById(id),node=(tag,text)=>{const n=document.createElement(tag);n.textContent=text;return n;};
const names={approved:'승인',held:'보류',excluded:'제외',needs_review:'추출 저장 · 미승인',disclosed:'공개 문구 확인',suspected:'의심 신호',not_found:'표시 미발견',unknown:'미확인',declared:'사용 공개',recipe:'레시피',mixed:'혼합',complete:'처리 완료',partial:'일부 확인 필요',running:'처리 중',queued:'대기',paused:'정지',failed:'실패'};
const label=x=>names[x]||x||'미확인',json=x=>JSON.stringify(x,null,2),message=e=>{$('message').textContent=e instanceof Error?e.message:e;};
let run=null,post=null,data=null,page=1,generation=0;
async function api(path,body){const r=await fetch('/api/runs'+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(r.status===401){location.assign('/login');throw Error('다시 로그인해 주세요.');}const d=await r.json();if(!r.ok)throw Error(d.error||'요청을 처리하지 못했어요.');return d;}
function list(parent,title,items){parent.append(node('h4',title));const ul=node('ul','');for(const item of items)ul.append(node('li',item));if(!items.length)ul.append(node('li','원문에서 확인되지 않았어요.'));parent.append(ul);}
function recipeEvidence(box,row){
 const r=row.original_record,p=r.extraction_provenance||{},review=r.extraction_review;
 box.append(node('p',`추출 요청 모델: ${p.requested_model||p.model||'미기록'} · 응답 모델: ${p.response_model||'미기록'} · 추출 규칙: ${p.prompt_version||'미기록'}`));
 if(!review)return;
 box.append(node('h4','원문 대조 확인'),node('p',`미확인 ${review.pending_count}개 · ${review.approval_blocked?'확인 전에는 최종 승인할 수 없어요.':'기록된 확인 항목을 처리했어요. 최종 승인은 별도예요.'}`));
 for(const issue of review.issues){const card=node('div','');card.className='issue';card.append(node('p',`${issue.status==='resolved'?'확인 완료':'확인 필요'} · ${issue.explanation}`));
  for(const e of issue.evidence||[])card.append(node('blockquote',e.text));
  if(issue.resolution)card.append(node('p','확인 사유: '+issue.resolution.note));
  else if(issue.can_confirm){const form=node('form',''),label=node('label','원문과 아래 추출 내용을 대조한 사유'),note=node('textarea',''),checkLabel=node('label',''),check=node('input',''),button=node('button','이 항목 확인 기록');
   note.required=true;note.maxLength=1500;note.rows=2;note.setAttribute('aria-label','확인 사유');label.append(note);check.type='checkbox';check.required=true;checkLabel.className='check';checkLabel.append(check,node('span','원문과 추출된 값·조리 순서가 일치하는지 확인했어요.'));button.type='submit';form.append(label,checkLabel,button);
   form.onsubmit=async event=>{event.preventDefault();const selectedRun=run,selectedPost=post;button.disabled=true;try{await api(`/${selectedRun}/posts/${encodeURIComponent(selectedPost)}/recipe-review`,{version:data.assessment.review_version,body_hash:data.snapshot.body_hash,recipe_id:row.recipe_id,fingerprint:review.fingerprint,issue_id:issue.id,note:note.value,confirmed:check.checked});if(run===selectedRun&&post===selectedPost){await open(selectedPost);message('이 항목의 확인 사유를 저장했어요. 최종 승인은 별도예요.');}}catch(e){message(e);}finally{button.disabled=false;}};card.append(form);
  }else card.append(node('p','이 항목은 확인 체크만으로 해제할 수 없어요. 추출 내용 보완 또는 재추출이 필요해요.'));
  box.append(card);
 }
 list(box,'원문 계량 기준',[...review.measurements.standards.map(s=>`1${s.unit} = ${s.volume_ml}mL · ${s.evidence.text}`),...(review.measurements.unit_labels||[]).map(s=>`1${s.unit} = ${s.label} · 용량 미표기, mL 변환 안 함`)]);
 if(review.measurements.ready)list(box,'원문 기준 단위 변환 미리보기',review.measurements.converted_ingredients.map(x=>`${x.ingredient} ${x.amount_raw} → ${Number(x.volume_ml.toFixed(4))}mL`));
 else box.append(node('p','계량 기준이 없거나 확인 전이므로 단위 변환을 제공하지 않아요.'));
 const seconds=m=>Number((m*60).toFixed(3));
 if(review.timing.groups.length&&!review.timing.ready)box.append(node('p','미확인 시간 항목이 있어 타이머 후보 사용을 보류했어요.'));
 list(box,'확인된 타이머 후보',review.timing.timers.map(t=>`${t.label} · ${t.minutes_min===t.minutes_max?seconds(t.minutes_min)+'초':seconds(t.minutes_min)+'~'+seconds(t.minutes_max)+'초'} · ${t.kind==='total'?'작업 전체':t.kind==='segment'?'세부 구간':'독립 구간'}`));
 box.append(node('p','전체 시간과 세부 시간은 합산하지 않아요. 이 화면은 수집 자료 검토용이며 요리 앱 타이머에 자동 반영하지 않아요.'));
}
function render(d){
 data=d;const a=d.assessment,s=d.snapshot;$('detail').hidden=false;$('title').textContent=s?.title||d.recipes[0]?.recipe_name||'게시물';
 $('metadata').textContent=`${d.source.author||d.source.author_handle} · ${d.source.published_date||'날짜 미확인'} · ${label(a.content_type)} · ${label(a.review_status)} · 검토 버전 ${a.review_version}`;
 const link=new URL(d.source.source_url);$('original').href=link.protocol==='https:'&&link.hostname==='blog.naver.com'?link.href:'#';
 $('source').textContent=s?.text||'수집한 본문이 없어요.';$('coverage').textContent=`수집 방식 ${s?.collection_method||'미확인'} · 이미지 ${s?.image_count??'미확인'}개 · 이미지 검사 ${s?.image_ocr?'실행됨':'미실행'}${s?.truncated?' · 긴 본문은 60,000자까지 표시':''}`;
 const filter=a.evidence?.pre_extraction_filter,decision=filter?.effective_decision||filter?.decision;
 $('sourceFilter').textContent=filter?filter.override?'사람이 직접 조리 레시피로 확인해 추출을 허용했어요.':filter.label:'사전 필터 기록이 없어요.';
 $('filterEvidence').textContent=filter?[(filter.evidence||[]).length?'제목·본문에서 발견한 표현:':'판단할 조리 근거가 부족해요.',...(filter.evidence||[]).map(e=>`${e.location==='title'?'제목':'본문'}: ${e.matched_text}`),'이미지 내용은 이 검사에 포함하지 않았어요.',...(filter.override?['사람 확인 사유: '+filter.override.note]:[])].join('\n'):'';
 $('releaseFilter').hidden=!filter||decision==='allow'||a.review_status==='approved';$('filterNote').value='';$('filterConfirmed').checked=false;
 const latest=d.extractions[0],matching=d.recipes.length>0&&d.recipes.every(x=>x.original_record.extraction_provenance?.body_hash===s?.body_hash);
 const valid=latest?.status==='valid'&&latest.body_hash===s?.body_hash&&matching;
 $('validation').textContent=valid?'최신 원문에 대한 형식 검증을 통과했어요. 내용의 정확성은 직접 대조해 주세요.':latest?.status==='invalid'?'최근 AI 응답의 형식 검증이 실패했어요. 아래 레시피는 이전에 저장한 자료이며 최신 원문 기준 승인 대상이 아니에요.':'최신 원문과 레시피의 일치 여부를 확인하지 못했어요. 유효한 추출이 있어야 승인할 수 있어요.';
 $('status').querySelector('option[value="approved"]').disabled=!valid||d.recipes.some(r=>r.original_record.extraction_review?.approval_blocked);
 $('recipes').replaceChildren();for(const row of d.recipes){const r=row.original_record,box=node('div','');box.className='recipe';box.append(node('h4',r.recipe_name||row.recipe_name),node('p',r.recipe_summary||''));
  box.append(node('p',`분량 ${r.servings?.raw||'미확인'} · 소요 시간 ${r.time?.raw||(r.time?.total_minutes!=null?r.time.total_minutes+'분':'미확인')}`));
  recipeEvidence(box,row);
  list(box,'재료',(r.ingredients||[]).map(x=>`${x.name} · ${x.amount_raw||'분량 미확인'}`));
  list(box,'조리 순서',(r.steps||[]).map(x=>`${x.order}. ${x.text}`));list(box,'후숙·보관·문맥 확인 메모',(r.extraction_review?.reference_notes||r.reference_notes||[]).map(n=>`${n.kind==='ripening'?'후숙':n.kind==='storage'?'보관':'문맥 확인 필요'} · ${n.text} · 조리·타이머 사용 제외`));list(box,'조리 도구',(r.cooking_tools||[]).map(x=>[x.name,x.spec].filter(Boolean).join(' · ')));$('recipes').append(box);
 }if(!d.recipes.length)$('recipes').append(node('p','저장된 레시피가 없어요. 원문 수집만 했거나 추출 검증이 필요할 수 있어요.'));
 $('json').textContent=json(d.recipes.map(x=>x.original_record));$('assessment').textContent=`광고·제휴: ${label(a.sponsorship_status)} · AI 공개: ${label(a.ai_disclosure_status)}`;
 $('evidence').textContent=json({reason_codes:a.reason_codes,evidence:a.evidence,collection_checks:a.collection_checks,usage_permission:a.usage_permission});$('blogger').textContent=json(d.blogger);$('extractions').textContent=json(d.extractions);
 $('status').value=a.review_status;$('note').value='';$('confirmed').checked=false;$('history').replaceChildren();for(const h of d.history)$('history').append(node('p',`${h.created_at} · ${label(h.previous_status)} → ${label(h.new_status)} · ${h.note}`));if(!d.history.length)$('history').append(node('p','아직 기록이 없어요.'));
}
async function open(id){const ticket=++generation,targetRun=run;message('게시물을 불러오는 중이에요.');try{const d=await api(`/${targetRun}/posts/${encodeURIComponent(id)}`);if(ticket!==generation)return;post=id;render(d);for(const b of $('posts').children)b.setAttribute('aria-pressed',String(b.dataset.post===id));history.replaceState(null,'', '?run='+encodeURIComponent(targetRun)+'&post='+encodeURIComponent(id));message('');}catch(e){if(ticket===generation)message(e);}}
async function usage(){const u=await api('/'+run+'/usage');$('usage').textContent=`이 작업의 AI 요청 ${u.attempts}회 · 토큰 확인 ${u.measured_calls}회 / 미확인 ${u.missing_usage_calls}회 · 과거 미기록 요청 ${u.legacy_untracked_attempts}회 · 입력 ${u.prompt_tokens??'미확인'} / 출력 ${u.completion_tokens??'미확인'} 토큰 · 추정 비용 ${u.estimated_cost_usd===null?'미확인':'$'+u.estimated_cost_usd} (학교 청구 내역과 다를 수 있어요)`;}
async function posts(append=false){const selected=run,p=page,r=await api('/'+selected+'/results?page='+p);if(selected!==run)return;if(!append)$('posts').replaceChildren();for(const item of r.records){const b=node('button',`${item.author||'작성자 미확인'} · ${item.published_date} · ${label(item.review_status)}`);b.type='button';b.dataset.post=item.post_id;b.setAttribute('aria-pressed',String(post===item.post_id));b.onclick=()=>open(item.post_id);$('posts').append(b);}$('more').hidden=!r.has_more;if(!r.records.length&&!append)$('posts').append(node('p','이 작업에서 저장된 게시물이 없어요.'));}
async function choose(){generation++;post=null;data=null;page=1;run=$('run').value;$('detail').hidden=true;await Promise.all([posts(),usage()]);}
$('run').onchange=()=>choose().catch(message);$('more').onclick=()=>{page++;posts(true).catch(e=>{page--;message(e);});};
$('refresh').onclick=async()=>{try{await posts();await usage();if(post)await open(post);}catch(e){message(e);}};
$('releaseFilter').onsubmit=async e=>{e.preventDefault();if(!data||!post)return;const selectedRun=run,selectedPost=post;$('filterReleaseButton').disabled=true;try{await api(`/${selectedRun}/posts/${encodeURIComponent(selectedPost)}/source-filter`,{version:data.assessment.review_version,body_hash:data.snapshot.body_hash,note:$('filterNote').value,confirmed:$('filterConfirmed').checked});if(run===selectedRun&&post===selectedPost){await open(selectedPost);await posts();message('직접 조리 확인 기록을 저장하고 AI 추출을 요청했어요. 최종 승인은 아직 하지 않았어요.');}}catch(error){message(error);}finally{$('filterReleaseButton').disabled=false;}};
$('decision').onsubmit=async e=>{e.preventDefault();if(!data||!post)return;const selectedRun=run,selectedPost=post;$('save').disabled=true;try{await api(`/${selectedRun}/posts/${encodeURIComponent(selectedPost)}/review`,{status:$('status').value,version:data.assessment.review_version,note:$('note').value,confirmed:$('confirmed').checked});if(run===selectedRun&&post===selectedPost){await open(selectedPost);await posts();message('검토 판단과 사유를 저장했어요.');}}catch(error){message(error);}finally{$('save').disabled=false;}};
try{const q=new URLSearchParams(location.search),initialRun=q.get('run'),initialPost=q.get('post'),r=await api('');for(const item of r.runs){const o=node('option',`${item.date_from} ~ ${item.date_to} · ${label(item.status)} · ${new Date(item.created_at).toLocaleString('ko-KR')}`);o.value=item.run_id;$('run').append(o);}if(r.runs.length){if(r.runs.some(x=>x.run_id===initialRun))$('run').value=initialRun;await choose();if(initialPost)await open(initialPost);}else message('먼저 수집 작업을 시작해 주세요.');}catch(e){message(e);}
