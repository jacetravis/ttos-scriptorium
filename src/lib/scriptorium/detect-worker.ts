import { detectReporting, type DetectParams } from './detect.ts';
import type { Raster } from './types.ts';
const port=self as unknown as {postMessage:(message:unknown)=>void;onmessage:((event:MessageEvent)=>void)|null};
let started=false;
port.onmessage=event=>{
  if(started||event.data?.kind!=='detect')return;started=true;
  const {raster,params}=event.data as {raster:Raster;params:DetectParams};
  void detectReporting(raster,params,fraction=>port.postMessage({kind:'progress',fraction}))
    .then(result=>port.postMessage({kind:'done',result}),error=>port.postMessage({kind:'error',message:error instanceof Error?error.message:String(error)}));
};
