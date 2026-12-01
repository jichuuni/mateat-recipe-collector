import test from 'node:test';
import assert from 'node:assert/strict';
import {rosterRows} from '../src/scope.js';
test('채널 누적 인용수는 캡처일·미확인 집계 기준일·원문 값과 보존하고 0과 누락을 구분한다',()=>{
 const rows=rosterRows({citation_metadata:{captured_on:'2026-11-29'},rows:[{id:'first',ai_briefing_citation_count:12240679,ai_briefing_citation_count_raw:'12,240,679'},{id:'zero',ai_briefing_citation_count:0},{id:'missing'}]});
 assert.equal(rows[0].ai_briefing_citation_count,12240679);assert.equal(rows[0].ai_briefing_citation_count_raw,'12,240,679');assert.equal(rows[0].ai_briefing_citation_metadata.scope,'blog_channel_cumulative');assert.equal(rows[0].ai_briefing_citation_metadata.captured_on,'2026-11-29');assert.equal(rows[0].ai_briefing_citation_metadata.measured_as_of,null);assert.equal(rows[1].ai_briefing_citation_count,0);assert.equal(rows[2].ai_briefing_citation_count,null);
 for(const value of [-1,1.2,'122',Number.MAX_SAFE_INTEGER+1])assert.throws(()=>rosterRows({rows:[{id:'invalid',ai_briefing_citation_count:value}]}));
});
