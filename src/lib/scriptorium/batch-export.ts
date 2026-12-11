import { createArchiveStage, type StagedArchive } from './archive-stage.ts';
import { runSource } from './source-worker-client.ts';
import { claimArchivePath, sha256Hex } from './io.ts';
import { decodeOriginal } from './decode.ts';
import { decodeStraightPng } from './png-straight.ts';
import { compatibilityNote, deckFilename, encodeDeckRaster, refuseDeckPackage, thresholdProfile, TTOS_CURRENT, type DeckDelivery } from './threshold.ts';
import { NEUTRAL_PADDING_HEX } from './canvas-padding.ts';
import type { ExportResult, FrozenPlan } from './types.ts';

export type ExportSourceInfo={id:string;filename:string;sha256:string;profileId:string|null;profileRevisionId:string|null;profileName:string|null};
export type BatchExportRequest={plan:FrozenPlan;sources:ExportSourceInfo[];includeOriginals:boolean;packageMode?:'studio'|'deck';readBytes:(id:string)=>Promise<ArrayBuffer>;signal:AbortSignal;assertCurrent:()=>void;progress:(completed:number,total:number,detail:string)=>void};
export type BatchExportResult={stage:StagedArchive;blob:Blob;outputs:ExportResult[];resamples:number;deliveryNote:string|null};
export type DeliveryRecord=Omit<DeckDelivery,'bytes'>&{byteLength:number};

/** Metadata kept after the encoded bytes have been staged. The buffer itself is not retained. */
export function deliveryRecord(delivery: DeckDelivery): DeliveryRecord {
  return { filename: delivery.filename, format: delivery.format, width: delivery.width, height: delivery.height, sha256: delivery.sha256, encoderSetting: delivery.encoderSetting, chroma: delivery.chroma, withinPreferredBudget: delivery.withinPreferredBudget, meanAbs: delivery.meanAbs, note: delivery.note, byteLength: delivery.bytes.byteLength };
}

export function exportFailure(index: number, total: number, operation: string, cause: string): string {
  return `${operation} failed while preparing image ${index} of ${total}. ${cause}`;
}

