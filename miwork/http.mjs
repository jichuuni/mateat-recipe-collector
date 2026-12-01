import {teamProgress} from './progress.mjs';
import {workerConfig} from './worker-config.mjs';
import {collectionTotals} from './totals.mjs';
import {IssueStore} from './issues.mjs';
import {LogStore} from './logs.mjs';
import {TeamStore} from './team.mjs';
import {COLLECTOR_DEFAULT_MODEL} from '../src/models.js';
import {createHandler} from '../src/worker.js';
import {verifiedUser} from '../src/auth.js';
import {QueueError} from './store.mjs';
import {sourceScope,checkScope} from '../src/scope.js';
const headers={'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers});
const uuid=s=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s);
export function createMiworkHandler({assets,env,store,model,net=fetch}){
 const direct=createHandler(assets,net,{...env,MINIAPP_LLM_MODEL:env.COLLECTOR_AI_MODEL||COLLECTOR_DEFAULT_MODEL});
 return async request=>{
  const url=new URL(request.url),path=url.pathname;
  if(path==='/'&&request.method==='GET')return new Response(null,{status:302,headers:{Location:'/collector','Cache-Control':'no-store'}});
  // This reserved callback belongs to VibeHub edge routing, never to this app's auth implementation.
  if(path==='/_vibehub/access/callback')return reply({error:'학교 앱의 접속 경로 설정을 확인해 주세요.'},404);
  if(path==='/api/extract')return reply({error:'서버 수집 작업에서 AI 추출을 시작해 주세요.'},410);
  const screen=['/collector','/collector.js','/review','/review.js','/review.css','/issues','/issues.js','/live-progress.js'].includes(path);
  const publicPath=path==='/healthz'||path.startsWith('/api/auth/')||['/login','/login.html','/auth.js','/styles.css'].includes(path);
  if(publicPath)return direct(request);
  if(request.headers.get('Origin')&&request.headers.get('Origin')!==url.origin||request.headers.get('Sec-Fetch-Site')==='cross-site')return reply({error:'앱 화면에서 실행해 주세요.'},403);
  const auth=await verifiedUser(request,env,net);
  if(!auth.user){if(path==='/collector'||path==='/review'||path==='/issues')return new Response(null,{status:302,headers:{Location:'/login','Cache-Control':'no-store'}});return reply({error:auth.error},auth.status);}
  if(!store)return reply({error:'Supabase 작업 DB 연결이 필요해요.'},503);
  try{
   await store.member(auth.user);
  if(screen){
   if(request.method!=='GET')return reply({error:'GET 요청이 필요해요.'},405);
   const a=assets[path];return a?new Response(a.body,{headers:{...headers,'Content-Type':a.type,'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'"}}):reply({error:'화면을 준비하지 못했어요.'},503);
  }
   if(!path.startsWith('/api/runs'))return direct(request);
   if(path==='/api/runs/progress'&&request.method==='GET')return reply(await teamProgress(store,auth.user));
   if(path==='/api/runs/totals'&&request.method==='GET')return reply(await collectionTotals(store,auth.user));
   if(path==='/api/runs/config'&&request.method==='GET')return reply({scope:sourceScope(),model_ready:model.ready,model_name:model.name,worker_enabled:env.COLLECTOR_WORKER_ENABLED==='true',live_enabled:env.COLLECTOR_LIVE_COLLECTION_ENABLED==='true',database_mode:store.db.mode,worker_mode:workerConfig(env).mode,source_concurrency:1,ai_concurrency:workerConfig(env).mode==='split'?workerConfig(env).aiConcurrency:1,max_parallel_jobs:workerConfig(env).maxParallelJobs});
   if(path==='/api/runs'&&request.method==='GET')return reply({runs:await store.recent(auth.user)});
   if(path==='/api/runs/team'&&request.method==='GET')return reply(await new TeamStore(store).snapshot(auth.user,{mode:url.searchParams.get('mode')||'extract'}));
   if(path==='/api/runs/issues'&&request.method==='GET')return reply(await new IssueStore(store).list(auth.user,{category:url.searchParams.get('category')||'all',page:url.searchParams.get('page')||1,q:url.searchParams.get('q')||''}));
   if(/^\/api\/runs\/issues\/[^/]+$/.test(path)&&request.method==='GET')return reply(await new IssueStore(store).detail(auth.user,path.split('/').at(-1)));
   if(path==='/api/runs/usage'&&request.method==='GET')return reply(await store.usage(auth.user));
   let input={};
   if(request.method==='POST'){const reader=request.body?.getReader();if(!reader)throw new QueueError('BODY','입력값이 필요해요.');const chunks=[];let size=0;for(;;){const p=await reader.read();if(p.done)break;size+=p.value.length;if(size>250000){await reader.cancel();return reply({error:'입력 링크가 너무 많아요.'},413);}chunks.push(p.value);}try{input=JSON.parse(await new Blob(chunks).text());}catch{throw new QueueError('JSON','입력 형식을 확인해 주세요.');}}
   if(path==='/api/runs/team/assignment'&&request.method==='POST')return reply(await new TeamStore(store).assign(auth.user,input));
   if(path==='/api/runs'&&request.method==='POST'){
    if(!input.urls?.length&&(typeof input.assignee_label!=='string'||!input.assignee_label.trim()||input.assignee_label.trim().length>60))return reply({error:'블로거 전체 수집에는 담당자 이름(1~60자)이 필요해요.'},400);
    const allowedScope=sourceScope();
    let requestedScope;
    try{requestedScope=checkScope(input.scope||allowedScope);}catch{return reply({error:'작성일 범위를 확인해 주세요.'},400);}
    if(requestedScope.from<allowedScope.from||requestedScope.to>allowedScope.to)return reply({error:`새 수집은 ${allowedScope.from}~${allowedScope.to} 작성 글만 대상으로 해요.`},400);
    input.scope=requestedScope;
    if(env.COLLECTOR_LIVE_COLLECTION_ENABLED!=='true')return reply({error:'실제 수집 실행은 운영 설정을 확인한 뒤 활성화해 주세요.'},503);
    if(input.mode==='extract'&&!model.ready)return reply({error:'MiWork 모델 연결을 먼저 확인해 주세요.'},503);
    return reply({run_id:await store.create(auth.user,input)},201);
   }
   const parts=path.split('/').filter(Boolean),id=parts[2];if(!uuid(id))return reply({error:'작업 번호를 확인해 주세요.'},400);
   if(parts.length===3&&request.method==='GET')return reply(await store.status(id,auth.user));
   if(parts.length===4&&parts[3]==='logs'&&request.method==='GET')return reply(await new LogStore(store).exportPage(id,auth.user,{section:url.searchParams.get('section'),after:url.searchParams.get('after'),until:url.searchParams.get('until'),include_responses:url.searchParams.get('include_responses')==='true'}));
   if(parts.length===4&&parts[3]==='usage'&&request.method==='GET')return reply(await store.usage(auth.user,id));
   if(parts.length===5&&parts[3]==='posts'&&request.method==='GET')return reply(await store.reviewDetail(id,parts[4],auth.user));
   if(parts.length===6&&parts[3]==='posts'&&parts[5]==='source-filter'&&request.method==='POST'){if(env.COLLECTOR_LIVE_COLLECTION_ENABLED!=='true'||!model.ready)return reply({error:'수집 실행과 MiWork 모델 연결을 먼저 확인해 주세요.'},503);return reply(await store.releaseSourceFilter(id,parts[4],auth.user,input));}
   if(parts.length===6&&parts[3]==='posts'&&parts[5]==='review'&&request.method==='POST')return reply(await store.reviewDecision(id,parts[4],auth.user,input));
   if(parts.length===6&&parts[3]==='posts'&&parts[5]==='recipe-review'&&request.method==='POST')return reply(await store.confirmRecipeIssue(id,parts[4],auth.user,input));
   if(parts.length===4&&parts[3]==='results'&&request.method==='GET'){
    await store.own(id,auth.user);const page=Number(url.searchParams.get('page')||1);if(!Number.isInteger(page)||page<1||page>10000)throw new QueueError('PAGE','페이지 번호를 확인해 주세요.');
    const r=await store.db.query("select distinct p.post_id,p.source_url,p.author,p.published_date::text,(select count(*)::int from mateat_mock.recipes x where x.post_id=p.post_id) as recipe_count,a.content_type,a.sponsorship_status,a.ai_disclosure_status,a.review_status,a.evidence->'pre_extraction_filter' as source_filter from mateat_mock.collection_jobs j join mateat_mock.source_posts p on p.post_id=j.result->>'post_id' join mateat_mock.source_post_assessments a on a.post_id=p.post_id where j.run_id=$1 order by p.post_id limit 51 offset $2",[id,(page-1)*50]);return reply({records:r.rows.slice(0,50),page,has_more:r.rows.length>50});
   }
   if(parts.length===4&&['pause','resume'].includes(parts[3])&&request.method==='POST'){if(parts[3]==='resume'){const old=await store.own(id,auth.user),scope=sourceScope();if(old.config.kind!=='post_collection_followup'&&(String(old.date_from).slice(0,10)<scope.from||String(old.date_to).slice(0,10)>scope.to))throw new QueueError('SCOPE_CHANGED','현재 원문 수집은 8~9월만 진행해요. 이전 기간 작업은 이력으로 보관합니다.');}await store.control(id,auth.user,parts[3]);return reply({ok:true});}
   if(parts.length===6&&parts[3]==='jobs'&&uuid(parts[4])&&parts[5]==='retry'&&request.method==='POST'){await store.retry(id,parts[4],auth.user,input.ack_ai_retry===true);return reply({ok:true});}
   return reply({error:'작업 경로를 찾을 수 없어요.'},404);
  }catch(e){return reply({error:e instanceof QueueError?e.message:'작업 DB 처리에 실패했어요. 설정·연결 상태를 확인해 주세요.',code:e instanceof QueueError?e.code:'DATABASE_ERROR'},e instanceof QueueError?e.status:503);}
 };
}
