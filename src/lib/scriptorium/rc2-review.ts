import { applyH, cropWindow, mappingCoverage, quadIssues } from './geometry.ts';
import { marginFractions, relateQuads } from './cooperate.ts';
import { boundedNumber, decideRelease, matchSlots, maxDistance, type ReviewIssue, type EdgeVector } from './rc2-core.ts';
import { defaultAcceptance } from './types.ts';
import type { BoundaryDef, CalibrationRevision, Candidate, Evidence, FrozenSource, GateResult, LayerDef, Point, Quad, SourceRecord } from './types.ts';
export type Lookup=(id:string)=>Candidate|null;
const vec=(m:ReturnType<typeof marginFractions>):EdgeVector|null=>m?[m.top,m.right,m.bottom,m.left]:null;
export function sourceSlots(revision:CalibrationRevision,primary:Quad|null,observations:Quad[],primaryId:string):Map<string,Quad>{
  const reference=revision.boundaries.find(b=>b.id===primaryId)?.corners;
  if(!primary)return new Map();
  const slots=revision.boundaries.filter(b=>b.enabled&&b.id!==primaryId).slice(0,8).map(b=>({id:b.id,feature:b.planeGroup===revision.boundaries.find(x=>x.id===primaryId)?.planeGroup?(b.referenceMargins??(reference&&b.corners?vec(marginFractions(reference,b.corners)):null)):null}));
  const seen=observations.slice(0,8).flatMap((q,i)=>{const f=relateQuads(primary,q).containment==='contains'?vec(marginFractions(primary,q)):null;return f?[{id:String(i),feature:f}]:[]});
  return new Map([...matchSlots(slots,seen)].map(([id,index])=>[id,observations[Number(index)]]));
}
export function checkedAcceptance(p:CalibrationRevision['acceptance']):CalibrationRevision['acceptance']{
  p={...defaultAcceptance(),...p};
  return {...p,minEdgeSupport:boundedNumber(p.minEdgeSupport,0,1),maxResidualPx:boundedNumber(p.maxResidualPx,.1,50),evidenceThreshold:boundedNumber(p.evidenceThreshold,0,1),minCoverage:boundedNumber(p.minCoverage,0,1),marginTolerance:boundedNumber(p.marginTolerance??.08,0,1),aspectTolerance:boundedNumber(p.aspectTolerance??.15,0,1),allowInferred:p.allowInferred??false};
}
export function relationGates(rev:CalibrationRevision,lookup:Lookup):GateResult[]{
  const enabled=rev.boundaries.filter(b=>b.enabled),base=enabled.find(b=>b.id===rev.outputGeometry?.perspectiveBoundaryId)??enabled[0];if(!base)return [];
  const primary=lookup(base.id)?.corners;if(!primary)return [];
  const policy=checkedAcceptance(rev.acceptance);const gates:GateResult[]=[];
  for(const b of enabled){if(b.id===base.id||b.planeGroup!==base.planeGroup||b.policy==='optional')continue;const q=lookup(b.id)?.corners;if(!q)continue;
    const rel=relateQuads(primary,q);const angle=rev.angularToleranceDeg??5;
    // Only compare relationships the calibration reference actually establishes as nested.
    const reference=base.id===enabled[0]?.id&&b.referenceMargins?{top:b.referenceMargins[0],right:b.referenceMargins[1],bottom:b.referenceMargins[2],left:b.referenceMargins[3]}:base.corners&&b.corners&&relateQuads(base.corners,b.corners).containment==='contains'?marginFractions(base.corners,b.corners):null;
    if(reference){const current=rel.containment==='contains'?marginFractions(primary,q):null;const d=current?maxDistance(vec(reference)!,vec(current)!):Infinity;
      gates.push({id:`margin:${b.id}`,level:'review',pass:d<=(policy.marginTolerance??.08),detail:`${b.label}: maximum normalized margin disagreement ${Number.isFinite(d)?d.toFixed(3):'unavailable'}; limit ${policy.marginTolerance}.`});
      if(current){const refW=1-reference.left-reference.right,refH=1-reference.top-reference.bottom,curW=1-current.left-current.right,curH=1-current.top-current.bottom;const delta=Math.abs((curW/curH)/(refW/refH)-1);gates.push({id:`aspect-relation:${b.id}`,level:'review',pass:Number.isFinite(delta)&&delta<=(policy.aspectTolerance??.15),detail:`${b.label}: relative rectified aspect change ${delta.toFixed(3)}.`});}
      gates.push({id:`angle:${b.id}`,level:'review',pass:rel.maxCornerDeg<=angle,detail:`${b.label}: worst rectified corner disagreement ${rel.maxCornerDeg.toFixed(1)}°, limit ${angle}°.`});
    }
  }return gates;
}
export function mandatoryOutput(candidate:Candidate|null):boolean{return !!candidate?.corners&&!!candidate.homography&&!!candidate.inverseHomography&&!!candidate.canvas&&candidate.gates.every(g=>g.level!=='mandatory'||g.pass);}
/** Output-critical includes actual requested masks, never merely an unused support role. */
export function inspectRelease(rev:CalibrationRevision,lookup:Lookup,layers:LayerDef[],outputId:string,sourceId:string,evidence:Evidence[],decision:'strict'|'best-effort',allowOmissions=false){
  const issues:ReviewIssue[]=[];const requiredIds=new Set([outputId,rev.outputGeometry?.perspectiveBoundaryId,rev.outputGeometry?.canvasBoundaryId].filter((x):x is string=>!!x));
  const critical=(b:BoundaryDef)=>requiredIds.has(b.id)||b.roles.includes('output-critical');
  for(const id of requiredIds)if(!rev.boundaries.some(b=>b.id===id&&b.enabled))issues.push({id:`${sourceId}:${id}:missing-definition`,kind:'output-invalid',detail:`Missing enabled output boundary ${id}.`});
  const geometric=(c:Candidate|null)=>!!c?.corners&&!quadIssues(c.corners).length;
  for(const b of rev.boundaries.filter(b=>b.enabled)){
    const c=lookup(b.id);const required=critical(b)||b.policy==='required'||(b.policy==='conditional'&&layers.some(l=>l.enabled&&(l.boundaryId===b.id||l.subtractBoundaryId===b.id)));
    if(!required)continue;
    const valid=requiredIds.has(b.id)?mandatoryOutput(c):geometric(c);
    if(!valid){
      const problems=[...(c?.corners?quadIssues(c.corners):["No quadrilateral."]),...(c?.gates.filter((g)=>g.level==="mandatory"&&!g.pass).map((g)=>g.detail)??[])];
      const unique=[...new Set(problems.filter(Boolean))];
      const detail=c?.corners?`${sourceId} ${b.label}: ${unique.join(" ")}`:`${sourceId} missing required or invalid ${b.label}. ${unique.join(" ")}`;
      issues.push({id:`${sourceId}:${b.id}:missing`,kind:critical(b)?'output-invalid':'support-unavailable',detail});
      continue;
    }
    for(const gate of c!.gates.filter(g=>g.level==='review'&&!g.pass&&g.id!=='independent-angle'))issues.push({id:`${sourceId}:${b.id}:${gate.id}`,kind:'review',detail:gate.detail});
    const ev=evidence.filter(e=>e.sourceId===sourceId&&e.boundaryId===b.id&&e.profileRevisionId===c!.profileRevisionId&&e.pass===c!.pass).at(-1);
    if(!(rev.acceptance?.allowInferred??false)&&ev&&Object.values(ev.edgeProvenance).includes('inferred'))issues.push({id:`${sourceId}:${b.id}:inference`,kind:'review',detail:`${b.label} contains inferred edges.`});
  }
  const refId=rev.outputGeometry?.perspectiveBoundaryId??outputId;const ref=rev.boundaries.find(b=>b.id===refId);
  for(const l of layers.filter(l=>l.enabled)){
    const ids=[l.boundaryId,...(l.subtractBoundaryId?[l.subtractBoundaryId]:[])];
    const invalid=ids.some(id=>{const b=rev.boundaries.find(b=>b.id===id&&b.enabled);return !b||!geometric(lookup(id))||b.planeGroup!==ref?.planeGroup;});
    if(invalid)issues.push({id:`${sourceId}:layer:${l.id}`,kind:'layer-unavailable',detail:`Layer ${l.role} is missing valid same-plane geometry.`,layerId:l.id,partition:l.mode==='partition'});
    else for(const id of ids)for(const g of lookup(id)!.gates.filter(g=>g.level==='review'&&!g.pass&&g.id!=='independent-angle'))issues.push({id:`${sourceId}:${id}:${g.id}`,kind:'review',detail:g.detail});
  }
  for(const g of relationGates(rev,lookup).filter(g=>!g.pass))issues.push({id:`${sourceId}:${g.id}`,kind:'review',detail:g.detail});
  return {issues,...decideRelease(issues,decision,allowOmissions)};
}
/** Numeric projection only. Explicit canvas is a rectangle in the selected perspective plane.
 * A separate crop becomes a derived mask of that master, never a second rectification. */
