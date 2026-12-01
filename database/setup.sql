-- TARGET: abcdefghijklmnopqrst ONLY. Do not run in the team project.
-- Prepared SQL, not applied. Uses the seven compatible recipe tables and private review records.
begin;
do $$ begin
  if to_regclass('mateat_mock.source_posts') is not null then
    raise exception 'Existing recipe schema found. Refusing fresh-project setup.';
  end if;
end $$;
create schema mateat_mock;

create table mateat_mock.source_posts (
 post_id text primary key, source_url text not null unique, platform text, author text,
 author_handle text, published_date date, published_at_raw text, is_naver_mate boolean,
 likes integer check(likes>=0), comments integer check(comments>=0)
);
create table mateat_mock.recipes (
 recipe_id text primary key, post_id text not null references mateat_mock.source_posts(post_id),
 recipe_name text not null, summary text, cuisine text, category text,
 total_time_min numeric check(total_time_min>=0), time_raw text, difficulty text,
 servings_min numeric check(servings_min>=0), servings_max numeric check(servings_max>=0),
 original_record jsonb, check(servings_min is null or servings_max is null or servings_min<=servings_max)
);
create index recipes_post_id_idx on mateat_mock.recipes(post_id);
create table mateat_mock.ingredients (canonical_name text primary key);
create table mateat_mock.recipe_ingredients (
 recipe_id text not null references mateat_mock.recipes(recipe_id), position integer not null check(position>0),
 ingredient_name text not null references mateat_mock.ingredients(canonical_name), original_name text, amount_raw text,
 amount_value numeric check(amount_value>=0), amount_min numeric check(amount_min>=0), amount_max numeric check(amount_max>=0),
 unit text, role text, component text, is_optional boolean, primary key(recipe_id,position),
 check(amount_min is null or amount_max is null or amount_min<=amount_max)
);
create index recipe_ingredients_name_idx on mateat_mock.recipe_ingredients(ingredient_name);
create table mateat_mock.recipe_steps (
 recipe_id text not null references mateat_mock.recipes(recipe_id), step_no integer not null check(step_no>0),
 phase text, instruction text not null, duration_minutes numeric check(duration_minutes>=0), temperature_c numeric, heat text,
 primary key(recipe_id,step_no)
);
create table mateat_mock.recipe_tools (
 recipe_id text not null references mateat_mock.recipes(recipe_id), position integer not null check(position>0),
 tool_name text not null, specification text, is_required boolean, primary key(recipe_id,position)
);
create table mateat_mock.substitutions (
 recipe_id text not null references mateat_mock.recipes(recipe_id), position integer not null check(position>0),
 original_ingredient text not null, alternatives jsonb not null, evidence_text text not null, context text,
 primary key(recipe_id,position), check(jsonb_typeof(alternatives)='array')
);
create table mateat_mock.source_post_assessments (
 post_id text primary key references mateat_mock.source_posts(post_id),
 content_type text not null default 'unknown' check(content_type in ('recipe','product_review','restaurant_review','mixed','other','unknown')),
 sponsorship_status text not null check(sponsorship_status in ('disclosed','suspected','not_found','unknown')),
 ai_disclosure_status text not null check(ai_disclosure_status in ('declared','not_found','unknown')),
 review_status text not null default 'needs_review' check(review_status in ('needs_review','approved','held','excluded')),
 reason_codes jsonb not null default '[]', evidence jsonb not null, collection_checks jsonb not null,
 usage_permission jsonb not null default '{"status":"unverified"}',
 assessed_at timestamptz not null, assessment_version text not null
);
create table mateat_mock.blogger_roster (
 blog_id text primary key, blogger_name text not null, selected_months jsonb not null default '[]',
 selection_year integer, source_file text not null, source_url text, verification_status text not null default 'roster_based',
 observed_at timestamptz not null default now(), check(jsonb_typeof(selected_months)='array')
);
create table mateat_mock.source_snapshots (
 post_id text not null references mateat_mock.source_posts(post_id), body_hash text not null,
 fetched_at timestamptz not null default now(), title text, raw_text text, collection_method text,
 image_count integer check(image_count>=0), image_ocr boolean not null default false,
 primary key(post_id,body_hash)
);
create table mateat_mock.collection_runs (
 run_id uuid primary key default gen_random_uuid(), created_by uuid not null references auth.users(id),
 date_from date not null check(date_from>='2026-04-01'), date_to date not null,
 status text not null check(status in ('queued','running','paused','partial','complete','failed')),
 checkpoint jsonb not null default '{}', counts jsonb not null default '{}',
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(), check(date_to>=date_from)
);
create index collection_runs_created_by_idx on mateat_mock.collection_runs(created_by);
-- Members cannot enroll themselves. Add only the intended user's verified Auth UUID via an admin.
create table public.collector_members (
 user_id uuid primary key references auth.users(id), active boolean not null default true,
 created_at timestamptz not null default now()
);
alter table public.collector_members enable row level security;
revoke all on public.collector_members from anon,authenticated;
grant select on public.collector_members to authenticated;
create policy own_membership on public.collector_members for select to authenticated using(user_id=(select auth.uid()));
revoke all on schema mateat_mock from public,anon;
grant usage on schema mateat_mock to authenticated;
do $$ declare item text; begin
 foreach item in array array['source_posts','recipes','ingredients','recipe_ingredients','recipe_steps','recipe_tools','substitutions','source_post_assessments','blogger_roster','source_snapshots','collection_runs'] loop
  execute format('alter table mateat_mock.%I enable row level security',item);
  execute format('revoke all on mateat_mock.%I from public,anon,authenticated',item);
  execute format('grant select,insert,update on mateat_mock.%I to authenticated',item);
  execute format('create policy collector_access on mateat_mock.%I for all to authenticated using (exists(select 1 from public.collector_members m where m.user_id=(select auth.uid()) and m.active)) with check (exists(select 1 from public.collector_members m where m.user_id=(select auth.uid()) and m.active))',item);
 end loop;
end $$;
-- No anon policies, service-role client keys, public content exposure, or automatic member enrollment.
commit;
