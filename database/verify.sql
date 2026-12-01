-- Read-only checks after setup, in project abcdefghijklmnopqrst.
select table_schema,table_name from information_schema.tables
where table_schema='mateat_mock' or(table_schema='public' and table_name='collector_members') order by 1,2;
select n.nspname,c.relname,c.relrowsecurity
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where c.relkind='r' and(n.nspname='mateat_mock' or(n.nspname='public' and c.relname='collector_members')) order by 1,2;
select schemaname,tablename,policyname,roles,cmd from pg_policies
where schemaname='mateat_mock' or(schemaname='public' and tablename='collector_members') order by 1,2;
select grantee,table_schema,table_name,privilege_type from information_schema.role_table_grants
where table_schema='mateat_mock' and grantee in ('anon','PUBLIC') order by 1,2,3;
