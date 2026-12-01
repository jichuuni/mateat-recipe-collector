// Public MiWork aliases/prices verified 2026-11-30. Estimates are not billing.
export const COLLECTOR_DEFAULT_MODEL='gpt-5.6-luna';
export const MODEL_PRICING=Object.freeze(Object.fromEntries([
 ['deepseek-v4-flash',0.06,0.17],['gpt-5.6-luna',0.20,1.20]
].map(([model,input_per_million_usd,output_per_million_usd])=>[model,Object.freeze({model,input_per_million_usd,output_per_million_usd,observed_on:'2026-11-30',source:'miwork_model_list'})])));
export const supportedCollectorModel=model=>Object.hasOwn(MODEL_PRICING,model);
