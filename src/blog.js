export const BLOG_PAGE_SIZE=30, BLOG_MAX_PAGES=2000, BLOG_MAX_POSTS=20000;
export const BLOG_AGENT='MATEATRecipeLinkCollector/1.0';
export function blogIdFrom(value){
  let id=String(value||'').trim();
  if(/^https?:\/\//i.test(id)){
    const u=new URL(id);
    if(!['blog.naver.com','m.blog.naver.com'].includes(u.hostname)||u.username||u.password||u.port)throw Error('네이버 블로그 주소를 입력해 주세요.');
    id=u.searchParams.get('blogId')||u.pathname.split('/').filter(Boolean)[0]||'';
  }
  if(!/^[a-zA-Z0-9_-]{2,50}$/.test(id))throw Error('블로그 주소 또는 아이디를 확인해 주세요.');
  return id.toLowerCase();
}
// The public list contains JavaScript-style \' escapes in pagingHtml. Parse data,
// never evaluate the response. Preserve escaped backslashes and JSON escapes.
export function parseListJson(text){
  let clean='';
  for(let i=0;i<text.length;i++){
    if(text[i]==='\\'&&i+1<text.length){const next=text[++i];clean+=next==="'"?"'":'\\'+next;}
    else clean+=text[i];
  }
  return JSON.parse(clean);
}
export function parseBlogPage(text,blogId,page){
  const id=blogIdFrom(blogId), data=parseListJson(text);
  if(data.resultCode!=='S'||!Array.isArray(data.postList))throw Error('공개 목록 응답을 읽지 못했어요. 접근 제한이나 목록 변경을 확인해 주세요.');
  const total=Number(data.totalCount),size=Number(data.countPerPage);
  if(!Number.isSafeInteger(total)||total<0||!Number.isInteger(size)||size<1||size>100||data.postList.length>size)throw Error('공개 목록의 글 수 형식이 달라졌어요.');
  let skipped=0;const posts=[],seen=new Set();
  for(const row of data.postList){
    if(!/^\d{1,20}$/.test(String(row.logNo))||String(row.openType)!=='2'||Number(row.isPostBlocked)||Number(row.isBlockTmpForced)||Number(row.isPostNotOpen)){skipped++;continue;}
    const logNo=BigInt(row.logNo).toString();if(seen.has(logNo))continue;seen.add(logNo);
    let title=String(row.encodedTitle||row.title||'');
    try{title=decodeURIComponent(title.replaceAll('+',' '));}catch{throw Error('글 제목 인코딩을 읽지 못했어요.');}
    // These remain plain text; clients must use textContent, never innerHTML.
    title=title.replaceAll('&quot;','"').replaceAll('&#39;',"'").replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&').slice(0,1000);
    const dateLabel=String(row.addDate||'').slice(0,80),m=dateLabel.match(/^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\./);
    const date=m?`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`:null;
    posts.push({url:`https://blog.naver.com/${id}/${logNo}`,logNo,title,date,dateLabel,categoryNo:String(row.categoryNo||'').slice(0,20)});
  }
  return {blogId:id,page,total,pageSize:size,rawCount:data.postList.length,skipped,posts};
}
export function robotsAllows(text,path,agent=BLOG_AGENT){
  const groups=[];let group=null,startedRules=false;
  for(const line of text.split(/\r?\n/)){
    const m=line.split('#')[0].trim().match(/^([^:]+):\s*(.*)$/);if(!m)continue;
    const key=m[1].toLowerCase(),value=m[2].trim();
    if(key==='user-agent'){if(!group||startedRules){group={agents:[],rules:[]};groups.push(group);startedRules=false;}group.agents.push(value.toLowerCase());}
    else if(group&&['allow','disallow'].includes(key)){startedRules=true;if(value)group.rules.push({allow:key==='allow',path:value});}
  }
  const lower=agent.toLowerCase(),specific=groups.filter(g=>g.agents.some(a=>a!=='*'&&lower.startsWith(a)));
  const chosen=specific.length?specific:groups.filter(g=>g.agents.includes('*'));
  const rules=chosen.flatMap(g=>g.rules).filter(r=>path.startsWith(r.path)).sort((a,b)=>b.path.length-a.path.length||Number(b.allow)-Number(a.allow));
  return !rules.length||rules[0].allow;
}
export function newInventory(blogId){return {version:1,blogId:blogIdFrom(blogId),posts:[],nextPage:1,total:null,firstTotal:null,skipped:0,countChanged:false,status:'paused',reason:'',startedAt:new Date().toISOString(),updatedAt:null};}
export function mergeBlogPage(state,page){
  if(state.blogId!==page.blogId||state.nextPage!==page.page)throw Error('다른 블로그 또는 페이지 응답이에요.');
  const seen=new Set(state.posts.map(p=>p.url));const fresh=page.posts.filter(p=>!seen.has(p.url));
  if(state.posts.length+fresh.length>BLOG_MAX_POSTS)throw Error('한 블로그의 보관 한도 20,000개에 도달했어요. 현재 링크를 저장해 주세요.');
  const recheckedEnd=page.page*page.pageSize>=page.total&&state.posts.length===page.total;
  if(page.posts.length&&!fresh.length&&!recheckedEnd)throw Error('같은 페이지가 반복되어 멈췄어요. 현재 목록을 저장하고 다시 확인해 주세요.');
  if(state.firstTotal===null)state.firstTotal=page.total;
  if(state.total!==null&&state.total!==page.total)state.countChanged=true;
  state.total=page.total;state.posts.push(...fresh);state.skipped+=page.skipped;state.nextPage++;state.updatedAt=new Date().toISOString();state.reason='';
  if(page.page*page.pageSize>=page.total||page.rawCount===0){
    state.status=state.posts.length===page.total&&!state.countChanged&&!state.skipped?'complete':'partial';
    state.reason=state.status==='complete'?'공개 목록 끝까지 확인했어요.':`목록 끝에 도달했지만 표시된 전체 수와 수집 수가 다르거나 수집 중 목록이 바뀌었어요. 처음부터 다시 확인할 수 있어요.`;
  }else if(state.nextPage>BLOG_MAX_PAGES){state.status='partial';state.reason='페이지 한도에 도달했어요. 전체 수집으로 표시하지 않아요.';}
  else state.status='collecting';
  return state;
}
export function restoreInventory(data){
  if(data?.version!==1||!Array.isArray(data.posts)||data.posts.length>BLOG_MAX_POSTS)throw Error('지원하지 않는 링크 목록 파일이에요.');
  const state=newInventory(data.blogId),seen=new Set();
  for(const p of data.posts){
    if(!p||!/^\d{1,20}$/.test(String(p.logNo)))throw Error('글 번호를 확인해 주세요.');
    const url=`https://blog.naver.com/${state.blogId}/${BigInt(p.logNo)}`;
    if(url!==p.url||seen.has(url))throw Error('중복되거나 다른 블로그의 링크가 포함되어 있어요.');seen.add(url);
    state.posts.push({url,logNo:String(p.logNo),title:String(p.title||'').slice(0,1000),date:/^\d{4}-\d{2}-\d{2}$/.test(p.date||'')?p.date:null,dateLabel:String(p.dateLabel||'').slice(0,80),categoryNo:String(p.categoryNo||'').slice(0,20)});
  }
  if(!Number.isInteger(data.nextPage)||data.nextPage<1||data.nextPage>BLOG_MAX_PAGES+1)throw Error('다음 페이지 번호를 확인해 주세요.');
  state.nextPage=data.nextPage;state.total=Number.isSafeInteger(data.total)&&data.total>=0?data.total:null;state.firstTotal=Number.isSafeInteger(data.firstTotal)&&data.firstTotal>=0?data.firstTotal:state.total;
  // Naver clamps a page beyond the end back to its last page. Replay that last
  // page on a complete checkpoint rather than asking for a nonexistent page.
  if(state.total!==null&&state.posts.length===state.total)state.nextPage=Math.min(state.nextPage,Math.max(1,Math.ceil(state.total/BLOG_PAGE_SIZE)));
  state.skipped=Number.isSafeInteger(data.skipped)&&data.skipped>=0?data.skipped:0;state.countChanged=!!data.countChanged;
  state.startedAt=String(data.startedAt||state.startedAt).slice(0,40);state.updatedAt=String(data.updatedAt||'').slice(0,40);
  // Imported coverage is unverified until revisited; do not trust a file's label.
  state.status='paused';state.reason='보관된 목록이에요. 이어서 공개 목록을 확인하세요.';return state;
}
export function inventoryCsv(posts){
  const cell=value=>'"'+String(value??'').replace(/^[=+@\-\t\r]/,"'$&").replaceAll('"','""')+'"';
  return '\ufeff'+[['블로그 글 주소','제목','게시일 표시','카테고리 번호'],...posts.map(p=>[p.url,p.title,p.dateLabel,p.categoryNo])].map(row=>row.map(cell).join(',')).join('\r\n');
}
