import { detectReporting, type DetectParams, type Detection } from './detect.ts';
import type { Raster } from './types.ts';
export async function detectInWorker(raster:Raster,params:DetectParams,onProgress:(fraction:number)=>void|Promise<void>,signal?:AbortSignal):Promise<Detection>{
  signal?.throwIfAborted();
  const progress=async(fraction:number)=>{signal?.throwIfAborted();await onProgress(fraction);signal?.throwIfAborted();};
  let worker:Worker;
  try{if(typeof Worker==='undefined')throw new Error('Worker unavailable');worker=new Worker(new URL('./detect-worker.ts',import.meta.url),{type:'module'});}catch{return detectReporting(raster,params,progress);}
  return new Promise<Detection>((resolve,reject)=>{
    let ended=false,events=Promise.resolve();
    const finish=(error:unknown,result?:Detection)=>{if(ended)return;ended=true;signal?.removeEventListener('abort',cancel);worker.terminate();if(error!==null)reject(error);else if(result)resolve(result);else reject(new Error('Missing detection result.'));};
    const cancel=()=>finish(signal?.reason??new DOMException('Cancelled','AbortError'));
    signal?.addEventListener('abort',cancel,{once:true});
    worker.onerror=event=>finish(new Error(event.message||'Detection worker failed.'));
    worker.onmessageerror=()=>finish(new Error('Invalid detection worker message.'));
    worker.onmessage=event=>{if(ended)return;const m=event.data;
      if(m?.kind==='progress'){events=events.then(()=>progress(m.fraction));void events.catch(error=>finish(error));}
      else if(m?.kind==='done'){void events.then(()=>finish(null,m.result as Detection),error=>finish(error));}
      else if(m?.kind==='error')finish(new Error(m.message));else finish(new Error('Unknown detection worker message.'));
    };
    if(signal?.aborted){cancel();return;}
    try{const copy=raster.data.slice();worker.postMessage({kind:'detect',raster:{...raster,data:copy},params},[copy.buffer]);}catch(error){finish(error);}
  });
}
