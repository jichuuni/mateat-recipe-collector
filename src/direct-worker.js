import {COLLECTOR_DEFAULT_MODEL,supportedCollectorModel} from './models.js';
import {blogIdFrom,parseBlogPage,robotsAllows,BLOG_AGENT,BLOG_MAX_PAGES,BLOG_PAGE_SIZE} from './blog.js';
import {rosterRows,allowedSource,assertExtractSource,sourceScope} from './scope.js';
import {verifiedUser,authRoute} from './auth.js';
const PRIVATE={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{...PRIVATE,'Content-Type':'application/json;charset=utf-8'}});
export function modelConfig(env){
  try{const base=new URL(env.MINIAPP_LLM_BASE_URL);if(base.protocol!=='https:'||base.username||base.password||base.port||base.search||base.hash||!base.hostname.endsWith('.miwork.ai')||!env.MINIAPP_LLM_API_KEY||!supportedCollectorModel(env.MINIAPP_LLM_MODEL||COLLECTOR_DEFAULT_MODEL))return null;return {url:base.href.replace(/\/$/,'')+'/chat/completions',key:env.MINIAPP_LLM_API_KEY,model:env.MINIAPP_LLM_MODEL||COLLECTOR_DEFAULT_MODEL};}catch{return null;}
}
export function createHandler(assets,net=fetch,env={}){
  let robotsCache=null;
  let roster=[];try{roster=rosterRows(JSON.parse(assets['/roster.json']?.body||'null'));}catch{}
  async function bounded(r,limit){
    if(!r.ok)throw Error(`외부 서버 요청 실패 (${r.status}). 자동 재시도하지 않았어요.`);
    const reader=r.body?.getReader();if(!reader)throw Error('서버 응답이 비어 있어요.');let size=0;const chunks=[];
    for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>limit){await reader.cancel();throw Error('응답이 너무 커서 멈췄어요.');}chunks.push(part.value);}
    return new Blob(chunks).text();
  }
  async function naver(path,signal,limit=2000000){return bounded(await net('https://blog.naver.com'+path,{headers:{'User-Agent':BLOG_AGENT,'Accept':'text/html,application/json,text/plain'},redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])}),limit);}
  async function permitted(path,signal){
    if(!robotsCache||Date.now()-robotsCache.at>300000)robotsCache={text:await naver('/robots.txt',signal,100000),at:Date.now()};
    if(!robotsAllows(robotsCache.text,path))throw Error('네이버의 접근 허용 규칙에 따라 요청을 멈췄어요.');
  }
  return async request=>{
    const url=new URL(request.url),path=url.pathname;
    if(path==='/healthz')return response({ok:true});
    if(request.headers.get('Origin')&&request.headers.get('Origin')!==url.origin||request.headers.get('Sec-Fetch-Site')==='cross-site')return response({error:'앱 화면에서 실행해 주세요.'},403);
    if(Number(request.headers.get('Content-Length')||0)>500000)return response({error:'요청이 너무 커요.'},413);
    if(path.startsWith('/api/auth/'))return authRoute(request,env,net);
    const publicPath=path==='/login'?'/login.html':path;
    if(['/login.html','/auth.js','/styles.css'].includes(publicPath)&&request.method==='GET')return asset(publicPath);
    const auth=await verifiedUser(request,env,net);
    if(!auth.user){if(path==='/')return new Response(null,{status:302,headers:{Location:'/login',...PRIVATE}});return response({error:auth.error},auth.status);}
    if(request.method==='GET'&&assets[path])return asset(path);
    if(path==='/api/config'&&request.method==='GET')return response({user:auth.user,ai_ready:Boolean(modelConfig(env)),collector:'direct_public_naver',database_project:'abcdefghijklmnopqrst'});
    if(path==='/api/blog/posts'){
      if(request.method!=='GET')return response({error:'GET 요청이 필요해요.'},405);
      let blogId,page;try{blogId=blogIdFrom(url.searchParams.get('blogId'));const raw=url.searchParams.get('page');if(!/^\d+$/.test(raw||''))throw Error();page=Number(raw);if(page<1||page>BLOG_MAX_PAGES)throw Error();}catch{return response({error:'블로그 아이디와 페이지 번호를 확인해 주세요.'},400);}
      if(!roster.some(r=>r.id===blogId))return response({error:'CSV 명단에 없는 블로그는 수집할 수 없어요.'},403);
      try{await permitted('/PostTitleListAsync.naver',request.signal);const query=new URLSearchParams({blogId,currentPage:String(page),categoryNo:'0',parentCategoryNo:'0',countPerPage:String(BLOG_PAGE_SIZE)});return response(parseBlogPage(await naver('/PostTitleListAsync.naver?'+query,request.signal),blogId,page));}catch(e){return response({error:e.message},e.message.includes('접근 허용')?403:502);}
    }
    if(path==='/api/post'&&request.method==='GET'){
      let target;try{target=allowedSource(url.searchParams.get('url')||'',roster);}catch(e){return response({error:e.message},400);}
      try{await permitted('/PostView.naver',request.signal);const [,blogId,logNo]=new URL(target).pathname.split('/');const query=new URLSearchParams({blogId,logNo,redirect:'Dlog',widgetTypeCall:'true',noTrackingCode:'true',directAccess:'false'});return new Response(await naver('/PostView.naver?'+query,request.signal,4000000),{headers:{...PRIVATE,'Content-Type':'text/html;charset=utf-8','Content-Security-Policy':"default-src 'none'; sandbox"}});}catch(e){return response({error:e.message},502);}
    }
    if(path==='/api/extract'&&request.method==='POST'){
      let value;try{const reader=request.body?.getReader();if(!reader)throw Error();let size=0;const chunks=[];for(;;){const p=await reader.read();if(p.done)break;size+=p.value.length;if(size>500000){await reader.cancel();return response({error:'요청이 너무 커요.'},413);}chunks.push(p.value);}value=JSON.parse(await new Blob(chunks).text());if(typeof value.prompt!=='string'||!value.prompt.trim()||value.prompt.length>400000)throw Error('추출 입력을 확인해 주세요.');assertExtractSource(value.source_url,value.published_date,roster,sourceScope());}catch(e){return response({error:e.message||'입력 형식을 확인해 주세요.'},400);}
      const model=modelConfig(env);if(!model)return response({error:'이 도구 전용 MiWork 모델 설정이 필요해요. 다른 수집 도구의 API는 사용하지 않았어요.'},503);
      try{const r=await net(model.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+model.key},body:JSON.stringify({model:model.model,stream:false,messages:[{role:'user',content:value.prompt}]}),redirect:'error',signal:AbortSignal.any([request.signal,AbortSignal.timeout(240000)])});const data=JSON.parse(await bounded(r,3000000));const choice=data.choices?.[0];if(typeof choice?.message?.content!=='string'||choice.finish_reason!=='stop')return response({error:'AI 응답이 중단되었거나 형식이 달라 결과를 저장하지 않았어요.'},502);return new Response(choice.message.content+'\0stop',{headers:{...PRIVATE,'Content-Type':'text/plain;charset=utf-8'}});}catch{return response({error:'전용 MiWork 모델 요청을 완료하지 못했어요. 자동 재호출하지 않았어요.'},502);}
    }
    return response({error:'지원하지 않는 경로예요.'},404);
  };
  function asset(path){const a=assets[path];if(!a)return response({error:'페이지를 찾을 수 없어요.'},404);return new Response(a.body,{headers:{...PRIVATE,'Content-Type':a.type,'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'"}});}
}
