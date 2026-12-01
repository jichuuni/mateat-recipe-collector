-- Team planning metadata only. Raw run access remains owner-only.
begin;
create table if not exists mateat_mock.blog_assignments (
 blog_id text not null references mateat_mock.blogger_roster(blog_id),
 date_from date not null,date_to date not null, mode text not null check(mode in ('inspect','extract')),
 assignee_label text not null check(length(assignee_label) between 1 and 60),
 claimed_by uuid not null references auth.users(id),updated_at timestamptz not null default now(),
 primary key(blog_id,date_from,date_to,mode),check(date_from<=date_to)
);
create index if not exists blog_assignments_claimed_by_idx on mateat_mock.blog_assignments(claimed_by);
alter table mateat_mock.blog_assignments enable row level security;
revoke all on mateat_mock.blog_assignments from public,anon,authenticated;
grant select on mateat_mock.blog_assignments to authenticated;
drop policy if exists collector_team_summary on mateat_mock.blog_assignments;
create policy collector_team_summary on mateat_mock.blog_assignments for select to authenticated using(exists(select 1 from public.collector_members m where m.user_id=(select auth.uid()) and m.active));
commit;
