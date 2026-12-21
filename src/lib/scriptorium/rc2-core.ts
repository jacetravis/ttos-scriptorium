/** Pure numerical policies; no pixels, IO or model calls. */
export type EdgeVector = [number,number,number,number];
export type MarginRow = {sourceId:string;slot:string;margins:{top:number;right:number;bottom:number;left:number}};
export type MarginGroup = {slot:string;margins:MarginRow['margins'];sources:string[];outliers:string[]};
const vec=(m:MarginRow['margins']):EdgeVector=>[m.top,m.right,m.bottom,m.left];
const obj=(v:EdgeVector)=>({top:v[0],right:v[1],bottom:v[2],left:v[3]});
export const maxDistance=(a:EdgeVector,b:EdgeVector)=>Math.max(...a.map((x,i)=>Math.abs(x-b[i])));
const median=(x:number[])=>{const a=[...x].sort((a,b)=>a-b);return a.length?(a[(a.length-1)>>1]+a[a.length>>1])/2:0};
const center=(r:MarginRow[]):EdgeVector=>[0,1,2,3].map(i=>median(r.map(x=>vec(x.margins)[i]))) as EdgeVector;
/** Complete-link clusters prevent chaining incompatible asymmetric populations. One row per source/slot;
 * conflicting duplicate observations are discarded, not treated as extra votes. Singletons do not train. */
export function groupMargins(rows:MarginRow[],limit=.08):MarginGroup[]{
  if(!Number.isFinite(limit)||limit<=0||limit>1)throw new Error('Invalid population tolerance');
  const grouped:MarginGroup[]=[];
  for(const slot of [...new Set(rows.map(r=>r.slot))].sort()){
    const bySource=new Map<string,MarginRow[]>();
    for(const r of rows.filter(r=>r.slot===slot&&vec(r.margins).every(n=>Number.isFinite(n)&&n>=0&&n<1)&&r.margins.left+r.margins.right<1&&r.margins.top+r.margins.bottom<1)){
      bySource.set(r.sourceId,[...(bySource.get(r.sourceId)??[]),r]);
    }
    const valid=[...bySource.values()].filter(a=>a.every(r=>maxDistance(vec(r.margins),vec(a[0].margins))<1e-6)).map(a=>a[0]);
    valid.sort((a,b)=>{const av=vec(a.margins),bv=vec(b.margins);for(let i=0;i<4;i++)if(av[i]!==bv[i])return av[i]-bv[i];return a.sourceId.localeCompare(b.sourceId)});
    const clusters:MarginRow[][]=[];
    for(const row of valid){const compatible=clusters.filter(c=>c.every(r=>maxDistance(vec(r.margins),vec(row.margins))<=limit));compatible.sort((a,b)=>maxDistance(center(a),vec(row.margins))-maxDistance(center(b),vec(row.margins)));if(compatible.length)compatible[0].push(row);else clusters.push([row]);}
    const outliers=[...clusters.filter(c=>c.length<2).flat().map(r=>r.sourceId),...[...bySource].filter(([,a])=>a.some(r=>maxDistance(vec(r.margins),vec(a[0].margins))>=1e-6)).map(([id])=>id)].sort();
    for(const c of clusters.filter(c=>c.length>=2))grouped.push({slot,margins:obj(center(c)),sources:c.map(r=>r.sourceId).sort(),outliers});
  }
  return grouped;
}
export type Slot={id:string;feature:EdgeVector|null};
export type Observation={id:string;feature:EdgeVector};
/** Minimum-cost injective matching. A missing slot remains missing. No index shifting or forced match.
 * Only slots with a calibrated reference feature participate. Near-tied alternatives become unresolved. */
