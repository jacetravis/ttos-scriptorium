import { executeSource, type SourceJob } from './source-stream.ts';
// Explicit minimal port avoids mixing DOM and WebWorker lib definitions in the main tsconfig.
const port=self as unknown as {postMessage:(message:unknown,transfer?:Transferable[])=>void;onmessage:((e:MessageEvent)=>void)|null};
let ack:((value:void)=>void)|null=null;
let started=false;
port.onmessage=event=>{
  if(event.data?.kind==='ack'){const resume=ack;ack=null;resume?.();return;}
  if(started||event.data?.kind!=='start')return;
  started=true;
  const generation=Number(event.data.generation)||0;
  port.postMessage({kind:'started',generation});
  const job=event.data.job as SourceJob;
  void executeSource(job,async output=>{
    const waiting=new Promise<void>(resolve=>{ack=resolve;});
    const transfers: ArrayBuffer[] = [];
    if (output.raster) transfers.push(output.raster.data.buffer as ArrayBuffer);
    else if (output.bytes.byteLength) transfers.push(output.bytes.buffer as ArrayBuffer);
    port.postMessage({kind:'output',generation,output}, transfers);
    await waiting; // backpressure: stage current file before producing the next one
  }).then(count=>port.postMessage({kind:'done',generation,count}),error=>port.postMessage({kind:'error',generation,message:error instanceof Error?error.message:String(error)}));
};
