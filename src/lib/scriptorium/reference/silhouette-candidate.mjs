// @ts-nocheck
/**
 * Scriptorium independent candidate generator — worker-safe reference.
 * Uses upright, high-contrast, single-object silhouettes. No semantic analysis.
 * Input: RGB/RGBA pixels of an EXIF-canonical, downscaled thumbnail (long edge <=960).
 * Output: candidate in thumbnail coordinates; scale x/y independently to original.
 * Not a universal detector or a replacement for existing advanced/multi-border/manual paths.
 */
export function silhouetteCandidate(pixels,w,h,{channels=4, maxArea=.88,minArea=.18,minRatio=.35,maxRatio=.85}={}) {
  if (!Number.isInteger(w)||!Number.isInteger(h)||w<16||h<16||w*h>1500000||
      ![3,4].includes(channels)||pixels.length!==w*h*channels) throw Error("Invalid thumbnail");
  const N=w*h, opts={minArea,maxArea,minRatio,maxRatio}, value=new Uint8Array(N), chroma=new Uint8Array(N);
  for(let i=0,j=0;i<N;i++,j+=channels){
    let mx=Math.max(pixels[j],pixels[j+1],pixels[j+2]), mn=Math.min(pixels[j],pixels[j+1],pixels[j+2]);
    value[i]=mx;chroma[i]=mx-mn;
  }
  // Low-confidence value candidates also trigger alternate cue.
  let v=detectCue(value,w,h,opts,"value");
  if(v?.advisoryPass)return v;
  let c=detectCue(chroma,w,h,opts,"chroma");
  if(c?.advisoryPass)return c;
  return (v?.score??-1)>=(c?.score??-1)?v:c;
}
/**
 * Autonomous diagnostic API: deliberately tries all three local contrast cues,
 * records every evaluated component (including rejected geometry), and selects
 * an advisory or best-effort proposal. No UI, user questions, or export here.
 * A proposal is not permission to warp: the existing full-resolution geometry,
 * homography, source bounds, and sampling safety checks must still run.
 */
