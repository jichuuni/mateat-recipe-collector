export async function collectionTotals(store,user){
 await store.member(user);
 const row=(await store.db.query(`with owned as(select run_id,status,config,created_at from mateat_mock.collection_runs where created_by=$1),linked as(
  select distinct p.post_id from mateat_mock.collection_jobs j join owned r using(run_id) join mateat_mock.source_posts p on p.post_id=coalesce(j.result->>'post_id',j.payload->>'post_id')
 ), successful as(
  select distinct e.post_id from mateat_mock.extraction_records e join linked l using(post_id) where e.status='valid'
 ) select (select count(*)::int from linked) source_posts,(select count(*)::int from successful) extracted_posts,
 (select count(*)::int from mateat_mock.recipes r join linked using(post_id)) recipes,
 (select count(*)::int from mateat_mock.collection_jobs j join owned using(run_id) where j.kind='extract' and j.status='queued' and owned.status in ('queued','running')) extraction_queued,
 (select count(*)::int from mateat_mock.collection_jobs j join owned using(run_id) where j.kind='extract' and j.status='running') extraction_running,
 (select config->>'followup_state' from owned where config->>'kind'='post_collection_followup' order by created_at desc,run_id desc limit 1) followup_state`,[user.id])).rows[0];
 return {...row,scope:'current_account_unique_posts',checked_at:new Date().toISOString()};
}