/** The only publication point is the caller after this returns successfully. */
export async function stageBatchExport(req:BatchExportRequest):Promise<BatchExportResult>{
  const guard=()=>{req.signal.throwIfAborted();req.assertCurrent();};guard();
  const stage=await createArchiveStage(req.signal);
  const paths=new Set<string>(),outputs:ExportResult[]=[],originalEntries:Array<{sourceId:string;filename:string;sha256:string}>=[];
  const sourceInfo=new Map(req.sources.map(s=>[s.id,s]));
  const packageMode=req.packageMode==='deck'?'deck':'studio';
  const deliveries:DeliveryRecord[]=[];
  let resamples=0,completed=0,order=0,unpacked=0;
  try{
    if(!req.plan.sources.length)throw new Error('No sources in frozen plan.');
    if(packageMode==='deck'){
      const refused=refuseDeckPackage(req.plan.sources.length,req.plan.sources.reduce((sum,source)=>sum+(source.layers?.length??0),0),null);
      if(!refused.ok)throw new Error(`${refused.reason} ${refused.alternative}`);
    }
    const ids=new Set<string>();
    for(const item of req.plan.sources){
      try{
      guard();if(ids.has(item.sourceId))throw new Error('Duplicate source in frozen plan.');ids.add(item.sourceId);
      const info=sourceInfo.get(item.sourceId);if(!info)throw new Error(`Unknown frozen source ${item.sourceId}`);
      req.progress(completed,req.plan.sources.length,`Verifying ${info.filename}`);
      const bytes=await req.readBytes(item.sourceId);guard();
      const actual=await sha256Hex(bytes);guard();
      if(actual!==item.sha256||actual!==info.sha256)throw new Error(`Original checksum mismatch: ${info.filename}`);
      const decoded=await decodeOriginal(bytes);guard();
      order+=1;
      if(packageMode==='deck')req.progress(completed,req.plan.sources.length,`Encoding image ${order} of ${req.plan.sources.length}`);
      const count=await runSource({planId:req.plan.id,decision:req.plan.decision,item,filename:info.filename,raster:decoded.raster},async output=>{
        guard();
        if(packageMode==='studio'){
          const filename=claimArchivePath(paths,output.metadata.filename);
          await stage.zip.add(filename,output.bytes);guard();outputs.push({...output.metadata,filename});
          return;
        }
        if(output.metadata.role!=='corrected-master')throw new Error('A deck archive received an extra image. Use the Scriptorium archive. Nothing was lossy-encoded.');
        const delivery=await deckDelivery(req.plan,output.bytes,output.metadata,info.filename,order,req.signal);
        const filename=claimArchivePath(paths,delivery.filename);
        await stage.zip.add(filename,delivery.bytes);guard();
        const record=deliveryRecord(delivery);
        unpacked+=record.byteLength;
        deliveries.push(record);
        outputs.push({planId:req.plan.id,sourceId:item.sourceId,role:'corrected-master',filename,width:record.width,height:record.height,sha256:record.sha256,status:'verified',uncertain:item.uncertain||req.plan.decision==='best-effort',warnings:[record.note],originX:0,originY:0});
      },req.signal);
      guard();if(count!==1)throw new Error(`Unexpected resample count for ${info.filename}`);resamples+=count;
      if(packageMode==='studio'&&req.includeOriginals){const filename=claimArchivePath(paths,`originals/${info.filename.replace(/[/\\]/g,'_')}`);await stage.zip.add(filename,new Uint8Array(bytes));originalEntries.push({sourceId:item.sourceId,filename,sha256:actual});}
      completed++;req.progress(completed,req.plan.sources.length,`Staged ${info.filename}`);
      }catch(error){
        if(error instanceof Error&&error.name==='AbortError')throw error;
        const cause=error instanceof Error?error.message:'Export failed.';
        const operation=/jpeg/i.test(cause)?'JPEG encoding':packageMode==='deck'?'Deck export':'Export';
        throw new Error(exportFailure(order||completed+1,req.plan.sources.length,operation,cause));
      }
    }
    guard();if(resamples!==req.plan.sources.length)throw new Error('Final resampling count does not match included masters.');
    const json=async(name:string,data:unknown)=>{guard();await stage.zip.add(claimArchivePath(paths,name),new TextEncoder().encode(JSON.stringify(data,null,2)));};
    let deliveryNote:string|null=null;
    if(packageMode==='deck'){
      const refused=refuseDeckPackage(req.plan.sources.length,0,unpacked);
      if(!refused.ok)throw new Error(`${refused.reason} ${refused.alternative}`);
      const profile=thresholdProfile(req.plan.outputPolicy?.fidelity==='threshold'?req.plan.outputPolicy.thresholdProfile:'standard');
      const paddingPolicy=req.plan.outputPolicy?.thresholdPadding==='color'||req.plan.outputPolicy?.thresholdPadding==='preserve'?req.plan.outputPolicy.thresholdPadding:'neutral';
      await json('threshold-edition.json',{
        schema:'threshold-edition/1',
        application:'The Threshold of Solace',
        studio:'The Scriptorium',
        profile,
        package:'deck',
        canvasPadding:{
          policy:paddingPolicy,
          color:paddingPolicy==='color'?req.plan.outputPolicy?.thresholdPaddingColor??NEUTRAL_PADDING_HEX:paddingPolicy==='neutral'?NEUTRAL_PADDING_HEX:null,
          disclosure:'Opaque padding is applied only to fully transparent pixels outside the placed photograph, and only for a Threshold deck JPEG. It is not a second resample. Interior transparency, preserved contours, missing source samples, and advanced layers are not filled. The Scriptorium archive keeps the transparent master.',
        },
        compatibilityNote:req.plan.outputPolicy?.fidelity==='threshold'?compatibilityNote(profile.id):'This deck archive is one corrected image per source. It is not a claim that the current importer preserves a larger Scriptorium master.',
        currentImporter:TTOS_CURRENT,
        images:deliveries.map((item,index)=>{
          const source=req.plan.sources[index];
          return {filename:item.filename,format:item.format,width:item.width,height:item.height,bytes:item.byteLength,sha256:item.sha256,encoderSetting:item.encoderSetting,chroma:item.chroma,withinPreferredBudget:item.withinPreferredBudget,meanAbs:item.meanAbs,note:item.note,sourceId:source?.sourceId??null,originalSha256:source?.sha256??null,nativeExtent:source?.nativeExtent??null,canvas:source?.canvas??null,outputPlacement:source?.outputPlacement??null,outputScale:source?.outputScale??null};
        }),
      });
      const low=profile.budget?.[0]??null;
      const high=profile.budget?.[1]??null;
      let under=0,inside=0,over=0;
      for(const item of deliveries){
        if(item.format!=='jpeg'||low==null||high==null)continue;
        if(item.byteLength>high)over+=1;
        else if(item.byteLength<low)under+=1;
        else inside+=1;
      }
      const pngs=deliveries.filter(item=>item.format==='png').length;
      const jpegs=deliveries.length-pngs;
      deliveryNote=`${deliveries.length} image${deliveries.length===1?'':'s'}. ${jpegs} JPEG, ${pngs} PNG. Actual encoded size ${unpacked} bytes. ${inside} inside the preferred range, ${under} under the minimum and left as encoded${over?`, ${over} kept larger so detail would not be crushed`:''}. Preferred ranges are targets, not limits.`;
    }else{
      const details=outputs.map(out=>({...out,...Object.fromEntries(Object.entries(sourceInfo.get(out.sourceId)??{}).filter(([k])=>k.startsWith('profile')))}));
      const proportions=req.plan.sources.map(s=>({sourceId:s.sourceId,aspectProvenance:s.aspectProvenance??'unset',geometricallyUncertain:s.uncertain}));
      const thresholdEdition=req.plan.outputPolicy?.fidelity==='threshold'?{profile:thresholdProfile(req.plan.outputPolicy.thresholdProfile),compatibilityNote:compatibilityNote(thresholdProfile(req.plan.outputPolicy.thresholdProfile).id),native:req.plan.sources.map(s=>({sourceId:s.sourceId,nativeExtent:s.nativeExtent??null,canvas:s.canvas})),actualEncodedBytes:null,actualEncodedBytesNote:'The Scriptorium archive stores verified PNG masters. Measured JPEG bytes exist only in a deck import package.'}:null;
      const manifest={application:'The Scriptorium',schema:'scriptorium-export/1',planId:req.plan.id,decision:req.plan.decision,fullyValidated:req.plan.decision==='strict'&&req.plan.waivedGates.length===0&&outputs.every(o=>o.status==='verified'&&!o.uncertain),resamples,staging:stage.kind,outputs,originals:originalEntries};
      const quality={application:'The Scriptorium',planId:req.plan.id,decision:req.plan.decision,waivedGates:req.plan.waivedGates,authorizedOmissions:req.plan.authorizedOmissions??[],proportions,proportionsNote:'Estimated proportions are disclosed here. They are not a geometric failure and do not by themselves set uncertain or fullyValidated.',outputPolicy:req.plan.outputPolicy??null,placement:req.plan.sources.map(s=>({sourceId:s.sourceId,canvas:s.canvas,outputPlacement:s.outputPlacement??null,outputScale:s.outputScale??null,nativeExtent:s.nativeExtent??null})),actualCompletedFinalResamples:resamples,sourceHashes:req.plan.sources.map(s=>({sourceId:s.sourceId,sha256:s.sha256})),outputs:details,...(thresholdEdition?{thresholdEdition}:{})};
      await json('manifest.json',manifest);await json('quality-report.json',quality);await json('frozen-plan.json',{...req.plan,sourceProfiles:req.sources});
    }
    guard();await stage.zip.finish();guard();const blob=await stage.file();guard();
    return {stage,blob,outputs,resamples,deliveryNote};
  }catch(e){await stage.dispose().catch(()=>{});throw e;}
}

