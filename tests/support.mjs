import {createHandler as rawHandler} from '../src/worker.js';
export const AUTH_ENV={SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test',COLLECTOR_ALLOWED_EMAILS:'owner@example.com'};
export const MODEL_ENV={...AUTH_ENV,MINIAPP_LLM_BASE_URL:'https://models.ai.hy.miwork.ai/v1',MINIAPP_LLM_API_KEY:'dedicated-test-key',MINIAPP_LLM_MODEL:'deepseek-v4-flash'};
export const USER={id:'00000000-0000-4000-8000-000000000001',email:'owner@example.com',email_confirmed_at:'2026-11-30T00:00:00Z'};
export function authorizedHandler(assets,fetcher,env=AUTH_ENV){const handler=rawHandler(assets,async(url,init)=>url===AUTH_ENV.SUPABASE_URL+'/auth/v1/user'?Response.json(USER):fetcher(url,init),env);return request=>{const headers=new Headers(request.headers);headers.set('Cookie','mateat_access=test-valid-session');return handler(new Request(request,{headers}));};}
