import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile(new URL('../miwork/public/issues.js',import.meta.url),'utf8');
test('확인 화면은 원문·상세·오류 응답을 안전한 텍스트로 표시하고 유형 변경 시 첫 페이지부터 조회한다',async()=>{
 const nodes=new Map(),requests=[];class Element{constructor(tag){this.tag=tag;this.children=[];this.value='';this.textContent='';}append(...items){this.children.push(...items);}replaceChildren(...items){this.children=items;}}
 const get=id=>{if(!nodes.has(id))nodes.set(id,new Element('div'));return nodes.get(id);};get('category').value='all';
 const record={job_id:'job-one',run_id:'run-one',post_id:'post-one',title:'<img src=x onerror=alert(1)>',category:'invalid',source_url:'https://blog.naver.com/sample_blog_001/123',updated_at:'2026-12-01T00:00:00Z',mode:'extract'};
 const context=vm.createContext({document:{getElementById:get,createElement:tag=>new Element(tag)},location:{assign:()=>{}},URLSearchParams,Date,encodeURIComponent,fetch:async path=>{requests.push(path);return {ok:true,status:200,json:async()=>path.endsWith('/job-one')?{record,extractions:[{model:'test',prompt_version:'v6',validation_errors:['시간이 필요해요.'],response:{raw:'<script>bad()</script>'}}],calls:[]}:{counts:{invalid:51},records:[record],has_more:true}};}});
 vm.runInContext(source,context);await new Promise(r=>setImmediate(r));
 const card=get('records').children[0];assert.equal(card.children[0].textContent,record.title);assert.equal(card.children[3].children[0].href,record.source_url);assert.match(card.children[3].children[1].href,/run=run-one&post=post-one/);
 const button=card.children.find(x=>x.tag==='button');await button.onclick();const content=card.children.at(-1);assert.ok(content.children.some(x=>x.textContent==='시간이 필요해요.'));assert.ok(content.children.some(x=>x.tag==='details'&&x.children.some(c=>c.tag==='pre'&&c.textContent.includes('<script>bad()</script>'))));
 await get('next').onclick();await new Promise(r=>setImmediate(r));assert.match(requests.at(-1),/page=2/);get('category').value='failed';get('category').onchange();await new Promise(r=>setImmediate(r));assert.match(requests.at(-1),/category=failed.*page=1/);
});
