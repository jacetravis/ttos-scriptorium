import { outputFilename, sha256Hex } from './io.ts';
import { carveMask, tightCrop, rgbaEqual } from './layers.ts';
import { quadIssues } from './geometry.ts';
import { resampleMaster, telemetry } from './resample.ts';
import { encodeStraightPng, decodeStraightPng } from './png-straight.ts';
import type { ExportResult, FrozenPlan, FrozenSource, Raster } from './types.ts';
export type SourceJob={planId:string;decision:FrozenPlan['decision'];item:FrozenSource;filename:string;raster:Raster;directRaster?:boolean};
export type StreamOutput={metadata:ExportResult;bytes:Uint8Array;raster?:Raster;resampleMs?:number;pngMs?:number};
export type OutputEmitter=(output:StreamOutput)=>Promise<void>;
export async function executeSource(job:SourceJob, emit:OutputEmitter, signal?:AbortSignal):Promise<number>{
  const {item,filename,planId,decision}=job;
  const guard=()=>signal?.throwIfAborted();guard();
  const issues=quadIssues(item.corners);
  if(issues.length||item.inverseHomography.length!==9||item.inverseHomography.some(n=>!Number.isFinite(n)))throw new Error(`Invalid frozen geometry for ${filename}: ${issues.join(' ')}`);
  if(!Number.isInteger(item.canvas.width)||!Number.isInteger(item.canvas.height)||!Number.isFinite(item.canvas.x0)||!Number.isFinite(item.canvas.y0))throw new Error('Invalid master canvas.');
  const before=telemetry.finalResamples;
  const scale=item.outputScale??1;
  const resampleStarted=performance.now();
  const master=resampleMaster({source:job.raster,inverseHomography:item.inverseHomography,canvas:item.canvas,mode:'final',contour:item.contourPolicy==='preserve-contour'?item.contour:null,content:item.outputPlacement??null,kernel:scale>0&&scale<1/1.75?'area':'bilinear'});
  const resampleMs=performance.now()-resampleStarted;
  const layers=item.layers??[];
  const hasPartition=layers.some(l=>l.mode==='partition');
  const direct=job.directRaster===true&&!hasPartition&&layers.length===0;
  if(direct){
    guard();
    const metadata:ExportResult={planId,sourceId:item.sourceId,role:'corrected-master',filename:outputFilename(filename,item.sourceId,'corrected-master'),width:master.width,height:master.height,sha256:await sha256Hex(new Uint8Array(master.data.buffer,master.data.byteOffset,master.data.byteLength)),status:'verified',uncertain:item.uncertain||decision==='best-effort',warnings:[...item.warnings,decision==='best-effort'?'Best-effort release. Not fully validated.':'Frozen strict plan.'].filter(Boolean),originX:0,originY:0};
    guard();await emit({metadata,bytes:new Uint8Array(0),raster:master,resampleMs,pngMs:0});guard();
    return telemetry.finalResamples-before;
  }
  // Byte counter is independent of layer count and saturates at two.
  const owners=hasPartition?new Uint8Array(master.width*master.height):null;
  const emitRaster=async(raster:Raster,role:string,path:string,originX:number,originY:number,warnings:string[],partition:boolean)=>{
    guard();
    const pngStarted=performance.now();
    const bytes=await encodeStraightPng(raster);guard();
    const decoded=await decodeStraightPng(bytes);guard();
    const pngMs=performance.now()-pngStarted;
    if(!rgbaEqual(raster,decoded))throw new Error(`PNG straight-alpha verification failed: ${path}`);
    if(partition&&owners){
      if(originX!==0||originY!==0||decoded.width!==master.width||decoded.height!==master.height)throw new Error('Partition requires full-canvas registered outputs.');
      for(let p=0;p<owners.length;p++){
        const o=p*4;
        if(decoded.data[o+3]===0){if(decoded.data[o]||decoded.data[o+1]||decoded.data[o+2])throw new Error('Noncanonical transparent partition pixel.');continue;}
        if(master.data[o+3]===0||decoded.data[o]!==master.data[o]||decoded.data[o+1]!==master.data[o+1]||decoded.data[o+2]!==master.data[o+2]||decoded.data[o+3]!==master.data[o+3])throw new Error('Partition pixel differs from master.');
        owners[p]=Math.min(2,owners[p]+1);
      }
    }
    const metadata:ExportResult={planId,sourceId:item.sourceId,role,filename:path,width:raster.width,height:raster.height,sha256:await sha256Hex(bytes),status:'verified',uncertain:item.uncertain||decision==='best-effort',warnings,originX,originY};
    guard();await emit({metadata,bytes,resampleMs:role==='corrected-master'?resampleMs:0,pngMs});guard();
    // Yield in a no-worker fallback; synchronous resampling itself is not interruptible there.
    await new Promise<void>(resolve=>setTimeout(resolve,0));
  };
  await emitRaster(master,'corrected-master',outputFilename(filename,item.sourceId,'corrected-master'),0,0,[...item.warnings,decision==='best-effort'?'Best-effort release. Not fully validated.':'Frozen strict plan.',item.aspectProvenance==='estimated'?'Object proportions were estimated, not supplied as a known measurement.':'',item.outputPlacement&&(item.outputPlacement.width<item.canvas.width||item.outputPlacement.height<item.canvas.height||item.outputPlacement.x>0||item.outputPlacement.y>0)?'Transparent padding is not photographed content.':''].filter(Boolean),false);
  for(const layer of layers){
    guard();
    if(layer.polygon.length<3||layer.polygon.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)))throw new Error(`Invalid mask ${layer.role}`);
    if(layer.subtract&&(layer.subtract.length<3||layer.subtract.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y))))throw new Error(`Invalid subtract mask ${layer.role}`);
    if(layer.mode==='partition'&&layer.tight)throw new Error('Tight crops cannot be declared complementary full-canvas layers.');
    const carved=carveMask(master,layer.polygon,layer.subtract??null);
    const placed=layer.tight?tightCrop(carved):{raster:carved,originX:0,originY:0};
    await emitRaster(placed.raster,layer.role,`${layer.role}/${outputFilename(filename,item.sourceId,layer.role)}`,placed.originX,placed.originY,['Derived by pixel copy from the corrected master; no additional resampling.'],layer.mode==='partition');
  }
  if(owners){
    let missing=0,overlap=0,outside=0;
    for(let p=0;p<owners.length;p++){
      const visible=master.data[p*4+3]>0;
      if(visible&&owners[p]===0)missing++;
      if(owners[p]>1)overlap++;
      if(!visible&&owners[p])outside++;
    }
    if(missing||overlap||outside)throw new Error(`Complementary partition failed: ${missing} missing, ${overlap} overlapping, ${outside} outside master.`);
  }
  guard();return telemetry.finalResamples-before;
}
