import { executeSource, type SourceJob } from './source-stream.ts';
// Explicit minimal port avoids mixing DOM and WebWorker lib definitions in the main tsconfig.
const port=self as unknown as {postMessage:(message:unknown,transfer?:Transferable[])=>void;onmessage:((e:MessageEvent)=>void)|null};
let ack:((value:void)=>void)|null=null;
let started=false;
port.onmessage=event=>{
  if(event.data?.kind==='ack'){const resume=ack;ack=null;resume?.();return;}
  if(started||event.data?.kind!=='start')return;
  started=true;
  const job=event.data.job as SourceJob;
  void executeSource(job,async output=>{
    const waiting=new Promise<void>(resolve=>{ack=resolve;});
    port.postMessage({kind:'output',output},[output.bytes.buffer as ArrayBuffer]);
    await waiting; // backpressure: stage current file before producing the next one
  }).then(count=>port.postMessage({kind:'done',count}),error=>port.postMessage({kind:'error',message:error instanceof Error?error.message:String(error)}));
};
