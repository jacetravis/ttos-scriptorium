import test from 'node:test';
import assert from 'node:assert/strict';
import { ZipStream, crc32, type ArchiveSink } from '../src/lib/scriptorium/zip-stream.ts';
import { createArchiveStage } from '../src/lib/scriptorium/archive-stage.ts';
import { transformBytes } from '../src/lib/scriptorium/stream-codec.ts';
import { inflateSync } from 'node:zlib';
function memory(){const parts:Uint8Array[]=[];let closed=false,aborted=false;const sink:ArchiveSink={async write(b){parts.push(b.slice());},async close(){closed=true;},async abort(){aborted=true;parts.length=0;}};return {sink,parts,get closed(){return closed;},get aborted(){return aborted;}};}
const enc=new TextEncoder();
test('CRC32 standard vector',()=>assert.equal(crc32(enc.encode('123456789')),0xcbf43926));
test('streamed ZIP headers, CRC, directory offsets and end record',async()=>{
  const m=memory();const zip=new ZipStream(m.sink);await zip.add('layer/alpha.png',enc.encode('alpha'));await zip.add('manifest.json',enc.encode('{}'));await zip.finish();assert.equal(m.closed,true);
  const all=Buffer.concat(m.parts);const end=all.length-22;assert.equal(all.readUInt32LE(end),0x06054b50);assert.equal(all.readUInt16LE(end+10),2);let cd=all.readUInt32LE(end+16);
  for(const [path,payload] of [['layer/alpha.png','alpha'],['manifest.json','{}']]){assert.equal(all.readUInt32LE(cd),0x02014b50);const len=all.readUInt16LE(cd+28);assert.equal(all.subarray(cd+46,cd+46+len).toString(),path);const local=all.readUInt32LE(cd+42);assert.equal(all.readUInt32LE(local),0x04034b50);const size=all.readUInt32LE(local+18),n=all.readUInt16LE(local+26);assert.equal(all.subarray(local+30+n,local+30+n+size).toString(),payload);assert.equal(all.readUInt32LE(cd+16),crc32(enc.encode(payload)));cd+=46+len;}
  assert.equal(cd,end);
});
test('unsafe and case-colliding paths refuse the archive',async()=>{for(const bad of ['../x','a/../x','CON.txt','/abs','x\\z','x.']){const m=memory();const z=new ZipStream(m.sink);await assert.rejects(z.add(bad,enc.encode('x')));await assert.rejects(z.finish());await z.abort();assert.equal(m.aborted,true);}const m=memory(),z=new ZipStream(m.sink);await z.add('A.png',enc.encode('a'));await assert.rejects(z.add('a.PNG',enc.encode('b')));});
test('bounded ZIP refuses before exceeding limit',async()=>{const m=memory(),z=new ZipStream(m.sink,undefined,128);await assert.rejects(z.add('large.png',new Uint8Array(128)),/limit/);assert.equal(m.parts.length,0);});
test('aborted archive is not finalized',async()=>{const m=memory(),c=new AbortController(),z=new ZipStream(m.sink,c.signal);await z.add('a.png',enc.encode('a'));c.abort();await assert.rejects(z.finish());await z.abort();assert.equal(m.closed,false);});
test('fallback archive only exposes finalized blob',async()=>{const stage=await createArchiveStage(new AbortController().signal);await assert.rejects(stage.file());await stage.zip.add('a.png',enc.encode('a'));await stage.zip.finish();const blob=await stage.file();assert.ok(blob.size>22);await stage.dispose();});
test('large incompressible zlib stream drains and round trips',async()=>{const raw=new Uint8Array(8*1024*1024);let x=1234567;for(let i=0;i<raw.length;i++){x^=x<<13;x^=x>>>17;x^=x<<5;raw[i]=x&255;}const zipped=await transformBytes(raw,'compress');assert.deepEqual(inflateSync(zipped),Buffer.from(raw));assert.deepEqual(await transformBytes(zipped,'decompress'),raw);});
