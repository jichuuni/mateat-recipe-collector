import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=(await readFile(new URL('../miwork/public/collector.js',import.meta.url),'utf8')).split('\n').filter(line=>!line.startsWith('import ')).join('\n');
const html=await readFile(new URL('../miwork/public/index.html',import.meta.url),'utf8');
const review=await readFile(new URL('../miwork/public/review.html',import.meta.url),'utf8');
const flush=()=>new Promise(r=>setImmediate(r));
async function setup(){
 const nodes=new Map(),requests=[],files=[];class Element{constructor(){this.textContent='';this.children=[];this.value='';this.options=[{},{}];}append(...x){this.children.push(...x);}replaceChildren(...x){this.children=x;}click(){}remove(){}}
 const get=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};get('teamMode').value='extract';get('teamFilter').value='all';
 const rows=[{blog_id:'alpha',name:'요리 블로그',assignee:null,status:'not_started',stored_posts:0,extracted_posts:0,held_posts:0},{blog_id:'beta',name:'<img src=x onerror=alert(1)>',assignee:'민석',mine:false,status:'partial',stored_posts:3,extracted_posts:2,held_posts:1}];
 const context=vm.createContext({installLiveProgress:()=>{},document:{getElementById:get,createElement:()=>new Element(),body:new Element(),hidden:false},location:{assign:()=>{}},localStorage:{getItem:()=>null,setItem:()=>{}},setInterval:()=>{},setTimeout:()=>{},URLSearchParams,Blob,URL:{createObjectURL:b=>{files.push(b);return 'blob:test';},revokeObjectURL:()=>{}},console,fetch:async(path,options)=>{requests.push({path,body:options?.body?JSON.parse(options.body):undefined});let data;if(path.includes('/logs')){const q=new globalThis.URL(path,'https://test').searchParams;if(!q.get('section'))data={sections:['jobs','model_calls'],until:'2026-12-01T00:00:00Z'};else if(q.get('section')==='jobs'&&!q.get('after'))data={rows:[{job_id:'one'}],has_more:true,next_cursor:'next'};else data={rows:q.get('section')==='jobs'?[{job_id:'two'}]:[],has_more:false};}else if(path==='/roster.json')data={rows:[{id:'alpha',name:'요리 블로그'},{id:'beta',name:'다른 블로그'}]};else if(path.endsWith('/config'))data={scope:{from:'2026-04-01',to:'2026-09-30'},worker_enabled:true,live_enabled:true,model_ready:true,max_parallel_jobs:1};else if(path.includes('/team?'))data={records:rows,scope:{from:'2026-04-01',to:'2026-09-30'},mode:'extract'};else if(path.endsWith('/team/assignment'))data={ok:true};else if(path.endsWith('/totals'))data={source_posts:100,extracted_posts:70,recipes:90,extraction_queued:2,extraction_running:1,followup_state:'waiting'};else if(path.endsWith('/usage'))data={};else data={runs:[]};return {ok:true,status:200,json:async()=>data};}});
 await vm.runInContext("(async()=>{\n"+source+"\nglobalThis.downloadTest=async()=>{active=\"test-run\";await downloadLogs();};\n})()",context);await flush();return {context,get,requests,files};
}
test('현황에서 담당자 검색·상태 필터를 적용하고 이름을 HTML로 실행하지 않는다',async()=>{
 const {get}=await setup();assert.equal(get('teamRows').children.length,2);assert.equal(get('teamRows').children[1].children[0].textContent,'<img src=x onerror=alert(1)>');get('teamSearch').value='민석';get('teamSearch').oninput();assert.equal(get('teamRows').children.length,1);get('teamFilter').value='not_started';get('teamFilter').onchange();assert.equal(get('teamRows').children.length,0);
});
test('대상 선택과 담당 배정은 행의 블로그 ID·현재 작업 이름으로 요청한다',async()=>{
 const {get,requests}=await setup();get('assignee').value='지춘';get('assignee').oninput();const actions=get('teamRows').children[0].children[6];actions.children[0].onclick();assert.equal(get('target').value,'alpha');assert.equal(get('mode').value,'extract');await actions.children[1].onclick();const r=requests.find(r=>r.path.endsWith('/team/assignment'));assert.equal(r.body.blog_id,'alpha');assert.equal(r.body.assignee_label,'지춘');assert.equal(r.body.action,'claim');assert.equal(get('teamRows').children[1].children[6].children[1].disabled,true);
});
test('담당자 이름이 없으면 시작 요청을 보내지 않고 수동 검토는 선택 메뉴로 남긴다',async()=>{
 const {get,requests}=await setup();get('target').value='alpha';get('mode').value='extract';await get('create').onclick();assert.match(get('message').textContent,/작업 이름/);assert.ok(!requests.some(r=>r.path==='/api/runs'&&r.body));assert.ok(html.includes('원문 저장과 레시피 추출은 별개'));assert.match(review,/<details><summary>선택: 수동 판단 기록<\/summary>/);assert.ok(!review.includes('검토 대기</option>'));
});

test('로그 내려받기는 마지막 페이지까지 합친 뒤에만 완료 파일을 만든다',async()=>{
 const {context,get,files}=await setup();await context.downloadTest();assert.equal(files.length,1);const data=JSON.parse(await files[0].text());assert.equal(data.complete,true);assert.equal(data.records.jobs.length,2);assert.match(get('downloadStatus').textContent,/파일을 저장/);
});

test('총계는 원문·추출 완료 글·레시피를 구분하고 종료 후 보충 예약을 표시한다',async()=>{const {get}=await setup();assert.equal(get('totalSource').textContent,'100');assert.equal(get('totalExtracted').textContent,'70');assert.equal(get('totalRecipes').textContent,'90');assert.match(get('totalStatus').textContent,/수집 종료 후/);});
