import { createArchiveStage, type StagedArchive } from './archive-stage.ts';
import { runSource } from './source-worker-client.ts';
import { claimArchivePath, sha256Hex } from './io.ts';
import { decodeOriginal } from './decode.ts';
import type { ExportResult, FrozenPlan } from './types.ts';
export type ExportSourceInfo={id:string;filename:string;sha256:string;profileId:string|null;profileRevisionId:string|null;profileName:string|null};
export type BatchExportRequest={plan:FrozenPlan;sources:ExportSourceInfo[];includeOriginals:boolean;readBytes:(id:string)=>Promise<ArrayBuffer>;signal:AbortSignal;assertCurrent:()=>void;progress:(completed:number,total:number,detail:string)=>void};
export type BatchExportResult={stage:StagedArchive;blob:Blob;outputs:ExportResult[];resamples:number};
/** The only publication point is the caller after this returns successfully. */
export async function stageBatchExport(req:BatchExportRequest):Promise<BatchExportResult>{
  const guard=()=>{req.signal.throwIfAborted();req.assertCurrent();};guard();
  const stage=await createArchiveStage(req.signal);
  const paths=new Set<string>(),outputs:ExportResult[]=[],originalEntries:Array<{sourceId:string;filename:string;sha256:string}>=[];
  const sourceInfo=new Map(req.sources.map(s=>[s.id,s]));
  let resamples=0,completed=0;
  try{
    if(!req.plan.sources.length)throw new Error('No sources in frozen plan.');
    const ids=new Set<string>();
    for(const item of req.plan.sources){
      guard();if(ids.has(item.sourceId))throw new Error('Duplicate source in frozen plan.');ids.add(item.sourceId);
      const info=sourceInfo.get(item.sourceId);if(!info)throw new Error(`Unknown frozen source ${item.sourceId}`);
      req.progress(completed,req.plan.sources.length,`Verifying ${info.filename}`);
      const bytes=await req.readBytes(item.sourceId);guard();
      const actual=await sha256Hex(bytes);guard();
      if(actual!==item.sha256||actual!==info.sha256)throw new Error(`Original checksum mismatch: ${info.filename}`);
      const decoded=await decodeOriginal(bytes);guard();
      const count=await runSource({planId:req.plan.id,decision:req.plan.decision,item,filename:info.filename,raster:decoded.raster},async output=>{
        guard();const filename=claimArchivePath(paths,output.metadata.filename);
        await stage.zip.add(filename,output.bytes);guard();outputs.push({...output.metadata,filename});
      },req.signal);
      guard();if(count!==1)throw new Error(`Unexpected resample count for ${info.filename}`);resamples+=count;
      if(req.includeOriginals){const filename=claimArchivePath(paths,`originals/${info.filename.replace(/[/\\]/g,'_')}`);await stage.zip.add(filename,new Uint8Array(bytes));originalEntries.push({sourceId:item.sourceId,filename,sha256:actual});}
      completed++;req.progress(completed,req.plan.sources.length,`Staged ${info.filename}`);
    }
    guard();if(resamples!==req.plan.sources.length)throw new Error('Final resampling count does not match included masters.');
    const details=outputs.map(out=>({...out,...Object.fromEntries(Object.entries(sourceInfo.get(out.sourceId)??{}).filter(([k])=>k.startsWith('profile')))}));
    const proportions=req.plan.sources.map(s=>({sourceId:s.sourceId,aspectProvenance:s.aspectProvenance??'unset',geometricallyUncertain:s.uncertain}));
    const manifest={application:'The Scriptorium',schema:'scriptorium-export/1',planId:req.plan.id,decision:req.plan.decision,fullyValidated:req.plan.decision==='strict'&&req.plan.waivedGates.length===0&&outputs.every(o=>o.status==='verified'&&!o.uncertain),resamples,staging:stage.kind,outputs,originals:originalEntries};
    const quality={application:'The Scriptorium',planId:req.plan.id,decision:req.plan.decision,waivedGates:req.plan.waivedGates,authorizedOmissions:req.plan.authorizedOmissions??[],proportions,proportionsNote:'Estimated proportions are disclosed here. They are not a geometric failure and do not by themselves set uncertain or fullyValidated.',outputPolicy:req.plan.outputPolicy??null,placement:req.plan.sources.map(s=>({sourceId:s.sourceId,canvas:s.canvas,outputPlacement:s.outputPlacement??null,outputScale:s.outputScale??null})),actualCompletedFinalResamples:resamples,sourceHashes:req.plan.sources.map(s=>({sourceId:s.sourceId,sha256:s.sha256})),outputs:details};
    const json=async(name:string,data:unknown)=>{guard();await stage.zip.add(claimArchivePath(paths,name),new TextEncoder().encode(JSON.stringify(data,null,2)));};
    await json('manifest.json',manifest);await json('quality-report.json',quality);await json('frozen-plan.json',{...req.plan,sourceProfiles:req.sources});
    guard();await stage.zip.finish();guard();const blob=await stage.file();guard();
    return {stage,blob,outputs,resamples};
  }catch(e){await stage.dispose().catch(()=>{});throw e;}
}