export function diagnoseSilhouette(pixels,w,h,{channels=4,maxArea=.88,minArea=.18,minRatio=.35,maxRatio=.85,forceRecovery=false}={}) {
  if (!Number.isInteger(w)||!Number.isInteger(h)||w<16||h<16||w*h>1500000||
      ![3,4].includes(channels)||pixels.length!==w*h*channels) {
    return {schema:"scriptorium-silhouette-diagnostic/2",status:"no-candidate",selected:null,
      attempts:[],findings:["invalid-thumbnail"],decision:"No safe thumbnail; preserve source identity and continue collection."};
  }
  const N=w*h,opts={minArea,maxArea,minRatio,maxRatio},value=new Uint8Array(N),chroma=new Uint8Array(N),inverted=new Uint8Array(N);
  for(let i=0,j=0;i<N;i++,j+=channels){
    let mx=Math.max(pixels[j],pixels[j+1],pixels[j+2]),mn=Math.min(pixels[j],pixels[j+1],pixels[j+2]);
    value[i]=mx;chroma[i]=mx-mn;inverted[i]=255-mx;
  }
  const attempts=[],proposals=[],findings=[];
  for(const [cue,field] of [["value",value],["chroma",chroma],["inverted-value",inverted]]){
    const started=performance.now(),trace={cue,options:{...opts},thresholds:[]};
    try{
      let c=detectCue(field,w,h,opts,cue,trace);
      trace.status=c?"candidate":"no-candidate";trace.selected=c??null;
      if(c)proposals.push(c);
    }catch(e){trace.status="error";trace.error=String(e?.message??e);findings.push("cue-error:"+cue);}
    trace.durationMs=performance.now()-started;attempts.push(trace);
  }
  // Smoothed wider contrast sweep: diagnostic-only extra attempt after weak/missing primary hypotheses.
  // Separate method trace; no changes to production pixels or other geometry candidates.
  const strong=proposals.find(c=>c.advisoryPass);
  if(!strong||forceRecovery){
    const started=performance.now(),cue="value-smoothed-wide",offsets=[-18,-9,0,9,18,27,36,45,54,63];
    const trace={cue,trigger:forceRecovery?"explicit-diagnostic-replay":"no-primary-advisory",options:{...opts,smoothing:"separable-binomial-7",offsets},thresholds:[]};
    try{
      const c=detectCue(smoothValue(value,w,h),w,h,opts,cue,trace,offsets);
      trace.status=c?"candidate":"no-candidate";trace.selected=c??null;
      if(c)proposals.push(c);
    }catch(e){trace.status="error";trace.error=String(e?.message??e);findings.push("cue-error:"+cue);}
    trace.durationMs=performance.now()-started;attempts.push(trace);
  }else{
    attempts.push({cue:"value-smoothed-wide",status:"skipped",reason:"existing-advisory-candidate",thresholds:[],durationMs:0});
  }
  // Preserve the original tested value -> chroma priority if locally supported.
  // Inverted-value adds dark-on-light recovery; it does not displace a valid baseline by score alone.
  let chosen=proposals.find(c=>c.advisoryPass)??proposals.reduce((a,b)=>!a||b.score>a.score?b:a,null);
  const prior=chosen;
  chosen=preferSupportedEnvelope(proposals,prior);
  if(chosen!==prior)findings.push("supported-outer-envelope");
  if(!chosen)return {schema:"scriptorium-silhouette-diagnostic/2",analysisSize:[w,h],status:"no-candidate",
    selected:null,attempts,findings:[...findings,"no-supported-geometry"],decision:"Continue collection; retain original or diagnostic thumbnail. Never invent a quad."};
  const agreements=proposals.filter(c=>c!==chosen).map(c=>({cue:c.cue,advisoryPass:c.advisoryPass,
    comparison:compareQuads(chosen.quad,c.quad)}));
  const incompatible=agreements.some(a=>a.advisoryPass&&(!a.comparison||a.comparison.iou<.92));
  if(incompatible)findings.push("independent-cues-disagree");
  if(!chosen.advisoryPass)findings.push("candidate-failed-advisory-gate");
  if(chosen.maxNearCandidateCornerSpreadPx>6)findings.push("competing-spatial-candidates");
  const status=chosen.advisoryPass&&!incompatible?"advisory-candidate":"best-effort-candidate";
  return {schema:"scriptorium-silhouette-diagnostic/2",analysisSize:[w,h],status,selected:chosen,
    attempts,agreements,findings,decision:"Render the selected candidate only if full-resolution technical safety checks pass; diagnostic status is not verified card quality."};
}
// 7-tap binomial blur, sigma ~1.22 at 960-pixel thumbnail scale, clamped border.
function smoothValue(value,w,h){
  const weights=[1,6,15,20,15,6,1],tmp=new Float32Array(value.length),out=new Uint8Array(value.length);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    let acc=0;for(let k=-3;k<=3;k++)acc+=weights[k+3]*value[y*w+Math.max(0,Math.min(w-1,x+k))];
    tmp[y*w+x]=acc/64;
  }
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    let acc=0;for(let k=-3;k<=3;k++)acc+=weights[k+3]*tmp[Math.max(0,Math.min(h-1,y+k))*w+x];
    out[y*w+x]=Math.round(acc/64);
  }
  return out;
}
function otsu(a){
  const bins=new Float64Array(256); for(const t of a)bins[t]++;
  let total=0;for(let i=0;i<256;i++)total+=i*bins[i];
  let w=0,s=0,best=-1,t=0;
  for(let i=0;i<256;i++){w+=bins[i];s+=i*bins[i];if(w===0||w===a.length)continue;
    const v=(total*w-s*a.length)**2/(w*(a.length-w));if(v>best){best=v;t=i;}}
  return t;
}
function morphology(a,w,h,dilate) {
  let b=new Uint8Array(a.length);
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){let i=y*w+x; b[i]=dilate?(a[i]|a[i-1]|a[i+1]|a[i-w]|a[i+w]):(a[i]&a[i-1]&a[i+1]&a[i-w]&a[i+w]);}
  return b;
}
function floodMask(m,w,h,fromBorder,summary){
  let n=w*h,seen=new Uint8Array(n),queue=new Int32Array(n),components=[];
  function flood(start, want,tail=0) {
    if(seen[start]||m[start]!==want)return 0;
    let head=0,x0=w,x1=0,y0=h,y1=0;queue[tail++]=start;seen[start]=1;
    while(head<tail){let i=queue[head++],x=i%w,y=(i-x)/w;
      if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;
      function add(j){if(!seen[j]&&m[j]===want){seen[j]=1;queue[tail++]=j;}}
      if(x>0)add(i-1);if(x<w-1)add(i+1);if(y>0)add(i-w);if(y<h-1)add(i+w);
    }
    if(!fromBorder){
      if(summary){summary.totalComponents++;if(tail<n*.10){summary.smallComponents++;summary.smallComponentPixels+=tail;summary.largestSmallComponent=Math.max(summary.largestSmallComponent,tail);}}
      if(tail>=n*.10)components.push({indices:queue.slice(0,tail),x0,x1,y0,y1,count:tail});
    }
    return tail;
  }
  if(fromBorder){
    for(let x=0;x<w;x++){flood(x,0);flood((h-1)*w+x,0);}
    for(let y=1;y<h-1;y++){flood(y*w,0);flood(y*w+w-1,0);}
    for(let i=0;i<n;i++)if(!seen[i])m[i]=1;
    return m;
  }
  for(let i=0;i<n;i++)if(m[i]&&!seen[i])flood(i,1);
  components.sort((a,b)=>b.count-a.count);
  if(summary)summary.largerComponents=components.map(({x0,x1,y0,y1,count},i)=>({rank:i+1,bounds:[x0,y0,x1,y1],pixels:count,evaluation:i<3?"evaluated":"outside-top-3-budget"}));
  return components.slice(0,3);
}
const med=a=>quantile(a,.5);
function quantile(a,p){let sorted=Array.from(a).sort((a,b)=>a-b),x=(sorted.length-1)*p,i=Math.floor(x);return sorted[i]+(sorted[Math.min(i+1,sorted.length-1)]-sorted[i])*(x-i);}
function lineFit(xs,ys){
  let keep=xs.map(()=>true),a=0,b=0;
  function fit(){let sx=0,sy=0,sxx=0,sxy=0,n=0;
    for(let i=0;i<xs.length;i++)if(keep[i]){let x=xs[i],y=ys[i];sx+=x;sy+=y;sxx+=x*x;sxy+=x*y;n++;}
    let d=n*sxx-sx*sx;if(n<2||Math.abs(d)<1e-8)return false;
    a=(n*sxy-sx*sy)/d;b=(sy-a*sx)/n;return true;}
  for(let k=0;k<5;k++){
    if(!fit())return null;
    let r=xs.map((x,i)=>ys[i]-a*x-b),m=med(r),mad=med(r.map(v=>Math.abs(v-m))),cut=Math.max(1.4,3.5*1.4826*mad);
    let next=r.map(v=>Math.abs(v-m)<=cut);
    if(next.filter(Boolean).length<xs.length*.55||next.every((v,i)=>v===keep[i]))break;
    keep=next;
  }
  if(!fit())return null;
  let r=xs.map((x,i)=>Math.abs(ys[i]-a*x-b));
  return {a,b,supportWithin3px:r.filter(v=>v<=3).length/r.length,medianResidualPx:med(r),p95ResidualPx:quantile(r,.95),samples:r.length};
}
function intersect(h,v){let den=1-h.a*v.a;if(Math.abs(den)<1e-5)return null;let x=(v.a*h.b+v.b)/den;return [x,h.a*x+h.b];}
function polygonArea(q){return Math.abs(q.reduce((s,p,i)=>{let r=q[(i+1)%4];return s+p[0]*r[1]-p[1]*r[0];},0))/2;}
function polygonIoU(q,m,w,h,count){
  // Scanline polygon fill, intersection with independent silhouette.
  let inter=0,poly=0;
  for(let y=Math.max(0,Math.ceil(Math.min(...q.map(p=>p[1]))));y<=Math.min(h-1,Math.floor(Math.max(...q.map(p=>p[1]))));y++){
    let xs=[];for(let i=0;i<4;i++){let a=q[i],b=q[(i+1)%4];if((a[1]<=y&&y<b[1])||(b[1]<=y&&y<a[1]))xs.push(a[0]+(y-a[1])*(b[0]-a[0])/(b[1]-a[1]));}
    if(xs.length!==2)continue;
    let lo=Math.max(0,Math.ceil(Math.min(...xs))),hi=Math.min(w-1,Math.floor(Math.max(...xs)));
    for(let x=lo;x<=hi;x++){poly++;inter+=m[y*w+x];}
  }
  return inter/(count+poly-inter);
}
function bilinear(a,w,h,x,y){
  x=Math.max(0,Math.min(w-1.001,x));y=Math.max(0,Math.min(h-1.001,y));let i=Math.floor(x),j=Math.floor(y),u=x-i,v=y-j,k=j*w+i;
  return (1-v)*((1-u)*a[k]+u*a[k+1])+v*((1-u)*a[k+w]+u*a[k+w+1]);
}
function detectCue(value,w,h,opts,cue,trace,offsets=[-18,-9,0,9,18]){
  let t=otsu(value),ts=[...new Set(offsets.map(d=>Math.max(30,Math.min(225,t+d))))].sort((a,b)=>a-b),cs=[];
  if(trace)trace.otsu=t;
  for(let threshold of ts){
    const thresholdTrace=trace?{threshold,components:[],componentSummary:{totalComponents:0,smallComponents:0,smallComponentPixels:0,largestSmallComponent:0}}:null;
    if(trace)trace.thresholds.push(thresholdTrace);
    const thresholdStarted=trace?performance.now():0;
    let m=Uint8Array.from(value,v=>+(v>=threshold));
    for(let i=0;i<2;i++)m=morphology(m,w,h,true);
    for(let i=0;i<2;i++)m=morphology(m,w,h,false);
    // Fill holes; edge contrast and boundary margin gates reject clipped/unsupported cards.
    m=floodMask(m,w,h,true);
    let rank=0;
    for(let comp of floodMask(m,w,h,false,thresholdTrace?.componentSummary)){
      const {x0,x1,y0,y1,indices,count}=comp;
      rank++;
      const record=thresholdTrace?{id:cue+":"+threshold+":"+rank,bounds:[x0,y0,x1,y1],pixels:count}:null;
      if(record)thresholdTrace.components.push(record);
      const reject=(reason,extra={})=>{if(record)Object.assign(record,{status:"rejected",reason,...extra});};
      if(Math.min(x0,y0,w-1-x1,h-1-y1)<3){reject("insufficient-source-margin");continue;}
      if((y1-y0)<h*.35||(x1-x0)<w*.25){reject("component-too-small-for-this-heuristic");continue;}
      let cm=new Uint8Array(w*h),top=new Int32Array(w).fill(h),bot=new Int32Array(w).fill(-1),left=new Int32Array(h).fill(w),right=new Int32Array(h).fill(-1);
      for(const i of indices){cm[i]=1;let x=i%w,y=(i-x)/w;if(y<top[x])top[x]=y;if(y>bot[x])bot[x]=y;if(x<left[y])left[y]=x;if(x>right[y])right[y]=x;}
      let xr=[],yr=[];for(let x=Math.round(x0+.12*(x1-x0));x<=Math.round(x1-.12*(x1-x0));x++)xr.push(x);
      for(let y=Math.round(y0+.12*(y1-y0));y<=Math.round(y1-.12*(y1-y0));y++)yr.push(y);
      if(xr.some(x=>bot[x]<0)||yr.some(y=>right[y]<0)){reject("missing-silhouette-sample");continue;}
      let st=lineFit(xr,xr.map(x=>top[x])),sb=lineFit(xr,xr.map(x=>bot[x])),sl=lineFit(yr,yr.map(y=>left[y])),sr=lineFit(yr,yr.map(y=>right[y]));
      if(!st||!sb||!sl||!sr){reject("line-fit-failed");continue;}
      let q=[intersect(st,sl),intersect(st,sr),intersect(sb,sr),intersect(sb,sl)];
      if(q.some(p=>!p||p[0]<0||p[0]>=w||p[1]<0||p[1]>=h)){reject("invalid-or-out-of-source-intersection",{quad:q,lines:[st,sr,sb,sl]});continue;}
      let edges=q.map((p,i)=>[q[(i+1)%4][0]-p[0],q[(i+1)%4][1]-p[1]]);
      if(edges.some((e,i)=>e[0]*edges[(i+1)%4][1]-e[1]*edges[(i+1)%4][0]<=0)){reject("nonconvex-quad",{quad:q,lines:[st,sr,sb,sl]});continue;}
      let ls=edges.map(e=>Math.hypot(...e)),areaFraction=polygonArea(q)/(w*h),observedRatio=(ls[0]+ls[2])/(ls[1]+ls[3]);
      if(!(areaFraction>opts.minArea&&areaFraction<opts.maxArea&&observedRatio>opts.minRatio&&observedRatio<opts.maxRatio)){reject("outside-candidate-profile",{quad:q,areaFraction,observedRatio,lines:[st,sr,sb,sl]});continue;}
      let maskIoU=polygonIoU(q,cm,w,h,count),stats=[st,sr,sb,sl],worst=Math.min(...stats.map(s=>s.supportWithin3px)),contrasts=[],signedSupport=[];
      for(let i=0;i<4;i++){let p=q[i],v=edges[i],L=ls[i],nx=-v[1]/L,ny=v[0]/L,ds=[];
        for(let j=0;j<80;j++){let t=.15+.70*j/79,x=p[0]+v[0]*t,y=p[1]+v[1]*t;ds.push(bilinear(value,w,h,x+4*nx,y+4*ny)-bilinear(value,w,h,x-4*nx,y-4*ny));}
        contrasts.push(med(ds));signedSupport.push(ds.filter(v=>v>12).length/ds.length);
      }
      let score=.5*maskIoU+.25*worst+.15*Math.min(...signedSupport)+.1*Math.min(...contrasts.map(v=>Math.max(0,Math.min(1,v/80))));
      const candidate={quad:q,score,threshold,maskIoU,stats,contrasts,signedSupport,areaFraction,observedRatio,cue,otsu:t,analysisSize:[w,h]};
      if(record){candidate.traceId=record.id;Object.assign(record,{status:"candidate",candidate});}
      cs.push(candidate);
    }
    if(thresholdTrace){thresholdTrace.durationMs=performance.now()-thresholdStarted;thresholdTrace.status=thresholdTrace.components.some(c=>c.status==="candidate")?"candidates":"no-candidate";}
  }
  if(!cs.length)return null;
  cs.sort((a,b)=>b.score-a.score);let best=cs[0],near=cs.filter(c=>c.score>=best.score-.05),spread=Math.max(...near.map(c=>Math.max(...c.quad.map((p,i)=>Math.hypot(p[0]-best.quad[i][0],p[1]-best.quad[i][1])))));
  best.competingCandidates=near.length;best.maxNearCandidateCornerSpreadPx=spread;
  best.advisoryPass=best.maskIoU>=.95&&Math.min(...best.stats.map(s=>s.supportWithin3px))>=.87&&Math.min(...best.signedSupport)>=.65&&spread<=6;
  if(trace){trace.selectedId=best.traceId;trace.candidateCount=cs.length;trace.nearCandidateIds=near.map(c=>c.traceId);
    trace.gates={maskIoU:best.maskIoU>=.95,minimumFitSupport:Math.min(...best.stats.map(s=>s.supportWithin3px))>=.87,minimumSignedSupport:Math.min(...best.signedSupport)>=.65,thresholdStability:spread<=6};}
  return best;
}
// This module expects EXIF-canonical thumbnail bytes. Scale each axis back separately;
// never mutate original pixels, never warp or export here.
export function toSourceQuad(candidate,sourceWidth,sourceHeight) {
  if(!candidate)return null;let [w,h]=candidate.analysisSize;
  return candidate.quad.map(([x,y])=>({x:x*sourceWidth/w,y:y*sourceHeight/h}));
}

