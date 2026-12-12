import { createArchiveStage, type StagedArchive } from './archive-stage.ts';
import { runSource } from './source-worker-client.ts';
import { claimArchivePath, sha256Hex } from './io.ts';
import { decodeOriginal } from './decode.ts';
import { decodeStraightPng } from './png-straight.ts';
import { compatibilityNote, collectionDeliveryDecision, deckFilename, encodeDeckRaster, formatBytes, planArchiveSplits, summarizeDeliveries, thresholdProfile, TTOS_CURRENT, type DeckDelivery, type DeliveryStat } from './threshold.ts';
import { NEUTRAL_PADDING_HEX } from './canvas-padding.ts';
import type { ExportResult, FrozenPlan } from './types.ts';

export type ExportSourceInfo={id:string;filename:string;sha256:string;profileId:string|null;profileRevisionId:string|null;profileName:string|null};
export type BatchExportRequest={plan:FrozenPlan;sources:ExportSourceInfo[];includeOriginals:boolean;packageMode?:'studio'|'deck'|'future'|'current';sharedBackSourceId?:string|null;readBytes:(id:string)=>Promise<ArrayBuffer>;signal:AbortSignal;assertCurrent:()=>void;progress:(completed:number,total:number,detail:string)=>void};
export type BatchExportResult={stage:StagedArchive;blob:Blob;outputs:ExportResult[];resamples:number;deliveryNote:string|null;diagnostic:Uint8Array|null;importerCompatible:boolean|null};
export type DeliveryRecord=Omit<DeckDelivery,'bytes'>&{byteLength:number};

