import { createArchiveStage, type StagedArchive } from './archive-stage.ts';
import { quadIssues } from './geometry.ts';
import { runSource } from './source-worker-client.ts';
import { claimArchivePath, sha256Hex } from './io.ts';
import { decodeOriginal } from './decode.ts';
import { decodeStraightPng } from './png-straight.ts';
import { compatibilityNote, collectionDeliveryDecision, deckFilename, encodeDeckRaster, formatBytes, planArchiveSplits, summarizeDeliveries, thresholdProfile, TTOS_CURRENT, type DeckDelivery, type DeliveryStat } from './threshold.ts';
import type { JpegAttempt } from './jpeg-baseline.ts';
import type { WorkerObservation } from './stall-trace.ts';
import type { ShadowReport } from './shadow-pass.ts';
import { NEUTRAL_PADDING_HEX } from './canvas-padding.ts';
import { cardsCsv, neutralDeckSettings, partitionCollection, reliquaryCardRow, reliquaryEntryName, reliquaryStructureIssues, type ReliquaryLayout } from './reliquary.ts';
import { reliquaryAboutEntry } from './deck-about.ts';
import { buildReviewPack, reviewBlockers, reviewPackActive, reviewRecordsFromBatch, type ReviewOutput } from './review-ledger.ts';
import { autonomousArchiveFiles } from './autonomous-diagnostic.ts';
export { reviewPackActive };
import type { AutoMetrics } from './auto-prepare.ts';
import type { BatchState, ExportResult, FrozenPlan } from './types.ts';

export type ExportSourceInfo={id:string;filename:string;sha256:string;profileId:string|null;profileRevisionId:string|null;profileName:string|null};
export type BatchExportRequest={plan:FrozenPlan;sources:ExportSourceInfo[];includeOriginals:boolean;packageMode?:'studio'|'deck'|'future'|'current'|'reliquary';sharedBackSourceId?:string|null;cardOrder?:string[];deckAboutJson?:string|null;readBytes:(id:string)=>Promise<ArrayBuffer>;readRaster?:(id:string)=>Promise<{width:number;height:number;data:Uint8ClampedArray}|null>;signal:AbortSignal;assertCurrent:()=>void;progress:(completed:number,total:number,detail:string)=>void;review?:{batch:BatchState;metrics:AutoMetrics|null}|null};
export type BatchExportResult={stage:StagedArchive;blob:Blob;outputs:ExportResult[];resamples:number;deliveryNote:string|null;diagnostic:Uint8Array|null;importerCompatible:boolean|null};

