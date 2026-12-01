const paths=/("|')(\/(?:api(?:\/[^"'\n]*)?|(?:styles\.css|app\.js|auth\.js|collector\.js|review\.js|review\.css|issues\.js|live-progress\.js|issues|blog-ui\.js|core\.js|blog\.js|scope\.js|assessment\.js|reference\.json|roster\.json|login|review|collector)))(?=\1)/g;
export function mountedHandler(handler,base=''){
 if(!base)return handler;
 if(!/^\/[a-zA-Z0-9_-]+$/.test(base))throw Error('수집 도구의 경로 접두사를 확인해 주세요.');
 return async request=>{
  const url=new URL(request.url);if(url.pathname==='/healthz')return handler(request);
  if(url.pathname!==base&&!url.pathname.startsWith(base+'/'))return new Response('Not found',{status:404});
  const internal=new URL(url);internal.pathname=url.pathname===base||url.pathname===base+'/'?'/collector':url.pathname.slice(base.length);
  const headers=new Headers(request.headers);
  const own=(headers.get('Cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('mateat_collector_access='));
  headers.delete('Cookie');if(own)headers.set('Cookie',own.replace(/^mateat_collector_access=/,'mateat_access='));
  const result=await handler(new Request(internal,new Request(request,{headers}))),out=new Headers(result.headers);
  const location=out.get('Location');if(location?.startsWith('/')&&!location.startsWith('//'))out.set('Location',base+location);
  const cookie=out.get('Set-Cookie');if(cookie)out.set('Set-Cookie',cookie.replace(/^mateat_access=/,'mateat_collector_access=').replace('Path=/;','Path='+base+'/;'));
  const type=out.get('Content-Type')||'';
  if(!internal.pathname.startsWith('/api/')&&(/text\/html|text\/javascript/.test(type))){
   const body=(await result.text()).replace(paths,(_,quote,path)=>quote+base+path).replaceAll('href="/"','href="'+base+'/"').replace(/location\.assign\((['"])\/\1\)/g,'location.assign('+JSON.stringify(base+'/')+')');
   out.delete('Content-Length');return new Response(body,{status:result.status,headers:out});
  }
  return new Response(result.body,{status:result.status,headers:out});
 };
}