/** Compare two already ordered convex quads (TL,TR,BR,BL) in the same coordinate space.
 * IoU is agreement between proposals, NOT ground truth. Use only for arbitration/diagnostics.
 */
export function compareQuads(first,second){
  const asArray=q=>q.map(p=>Array.isArray(p)?p:[p.x,p.y]);
  let a=asArray(first),b=asArray(second);
  const cross=(u,v)=>u[0]*v[1]-u[1]*v[0],sub=(u,v)=>[u[0]-v[0],u[1]-v[1]];
  const valid=q=>q.length===4&&q.flat().every(Number.isFinite)&&q.every((p,i)=>cross(sub(q[(i+1)%4],p),sub(q[(i+2)%4],q[(i+1)%4]))>0);
  if(!valid(a)||!valid(b))return null;
  let poly=a;
  for(let i=0;i<4&&poly.length;i++){
    let p=b[i],q=b[(i+1)%4],e=sub(q,p),inside=x=>cross(e,sub(x,p))>=-1e-8,next=[];
    for(let j=0;j<poly.length;j++){
      let s=poly[j],t=poly[(j+1)%poly.length],u=sub(t,s),ins=inside(s),int=inside(t);
      if(ins!==int){let den=cross(e,u);if(Math.abs(den)>1e-12){let k=cross(e,sub(p,s))/den;next.push([s[0]+k*u[0],s[1]+k*u[1]]);}}
      if(int)next.push(t);
    }
    poly=next;
  }
  const pa=q=>q.length<3?0:Math.abs(q.reduce((s,p,i)=>s+cross(p,q[(i+1)%q.length]),0))/2;
  let intersection=pa(poly),areaA=pa(a),areaB=pa(b);
  return {iou:intersection/(areaA+areaB-intersection),fractionAWithinB:intersection/areaA,fractionBWithinA:intersection/areaB,maxCornerDeltaPx:Math.max(...a.map((p,i)=>Math.hypot(...sub(p,b[i]))))};
}

/** A chroma outline that sits inside a stronger outer cue is not the card edge.
 * Size or score alone never wins. Disagreement stays recorded on the other cues.
 */
export function preferSupportedEnvelope(proposals, first) {
  if (first?.cue !== "chroma" || !first.advisoryPass) return first;
  const passing = proposals.filter(c=>c.advisoryPass);
  if (passing.length !== 2) return first;
  const outer = passing.find(c=>c.cue==="inverted-value" || c.cue==="value");
  if (!outer || !(outer.score >= first.score + .05 && outer.maskIoU >= .97 &&
      outer.signedSupport?.length === 4 && Math.min(...outer.signedSupport) >= .9 &&
      outer.contrasts?.length === 4 && Math.min(...outer.contrasts) >= 55 &&
      outer.maxNearCandidateCornerSpreadPx <= 4)) return first;
  const fit = compareQuads(first.quad,outer.quad);
  if (!fit || fit.fractionAWithinB < .995 || fit.fractionBWithinA < .45 ||
      fit.fractionBWithinA > .94) return first;
  return outer;
}
