/** Presentation only. Never decides whether an extraction is mathematically valid. */
export type StudioStage = 'import' | 'calibrate' | 'analyze' | 'review' | 'finalize' | 'export';
export type StudioStep = 'collect' | 'calibrate' | 'analyze' | 'review' | 'export';
export type Flow = {stage: StudioStage; restored: boolean; busy: boolean; included: number; total: number; stale: boolean; resolved: number; frozen: boolean; staged: boolean; hasOutline: boolean; aspectReady: boolean};
export type Intent = 'restore'|'wait'|'import'|'calibrate'|'find'|'analyze'|'review'|'resolve'|'outputs'|'prepare'|'download'|'release';
export const steps: ReadonlyArray<{id:StudioStep; label:string; stage:StudioStage}> = [
 {id:'collect',label:'Collect',stage:'import'}, {id:'calibrate',label:'Calibrate',stage:'calibrate'}, {id:'analyze',label:'Analyze',stage:'analyze'}, {id:'review',label:'Review',stage:'review'}, {id:'export',label:'Export',stage:'finalize'}];
export function stepOf(stage: StudioStage): StudioStep { return stage==='import'?'collect':stage==='finalize'||stage==='export'?'export':stage; }
export function nextIntent(f:Flow): Intent {
 if(!f.restored)return 'restore'; if(f.busy)return 'wait';
 if(!f.total||!f.included)return 'import';
 if(f.staged)return 'release';
 if(f.stage==='import')return 'calibrate';
 if(f.stage==='calibrate')return f.hasOutline?'analyze':'find';
 if(f.stage==='analyze')return 'analyze';
 if(f.stage==='review')return f.stale?'analyze':f.resolved===f.included?'outputs':'resolve';
 if(f.stage==='export'&&f.frozen&&!f.stale)return 'download';
 return f.stale?'analyze':'prepare';
}
export function canOpen(step:StudioStep,f:Flow):boolean {
 if(!f.restored||f.busy||f.staged)return false;
 return step==='collect'||f.total>0;
}
export function readiness(f:Flow):{label:string;ready:number|null;total:number} {
 if(!f.restored)return {label:'Opening workspace',ready:null,total:f.included};
 if(f.busy)return {label:'Processing',ready:null,total:f.included};
 if(!f.included)return {label:f.total?'All photographs are set aside':'No photographs yet',ready:0,total:f.included};
 if(f.stale)return {label:'Analysis needs updating',ready:null,total:f.included};
 return {label:`${f.resolved} of ${f.included} ready`,ready:f.resolved,total:f.included};
}
export function validRatio(w:string,h:string):boolean { const a=Number(w),b=Number(h);return Number.isFinite(a)&&Number.isFinite(b)&&a>0&&b>0&&Number.isFinite(a/b)&&a/b>0; }
export const gateLabels:Record<string,string>={'geometry-valid':'Boundary needs attention','aspect-set':'Object proportions needed','card-shape':'Object proportions needed','mapping-valid':'Perspective mapping needs attention','coverage':'Source coverage needs attention','edge-support':'Weak boundary evidence','evidence':'Insufficient evidence','boundary-count':'Expected boundaries missing or uncertain','independent-angle':'Boundary alignment needs attention','margin':'Inner margin needs attention','angle':'Boundary alignment needs attention','aspect-relation':'Inner proportions need attention','output-invalid':'Output geometry unavailable','required-missing':'Required boundary missing','support-unavailable':'A required boundary was not measured','layer-unavailable':'A layer is missing geometry','review':'Additional review hold','unresolved':'Needs inspection'};
export function gateLabel(id:string):string{
  if(Object.prototype.hasOwnProperty.call(gateLabels,id))return gateLabels[id];
  const head=id.split(':')[0];
  if(head&&Object.prototype.hasOwnProperty.call(gateLabels,head))return gateLabels[head];
  return 'Additional validation needed';
}
/** Redacted report: no raw notes, file names, IDs, source bytes, credentials, URLs or image pixels. */
export function diagnosticReport(input:{build:string;stage:StudioStage;counts:{total:number;included:number;resolved:number;review:number;invalid:number;excluded:number};stale:boolean;busy:boolean;passes:number;completed:number;groups:{gate:string;count:number}[];measurements:{boundaryCount:number;measured:boolean;support:number[];gateIds:string[]}[]}) {
 const knownBuild=/^[0-9a-f]{7,40}$/i.test(input.build)?input.build:'unknown';
 const safeGate=(id:string)=>Object.prototype.hasOwnProperty.call(gateLabels,id)?id:(()=>{const head=id.split(':')[0];return head&&Object.prototype.hasOwnProperty.call(gateLabels,head)?head:'other';})();
 const number=(n:number)=>Number.isFinite(n)?n:null;
 return {schema:'scriptorium-diagnostics/1',build:knownBuild,stage:input.stage,stale:input.stale,busy:input.busy,counts:Object.fromEntries(Object.entries(input.counts).filter(([k])=>['total','included','resolved','review','invalid','excluded'].includes(k)).map(([k,v])=>[k,number(v)])),passesRequested:number(input.passes),passesCompleted:number(input.completed),groups:input.groups.map(g=>({gate:safeGate(g.gate),count:number(g.count)})),measurements:input.measurements.map(m=>({boundaryCount:number(m.boundaryCount),measured:m.measured,support:m.measured?m.support.map(number):[],gates:m.gateIds.map(safeGate)}))};
}