export function outputGeometry(rev:CalibrationRevision,source:SourceRecord,lookup:Lookup,crop:BoundaryDef):{ok:true;candidate:Candidate;homography:number[];inverse:number[];canvas:FrozenSource['canvas'];contourPolicy:FrozenSource['contourPolicy'];contour:Point[]|null;extra:NonNullable<FrozenSource['layers']>;coverage:number}|{ok:false;reason:string}{
  const choice=rev.outputGeometry;const ref=rev.boundaries.find(b=>b.id===choice?.perspectiveBoundaryId&&b.enabled)??crop;const frame=rev.boundaries.find(b=>b.id===choice?.canvasBoundaryId&&b.enabled)??crop;
  const c=lookup(ref.id),f=lookup(frame.id),q=lookup(crop.id);if(!mandatoryOutput(c)||!f?.corners||!q?.corners||quadIssues(f.corners).length||quadIssues(q.corners).length)return {ok:false,reason:'Invalid output reference, canvas or crop.'};
  if(ref.planeGroup!==frame.planeGroup||ref.planeGroup!==crop.planeGroup)return {ok:false,reason:'Reference, canvas and crop must belong to one plane.'};
  const H=c!.homography!,inverse=c!.inverseHomography!;
  if(!choice||ref.id===frame.id&&frame.id===crop.id){const canvas=c!.canvas!;return {ok:true,candidate:c!,homography:H,inverse,canvas,contourPolicy:crop.contourPolicy,contour:c!.contour,extra:[],coverage:c!.coverage??0};}
  const projected=(b:BoundaryDef,quad:Quad)=>{const points=quad.map(p=>applyH(H,p));if(points.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)))throw new Error('Nonfinite projected geometry');const x=Math.min(...points.map(p=>p.x)),y=Math.min(...points.map(p=>p.y));const w=Math.max(...points.map(p=>p.x))-x,h=Math.max(...points.map(p=>p.y))-y;const epsilon=Math.max(1,Math.min(w,h)*.005);const expected=[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];if(points.some((p,i)=>Math.hypot(p.x-expected[i].x,p.y-expected[i].y)>epsilon))throw new Error('Projected canvas or crop is not aligned with the shared perspective plane; choose another reference or an independent polygon mask.');const window=cropWindow(w,h,{global:b.offsetGlobal,perEdge:b.offsetPerEdge,unit:b.offsetUnit,insetPx:0});return {x0:x+window.x0,y0:y+window.y0,width:window.width,height:window.height};};
  try{
    if(frame.contourPolicy!=='rectangular'||crop.contourPolicy!=='rectangular')return {ok:false,reason:'Independent canvas/crop currently requires rectangular contour policy; choose the legacy single-boundary output for rounded contour/inset.'};
    const canvas=projected(frame,f.corners);if(canvas.width<2||canvas.height<2||canvas.width>8000||canvas.height>8000||!Object.values(canvas).every(Number.isFinite))throw new Error('Canvas exceeds supported geometry.');
    // A pole inside the rectangle cannot be accepted, even in best effort.
    const den=[{x:canvas.x0,y:canvas.y0},{x:canvas.x0+canvas.width,y:canvas.y0},{x:canvas.x0,y:canvas.y0+canvas.height},{x:canvas.x0+canvas.width,y:canvas.y0+canvas.height}].map(p=>inverse[6]*p.x+inverse[7]*p.y+inverse[8]);if(den.some(x=>!Number.isFinite(x)||Math.abs(x)<1e-12)||Math.min(...den)<0&&Math.max(...den)>0)throw new Error('Perspective mapping crosses a projective pole.');
    const extra:NonNullable<FrozenSource['layers']>=[];
    if(crop.id!==frame.id){const r=projected(crop,q.corners);const x=r.x0-canvas.x0,y=r.y0-canvas.y0;if(r.width<2||r.height<2||x<-.01||y<-.01||x+r.width>canvas.width+.01||y+r.height>canvas.height+.01)throw new Error('Selected crop is not fully inside the shared canvas.');extra.push({role:'selected-crop',polygon:[{x,y},{x:x+r.width,y},{x:x+r.width,y:y+r.height},{x,y:y+r.height}],tight:true,mode:'independent'});}
    return {ok:true,candidate:c!,homography:H,inverse,canvas,contourPolicy:'rectangular',contour:null,extra,coverage:mappingCoverage(inverse,canvas,source.width,source.height)};
  }catch(e){return {ok:false,reason:e instanceof Error?e.message:'Invalid shared geometry'};}
}
