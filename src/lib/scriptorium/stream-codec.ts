/** Drain concurrently with writes: never wait for a backpressured writer before starting the reader. */
export async function transformBytes(raw:Uint8Array,kind:'compress'|'decompress'):Promise<Uint8Array>{
  const stream=kind==='compress'?new CompressionStream('deflate'):new DecompressionStream('deflate');
  const writer=stream.writable.getWriter();
  const read=new Response(stream.readable).arrayBuffer();
  const write=(async()=>{for(let i=0;i<raw.byteLength;i+=256*1024)await writer.write(raw.subarray(i,i+256*1024) as Uint8Array<ArrayBuffer>);await writer.close();})();
  try{const [bytes]=await Promise.all([read,write]);return new Uint8Array(bytes);}catch(e){await writer.abort(e).catch(()=>{});throw e;}finally{writer.releaseLock();}
}
