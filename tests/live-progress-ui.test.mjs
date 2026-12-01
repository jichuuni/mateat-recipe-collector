import test from 'node:test';
import assert from 'node:assert/strict';
import {installLiveProgress} from '../miwork/public/live-progress.js';
const flush=()=>new Promise(r=>setImmediate(r));
function ui(){const nodes=new Map(),events={};class Element{constructor(){this.children=[];this.textContent='';}append(...x){this.children.push(...x);}replaceChildren(...x){this.children=x;}}const get=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};return {get,events,doc:{getElementById:get,createElement:()=>new Element(),hidden:false,addEventListener:(type,fn)=>{events[type]=fn;}}};}
const sample={scope:{from:'2026-08-01',to:'2026-09-30'},checked_at:'2026-12-01T06:00:00Z',latest_completed_at:'2026-12-01T05:59:50Z',source_posts:100,extracted_posts:70,recipes:90,bloggers_with_source:20,bloggers_with_recipe:12,roster_count:254,source_queued:10,ai_queued:4,invalid_outputs:2,failed_jobs:1,phases:[{kind:null,status:'running',runs:254}],active:[{kind:'extract',blogger_name:'<img src=x>',title:'<script>test</script>',lease_valid:true,elapsed_seconds:10,run_id:'one',post_id:'post'}]};
test('2초 주기로 갱신하고 요청 중복을 막으며 오류 때 기존 수치를 유지한다',async()=>{
 const {get,doc,events}=ui();let calls=0,resolve,fail=false,interval;const api=async()=>{calls++;if(fail)throw Error('offline');if(calls===1)await new Promise(r=>{resolve=r;});return sample;};const live=installLiveProgress({api,document:doc,setInterval:(fn,ms)=>{interval={fn,ms};},now:()=>Date.parse(sample.checked_at)});
 await live.refresh();assert.equal(calls,1);resolve();await flush();assert.equal(interval.ms,2000);assert.equal(get('liveRecipes').textContent,'90');assert.equal(get('liveActive').children[0].children[0].textContent,'<script>test</script>');assert.match(get('liveCoverage').textContent,/20\/254/);
 fail=true;await interval.fn();assert.equal(get('liveRecipes').textContent,'90');assert.match(get('liveUpdated').textContent,/갱신 실패/);
 doc.hidden=true;await interval.fn();const n=calls;doc.hidden=false;fail=false;events.visibilitychange();await flush();assert.equal(calls,n+1);assert.match(get('liveUpdated').textContent,/2초마다/);
});
test('갱신 성공 시각과 실제 처리 기록 시각을 구분하고 오래된 처리 기록을 표시한다',async()=>{
 const {get,doc}=ui();installLiveProgress({api:async()=>({...sample,latest_completed_at:'2026-12-01T05:00:00Z'}),document:doc,setInterval:()=>{}});await flush();assert.match(get('liveState').textContent,/최근 5분/);assert.match(get('liveLastDone').textContent,/최근 작업 완료/);assert.match(get('liveUpdated').textContent,/DB 확인/);
});

test('실행 기록 없이 대기만 오래 남아도 최근 완료 없음 상태를 표시한다',async()=>{const {get,doc}=ui();installLiveProgress({api:async()=>({...sample,active:[],latest_completed_at:'2026-12-01T05:00:00Z'}),document:doc,setInterval:()=>{}});await flush();assert.match(get('liveState').textContent,/진행 확인 필요/);});
