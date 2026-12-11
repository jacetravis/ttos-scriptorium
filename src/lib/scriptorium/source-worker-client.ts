import { executeSource, type SourceJob, type OutputEmitter, type StreamOutput } from './source-stream.ts';
/** One worker / one source. Never retry a started resample automatically. */
export async function runSource(job:SourceJob,emit:OutputEmitter,signal:AbortSignal):Promise<number>{
  signal.throwIfAborted();
  let worker:Worker;
  try{if(typeof Worker==='undefined')throw new Error('Worker unavailable');worker=new Worker(new URL('./source-worker.ts',import.meta.url),{type:'module'});}catch{
    return executeSource(job,emit,signal);
  }
  return new Promise<number>((resolve,reject)=>{
    let ended=false,writing=false;
    const finish=(error:unknown,count?:number)=>{if(ended)return;ended=true;signal.removeEventListener('abort',cancel);worker.terminate();if(error!==null)reject(error);else resolve(count??0);};
    const cancel=()=>finish(signal.reason??new DOMException('Cancelled','AbortError'));
    signal.addEventListener('abort',cancel,{once:true});
    worker.onerror=e=>finish(new Error(e.message||'Export worker failed.'));
    worker.onmessageerror=()=>finish(new Error('Invalid export worker message.'));
    worker.onmessage=e=>{
      if(ended)return;
      const m=e.data;
      if(m?.kind==='output'){
        if(writing){finish(new Error('Worker violated output backpressure.'));return;}
        writing=true;
        void Promise.resolve().then(()=>emit(m.output as StreamOutput)).then(()=>{writing=false;if(!ended)worker.postMessage({kind:'ack'});},error=>finish(error));
      }else if(m?.kind==='done'){
        if(writing||m.count!==1){finish(new Error('Invalid final resampling count.'));return;}
        finish(null,m.count);
      }else if(m?.kind==='error')finish(new Error(m.message));
      else finish(new Error('Unknown export worker response.'));
    };
    if(signal.aborted){cancel();return;}
    try{
      // One transient copy is intentional: the viewport may still own the canonical raster.
      // Transfer the copy rather than detaching the active source or cloning twice.
      const copy=job.raster.data.slice();
      worker.postMessage({kind:'start',job:{...job,raster:{...job.raster,data:copy}}},[copy.buffer]);
    }catch(e){finish(e);}
  });
}
