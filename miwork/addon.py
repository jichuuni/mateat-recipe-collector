"""Manage the collector subprocess without replacing the primary ASGI app."""
import asyncio
import logging
import os
from pathlib import Path
from .bridge import CollectorBridge

log=logging.getLogger('mateat.collector')

class CollectorAddon:
    def __init__(self,app,env=None,root=None,request_guard=None):
        self.app=app; self.env=dict(os.environ if env is None else env)
        self.enabled=self.env.get('MATEAT_COLLECTOR_ENABLED')=='true'
        self.root=Path(root or Path(__file__).resolve().parent.parent)
        self.port=int(self.env.get('COLLECTOR_INTERNAL_PORT','3001'))
        self.bridge=CollectorBridge(app,self.port)
        self.process=None
        self.request_guard=request_guard

    def child_environment(self):
        env=dict(self.env)
        env.update(PORT=str(self.port),COLLECTOR_HOST='127.0.0.1',COLLECTOR_BASE_PATH='/collector',NODE_ENV='production')
        # Parent MATEAT keeps its existing recipe DB. Collector auth uses its NEW project.
        env['SUPABASE_URL']=env.get('COLLECTOR_SUPABASE_URL','')
        env['SUPABASE_PUBLISHABLE_KEY']=env.get('COLLECTOR_SUPABASE_PUBLISHABLE_KEY','')
        env.pop('SUPABASE_KEY',None)
        return env

    async def start(self):
        if not self.enabled or self.process is not None:return
        try:
            self.process=await asyncio.create_subprocess_exec(
                self.env.get('COLLECTOR_NODE_BIN','node'),
                '--max-old-space-size=256',str(self.root/'miwork/server.mjs'),
                cwd=self.root,env=self.child_environment())
        except (OSError,ValueError):
            # Collector failure never prevents the main application's startup.
            log.error('collector_subprocess_start_failed')

    async def stop(self):
        process=self.process
        if process is None:return
        self.process=None
        if process.returncode is not None:return
        try:process.terminate()
        except ProcessLookupError:return
        try:await asyncio.wait_for(process.wait(),10)
        except asyncio.TimeoutError:
            process.kill();await process.wait()

    async def __call__(self,scope,receive,send):
        if not self.enabled:return await self.app(scope,receive,send)
        if scope['type']=='lifespan':
            async def lifecycle():
                message=await receive()
                if message['type']=='lifespan.startup':await self.start()
                elif message['type']=='lifespan.shutdown':await self.stop()
                return message
            try:return await self.app(scope,lifecycle,send)
            finally:await self.stop()
        path=scope.get('path','')
        if self.request_guard and scope['type']=='http' and (path=='/collector' or path.startswith('/collector/')):
            denial=self.request_guard(scope)
            if denial:
                import json
                status,message=denial
                await send({'type':'http.response.start','status':status,'headers':[(b'content-type',b'application/json; charset=utf-8'),(b'cache-control',b'no-store')]})
                await send({'type':'http.response.body','body':json.dumps({'error':message},ensure_ascii=False).encode()})
                return
        return await self.bridge(scope,receive,send)
