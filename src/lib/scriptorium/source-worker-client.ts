import { executeSource, type SourceJob, type OutputEmitter, type StreamOutput } from './source-stream.ts';
import { startObservation, type WorkerObservation } from './stall-trace.ts';

let sourceGeneration = 0;

/** One worker / one source. Never retry a started resample automatically. A slow flag does not cancel the job. */
export async function runSource(job:SourceJob,emit:OutputEmitter,signal:AbortSignal,observe?:(stall:WorkerObservation)=>void):Promise<number>{
  signal.throwIfAborted();
  const generation=++sourceGeneration;
  const watch=startObservation('source',generation);
  const report=(bytes:number,cancelled:boolean)=>observe?.(watch.finish({bytes,attempt:null,cancelled}));
  let worker:Worker;
  try{if(typeof Worker==='undefined')throw new Error('Worker unavailable');worker=new Worker(new URL('./source-worker.ts',import.meta.url),{type:'module'});}catch{
    watch.markStarted();
    try{
      const count=await executeSource(job,emit,signal);
      report(job.raster.data.byteLength,false);
      return count;
    }catch(error){
      report(0,signal.aborted);
      throw error;
    }
  }
  return new Promise<number>((resolve,reject)=>{
    let ended=false,writing=false,bytes=0;
    const finish=(error:unknown,count?:number)=>{
      if(ended)return;ended=true;signal.removeEventListener('abort',cancel);worker.terminate();
      report(bytes,error instanceof Error&&error.name==='AbortError');
      if(error!==null)reject(error);else resolve(count??0);
    };
    const cancel=()=>finish(signal.reason??new DOMException('Cancelled','AbortError'));
    signal.addEventListener('abort',cancel,{once:true});
    worker.onerror=e=>finish(new Error(e.message||'Export worker failed.'));
    worker.onmessageerror=()=>finish(new Error('Invalid export worker message.'));
    worker.onmessage=e=>{
      if(ended)return;
      const m=e.data;
      if(m?.generation!==generation)return;
      if(m?.kind==='started'){watch.markStarted();return;}
      if(m?.kind==='progress'){watch.markProgress();return;}
      if(m?.kind==='output'){
        watch.markProgress();
        bytes=m.output?.bytes?.byteLength||m.output?.raster?.data?.byteLength||0;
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
      const copy=job.raster.data.slice();
      worker.postMessage({kind:'start',generation,job:{...job,raster:{...job.raster,data:copy}}},[copy.buffer]);
    }catch(e){finish(e);}
  });
}
