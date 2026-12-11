import { ZipStream, type ArchiveSink } from '../src/lib/scriptorium/zip-stream.ts';
import { transformBytes } from '../src/lib/scriptorium/stream-codec.ts';
import { open, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
// Deliberately isolates codec and ZIP IO; NOT a browser or boundary accuracy benchmark.
const count=Number(process.argv[2]??'10'),width=4000,height=3000;
if(!Number.isInteger(count)||count<1||count>100)throw new Error('Count must be 1..100');
const dir=await mkdtemp(join(tmpdir(),'scriptorium-rc1-')),path=join(dir,'bench.zip'),file=await open(path,'w');
let archiveBytes=0,closed=false;
const sink:ArchiveSink={async write(data){let offset=0;while(offset<data.length){const r=await file.write(data,offset,data.length-offset,null);if(!r.bytesWritten)throw new Error('Short file write');offset+=r.bytesWritten;}archiveBytes+=data.length;},async close(){await file.close();closed=true;},async abort(){if(!closed)await file.close();}};
const zip=new ZipStream(sink);const start=performance.now();let maxSampleRss=process.memoryUsage().rss,codecMs=0,encodedBytes=0;
try{
  for(let n=0;n<count;n++){
    const raw=new Uint8Array(width*height*4);
    // Pattern plus deterministic noise, not a real photo or PNG.
    let seed=1234567+n;for(let p=0;p<raw.length;p+=4){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;raw[p]=(p>>>11)&255;raw[p+1]=(p>>>17)&255;raw[p+2]=seed&31;raw[p+3]=255;}
    const t=performance.now();const encoded=await transformBytes(raw,'compress');const decoded=await transformBytes(encoded,'decompress');codecMs+=performance.now()-t;
    assert.deepEqual(decoded,raw);encodedBytes+=encoded.length;await zip.add(`synthetic/source-${n+1}.deflate`,encoded);
    maxSampleRss=Math.max(maxSampleRss,process.memoryUsage().rss);
  }
  await zip.finish();
  console.log(JSON.stringify({scope:'Node synthetic raw RGBA codec + disk ZIP only',node:process.version,count,width,height,rawBytesPerSource:width*height*4,encodedBytes,archiveBytes,elapsedMs:Math.round(performance.now()-start),codecMs:Math.round(codecMs),sampledRssBytes:maxSampleRss,processMaxRssKiB:process.resourceUsage().maxRSS,allRoundTripsExact:true},null,2));
  if(process.env.RC1_KEEP_BENCH==='1')console.log(`Retained ${path}`);
}finally{if(!closed)await zip.abort().catch(()=>{});if(process.env.RC1_KEEP_BENCH!=='1')await rm(dir,{recursive:true,force:true});}
