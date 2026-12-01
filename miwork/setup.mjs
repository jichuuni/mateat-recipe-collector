import {connectDatabase,initializeDatabase,checkSchema} from './database.mjs';
try{process.loadEnvFile();}catch(e){if(e.code!=='ENOENT')throw e;}
const local=process.argv.includes('--local');
const env=local?{...process.env,COLLECTOR_DB_MODE:'pglite'}:process.env;
let db;
try{
 db=await connectDatabase(env);
 if(local||process.argv.includes('--apply'))await initializeDatabase(db,{localAuth:local});else await checkSchema(db);
 const r=await db.query("select count(*)::int as tables from information_schema.tables where table_schema='mateat_mock'");
 console.log(JSON.stringify({database:db.mode,verified:true,tables:r.rows[0].tables,applied:local||process.argv.includes('--apply')}));
}catch(e){console.error('DB 준비·검증을 완료하지 못했어요. 연결 설정과 권한을 확인해 주세요. '+(e.code||''));process.exitCode=1;}
finally{await db?.close();}
