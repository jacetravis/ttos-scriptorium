import test from 'node:test';
import assert from 'node:assert/strict';
import { executeSource, type SourceJob, type StreamOutput } from '../src/lib/scriptorium/source-stream.ts';
import { decodeStraightPng } from '../src/lib/scriptorium/png-straight.ts';
import { compositePartition, rgbaEqual } from '../src/lib/scriptorium/layers.ts';
import type { Quad } from '../src/lib/scriptorium/types.ts';
function fixture():SourceJob{
  const width=20,height=18,data=new Uint8ClampedArray(width*height*4);
  for(let i=0;i<width*height;i++){data[i*4]=i%251;data[i*4+1]=40;data[i*4+2]=90;data[i*4+3]=i%5===0?128:255;}
  const outer:Quad=[{x:0,y:0},{x:width,y:0},{x:width,y:height},{x:0,y:height}];const inner:Quad=[{x:4,y:3},{x:15,y:3},{x:15,y:14},{x:4,y:14}];
  return {planId:'rc1',decision:'strict',filename:'test.png',raster:{width,height,data},item:{sourceId:'src1',sha256:'test',candidateId:'c',corners:outer,homography:[1,0,0,0,1,0,0,0,1],inverseHomography:[1,0,0,0,1,0,0,0,1],canvas:{width,height,x0:0,y0:0},contourPolicy:'rectangular',contour:null,warnings:[],uncertain:false,layers:[{role:'frame',polygon:outer,subtract:inner,mode:'partition'},{role:'interior',polygon:inner,mode:'partition'}]}};
}
test('sequential production encoder outputs reconstruct master, one resampling',async()=>{const job=fixture();const original=job.raster.data.slice();const out:StreamOutput[]=[];assert.equal(await executeSource(job,async output=>{out.push(output);}),1);assert.equal(out.length,3);const [master,frame,inner]=await Promise.all(out.map(o=>decodeStraightPng(o.bytes)));assert.equal(rgbaEqual(master,compositePartition([frame,inner])),true);assert.deepEqual(job.raster.data,original);});
test('missing complementary output stops release',async()=>{const job=fixture();job.item.layers=job.item.layers!.slice(0,1);await assert.rejects(executeSource(job,async()=>{}),/partition failed/);});
test('independent mask may leave regions uncovered',async()=>{const job=fixture();job.item.layers=[{...job.item.layers![0],mode:'independent'}];assert.equal(await executeSource(job,async()=>{}),1);});
test('abort after first staged output prevents further output',async()=>{const job=fixture(),c=new AbortController();let emitted=0;await assert.rejects(executeSource(job,async()=>{emitted++;c.abort();},c.signal));assert.equal(emitted,1);});
