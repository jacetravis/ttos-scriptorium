const DB='scriptorium';
const STORE='kv';
function openDb():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const req=indexedDB.open(DB,1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE);};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
// Serialize mutations so reset can be ordered after already submitted writes.
let queue:Promise<unknown>=Promise.resolve();
function mutation<T>(work:()=>Promise<T>):Promise<T>{const next=queue.then(work);queue=next.catch(()=>{});return next;}
async function transaction<T>(mode:IDBTransactionMode,work:(store:IDBObjectStore,done:(value:T)=>void)=>void):Promise<T>{
  const db=await openDb();
  try{return await new Promise<T>((resolve,reject)=>{
    const tx=db.transaction(STORE,mode);let result:T;
    tx.oncomplete=()=>resolve(result);tx.onabort=()=>reject(tx.error??new Error('Storage transaction aborted.'));tx.onerror=()=>reject(tx.error??new Error('Storage transaction failed.'));
    try{work(tx.objectStore(STORE),v=>{result=v;});}catch(e){try{tx.abort();}catch{}reject(e);}
  });}finally{db.close();}
}
export async function sessionGet<T>(key:string):Promise<T|null>{await queue;return transaction<T|null>('readonly',(store,done)=>{const req=store.get(key);req.onsuccess=()=>done((req.result as T)??null);});}
export function sessionSet(key:string,value:unknown):Promise<void>{return mutation(()=>transaction<void>('readwrite',(store,done)=>{store.put(value,key);done(undefined);}));}
export function sessionDelete(key:string):Promise<void>{return mutation(()=>transaction<void>('readwrite',(store,done)=>{store.delete(key);done(undefined);}));}
export async function sessionKeys():Promise<string[]>{if(typeof indexedDB==='undefined')return [];await queue;return transaction<string[]>('readonly',(store,done)=>{const req=store.getAllKeys();req.onsuccess=()=>done(req.result.map(String));});}
export function workspaceStorageKeys(keys:string[]):string[]{return keys.filter(key=>key==='ledger'||['bytes:','profile:','cache:','vision:'].some(prefix=>key.startsWith(prefix)));}
/** Removed after a diagnostic archive is already a delivered blob. */
export function deliveredOriginalKeys(sourceIds:string[]):string[]{return ['ledger',...sourceIds.map(id=>`bytes:${id}`)];}
export function deleteWorkspaceStorage():Promise<string[]>{return mutation(()=>transaction<string[]>('readwrite',(store,done)=>{const req=store.getAllKeys();req.onsuccess=()=>{const keys=workspaceStorageKeys(req.result.map(String));for(const key of keys)store.delete(key);done(keys);};}));}
