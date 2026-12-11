// Gate runner. Run from repository root. No publishing, migration to a remote DB, or push.
// npm run build invokes the project's established local build/migration workflow.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
const args=process.argv.slice(2);const install=args.includes('--install');const reportIndex=args.indexOf('--report');
if(reportIndex>=0&&!args[reportIndex+1])throw Error('--report requires a directory');
const out=resolve(reportIndex>=0?args[reportIndex+1]:'../scriptorium-release-evidence');
const git=(...a)=>{const r=spawnSync('git',a,{encoding:'utf8'});if(r.status!==0)throw Error('Git identity unavailable');return r.stdout.trim()};
const root=resolve(git('rev-parse','--show-toplevel'));if(resolve(process.cwd())!==root)throw Error('Run from the repository root');
const rel=relative(root,out);if(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('../')&&!rel.startsWith('..\\'))throw Error('Evidence directory must be outside repository');mkdirSync(out,{recursive:true});
const clean=()=>!git('status','--porcelain','--untracked-files=normal');
const head=git('rev-parse','HEAD'),tree=git('rev-parse','HEAD^{tree}'),dirtyBefore=!clean();
const suites=['test/scriptorium.test.ts','test/rc1-stream.test.ts','test/rc1-export.test.ts','test/rc2-core.test.ts','test/rc2-integration.test.ts'];
for(const p of [...suites,'test/rc3_archive_test.py','test/rc3_release_test.py','scripts/rc3-security.mjs','scripts/rc3_verify_archive.py','scripts/rc3-browser-smoke.mjs'])if(!existsSync(p))throw Error(`Required release file missing: ${p}`);
const steps=[...(install?[['install','npm',['ci']]]:[]),['types','npm',['run','typecheck']],['auth-invariant','npm',['run','check:auth']],['all-existing-tests','npm',['test']],['geometry-and-new-suites',process.execPath,['--experimental-strip-types','--test',...suites]],['independent-archive-verifier','python3',['-B','-m','unittest','discover','-s','test','-p','rc3_*_test.py','-v']],['build','npm',['run','build']],['runtime-security',process.execPath,['scripts/rc3-security.mjs']]];
const results=[];
for(const [id,exe,argv] of steps){const start=Date.now();console.log(`\n=== ${id} ===`);const r=spawnSync(exe,argv,{stdio:'inherit',timeout:20*60*1000});results.push({id,status:r.status===0&&!r.error?'pass':'fail',exit:r.status,durationMs:Date.now()-start});}
const unchanged=git('rev-parse','HEAD')===head&&clean();
const passed=results.every(x=>x.status==='pass')&&!dirtyBefore&&unchanged;
const report={schema:'scriptorium-release-check/1',head,tree,node:process.version,utc:new Date().toISOString(),cleanBefore:!dirtyBefore,cleanAfter:unchanged,results,automatedGate:passed?'pass':'fail',deploymentAuthorized:false,remaining:['browser acceptance on actual build','real camera batch and archive verification','actual host Vision/consent verification if enabled','exact-commit CI','deployment and published smoke test']};
writeFileSync(resolve(out,'automated-gates.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));process.exit(passed?0:1);
