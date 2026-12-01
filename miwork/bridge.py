"""Optional ASGI adapter for jichuun. This file does not modify that app.

Run the Node collector on loopback with COLLECTOR_BASE_PATH=/collector, then
wrap the existing ASGI application with CollectorBridge. All other paths and
lifespan/websocket traffic are delegated unchanged to the original app.
"""
import asyncio
import urllib.request
import urllib.error

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None

class CollectorBridge:
    def __init__(self,app,port=3001):
        if not isinstance(port,int) or not 1024<=port<=65535: raise ValueError('Invalid collector port')
        self.app=app; self.port=port

    def forward(self,path,method,headers,body):
        # Fixed loopback destination, never a user-supplied URL.
        req=urllib.request.Request(f'http://127.0.0.1:{self.port}'+path,data=body if method!='GET' else None,headers=headers,method=method)
        opener=urllib.request.build_opener(NoRedirect())
        try: response=opener.open(req,timeout=260)
        except urllib.error.HTTPError as error: response=error
        with response:
            data=response.read(5000001)
            if len(data)>5000000: raise ValueError('Response too large')
            skip={'connection','transfer-encoding','content-length','keep-alive','content-encoding'}
            return response.code,[(k.lower().encode(),v.encode('latin-1')) for k,v in response.headers.items() if k.lower() not in skip],data

    async def __call__(self,scope,receive,send):
        path=scope.get('path','')
        if scope['type']!='http' or not(path=='/collector' or path.startswith('/collector/')):
            return await self.app(scope,receive,send)
        body=bytearray()
        while True:
            part=await receive()
            if part['type']=='http.disconnect': return
            body.extend(part.get('body',b''))
            if len(body)>500000:
                await send({'type':'http.response.start','status':413,'headers':[]})
                await send({'type':'http.response.body','body':b'Request too large'})
                return
            if not part.get('more_body'): break
        allowed={'host','cookie','origin','content-type','sec-fetch-site','x-forwarded-proto'}
        headers={k.decode('latin-1'):v.decode('latin-1') for k,v in scope['headers'] if k.decode('latin-1') in allowed}
        if 'x-forwarded-proto' not in headers: headers['x-forwarded-proto']=scope.get('scheme','http')
        query=scope.get('query_string',b'').decode('ascii')
        target=path+('?' + query if query else '')
        try: status,result_headers,data=await asyncio.to_thread(self.forward,target,scope['method'],headers,bytes(body))
        except Exception:
            status,result_headers,data=503,[(b'content-type',b'application/json; charset=utf-8'),(b'cache-control',b'no-store')],'{"error":"수집 서버 연결을 확인해 주세요."}'.encode()
        await send({'type':'http.response.start','status':status,'headers':result_headers})
        await send({'type':'http.response.body','body':data})
