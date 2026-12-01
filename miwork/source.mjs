import {mkdtemp,writeFile,readFile,unlink,rmdir} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {canonicalUrl} from '../src/core.js';
import {BLOG_AGENT,BLOG_PAGE_SIZE,parseBlogPage,robotsAllows} from '../src/blog.js';
import {QueueError} from './store.mjs';
const exec=promisify(execFile);
export async function limitedText(response,limit,{allowHttpError=false}={}){
 if(!response.ok&&!allowHttpError)throw new QueueError(response.status===429?'SOURCE_RATE_LIMIT':response.status===403?'SOURCE_ACCESS_DENIED':'SOURCE_HTTP_ERROR','외부 서버 응답을 확인해 주세요.',502);
 const reader=response.body?.getReader();if(!reader)throw new QueueError('EMPTY_RESPONSE','응답이 비어 있어요.');
 let size=0;const chunks=[];for(;;){const p=await reader.read();if(p.done)break;size+=p.value.length;if(size>limit){await reader.cancel();throw new QueueError('SOURCE_TOO_LARGE','본문이 수집 한도를 넘었어요.');}chunks.push(p.value);}return new Blob(chunks).text();
}
export async function parsePostHtml(html,python='python'){
 const dir=await mkdtemp(join(tmpdir(),'mateat-collector-')),input=join(dir,'source.html'),output=join(dir,'post.json');
 try{await writeFile(input,html,{mode:0o600});await exec(python,[fileURLToPath(new URL('../scripts/parse-post.py',import.meta.url)),input,output],{windowsHide:true,timeout:15000,maxBuffer:200000});const post=JSON.parse(await readFile(output,'utf8'));if(!post.text?.trim())throw Error();return post;}
 catch{throw new QueueError('BODY_PARSE_FAILED','본문 영역과 작성일을 확인해 주세요.');}
 finally{await unlink(input).catch(()=>{});await unlink(output).catch(()=>{});await rmdir(dir).catch(()=>{});}
}
export class NaverSource{
 constructor({net=fetch,python='python'}={}){this.net=net;this.python=python;this.robots=null;}
 async text(path,signal,limit=2000000){return limitedText(await this.net('https://blog.naver.com'+path,{headers:{'User-Agent':BLOG_AGENT,Accept:'text/html,application/json,text/plain'},redirect:'error',signal:AbortSignal.any([signal||new AbortController().signal,AbortSignal.timeout(25000)])}),limit);}
 async allowed(path,signal){if(!this.robots||Date.now()-this.robots.at>300000)this.robots={at:Date.now(),text:await this.text('/robots.txt',signal,100000)};if(!robotsAllows(this.robots.text,path))throw new QueueError('SOURCE_POLICY_DENIED','사이트 접근 규칙에 따라 수집을 중단했어요.');}
 async list(id,page,signal){await this.allowed('/PostTitleListAsync.naver',signal);const q=new URLSearchParams({blogId:id,currentPage:String(page),categoryNo:'0',parentCategoryNo:'0',countPerPage:String(BLOG_PAGE_SIZE)});return parseBlogPage(await this.text('/PostTitleListAsync.naver?'+q,signal),id,page);}
 async post(url,signal){const [,blogId,logNo]=new URL(canonicalUrl(url)).pathname.split('/');await this.allowed('/PostView.naver',signal);return parsePostHtml(await this.text('/PostView.naver?'+new URLSearchParams({blogId,logNo,redirect:'Dlog',widgetTypeCall:'true',noTrackingCode:'true',directAccess:'false'}),signal,4000000),this.python);}
}
