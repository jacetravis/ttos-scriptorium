import test from 'node:test';
import assert from 'node:assert/strict';
import { createRevision, blankBoundary, knownAspect, buildCandidate, emptyBatch, tryFreeze, batchDetectionFingerprint, batchGeometryFingerprint } from '../src/lib/scriptorium/plan.ts';
import { sourceSlots, outputGeometry } from '../src/lib/scriptorium/rc2-review.ts';
import type { Quad, Raster, SourceRecord, Candidate } from '../src/lib/scriptorium/types.ts';
const rect=(x:number,y:number,w:number,h:number):Quad=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
function fixture(){
 const source:SourceRecord={id:'s1',filename:'sample.png',sha256:'a'.repeat(64),byteLength:1,width:100,height:120,exifOrientation:1,orientationMapping:'exif-1',viewTurns:0,orientationPipeline:'scriptorium-orient-2',importOrder:1};
 const raster:Raster={width:100,height:120,data:new Uint8ClampedArray(100*120*4)};raster.data.fill(255);
 const rev=createRevision(source.id,null);rev.aspect=knownAspect(60,80);rev.aspect.longEdgePx=80;
 rev.boundaries[0].corners=rect(10,10,60,80);
 const b={...blankBoundary(2),roles:['supporting' as const],corners:rect(20,20,40,60)};rev.boundaries.push(b);
 const build=(id:string,q:Quad)=>buildCandidate({source,raster,revision:rev,boundary:rev.boundaries.find(b=>b.id===id),corners:q,userAdjusted:true,userConfirmed:true,pass:1,detection:null});
 const outer=build('b1',rev.boundaries[0].corners);const inner=build('b2',b.corners);
 const batch=emptyBatch();batch.sources=[source];batch.revisions=[rev];batch.activeRevisionId=rev.id;batch.candidates=[outer.candidate,inner.candidate];batch.evidence=[outer.evidence,inner.evidence];
 const fingerprint=()=>{batch.detectionFingerprint=batchDetectionFingerprint(batch);batch.geometryFingerprint=batchGeometryFingerprint(batch);};fingerprint();
 return {batch,rev,source,outer,inner,fingerprint};
}
test('reference-normalized slots survive a shifted scaled photograph and missing middle slot',()=>{
 const {rev}=fixture();rev.boundaries=[{...blankBoundary(1),corners:rect(0,0,100,200)},{...blankBoundary(2),corners:rect(10,20,80,160)},{...blankBoundary(3),corners:rect(20,40,60,120)},{...blankBoundary(4),corners:rect(30,60,40,80)}];
 const primary=rect(50,40,200,400),a=rect(70,80,160,320),c=rect(110,160,80,160);
 const slots=sourceSlots(rev,primary,[primary,a,c],'b1');assert.equal(slots.get('b2'),a);assert.equal(slots.has('b3'),false);assert.equal(slots.get('b4'),c);
});
test('best effort can release a valid master without a missing supporting border',()=>{
 const {batch,rev,fingerprint}=fixture();batch.candidates=batch.candidates.filter(c=>c.boundaryId==='b1');rev.boundaries[1].corners=null;fingerprint();assert.equal(tryFreeze(batch,'strict').ok,false);const out=tryFreeze(batch,'best-effort');assert.equal(out.ok,true,out.ok?'':out.reason);if(out.ok)assert.ok(out.batch.frozen?.waivedGates.some(x=>x.includes('b2')));
});
test('unavailable independent mask requires separate omission consent',()=>{
 const {batch,rev,fingerprint}=fixture();batch.candidates=batch.candidates.filter(c=>c.boundaryId==='b1');rev.boundaries[1].corners=null;rev.layers=[{id:'mask',role:'art',boundaryId:'b2',enabled:true,mode:'independent'}];fingerprint();assert.equal(tryFreeze(batch,'best-effort').ok,false);const out=tryFreeze(batch,'best-effort',{allowOmissions:true});assert.equal(out.ok,true,out.ok?'':out.reason);if(out.ok)assert.equal(out.batch.frozen?.authorizedOmissions?.[0].layerId,'mask');
});
test('separate crop retains outer master dimensions and becomes a tight derived region',()=>{
 const {rev,source,outer,inner}=fixture();rev.outputGeometry={perspectiveBoundaryId:'b1',canvasBoundaryId:'b1'};const lookup=(id:string):Candidate|null=>id==='b1'?outer.candidate:id==='b2'?inner.candidate:null;const result=outputGeometry(rev,source,lookup,rev.boundaries[1]);assert.equal(result.ok,true,result.ok?'':result.reason);if(result.ok){assert.equal(result.canvas.width,60);assert.equal(result.canvas.height,80);assert.equal(result.extra.length,1);assert.equal(result.extra[0].tight,true);}
});
test('same-plane geometry is mandatory for an explicitly selected master canvas',()=>{
 const {rev,source,outer,inner}=fixture();rev.boundaries[1].planeGroup='different';rev.outputGeometry={perspectiveBoundaryId:'b1',canvasBoundaryId:'b2'};const result=outputGeometry(rev,source,id=>id==='b1'?outer.candidate:inner.candidate,rev.boundaries[0]);assert.equal(result.ok,false);
});