/** Metadata kept after the encoded bytes have been staged. The buffer itself is not retained. */
export function deliveryRecord(delivery: DeckDelivery): DeliveryRecord {
  return { filename: delivery.filename, format: delivery.format, width: delivery.width, height: delivery.height, sha256: delivery.sha256, encoderSetting: delivery.encoderSetting, chroma: delivery.chroma, withinPreferredBudget: delivery.withinPreferredBudget, meanAbs: delivery.meanAbs, note: delivery.note, census: delivery.census, byteLength: delivery.bytes.byteLength };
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
  const packageMode=req.packageMode==='current'?'current':req.packageMode==='future'||req.packageMode==='deck'?'future':'studio';
  const imagePackage=packageMode!=='studio';
  const deliveries:DeliveryRecord[]=[];
  let resamples=0,completed=0,order=0,unpacked=0;
  try{
    if(!req.plan.sources.length)throw new Error('No sources in frozen plan.');
    if(imagePackage){
      const layers=req.plan.sources.reduce((sum,source)=>sum+(source.layers?.length??0),0);
      if(layers>0)throw new Error('Complementary layers are present. A clean image collection must not include them as extra cards, and they are not lossy-encoded. Use the Scriptorium archive. Image quality was not reduced and no card was dropped.');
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
      if(imagePackage)req.progress(completed,req.plan.sources.length,`Encoding image ${order} of ${req.plan.sources.length}`);
      const count=await runSource({planId:req.plan.id,decision:req.plan.decision,item,filename:info.filename,raster:decoded.raster},async output=>{
        guard();
        if(!imagePackage){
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
      if(!imagePackage&&req.includeOriginals){const filename=claimArchivePath(paths,`originals/${info.filename.replace(/[/\\]/g,'_')}`);await stage.zip.add(filename,new Uint8Array(bytes));originalEntries.push({sourceId:item.sourceId,filename,sha256:actual});}
      completed++;req.progress(completed,req.plan.sources.length,`Staged ${info.filename}`);
      }catch(error){
        if(error instanceof Error&&error.name==='AbortError')throw error;
        const cause=error instanceof Error?error.message:'Export failed.';
        const operation=/jpeg/i.test(cause)?'JPEG encoding':imagePackage?'Collection export':'Export';
        throw new Error(exportFailure(order||completed+1,req.plan.sources.length,operation,cause));
      }
    }
    guard();if(resamples!==req.plan.sources.length)throw new Error('Final resampling count does not match included masters.');
    const json=async(name:string,data:unknown)=>{guard();await stage.zip.add(claimArchivePath(paths,name),new TextEncoder().encode(JSON.stringify(data,null,2)));};
    let deliveryNote:string|null=null;
    let diagnostic:Uint8Array|null=null;
    let importerCompatible:boolean|null=null;
    if(imagePackage){
      const profile=thresholdProfile(req.plan.outputPolicy?.fidelity==='threshold'?req.plan.outputPolicy.thresholdProfile:'standard');
      const paddingPolicy=req.plan.outputPolicy?.thresholdPadding==='color'||req.plan.outputPolicy?.thresholdPadding==='preserve'?req.plan.outputPolicy.thresholdPadding:'neutral';
      const stats:DeliveryStat[]=deliveries.map(item=>({filename:item.filename,format:item.format,byteLength:item.byteLength,width:item.width,height:item.height,withinPreferredBudget:item.withinPreferredBudget,note:item.note,census:item.census??null}));
      const summary=summarizeDeliveries(stats);
      const decision=collectionDeliveryDecision(packageMode,deliveries.length,unpacked);
      importerCompatible=decision.compatible;
      const splits=planArchiveSplits(deliveries.map(item=>({filename:item.filename,bytes:item.byteLength})),TTOS_CURRENT.maxUnpackedBytes);
      const backId=req.sharedBackSourceId??req.plan.outputPolicy?.sharedBackSourceId??null;
      const back=backId?req.plan.sources.find(source=>source.sourceId===backId)??null:null;
      const kept=!decision.compatible
        ? packageMode==='current'
          ? ` Your collection is prepared, but exceeds the current TToS import limit. ${decision.reason} The encoded file was kept. Resolution was not reduced, and no image was dropped.`
          : ` This future-ready collection is above the current importer limit of ${formatBytes(TTOS_CURRENT.maxUnpackedBytes)} and ${TTOS_CURRENT.maxCards} cards. It was kept at the selected quality. Current TToS may not import it.`
        : packageMode==='future'
          ? ' Future-ready collections are not limited to the current importer. Current TToS may still reduce or refuse a file this large.'
          : '';
      const splitNote=!decision.compatible&&splits.length>1
        ? ` An ordered split under ${formatBytes(TTOS_CURRENT.maxUnpackedBytes)} would be ${splits.length} archives (${splits.map(part=>`${part.filenames[0]} through ${part.filenames[part.filenames.length-1]}`).join('; ')}). Current TToS is not claimed to merge those archives. They were not written as separate files.`
        : '';
      deliveryNote=`Encoding finished and the archive was verified. ${summary.prose} Total ${formatBytes(unpacked)}.${kept}${splitNote} Preferred ranges are targets, not limits.`;
      const report={
        schema:'scriptorium-encoding-diagnostic/1',
        application:'The Scriptorium',
        profile:profile.label,
        profileId:profile.id,
        package:packageMode,
        images:deliveries.length,
        jpegImages:summary.jpegImages,
        pngImages:summary.pngImages,
        jpegBytes:summary.jpegBytes,
        pngBytes:summary.pngBytes,
        totalBytes:summary.totalBytes,
        averageBytes:summary.averageBytes,
        largest:summary.largest,
        overBudget:summary.overBudget,
        pngReasons:summary.pngReasons,
        importerCompatible,
        importerLimit:decision.reason||`Within ${formatBytes(TTOS_CURRENT.maxUnpackedBytes)} and ${TTOS_CURRENT.maxCards} cards.`,
        splitPlan:splits,
        sharedBack:back?{sourceId:back.sourceId,designatedBy:'user' as const,note:'The current importer was not verified to use this designation. It was not inferred from the picture, filename, or order.'}:null,
        reportedObservation:'A reported 79-image export totaled 557,153,882 bytes, about 7.1 MB an image. That average matches PNG masters more than the earlier inspected JPEG average near 638 KB. The JPEG and PNG counts in this report are the measurement for the collection that produced it, not that reported export.',
        imagesDetail:deliveries.map((item,index)=>{
          const source=req.plan.sources[index];
          return {filename:item.filename,format:item.format,width:item.width,height:item.height,bytes:item.byteLength,sha256:item.sha256,encoderSetting:item.encoderSetting,chroma:item.chroma,withinPreferredBudget:item.withinPreferredBudget,meanAbs:item.meanAbs,note:item.note,census:item.census??null,sourceId:source?.sourceId??null,originalSha256:source?.sha256??null,nativeExtent:source?.nativeExtent??null,canvas:source?.canvas??null,outputPlacement:source?.outputPlacement??null,outputScale:source?.outputScale??null};
        }),
      };
      diagnostic=new TextEncoder().encode(JSON.stringify(report,null,2));
      await json('threshold-edition.json',{
        schema:'threshold-edition/1',
        application:'The Threshold of Solace',
        studio:'The Scriptorium',
        profile,
        package:packageMode,
        canvasPadding:{
          policy:paddingPolicy,
          color:paddingPolicy==='color'?req.plan.outputPolicy?.thresholdPaddingColor??NEUTRAL_PADDING_HEX:paddingPolicy==='neutral'?NEUTRAL_PADDING_HEX:null,
          disclosure:'Opaque padding is applied only to fully transparent pixels outside the placed photograph, and only for a Threshold JPEG. It is not a second resample. Interior transparency, preserved contours, missing source samples, and advanced layers are not filled. The Scriptorium archive keeps the transparent master.',
        },
        compatibilityNote:packageMode==='future'
          ? `${compatibilityNote(profile.id)} This package does not apply the current importer's ${TTOS_CURRENT.maxCards}-card or ${formatBytes(TTOS_CURRENT.maxUnpackedBytes)} limit.`
          : `${compatibilityNote(profile.id)} This package records whether the encoded collection is within the current importer's ${TTOS_CURRENT.maxCards}-card and ${formatBytes(TTOS_CURRENT.maxUnpackedBytes)} limits. Exceeding them does not discard the file.`,
        currentImporter:TTOS_CURRENT,
        importerCompatible,
        sharedBack:report.sharedBack,
        encoding:report,
      });
    }else{
      const details=outputs.map(out=>({...out,...Object.fromEntries(Object.entries(sourceInfo.get(out.sourceId)??{}).filter(([k])=>k.startsWith('profile')))}));
      const proportions=req.plan.sources.map(s=>({sourceId:s.sourceId,aspectProvenance:s.aspectProvenance??'unset',geometricallyUncertain:s.uncertain}));
      const thresholdEdition=req.plan.outputPolicy?.fidelity==='threshold'?{profile:thresholdProfile(req.plan.outputPolicy.thresholdProfile),compatibilityNote:compatibilityNote(thresholdProfile(req.plan.outputPolicy.thresholdProfile).id),native:req.plan.sources.map(s=>({sourceId:s.sourceId,nativeExtent:s.nativeExtent??null,canvas:s.canvas})),actualEncodedBytes:null,actualEncodedBytesNote:'The Scriptorium archive stores verified PNG masters. Measured JPEG bytes exist only in a deck import package.'}:null;
      const manifest={application:'The Scriptorium',schema:'scriptorium-export/1',planId:req.plan.id,decision:req.plan.decision,fullyValidated:req.plan.decision==='strict'&&req.plan.waivedGates.length===0&&outputs.every(o=>o.status==='verified'&&!o.uncertain),resamples,staging:stage.kind,outputs,originals:originalEntries};
      const quality={application:'The Scriptorium',planId:req.plan.id,decision:req.plan.decision,waivedGates:req.plan.waivedGates,authorizedOmissions:req.plan.authorizedOmissions??[],proportions,proportionsNote:'Estimated proportions are disclosed here. They are not a geometric failure and do not by themselves set uncertain or fullyValidated.',outputPolicy:req.plan.outputPolicy??null,placement:req.plan.sources.map(s=>({sourceId:s.sourceId,canvas:s.canvas,outputPlacement:s.outputPlacement??null,outputScale:s.outputScale??null,nativeExtent:s.nativeExtent??null})),actualCompletedFinalResamples:resamples,sourceHashes:req.plan.sources.map(s=>({sourceId:s.sourceId,sha256:s.sha256})),outputs:details,...(thresholdEdition?{thresholdEdition}:{})};
      await json('manifest.json',manifest);await json('quality-report.json',quality);await json('frozen-plan.json',{...req.plan,sourceProfiles:req.sources});
    }
    guard();await stage.zip.finish();guard();const blob=await stage.file();guard();
    return {stage,blob,outputs,resamples,deliveryNote,diagnostic,importerCompatible};
  }catch(e){await stage.dispose().catch(()=>{});throw e;}
}

async function deckDelivery(plan:FrozenPlan,png:Uint8Array,metadata:ExportResult,sourceFilename:string,order:number,signal:AbortSignal):Promise<DeckDelivery>{
  const policy=plan.outputPolicy;
  const profile=policy?.fidelity==='threshold'?thresholdProfile(policy.thresholdProfile):null;
  if(!profile||profile.encoding==='png'){
    const filename=deckFilename(order,sourceFilename,'png');
    return {filename,bytes:png,format:'png',width:metadata.width,height:metadata.height,sha256:metadata.sha256,encoderSetting:null,chroma:null,withinPreferredBudget:null,meanAbs:0,census:null,note:profile?'Archival PNG. The corrected raster was not reduced to meet a byte target.':'This fidelity keeps the verified PNG. It was not lossy-encoded.'};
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
