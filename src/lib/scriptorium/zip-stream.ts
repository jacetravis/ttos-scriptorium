/** Store-only ZIP32 writer. Keeps only central-directory metadata, not payloads. */
export interface ArchiveSink {
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}
const LIMIT = 0xffffffff; // reserved ZIP64 sentinel; never emit it as a ZIP32 value
const MAX_ENTRIES = 0xfffe;
const encoder = new TextEncoder();
const table = Uint32Array.from({length:256}, (_, n) => {
  for(let k=0;k<8;k++) n=(n&1)?0xedb88320^(n>>>1):n>>>1;
  return n>>>0;
});
export function crc32(data: Uint8Array): number {
  let c=0xffffffff;
  for(const byte of data) c=table[(c^byte)&255]^(c>>>8);
  return (c^0xffffffff)>>>0;
}
function block(size:number, fill:(d:DataView,b:Uint8Array)=>void):Uint8Array {
  const b=new Uint8Array(size); fill(new DataView(b.buffer),b); return b;
}
function safePath(name:string):boolean {
  return name.length>0 && name.length<=240 && name.split('/').every(s=>/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(s) && !s.endsWith('.') && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s));
}
export class ZipStream {
  private offset=0;
  private directory:Uint8Array[]=[];
  private directoryBytes=0;
  private names=new Set<string>();
  private state:'open'|'closed'|'failed'='open';
  private busy=false;
  private sink:ArchiveSink;
  private signal?:AbortSignal;
  private maxBytes:number;
  constructor(sink:ArchiveSink,signal?:AbortSignal,maxBytes=LIMIT-1) {
    this.sink=sink;this.signal=signal;this.maxBytes=maxBytes;
    if(!Number.isSafeInteger(maxBytes)||maxBytes<22||maxBytes>=LIMIT) throw new Error('Invalid ZIP32 limit.');
  }
  private guard(){this.signal?.throwIfAborted(); if(this.state!=='open') throw new Error('Archive is not open.');}
  async add(name:string, data:Uint8Array):Promise<void>{
    this.guard(); if(this.busy) throw new Error('Concurrent ZIP writes are not supported.');
    this.busy=true;
    try {
      const key=name.toLowerCase();
      if(!safePath(name)||this.names.has(key)) throw new Error(`Unsafe or duplicate ZIP path: ${name}`);
      const n=encoder.encode(name); const size=data.byteLength;
      const localSize=30+n.length; const centralSize=46+n.length;
      if(this.names.size>=MAX_ENTRIES||size>=LIMIT||this.offset+localSize+size+this.directoryBytes+centralSize+22>this.maxBytes) throw new Error('Archive exceeds supported ZIP32 or memory limit. Reduce the batch or output count.');
      const crc=crc32(data), start=this.offset;
      const local=block(localSize,(d,b)=>{
        d.setUint32(0,0x04034b50,true);d.setUint16(4,20,true);d.setUint16(6,0x800,true);d.setUint16(12,0x21,true);
        d.setUint32(14,crc,true);d.setUint32(18,size,true);d.setUint32(22,size,true);d.setUint16(26,n.length,true);b.set(n,30);
      });
      const central=block(centralSize,(d,b)=>{
        d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);d.setUint16(6,20,true);d.setUint16(8,0x800,true);d.setUint16(14,0x21,true);
        d.setUint32(16,crc,true);d.setUint32(20,size,true);d.setUint32(24,size,true);d.setUint16(28,n.length,true);d.setUint32(42,start,true);b.set(n,46);
      });
      await this.sink.write(local);this.guard();await this.sink.write(data);this.guard();
      this.directory.push(central);this.directoryBytes+=centralSize;this.offset+=localSize+size;this.names.add(key);
    } catch(e){this.state='failed';throw e;} finally{this.busy=false;}
  }
  async finish():Promise<void>{
    this.guard();if(this.busy)throw new Error('Archive write in progress.');this.busy=true;
    try{
      const start=this.offset;
      for(const entry of this.directory){this.guard();await this.sink.write(entry);}
      const end=block(22,d=>{d.setUint32(0,0x06054b50,true);d.setUint16(8,this.names.size,true);d.setUint16(10,this.names.size,true);d.setUint32(12,this.directoryBytes,true);d.setUint32(16,start,true);});
      this.guard();await this.sink.write(end);this.guard();await this.sink.close();this.guard();this.state='closed';this.directory=[];
    }catch(e){this.state='failed';throw e;}finally{this.busy=false;}
  }
  async abort():Promise<void>{this.state='failed';this.directory=[];await this.sink.abort();}
}
