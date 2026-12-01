export const SUPABASE_PROJECT='abcdefghijklmnopqrst';
export function authConfig(env={}){
  const base=String(env.SUPABASE_URL||'').replace(/\/$/,'');
  const key=String(env.SUPABASE_PUBLISHABLE_KEY||'');
  const emails=String(env.COLLECTOR_ALLOWED_EMAILS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
  if(base!==`https://${SUPABASE_PROJECT}.supabase.co`||!key||!emails.length||key.startsWith('sb_secret_'))return null;
  if(key.startsWith('eyJ')){try{if(JSON.parse(atob(key.split('.')[1])).role!=='anon')return null;}catch{return null;}}
  return {base,key,emails};
}
function cookie(request,name){return request.headers.get('Cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1)||'';}
export async function verifiedUser(request,env,net=fetch){
  const config=authConfig(env);if(!config)return {status:503,error:'Supabase 로그인 설정이 아직 완료되지 않았어요.'};
  const token=cookie(request,'mateat_access');
  if(!token||token.length>10000)return {status:401,error:'로그인이 필요해요.'};
  try{
    const r=await net(config.base+'/auth/v1/user',{headers:{apikey:config.key,Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!r.ok)return {status:401,error:'로그인이 만료됐어요. 다시 로그인해 주세요.'};
    const user=await r.json();
    if(!user.id||!user.email_confirmed_at||!config.emails.includes(String(user.email||'').toLowerCase()))return {status:403,error:'이 수집 도구에 허용된 계정이 아니에요.'};
    return {status:200,user:{id:user.id,email:user.email}};
  }catch{return {status:503,error:'로그인 확인 서버에 연결하지 못했어요.'};}
}
export async function authRoute(request,env,net=fetch){
  const path=new URL(request.url).pathname,config=authConfig(env);
  const json=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store',...headers}});
  const allowed=['/api/auth/session','/api/auth/otp','/api/auth/verify','/api/auth/password','/api/auth/logout'];
  if(!allowed.includes(path))return json({error:'인증 경로를 찾을 수 없어요.'},404);
  if(path==='/api/auth/session'){const state=await verifiedUser(request,env,net);return json(state.user?{user:state.user}:{error:state.error},state.status);}
  if(request.method!=='POST')return json({error:'POST 요청이 필요해요.'},405);
  if(path==='/api/auth/logout')return json({ok:true},200,{'Set-Cookie':'mateat_access=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0'});
  if(!config)return json({error:'Supabase 로그인 설정이 아직 완료되지 않았어요.'},503);
  let input;try{const raw=await request.text();if(raw.length>4096)throw Error();input=JSON.parse(raw);}catch{return json({error:'입력 형식을 확인해 주세요.'},400);}
  if(!input||typeof input!=='object'||Array.isArray(input))return json({error:'입력 형식을 확인해 주세요.'},400);
  const email=String(input.email||'').trim().toLowerCase();
  if(!config.emails.includes(email))return json({error:'허용된 이메일을 입력해 주세요.'},403);
  let endpoint,body;
  if(path==='/api/auth/otp'){endpoint='/otp';body={email,create_user:false};}
  else if(path==='/api/auth/verify'&&/^\d{6,10}$/.test(String(input.token||''))){endpoint='/verify';body={email,token:input.token,type:'email'};}
  else if(path==='/api/auth/password'&&typeof input.password==='string'&&input.password.length>0&&input.password.length<=256){endpoint='/token?grant_type=password';body={email,password:input.password};}
  else return json({error:path==='/api/auth/password'?'이메일과 비밀번호를 확인해 주세요.':'인증번호를 확인해 주세요.'},400);
  try{
    const r=await net(config.base+'/auth/v1'+endpoint,{method:'POST',headers:{apikey:config.key,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!r.ok)return json({error:r.status===429?'요청이 많아요. 잠시 후 다시 시도해 주세요.':path==='/api/auth/password'?'로그인하지 못했어요. 등록된 이메일과 비밀번호를 확인해 주세요.':'인증을 완료하지 못했어요. 계정 등록과 인증번호를 확인해 주세요.'},r.status===429?429:401);
    if(endpoint==='/otp')return json({ok:true});
    const session=await r.json(),user=session.user;
    if(typeof session.access_token!=='string'||!/^[A-Za-z0-9._-]{1,10000}$/.test(session.access_token)||!user?.id||!user.email_confirmed_at||String(user.email).toLowerCase()!==email)return json({error:'확인된 계정으로 로그인해 주세요.'},403);
    // Passwords and refresh tokens are never persisted. Expired sessions require login.
    return json({ok:true},200,{'Set-Cookie':`mateat_access=${session.access_token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.min(Number(session.expires_in)||3600,3600)}`});
  }catch{return json({error:'인증 서버에 연결하지 못했어요.'},503);}
}
