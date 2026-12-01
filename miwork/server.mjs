import {workerConfig} from './worker-config.mjs';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {connectDatabase,checkSchema} from './database.mjs';
import {QueueStore} from './store.mjs';
import {NaverSource} from './source.mjs';
import {MiWorkModel} from './model.mjs';
import {Processor,startWorker} from './processor.mjs';
import {createMiworkHandler} from './http.mjs';
import {rosterRows} from '../src/scope.js';
import {mountedHandler} from './mount.mjs';
export async function loadAssets(){
 const files={'/':'public/index.html','/app.js':'public/app.js','/blog-ui.js':'public/blog-ui.js','/blog.js':'src/blog.js','/core.js':'src/core.js','/scope.js':'src/scope.js','/assessment.js':'src/assessment.js','/styles.css':'public/styles.css','/reference.json':'public/reference.json','/roster.json':'public/roster.json','/login.html':'public/login.html','/auth.js':'public/auth.js','/collector':'miwork/public/index.html','/collector.js':'miwork/public/collector.js','/review':'miwork/public/review.html','/review.js':'miwork/public/review.js','/review.css':'miwork/public/review.css','/issues':'miwork/public/issues.html','/issues.js':'miwork/public/issues.js','/live-progress.js':'miwork/public/live-progress.js'};
 const assets={};for(const [path,file]of Object.entries(files)){const ext=file.split('.').pop();assets[path]={body:await readFile(new URL('../'+file,import.meta.url),'utf8'),type:({'html':'text/html','js':'text/javascript','css':'text/css','json':'application/json'}[ext]||'text/plain')+';charset=utf-8'};}
 assets['/'].body=assets['/'].body.replace('<main>','<main><p><a href="/collector">서버 수집·진행 상황 열기</a></p>');return assets;
}
export function nodeServer(handler){return http.createServer(async(req,res)=>{
 try{const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>500000){res.writeHead(413);res.end();return;}chunks.push(chunk);}const host=req.headers.host||'localhost';if(!/^[a-z0-9.:[\]-]+$/i.test(host)){res.writeHead(400);res.end();return;}const body=Buffer.concat(chunks),request=new Request('http://'+host+req.url,{method:req.method,headers:req.headers,...(body.length?{body,duplex:'half'}:{})});
  // Managed reverse proxies supply the original public HTTPS host/protocol.
  const proto=req.headers['x-forwarded-proto']==='https'?'https':'http';const publicRequest=new Request(proto+'://'+host+req.url,request);
  const response=await handler(publicRequest);res.writeHead(response.status,Object.fromEntries(response.headers));if(response.body)for await(const part of response.body)res.write(part);res.end();
 }catch{if(!res.headersSent)res.writeHead(500);res.end('요청을 처리하지 못했어요.');}
 });}
export async function startServer(env=process.env){
 const settings=workerConfig(env),assets=await loadAssets(),roster=rosterRows(JSON.parse(assets['/roster.json'].body)),reference=JSON.parse(assets['/reference.json'].body),model=new MiWorkModel(env,reference);let db,store,worker;
 try{db=await connectDatabase(env);await checkSchema(db);store=new QueueStore(db,roster);}catch{console.error('collector_database_not_ready');await db?.close().catch(()=>{});db=null;}
 const handler=mountedHandler(createMiworkHandler({assets,env,store,model}),env.COLLECTOR_BASE_PATH||''),server=nodeServer(handler);const port=Number(env.PORT||3000),host=env.COLLECTOR_HOST||(env.NODE_ENV==='production'||env.MINIAPP_APP_ID?'0.0.0.0':'127.0.0.1');
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});
 if(store&&env.COLLECTOR_WORKER_ENABLED==='true'&&env.COLLECTOR_LIVE_COLLECTION_ENABLED==='true')worker=startWorker(new Processor(store,{source:new NaverSource({python:env.PYTHON_BIN||(process.platform==='win32'?'python':'python3')}),model,reference}),{...settings,onError:code=>console.error('collector_worker_error',code)});
 console.log('collector_readiness',JSON.stringify({
  database_ready:Boolean(store),
  database_project:env.COLLECTOR_DATABASE_PROJECT||'abcdefghijklmnopqrst',
  model_ready:model.ready,
  model:model.name,
  worker_enabled:Boolean(worker)
 }));
 return {server,db,store,model,worker,close:async()=>{worker?.stop();await worker?.done;await new Promise(resolve=>server.close(resolve));await db?.close();}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{process.loadEnvFile();}catch(e){if(e.code!=='ENOENT')throw e;}
 const app=await startServer();console.log('Collector: http://127.0.0.1:'+app.server.address().port+'/collector');
 for(const name of ['SIGINT','SIGTERM'])process.once(name,()=>app.close().then(()=>process.exit(0)));
}
