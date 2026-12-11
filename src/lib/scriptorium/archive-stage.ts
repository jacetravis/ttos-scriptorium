import { ZipStream, type ArchiveSink } from './zip-stream.ts';
/** Hard cap for a browser without usable OPFS. Not a claim about total heap. */
export const FALLBACK_ARCHIVE_LIMIT=64*1024*1024;
const DIR='scriptorium-private-exports-v1';
export type StagedArchive={zip:ZipStream;kind:'opfs'|'bounded-memory';file():Promise<Blob>;dispose():Promise<void>};
/** Only call file() after finish(). The private file is never a public partial export. */
export async function createArchiveStage(signal:AbortSignal):Promise<StagedArchive>{
  signal.throwIfAborted();
  let folder:FileSystemDirectoryHandle|undefined, name:string|undefined, writable:FileSystemWritableFileStream|undefined;
  try{
    if(typeof navigator==='undefined'||!navigator.storage?.getDirectory) throw new Error('OPFS unavailable');
    folder=await (await navigator.storage.getDirectory()).getDirectoryHandle(DIR,{create:true});
    name=`job-${crypto.randomUUID()}.zip`;
    const handle=await folder.getFileHandle(name,{create:true});
    writable=await handle.createWritable({keepExistingData:false});
    signal.throwIfAborted();
    let closed=false;
    const out=writable;
    const sink:ArchiveSink={
      async write(bytes){signal.throwIfAborted();await out.write(bytes as Uint8Array<ArrayBuffer>);},
      async close(){await out.close();closed=true;},
      async abort(){if(!closed)await out.abort().catch(()=>{});},
    };
    const dir=folder, key=name;
    return {zip:new ZipStream(sink,signal),kind:'opfs',async file(){if(!closed)throw new Error('Archive not finalized.');signal.throwIfAborted();return handle.getFile();},async dispose(){await sink.abort();await dir.removeEntry(key).catch(e=>{if(e?.name!=='NotFoundError')throw e;});}};
  }catch(e){
    if(writable)await writable.abort().catch(()=>{});
    if(folder&&name)await folder.removeEntry(name).catch(()=>{});
    signal.throwIfAborted();
    // Some mobile browsers expose OPFS but not createWritable. Never pretend fallback is unbounded.
    const parts:Blob[]=[];let bytes=0,closed=false;
    const sink:ArchiveSink={async write(data){signal.throwIfAborted();if(bytes+data.byteLength>FALLBACK_ARCHIVE_LIMIT)throw new Error('Private disk staging unavailable; 64 MiB archive limit reached. Export a smaller batch.');parts.push(new Blob([data as Uint8Array<ArrayBuffer>]));bytes+=data.byteLength;},async close(){closed=true;},async abort(){parts.length=0;bytes=0;}};
    return {zip:new ZipStream(sink,signal,FALLBACK_ARCHIVE_LIMIT),kind:'bounded-memory',async file(){if(!closed)throw new Error('Archive not finalized.');signal.throwIfAborted();return new Blob(parts,{type:'application/zip'});},async dispose(){await sink.abort();}};
  }
}
/** Explicit Start Over is workspace-wide (same origin, same Scriptorium workspace). */
export async function clearPrivateArchives():Promise<void>{
  if(typeof navigator==='undefined'||!navigator.storage?.getDirectory)return;
  const root=await navigator.storage.getDirectory();
  try{await root.removeEntry(DIR,{recursive:true});}catch(e){if((e as DOMException)?.name!=='NotFoundError')throw e;}
}