export function matchSlots(slots:Slot[],observations:Observation[],tolerance=.06,ambiguity=.006):Map<string,string>{
  if(slots.length>8||observations.length>8)throw new Error('Slot matcher supports at most eight boundaries');
  const s=slots.filter(x=>x.feature!==null);let best=Infinity;let winners:Map<string,string>[]=[];
  const visit=(i:number,used:Set<string>,m:Map<string,string>,cost:number)=>{
    if(cost>best+ambiguity)return;
    if(i===s.length){if(cost<best){best=cost;winners=winners.filter(w=>score(w)<=best+ambiguity);}if(cost<=best+ambiguity)winners.push(new Map(m));return;}
    const slot=s[i];visit(i+1,used,m,cost+tolerance);
    for(const o of observations){if(used.has(o.id))continue;const d=maxDistance(slot.feature!,o.feature);if(!Number.isFinite(d)||d>tolerance)continue;used.add(o.id);m.set(slot.id,o.id);visit(i+1,used,m,cost+d);m.delete(slot.id);used.delete(o.id);}
  };
  const score=(m:Map<string,string>)=>s.reduce((sum,slot)=>sum+(m.has(slot.id)?maxDistance(slot.feature!,observations.find(o=>o.id===m.get(slot.id))!.feature):tolerance),0);
  visit(0,new Set(),new Map(),0);winners=winners.filter(m=>score(m)<=best+ambiguity);
  const accepted=new Map<string,string>();for(const slot of s){const id=winners[0]?.get(slot.id);if(id&&winners.every(m=>m.get(slot.id)===id))accepted.set(slot.id,id);}return accepted;
}
export type ReviewIssue={id:string;kind:'output-invalid'|'support-unavailable'|'review'|'layer-unavailable';detail:string;layerId?:string;partition?:boolean};
export function reviewGateId(issueId: string, kind: string): string {
  const tail = issueId.split(":").slice(1);
  if (tail[0] === "margin" || tail[0] === "angle" || tail[0] === "aspect-relation") return tail[0];
  if (tail[0] === "layer") return kind;
  const last = tail.at(-1) ?? "";
  if (last === "missing" || last === "missing-definition" || last === "inference" || !last) return kind;
  return last;
}
export function decideRelease(issues:ReviewIssue[],decision:'strict'|'best-effort',allowOmissions=false):{ok:boolean;blocked:ReviewIssue[];waived:ReviewIssue[];omitted:string[]}{
  const blocked:ReviewIssue[]=[],waived:ReviewIssue[]=[],omitted:string[]=[];
  for(const i of issues){if(decision==='strict'||i.kind==='output-invalid'||(i.kind==='layer-unavailable'&&(!allowOmissions||i.partition||!i.layerId)))blocked.push(i);else{waived.push(i);if(i.kind==='layer-unavailable'&&i.layerId)omitted.push(i.layerId);}}
  return {ok:!blocked.length,blocked,waived,omitted:[...new Set(omitted)]};
}
export type PassRecord={sourceId:string;boundaryId:string;resolved:boolean;corners:{x:number;y:number}[]|null;support:number|null};
/** Convergence is conservative: missing observations, new gates or unknown measurements do not count as stable. */
export function stablePass(previous:PassRecord[],next:PassRecord[],previousGuide:string,nextGuide:string,move=.5,support=.005):boolean{
  if(!previous.length||previous.length!==next.length||previousGuide!==nextGuide)return false;
  const map=new Map(previous.map(r=>[JSON.stringify([r.sourceId,r.boundaryId]),r]));if(map.size!==previous.length)return false;
  return next.every(r=>{const p=map.get(JSON.stringify([r.sourceId,r.boundaryId]));return !!p&&p.resolved===r.resolved&&!!p.corners&&!!r.corners&&p.corners.length===r.corners.length&&p.support!==null&&r.support!==null&&Math.abs(p.support-r.support)<=support&&r.corners.every((q,i)=>Math.hypot(q.x-p.corners![i].x,q.y-p.corners![i].y)<=move);});
}
/** Fail closed on malformed numeric input rather than accepting NaN or an empty field as zero. */
export function boundedNumber(value:unknown,min:number,max:number):number{if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max)throw new Error(`Value must be finite and between ${min} and ${max}`);return value;}
