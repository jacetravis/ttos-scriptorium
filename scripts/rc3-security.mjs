// No secrets, registry credentials, audit payloads, or dependency URLs are printed.
// Fail closed on unavailable audit data and actionable high/critical runtime dependencies.
import { spawnSync } from 'node:child_process';
const result=spawnSync('npm',['audit','--omit=dev','--audit-level=high','--json'],{encoding:'utf8',maxBuffer:16*1024*1024,timeout:120000});
let report;try{report=JSON.parse(result.stdout??'');}catch{}
const counts=report?.metadata?.vulnerabilities;
if(result.error||!counts||report?.error||!['high','critical'].every(k=>Number.isInteger(counts[k])&&counts[k]>=0)){
  console.error(JSON.stringify({status:'fail',reason:'Runtime dependency audit unavailable or malformed; do not treat it as clear.'}));process.exit(1);
}
const actionable=Object.entries(report.vulnerabilities??{}).filter(([,v])=>['high','critical'].includes(v.severity)).map(([name,v])=>({name,severity:v.severity,direct:!!v.isDirect,compatibleFix:typeof v.fixAvailable==='boolean'?v.fixAvailable:!!v.fixAvailable&&!v.fixAvailable.isSemVerMajor}));
const clear=counts.high===0&&counts.critical===0&&result.status===0;
console.log(JSON.stringify({status:clear?'pass':'fail',runtimeCounts:counts,actionable},null,2));
process.exit(clear?0:1);
