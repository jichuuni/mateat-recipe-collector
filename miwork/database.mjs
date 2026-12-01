import {readFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {SUPABASE_PROJECT} from '../src/auth.js';

export function checkedDatabaseUrl(value,project=SUPABASE_PROJECT){
 if(![SUPABASE_PROJECT,'uvwxyzabcdefghijklmn'].includes(project))throw Error('지원되는 수집 DB 프로젝트를 선택해 주세요.');
 let u;try{u=new URL(value);}catch{throw Error('COLLECTOR_DATABASE_URL 설정이 필요해요.');}
 const direct=u.hostname===`db.${project}.supabase.co`;
 const pooled=u.hostname.endsWith('.pooler.supabase.com')&&decodeURIComponent(u.username).endsWith('.'+project);
 if(!['postgres:','postgresql:'].includes(u.protocol)||(!direct&&!pooled)||!u.password||u.pathname!=='/postgres'||u.hash)throw Error('새 Supabase 프로젝트의 PostgreSQL 주소만 사용할 수 있어요.');
 // Explicit verified TLS below; URL query options must not weaken it or inject libpq options.
 for(const k of u.searchParams.keys())if(!['sslmode','pgbouncer'].includes(k))throw Error('DB 연결 옵션을 확인해 주세요.');
 u.search='';return u.toString();
}
export async function connectDatabase(env=process.env){
 if(env.COLLECTOR_DB_MODE==='pglite'){
  if(env.NODE_ENV==='production'||env.MINIAPP_APP_ID)throw Error('운영 환경에서는 Supabase PostgreSQL을 연결해 주세요.');
  const {PGlite}=await import('@electric-sql/pglite');
  const path=resolve(env.COLLECTOR_LOCAL_DATA_DIR||'outputs/local-postgres');await mkdir(path,{recursive:true});
  const db=new PGlite(path);await db.waitReady;
  return {mode:'local_postgres',query:(s,p)=>db.query(s,p),exec:s=>db.exec(s),transaction:fn=>db.transaction(tx=>fn({query:(s,p)=>tx.query(s,p)})),close:()=>db.close()};
 }
 const {Pool}=await import('pg');
 const ssl={rejectUnauthorized:true,ca:await readFile(env.COLLECTOR_DATABASE_CA_FILE||new URL('./certificates/prod-ca-2021.crt',import.meta.url),'utf8')};
 const pool=new Pool({connectionString:checkedDatabaseUrl(env.COLLECTOR_DATABASE_URL,env.COLLECTOR_DATABASE_PROJECT||SUPABASE_PROJECT),max:3,ssl,connectionTimeoutMillis:10000,idleTimeoutMillis:30000,statement_timeout:30000});
 pool.on('error',()=>console.error('collector_database_pool_error'));
 return {mode:'supabase',query:(s,p)=>pool.query(s,p),exec:s=>pool.query(s),transaction:async fn=>{const c=await pool.connect();try{await c.query('begin');const result=await fn(c);await c.query('commit');return result;}catch(e){await c.query('rollback');throw e;}finally{c.release();}},close:()=>pool.end()};
}
export async function initializeDatabase(db,{localAuth=false}={}){
 if(localAuth){
  if(db.mode!=='local_postgres')throw Error('Local Auth fixtures are never installed in Supabase.');
  await db.exec(`do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if; if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if; end $$;
  create schema if not exists auth; create table if not exists auth.users(id uuid primary key);
  create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;`);
 }
 const has=await db.query("select to_regclass('mateat_mock.source_posts') as name");
 if(!has.rows[0].name)await db.exec(await readFile(new URL('../database/setup.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../database/queue.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../database/review-usage.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../database/team.sql',import.meta.url),'utf8'));
}
export async function checkSchema(db){
 const r=await db.query("select to_regclass('mateat_mock.collection_jobs') as jobs,to_regclass('public.collector_members') as members,to_regclass('mateat_mock.review_events') as reviews,to_regclass('mateat_mock.model_calls') as calls,to_regclass('mateat_mock.blog_assignments') as assignments");
 if(Object.values(r.rows[0]).some(x=>!x))throw Error('수집 DB 테이블 구성이 아직 완료되지 않았어요.');
}
