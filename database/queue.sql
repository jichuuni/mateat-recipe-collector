-- Additional schema for the server collector, in the NEW project only.
begin;
alter table mateat_mock.blogger_roster add column if not exists ai_briefing_citation_count bigint check(ai_briefing_citation_count>=0);
alter table mateat_mock.blogger_roster add column if not exists ai_briefing_citation_count_raw text;
alter table mateat_mock.blogger_roster add column if not exists ai_briefing_citation_metadata jsonb not null default '{}' check(jsonb_typeof(ai_briefing_citation_metadata)='object');
comment on column mateat_mock.blogger_roster.ai_briefing_citation_count is 'Blog-channel cumulative AI Briefing citations from the supplied roster snapshot; not per-post citations or a reliability score.';
alter table mateat_mock.collection_runs add column if not exists config jsonb not null default '{}';
create table if not exists mateat_mock.collection_jobs (
 job_id uuid primary key default gen_random_uuid(),
 run_id uuid not null references mateat_mock.collection_runs(run_id),
 job_key text not null, kind text not null check(kind in ('list','collect','extract')),
 payload jsonb not null, priority integer not null default 2,
 status text not null default 'queued' check(status in ('queued','running','done','skipped','failed')),
 attempts integer not null default 0, ai_started boolean not null default false,
 lease_token uuid, leased_until timestamptz, available_at timestamptz not null default now(),
 result jsonb, error_code text, created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(), unique(run_id,job_key)
);
create index if not exists collection_jobs_claim_idx on mateat_mock.collection_jobs(status,available_at,priority,created_at);
create index if not exists collection_jobs_run_idx on mateat_mock.collection_jobs(run_id,status);
create table if not exists mateat_mock.collection_blog_state (
 run_id uuid not null references mateat_mock.collection_runs(run_id), blog_id text not null,
 inventory jsonb not null, unknown_dates integer not null default 0,
 primary key(run_id,blog_id)
);
create table if not exists mateat_mock.extraction_records (
 extraction_id uuid primary key default gen_random_uuid(),
 post_id text not null references mateat_mock.source_posts(post_id), body_hash text not null,
 model text not null, prompt_version text not null,
 status text not null check(status in ('valid','invalid','not_recipe')),
 response jsonb not null, validation_errors jsonb not null default '[]',
 created_at timestamptz not null default now(), unique(post_id,body_hash,model,prompt_version)
);
create table if not exists mateat_mock.collection_events (
 event_id bigint generated always as identity primary key,
 run_id uuid not null references mateat_mock.collection_runs(run_id),
 job_id uuid references mateat_mock.collection_jobs(job_id),
 code text not null, details jsonb not null default '{}', created_at timestamptz not null default now()
);
create index if not exists collection_events_run_idx on mateat_mock.collection_events(run_id,event_id);
do $$ declare item text; begin
 foreach item in array array['collection_jobs','collection_blog_state','extraction_records','collection_events'] loop
  execute format('alter table mateat_mock.%I enable row level security',item);
  execute format('revoke all on mateat_mock.%I from public,anon,authenticated',item);
  if not exists(select 1 from pg_policies where schemaname='mateat_mock' and tablename=item and policyname='collector_read') then
   execute format('create policy collector_read on mateat_mock.%I for select to authenticated using(exists(select 1 from public.collector_members m where m.user_id=(select auth.uid()) and m.active))',item);
  end if;
  execute format('grant select on mateat_mock.%I to authenticated',item);
 end loop;
end $$;
-- Jobs and leases are mutated by the server DB connection only, never by browser roles.
revoke insert,update on mateat_mock.collection_runs from authenticated;
drop policy if exists collector_access on mateat_mock.collection_runs;
drop policy if exists collector_run_owner on mateat_mock.collection_runs;
create policy collector_run_owner on mateat_mock.collection_runs for select to authenticated
 using(created_by=(select auth.uid()) and exists(select 1 from public.collector_members m where m.user_id=(select auth.uid()) and m.active));
do $$ declare item text; begin
 foreach item in array array['collection_jobs','collection_blog_state','collection_events'] loop
  execute format('drop policy if exists collector_read on mateat_mock.%I',item);
  execute format('create policy collector_read on mateat_mock.%I for select to authenticated using(exists(select 1 from mateat_mock.collection_runs r where r.run_id=%I.run_id and r.created_by=(select auth.uid())))',item,item);
 end loop;
end $$;
commit;
