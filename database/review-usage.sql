begin;
alter table mateat_mock.source_post_assessments add column if not exists review_version integer not null default 0 check(review_version>=0);
alter table mateat_mock.source_post_assessments add column if not exists reviewed_by uuid references auth.users(id);
alter table mateat_mock.source_post_assessments add column if not exists reviewed_at timestamptz;
create index if not exists source_post_assessments_reviewer_idx on mateat_mock.source_post_assessments(reviewed_by);
create table if not exists mateat_mock.review_events (
 review_id uuid primary key default gen_random_uuid(),post_id text not null references mateat_mock.source_posts(post_id),
 run_id uuid not null references mateat_mock.collection_runs(run_id),reviewer_id uuid not null references auth.users(id),
 previous_status text not null,new_status text not null check(new_status in ('needs_review','approved','held','excluded')),
 note text not null check(length(note) between 1 and 2000),review_version integer not null,
 created_at timestamptz not null default now()
);
create index if not exists review_events_run_idx on mateat_mock.review_events(run_id,created_at);
create index if not exists review_events_post_idx on mateat_mock.review_events(post_id);
create index if not exists review_events_reviewer_idx on mateat_mock.review_events(reviewer_id);
create table if not exists mateat_mock.model_calls (
 call_id uuid primary key default gen_random_uuid(),run_id uuid not null references mateat_mock.collection_runs(run_id),
 job_id uuid not null references mateat_mock.collection_jobs(job_id),attempt_no integer not null check(attempt_no>0),
 requested_model text not null,response_model text,status text not null default 'started' check(status in ('started','succeeded','failed','uncertain')),
 prompt_tokens bigint check(prompt_tokens>=0),completion_tokens bigint check(completion_tokens>=0),total_tokens bigint check(total_tokens>=0),
 provider_usage jsonb not null default '{}',http_status integer,finish_reason text,error_code text,
 duration_ms bigint check(duration_ms>=0),estimated_cost_usd numeric(20,10) check(estimated_cost_usd>=0),
 pricing jsonb not null default '{}',started_at timestamptz not null default now(),finished_at timestamptz,
 unique(job_id,attempt_no)
);
create index if not exists model_calls_run_idx on mateat_mock.model_calls(run_id,started_at);
comment on table mateat_mock.model_calls is 'Per-attempt collector telemetry. Missing tokens stay NULL. Estimated cost is not MiWork billing. No prompts, passwords, or API keys.';
do $$ declare item text; begin
 foreach item in array array['review_events','model_calls'] loop
  execute format('alter table mateat_mock.%I enable row level security',item);
  execute format('revoke all on mateat_mock.%I from public,anon,authenticated',item);
  execute format('grant select on mateat_mock.%I to authenticated',item);
  execute format('drop policy if exists own_run_records on mateat_mock.%I',item);
  execute format('create policy own_run_records on mateat_mock.%I for select to authenticated using(exists(select 1 from mateat_mock.collection_runs r where r.run_id=%I.run_id and r.created_by=(select auth.uid())))',item,item);
 end loop;
end $$;
commit;