async function deckDelivery(plan:FrozenPlan,png:Uint8Array,metadata:ExportResult,sourceFilename:string,order:number,signal:AbortSignal):Promise<DeckDelivery>{
  const policy=plan.outputPolicy;
  const profile=policy?.fidelity==='threshold'?thresholdProfile(policy.thresholdProfile):null;
  if(!profile||profile.encoding==='png'){
    const filename=deckFilename(order,sourceFilename,'png');
    return {filename,bytes:png,format:'png',width:metadata.width,height:metadata.height,sha256:metadata.sha256,encoderSetting:null,chroma:null,withinPreferredBudget:null,meanAbs:0,note:profile?'Archival PNG. The corrected raster was not reduced to meet a byte target.':'Deck import keeps the verified PNG for this fidelity. It was not lossy-encoded.'};
  }
  const raster=await decodeStraightPng(png);
  const source=plan.sources.find(item=>item.sourceId===metadata.sourceId);
  const paddingPolicy=policy?.thresholdPadding==='color'||policy?.thresholdPadding==='preserve'?policy.thresholdPadding:'neutral';
  return encodeDeckRaster(raster,profile,deckFilename(order,sourceFilename,'jpg'),signal,{
    policy:paddingPolicy,
    color:policy?.thresholdPaddingColor??null,
    placement:source?.outputPlacement??null,
    contourPolicy:source?.contourPolicy??null,
    layerCount:source?.layers?.length??0,
  });
}
