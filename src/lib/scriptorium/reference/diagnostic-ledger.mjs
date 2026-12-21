// @ts-nocheck
/**
 * Pure collection-ledger helper for autonomous diagnostic mode.
 * It preserves every source and record, even when a worker or renderer fails.
 * No UI, storage, image operations, or publication. Existing exporter writes the ZIP.
 * SHA-256 and actual archive path verification are performed by the caller.
 */
const OUTCOMES=new Set(["advisory-rendered","best-effort-rendered","fallback-preview","no-safe-transform","decode-error","render-error","encode-error","interrupted","instrumentation-missing"]);
const ARTIFACT_KIND=new Set(["primary-raster","fallback-preview","overlay","alternative-preview","trace","source-reference"]);
const clone=x=>structuredClone(x);
export function finalizeDiagnosticLedger(sources,records,{runId,appVersion,startedAt=null,finishedAt=null,runTermination="normal",observedInteractions=null}={}){
  if(!Array.isArray(sources)||!Array.isArray(records))throw new TypeError("sources and records must be arrays");
  const issues=[],byId=new Map(),ordered=[],unmatched=[],duplicates=[];
  const observed={};
  for(const k of ["manualCornersApplied","userRoleHintsApplied","interactiveRequests"]){
    const v=observedInteractions?.[k];observed[k]=Number.isInteger(v)&&v>=0?v:null;
    if(observed[k]===null)issues.push({code:"interaction-count-not-instrumented",field:k});
    else if(observed[k]!==0)issues.push({code:"autonomy-policy-violation",field:k,count:v});
  }
  const sourceIds=new Set();
  for(let i=0;i<sources.length;i++){
    const src=clone(sources[i]);
    if(!src.sourceId||sourceIds.has(src.sourceId)){
      issues.push({code:"source-id-missing-or-duplicate",index:i,sourceId:src.sourceId??null});
      // Do not merge duplicate input entries; caller must assign unique import IDs.
      src.invalidOrDuplicateSourceId=src.sourceId??null;
      src.sourceId="unresolved-input-"+i;
      while(sourceIds.has(src.sourceId)||sources.some(s=>s.sourceId===src.sourceId))src.sourceId+="-";
    }
    sourceIds.add(src.sourceId);ordered.push(src);
  }
  for(const original of records){
    const r=clone(original);
    if(!sourceIds.has(r.sourceId)){unmatched.push(r);issues.push({code:"unmatched-record",sourceId:r.sourceId??null});continue;}
    if(byId.has(r.sourceId)){duplicates.push(r);issues.push({code:"duplicate-terminal-record",sourceId:r.sourceId});continue;}
    byId.set(r.sourceId,r);
  }
  const outcomes={},artifactPaths=new Set();
  const photographs=ordered.map((source,index)=>{
    let r=byId.get(source.sourceId);
    if(!r){
      issues.push({code:"missing-terminal-record",sourceId:source.sourceId});
      r={sourceId:source.sourceId,outcome:"instrumentation-missing",stages:[],findings:[{code:"worker-or-instrumentation-no-terminal-record"}],artifacts:[]};
    }
    if(!OUTCOMES.has(r.outcome)){
      issues.push({code:"invalid-outcome",sourceId:source.sourceId,outcome:r.outcome??null});
      r.originalOutcome=r.outcome??null;r.outcome="instrumentation-missing";
    }
    if(r.sourceSha256&&source.sha256&&r.sourceSha256!==source.sha256)issues.push({code:"source-sha-mismatch",sourceId:source.sourceId});
    if(!Array.isArray(r.stages)){issues.push({code:"invalid-stage-records",sourceId:source.sourceId});r.unparsedStages=r.stages??null;r.stages=[];}
    if(!Array.isArray(r.artifacts)){issues.push({code:"invalid-artifact-records",sourceId:source.sourceId});r.unparsedArtifacts=r.artifacts??null;r.artifacts=[];}
    if(r.artifacts.filter(a=>a.kind==="primary-raster").length>1)issues.push({code:"multiple-primary-rasters",sourceId:source.sourceId});
    if(["advisory-rendered","best-effort-rendered"].includes(r.outcome)&&!r.artifacts.some(a=>a.kind==="primary-raster"))issues.push({code:"rendered-without-primary-raster",sourceId:source.sourceId});
    for(const artifact of r.artifacts){
      if(!ARTIFACT_KIND.has(artifact.kind))issues.push({code:"unknown-artifact-kind",sourceId:source.sourceId,kind:artifact.kind});
      if(artifact.kind==="source-reference")continue;
      if(typeof artifact.path!=="string"||!artifact.path||artifact.path.startsWith("/")||artifact.path.includes("\\")||artifact.path.split("/").some(p=>p===".."||p==="."||!p)){
        issues.push({code:"invalid-artifact-path",sourceId:source.sourceId,path:artifact.path??null});continue;
      }
      if(artifactPaths.has(artifact.path))issues.push({code:"duplicate-artifact-path",sourceId:source.sourceId,path:artifact.path});
      artifactPaths.add(artifact.path);
      if(!/^[0-9a-f]{64}$/i.test(artifact.sha256??""))issues.push({code:"missing-artifact-sha256",sourceId:source.sourceId,path:artifact.path});
    }
    outcomes[r.outcome]=(outcomes[r.outcome]??0)+1;
    return {...r,source,importOrder:index+1};
  });
  return {schema:"scriptorium-autonomous-ledger/1",runId:runId??null,appVersion:appVersion??null,
    policy:{mode:"autonomous-diagnostic",expectedManualCornersApplied:0,expectedUserRoleHintsApplied:0,expectedInteractiveRequests:0,
      qualityGatePolicy:"record-and-continue",technicalSafetyPolicy:"do-not-render-invalid-transform"},
    observedInteractions:observed,
    startedAt,finishedAt,runTermination,photographCount:sources.length,terminalCount:records.length,
    collectionStatus:issues.length?"accounted-for-with-ledger-issues":runTermination==="normal"?"accounted-for":"interrupted-accounted-for",
    outcomes,photographs,unmatchedRecords:unmatched,duplicateRecords:duplicates,issues,
    note:"Collection status describes accounting, not correctness or installability. Retain the separate original upload by SHA-256."};
}
