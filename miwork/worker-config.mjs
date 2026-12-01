export function workerConfig(env={}){
 const mode=env.COLLECTOR_WORKER_MODE||'serial',aiConcurrency=Number(env.COLLECTOR_AI_CONCURRENCY||2);
 if(!['serial','split'].includes(mode)||![1,2].includes(aiConcurrency))throw Error('COLLECTOR_WORKER_MODE·COLLECTOR_AI_CONCURRENCY 설정을 확인해 주세요.');
 return {mode,aiConcurrency,maxParallelJobs:mode==='split'?1+aiConcurrency:1,sourceConcurrency:1};
}