type SourceTiming={
  sourceId:string;
  filename:string;
  order:number;
  readMs:number;
  hashMs:number;
  decodeMs:number;
  resampleMs:number;
  pngMs:number;
  encodeMs:number;
  zipMs:number;
  elapsedMs:number;
  bytes:number;
  format:string;
  encoderSetting:number|null;
  jpegForwardMs:number|null;
  jpegAttempts:JpegAttempt[]|null;
  pngRoundtrip:'verified'|'skipped-jpeg-master';
  sourceWorker:WorkerObservation|null;
  jpegWorker:WorkerObservation|null;
  photographic:ShadowReport|null;
};
export type DeliveryRecord=Omit<DeckDelivery,'bytes'|'jpegForwardMs'|'jpegAttempts'>&{byteLength:number};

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
  const archiveStarted=performance.now();
  const stage=await createArchiveStage(req.signal);
  const paths=new Set<string>(),outputs:ExportResult[]=[],originalEntries:Array<{sourceId:string;filename:string;sha256:string}>=[];
  const sourceInfo=new Map(req.sources.map(s=>[s.id,s]));
  const packageMode=req.packageMode==='current'?'current':req.packageMode==='reliquary'?'reliquary':req.packageMode==='future'||req.packageMode==='deck'?'future':'studio';
  const imagePackage=packageMode!=='studio';
  const deliveries:DeliveryRecord[]=[];
  const staged:Array<DeliveryRecord&{sourceId:string;role:'card-face'|'shared-back'|'collection'|'reserved-back';faceNumber:number|null;basename:string;filename:string}>=[];
  let resamples=0,completed=0,order=0,unpacked=0;
  const jpegPackage=imagePackage&&req.plan.outputPolicy?.fidelity==='threshold'&&thresholdProfile(req.plan.outputPolicy.thresholdProfile).encoding==='jpeg';
  const sourceTimings:SourceTiming[]=[];
  const collectionIds=req.plan.sources.map(source=>source.sourceId);
  const explicitBack=req.sharedBackSourceId!==undefined?req.sharedBackSourceId:(req.plan.outputPolicy?.sharedBackSourceId??null);
  const reserved=new Set(req.plan.outputPolicy?.reservedSourceIds??[]);
  const blocked=new Set(req.plan.sources.filter(source=>quadIssues(source.corners).length>0||source.inverseHomography.length!==9||source.inverseHomography.some(value=>!Number.isFinite(value))).map(source=>source.sourceId));
  const quarantine=new Set([...reserved].filter(id=>id!==explicitBack&&!blocked.has(id)));
  const backBlocked=!!explicitBack&&blocked.has(explicitBack);
  const effectiveBack=backBlocked?null:explicitBack;
  const playableIds=collectionIds.filter(id=>!quarantine.has(id)&&!blocked.has(id));
  const requestedOrder=req.cardOrder!==undefined?req.cardOrder:(req.plan.outputPolicy?.cardOrder??[]);
  const layout:ReliquaryLayout|null=packageMode==='reliquary'?partitionCollection(playableIds,requestedOrder,effectiveBack):null;
  const byId=new Map(req.plan.sources.map(source=>[source.sourceId,source]));
  const sequence=(layout?[...layout.order.map(id=>{const item=byId.get(id);if(!item)throw new Error('Deck order named a photograph that is not in the plan.');return item;}),...[...quarantine].map(id=>byId.get(id)).filter((item):item is FrozenPlan['sources'][number]=>!!item)]:req.plan.sources).filter(item=>!blocked.has(item.sourceId));
  try{
    if(!req.plan.sources.length)throw new Error('No sources in frozen plan.');
    if(imagePackage){
      const layers=req.plan.sources.reduce((sum,source)=>sum+(source.layers?.length??0),0);
      if(layers>0)throw new Error('Complementary layers are present. A clean image collection must not include them as extra cards, and they are not lossy-encoded. Use the Scriptorium archive. Image quality was not reduced and no card was dropped.');
    }
    const ids=new Set<string>();
    for(const item of sequence){
      try{
      guard();if(ids.has(item.sourceId))throw new Error('Duplicate source in frozen plan.');ids.add(item.sourceId);
      const info=sourceInfo.get(item.sourceId);if(!info)throw new Error(`Unknown frozen source ${item.sourceId}`);
      const sourceStarted=performance.now();
      req.progress(completed,req.plan.sources.length,`Verifying ${info.filename}`);
      const readStarted=performance.now();
      const bytes=await req.readBytes(item.sourceId);guard();
      const readMs=performance.now()-readStarted;
      const hashStarted=performance.now();
      const actual=await sha256Hex(bytes);guard();
      const hashMs=performance.now()-hashStarted;
      if(actual!==item.sha256||actual!==info.sha256)throw new Error(`Original checksum mismatch: ${info.filename}`);
      const decodeStarted=performance.now();
      const cached=req.readRaster?await req.readRaster(item.sourceId):null;
      const decoded=cached?{raster:cached}:await decodeOriginal(bytes);guard();
      const decodeMs=performance.now()-decodeStarted;
      order+=1;
      if(imagePackage)req.progress(completed,req.plan.sources.length,`Encoding image ${order} of ${req.plan.sources.length}`);
      let stagedTiming:SourceTiming|null=null;
      let sourceWorker:WorkerObservation|null=null;
      const count=await runSource({planId:req.plan.id,decision:req.plan.decision,item,filename:info.filename,raster:decoded.raster,directRaster:jpegPackage},async output=>{
        guard();
        if(!imagePackage){
          const zipStarted=performance.now();
          const filename=claimArchivePath(paths,output.metadata.filename);
          await stage.zip.add(filename,output.bytes);guard();
          const zipMs=performance.now()-zipStarted;
          outputs.push({...output.metadata,filename});
          stagedTiming={sourceId:item.sourceId,filename:info.filename,order,readMs,hashMs,decodeMs,resampleMs:output.resampleMs??0,pngMs:output.pngMs??0,encodeMs:0,zipMs,elapsedMs:performance.now()-sourceStarted,bytes:output.bytes.byteLength,format:'png',encoderSetting:null,jpegForwardMs:null,jpegAttempts:null,pngRoundtrip:'verified',sourceWorker,jpegWorker:null,photographic:null};
          return;
        }
        if(output.metadata.role!=='corrected-master')throw new Error('A deck archive received an extra image. Use the Scriptorium archive. Nothing was lossy-encoded.');
        const profileNow=req.plan.outputPolicy?.fidelity==='threshold'?thresholdProfile(req.plan.outputPolicy.thresholdProfile):null;
        const extension=!profileNow||profileNow.encoding==='png'?'png':'jpg';
        const quarantined=quarantine.has(item.sourceId);
        const safeStem=(info.filename.replace(/\.[^.]+$/,'').replace(/[\\/:*?"<>|]+/g,'-')||'back').slice(0,54);
        const named=quarantined
          ? {path:`review/back-candidates/${String(order).padStart(3,'0')}-${safeStem}.${extension}`,filename:`${String(order).padStart(3,'0')}-${safeStem}.${extension}`,role:'reserved-back' as const,faceNumber:null}
          : layout?reliquaryEntryName(layout,item.sourceId,extension):null;
        const encodeStarted=performance.now();
        const delivery=await deckDelivery(req.plan,output.bytes,output.metadata,info.filename,named?.faceNumber??order,req.signal,named?.path,output.raster??null);
        const encodeMs=performance.now()-encodeStarted;
        const zipStarted=performance.now();
        const filename=claimArchivePath(paths,delivery.filename);
        await stage.zip.add(filename,delivery.bytes);guard();
        const zipMs=performance.now()-zipStarted;
        const record=deliveryRecord(delivery);
        unpacked+=record.byteLength;
        deliveries.push(record);
        const basename=filename.split('/').pop()??filename;
        staged.push({...record,sourceId:item.sourceId,role:named?.role??'collection',faceNumber:named?.faceNumber??null,basename,filename});
        outputs.push({planId:req.plan.id,sourceId:item.sourceId,role:'corrected-master',filename,width:record.width,height:record.height,sha256:record.sha256,status:'verified',uncertain:item.uncertain||req.plan.decision==='best-effort',warnings:[record.note],originX:0,originY:0});
        stagedTiming={sourceId:item.sourceId,filename:info.filename,order,readMs,hashMs,decodeMs,resampleMs:output.resampleMs??0,pngMs:output.pngMs??0,encodeMs,zipMs,elapsedMs:performance.now()-sourceStarted,bytes:record.byteLength,format:record.format,encoderSetting:record.encoderSetting,jpegForwardMs:delivery.jpegForwardMs,jpegAttempts:delivery.jpegAttempts,pngRoundtrip:output.raster?'skipped-jpeg-master':'verified',sourceWorker,jpegWorker:delivery.jpegWorker??null,photographic:delivery.photographic??null};
      },req.signal,(stall)=>{sourceWorker=stall;});
      const recorded=stagedTiming as SourceTiming|null;
      if(recorded)recorded.sourceWorker=sourceWorker;
      guard();if(count!==1)throw new Error(`Unexpected resample count for ${info.filename}`);resamples+=count;
      if(stagedTiming)sourceTimings.push(stagedTiming);
      // Originals are never written into the diagnostic archive. Record a reference for the separate uploaded zip.
      const refName=`uploaded-zip/${info.filename.replace(/[/\\]/g,'_')}`;
      originalEntries.push({sourceId:item.sourceId,filename:refName,sha256:actual});
      completed++;req.progress(completed,req.plan.sources.length,`Staged ${info.filename}`);
      }catch(error){
        if(error instanceof Error&&error.name==='AbortError')throw error;
        const cause=error instanceof Error?error.message:'Export failed.';
        const operation=/jpeg/i.test(cause)?'JPEG encoding':imagePackage?'Collection export':'Export';
        throw new Error(exportFailure(order||completed+1,req.plan.sources.length,operation,cause));
      }
    }
    guard();if(resamples!==sequence.length)throw new Error('Final resampling count does not match included masters.');
    let sidecarBytes=0;
    let aboutWritten = false;
    const json=async(name:string,data:unknown)=>{guard();const bytes=new TextEncoder().encode(JSON.stringify(data,null,2));sidecarBytes+=bytes.byteLength;await stage.zip.add(claimArchivePath(paths,name),bytes);};
    let deliveryNote:string|null=null;
    let diagnostic:Uint8Array|null=null;
    let importerCompatible:boolean|null=null;
    if(imagePackage){
      const faces=staged.filter(item=>item.role==='card-face').sort((a,b)=>(a.faceNumber??0)-(b.faceNumber??0));
      const backStaged=staged.find(item=>item.role==='shared-back')??null;
      if(layout&&faces.length!==layout.faces.length)throw new Error('Card face count does not match the export order.');
      if(layout&&faces.length){
        const csv=cardsCsv(faces.map(face=>reliquaryCardRow(face.faceNumber??0,face.basename)));
        const deck=neutralDeckSettings(backStaged?.basename??null);
        guard();
        const csvBytes=new TextEncoder().encode(csv);
        sidecarBytes+=csvBytes.byteLength;
        await stage.zip.add(claimArchivePath(paths,'cards.csv'),csvBytes);
        await json('deck.json',deck);
        const aboutEntry = packageMode === 'reliquary' ? reliquaryAboutEntry(req.deckAboutJson) : null;
        if (aboutEntry) {
          sidecarBytes += aboutEntry.bytes.byteLength;
          await stage.zip.add(claimArchivePath(paths, aboutEntry.name), aboutEntry.bytes);
          aboutWritten = true;
        }
        const structure = reliquaryStructureIssues(['cards.csv', 'deck.json', ...faces.map((item) => item.filename), ...(backStaged?[backStaged.filename]:[])]);
        if (structure.length) throw new Error(`The deck archive is not importable. ${structure.join(' ')}`);
      }
      const profile=thresholdProfile(req.plan.outputPolicy?.fidelity==='threshold'?req.plan.outputPolicy.thresholdProfile:'standard');
      const paddingPolicy=req.plan.outputPolicy?.thresholdPadding==='color'||req.plan.outputPolicy?.thresholdPadding==='preserve'?req.plan.outputPolicy.thresholdPadding:'neutral';
      const stats:DeliveryStat[]=deliveries.map(item=>({filename:item.filename,format:item.format,byteLength:item.byteLength,width:item.width,height:item.height,withinPreferredBudget:item.withinPreferredBudget,note:item.note,census:item.census??null}));
      const summary=summarizeDeliveries(stats);
      const faceCount=layout?faces.length:deliveries.length;
      const decision=collectionDeliveryDecision(packageMode,faceCount,unpacked);
      const backStatus=backBlocked?'unavailable':(req.plan.outputPolicy?.backStatus??(effectiveBack?'designated':'absent'));
      const deckShape=faceCount>0&&blocked.size===0&&quarantine.size===0&&(backStatus==='absent'||backStatus==='designated');
      importerCompatible=decision.compatible&&deckShape;
      const splits=planArchiveSplits(deliveries.map(item=>({filename:item.filename,bytes:item.byteLength})),TTOS_CURRENT.maxUnpackedBytes);
      const backId=effectiveBack;
      const back=backId?req.plan.sources.find(source=>source.sourceId===backId)??null:null;
      const kept=!decision.compatible
        ? packageMode==='current'
          ? ` Your collection is prepared, but exceeds the current TToS import limit. ${decision.reason} The encoded file was kept. Resolution was not reduced, and no image was dropped.`
          : packageMode==='reliquary'
            ? ` This deck is above the current importer limit. ${decision.reason} The file was kept. It was not installed. Resolution was not reduced, and no card was dropped.`
            : ` This future-ready collection is above the current importer limit of ${formatBytes(TTOS_CURRENT.maxUnpackedBytes)} and ${TTOS_CURRENT.maxCards} cards. It was kept at the selected quality. Current TToS may not import it.`
        : packageMode==='future'
          ? ' Future-ready collections are not limited to the current importer. Current TToS may still reduce or refuse a file this large.'
          : packageMode==='reliquary'
            ? ' Current TToS may still resize imported artwork. This file does not install the deck.'
            : '';
      const splitNote=!decision.compatible&&splits.length>1
        ? packageMode==='reliquary'
          ? ` The images would not fit in one current-importer archive (${splits.length} parts). They were kept together as one deck. Separate archives were not written, and this file was not installed.`
          : ` An ordered split under ${formatBytes(TTOS_CURRENT.maxUnpackedBytes)} would be ${splits.length} archives (${splits.map(part=>`${part.filenames[0]} through ${part.filenames[part.filenames.length-1]}`).join('; ')}). Current TToS is not claimed to merge those archives. They were not written as separate files.`
        : '';
      const lead=packageMode==='reliquary'
        ? faceCount
          ? `Encoding finished and the deck archive was verified. ${faceCount} playable card face${faceCount===1?'':'s'}${backStaged?' and 1 shared back':backStatus==='absent'?' and the Reliquary default back':''}.`
          : 'Encoding finished. No playable card face was written.'
        : 'Encoding finished and the archive was verified.';
      const shapeNote=backStatus==='ambiguous'
        ? ' More than one photograph is named back. None was chosen as the shared back. Those photographs are in review/back-candidates and are not cards.'
        : backStatus==='unavailable'
          ? ' The photograph named back could not be used as the shared back. No custom back was invented.'
          : backStatus==='designated'
            ? ' The photograph named back.jpg is the shared card back. The name was matched exactly. The picture was not interpreted.'
            : ' No photograph is named back. The Reliquary can use its own card back.';
      const omittedNote=blocked.size?` ${blocked.size} photograph${blocked.size===1?'':'s'} had no safe outline and ${blocked.size===1?'was':'were'} not written as a card.`:'';
      const aboutNote = aboutWritten ? ' The creator note from about.json was copied. It was not rewritten.' : '';
      deliveryNote=`${lead} ${summary.prose} Total ${formatBytes(unpacked)}.${shapeNote}${omittedNote}${kept}${splitNote}${aboutNote} Preferred ranges are targets, not limits.`;
      const archiveEntries=deliveries.length+(layout?3:1)+(aboutWritten?1:0);
      const report={
        schema:'scriptorium-encoding-diagnostic/1',
        application:'The Scriptorium',
        profile:profile.label,
        profileId:profile.id,
        package:packageMode,
        photographs:deliveries.length,
        cardFaces:layout?faceCount:null,
        sharedBacks:back?1:0,
        archiveEntries,
        encodedBytes:unpacked,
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
        importerLimit:decision.reason||(layout?`Within ${formatBytes(TTOS_CURRENT.maxUnpackedBytes)} and ${TTOS_CURRENT.maxCards} card faces.`:`Within ${formatBytes(TTOS_CURRENT.maxUnpackedBytes)} and ${TTOS_CURRENT.maxCards} cards.`),
        splitPlan:splits,
        sharedBack:back?{sourceId:back.sourceId,filename:backStaged?.basename??null,path:backStaged?.filename??null,designatedBy:'filename-exact' as const,note:'Written for the Reliquary as deck.json cardBack because the original archive entry was named back. It is not a row in cards.csv. It was not inferred from the picture or the order.'}:null,
        reportedObservation:'A reported 79-image export totaled 557,153,882 bytes, about 7.1 MB an image. That average matches PNG masters more than the earlier inspected JPEG average near 638 KB. The JPEG and PNG counts in this report are the measurement for the collection that produced it, not that reported export.',
        imagesDetail:staged.map(item=>{
          const source=req.plan.sources.find(entry=>entry.sourceId===item.sourceId);
          return {filename:item.filename,basename:item.basename,role:item.role,faceNumber:item.faceNumber,format:item.format,width:item.width,height:item.height,bytes:item.byteLength,sha256:item.sha256,encoderSetting:item.encoderSetting,chroma:item.chroma,withinPreferredBudget:item.withinPreferredBudget,meanAbs:item.meanAbs,note:item.note,census:item.census??null,sourceId:item.sourceId,originalSha256:source?.sha256??null,nativeExtent:source?.nativeExtent??null,canvas:source?.canvas??null,outputPlacement:source?.outputPlacement??null,outputScale:source?.outputScale??null};
        }),
      };
      diagnostic=new TextEncoder().encode(JSON.stringify(report,null,2));
      await json('threshold-edition.json',{
        schema:'threshold-edition/1',
        application:layout?'The Threshold of Solace':'The Threshold of Solace',
        studio:'The Scriptorium',
        profile,
        package:packageMode,
        photographs:report.photographs,
        cardFaces:report.cardFaces,
        sharedBacks:report.sharedBacks,
        archiveEntries,
        encodedBytes:unpacked,
        canvasPadding:{
          policy:paddingPolicy,
          color:paddingPolicy==='color'?req.plan.outputPolicy?.thresholdPaddingColor??NEUTRAL_PADDING_HEX:paddingPolicy==='neutral'?NEUTRAL_PADDING_HEX:null,
          disclosure:'Opaque padding is applied only to fully transparent pixels outside the placed photograph, and only for a Threshold JPEG. It is not a second resample. Interior transparency, preserved contours, missing source samples, and advanced layers are not filled. The Scriptorium archive keeps the transparent master.',
        },
        compatibilityNote:packageMode==='future'
          ? `${compatibilityNote(profile.id)} This package does not apply the current importer's ${TTOS_CURRENT.maxCards}-card or ${formatBytes(TTOS_CURRENT.maxUnpackedBytes)} limit.`
          : packageMode==='reliquary'
            ? `${compatibilityNote(profile.id)} This package is a native deck archive. Playable card faces are counted against the current importer's ${TTOS_CURRENT.maxCards}-card limit. A designated back is not a card. Unpacked image bytes, including that back, are counted against ${formatBytes(TTOS_CURRENT.maxUnpackedBytes)}. Exceeding either limit does not discard the file and does not install the deck. A successful export does not promise that installation keeps this resolution.`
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
    if(reviewPackActive(imagePackage,false)){
      const reviewOutputs:ReviewOutput[]=staged.map(item=>({sourceId:item.sourceId,path:item.filename,sha256:item.sha256,format:item.format,width:item.width,height:item.height,bytes:item.byteLength,meanAbs:item.meanAbs,note:item.note,census:item.census??null,encoderSetting:item.encoderSetting,chroma:item.chroma,role:item.role,faceNumber:item.faceNumber}));
      const facts=req.review?{records:reviewRecordsFromBatch(req.review.batch),blockers:reviewBlockers(req.review.batch),metrics:req.review.metrics,stopReport:req.review.batch.stopReport}:{records:[],blockers:[],metrics:null,stopReport:null};
      const pack=buildReviewPack({include:true,plan:req.plan,records:facts.records,metrics:facts.metrics,blockers:facts.blockers,outputs:reviewOutputs,originals:originalEntries.map(item=>({sourceId:item.sourceId,path:item.filename,sha256:item.sha256})),stopReport:facts.stopReport});
      for(const file of pack){
        if(paths.has(file.path.toLowerCase()))throw new Error(`Review path collides with a deck file: ${file.path}`);
        paths.add(file.path.toLowerCase());
        guard();
        await stage.zip.add(file.path,file.bytes);
      }
      const autonomous=await autonomousArchiveFiles({
        metrics:req.review?.metrics??null,
        batch:req.review?.batch??null,
        plan:req.plan,
        outputs:staged.map(item=>({sourceId:item.sourceId,path:item.filename,sha256:item.sha256,bytes:item.byteLength})),
      });
      for(const file of autonomous){
        if(paths.has(file.path.toLowerCase()))throw new Error(`Autonomous path collides: ${file.path}`);
        paths.add(file.path.toLowerCase());
        guard();
        await stage.zip.add(file.path,file.bytes);
      }
    }
    if(req.review?.batch.importCensus){
      await json('review/import-census.json',{schema:'scriptorium-import-census/1',complete:req.review.batch.censusComplete!==false,stem:req.review.batch.archiveStem??null,entries:req.review.batch.importCensus});
    }
    const wholeArchive=unpacked+sidecarBytes;
    if(imagePackage&&wholeArchive>TTOS_CURRENT.maxUnpackedBytes){
      importerCompatible=false;
      deliveryNote=`${deliveryNote??''} The whole archive is ${formatBytes(wholeArchive)} once the review ledger is included, above the current importer limit of ${formatBytes(TTOS_CURRENT.maxUnpackedBytes)}. The file was kept. Resolution was not reduced.`;
    }
    const elapsed=sourceTimings.map(item=>item.elapsedMs).sort((a,b)=>a-b);
    const sumSourceMs=sourceTimings.reduce((sum,item)=>sum+item.elapsedMs,0);
    const at=(p:number)=>elapsed.length?elapsed[Math.min(elapsed.length-1,Math.max(0,Math.ceil(elapsed.length*p)-1))]:0;
    await json('review/export-timing.json',{
      schema:'scriptorium-export-timing/1',
      scope:'archive-creation',
      note:'This file is archive creation only, after measurement has finished. Each photograph includes source and JPEG worker observations: generation, queue delay, attempt, bytes, progress gaps, hidden-page overlap, cancellation, and a slow flag. A slow flag does not stop the export. CPU time is unknown. The photographic field is a diagnostic preview only. The packaged JPEG is the unenhanced raster.',
      sources:sourceTimings.length,
      sumSourceMs,
      medianMs:at(0.5),
      p95Ms:at(0.95),
      maxMs:elapsed.length?elapsed[elapsed.length-1]:0,
      photographs:sourceTimings,
    });
    guard();await stage.zip.finish();guard();
    const blobStarted=performance.now();
    const blob=await stage.file();guard();
    const blobMs=performance.now()-blobStarted;
    const wallMs=performance.now()-archiveStarted;
    const seconds=(wallMs/1000).toFixed(1);
    if(deliveryNote)deliveryNote=`${deliveryNote} Archive creation took ${seconds}s, including ${blobMs.toFixed(0)}ms to close the file. Per-stage times are in review/export-timing.json.`;
    return {stage,blob,outputs,resamples,deliveryNote,diagnostic,importerCompatible};
  }catch(e){await stage.dispose().catch(()=>{});throw e;}
}

async function deckDelivery(plan:FrozenPlan,png:Uint8Array,metadata:ExportResult,sourceFilename:string,order:number,signal:AbortSignal,archiveName?:string,raster?:{width:number;height:number;data:Uint8ClampedArray}|null):Promise<DeckDelivery>{
  const policy=plan.outputPolicy;
  const profile=policy?.fidelity==='threshold'?thresholdProfile(policy.thresholdProfile):null;
  if(!profile||profile.encoding==='png'){
    const filename=archiveName??deckFilename(order,sourceFilename,'png');
    return {filename,bytes:png,format:'png',width:metadata.width,height:metadata.height,sha256:metadata.sha256,encoderSetting:null,chroma:null,withinPreferredBudget:null,meanAbs:0,census:null,note:profile?'Archival PNG. The corrected raster was not reduced to meet a byte target.':'This fidelity keeps the verified PNG. It was not lossy-encoded.',jpegForwardMs:0,jpegAttempts:[]};
  }
  const pixels=raster??await decodeStraightPng(png);
  const source=plan.sources.find(item=>item.sourceId===metadata.sourceId);
  const paddingPolicy=policy?.thresholdPadding==='color'||policy?.thresholdPadding==='preserve'?policy.thresholdPadding:'neutral';
  return encodeDeckRaster(pixels,profile,archiveName??deckFilename(order,sourceFilename,'jpg'),signal,{
    policy:paddingPolicy,
    color:policy?.thresholdPaddingColor??null,
    placement:source?.outputPlacement??null,
    contourPolicy:source?.contourPolicy??null,
    layerCount:source?.layers?.length??0,
  });
}
