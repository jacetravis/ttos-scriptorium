#!/usr/bin/env python3
"""Independent, offline verifier for Scriptorium RC01/02 export contract.
No extraction or image alteration. Only supports the application's RGBA8/filter-0 PNGs.
Reads at most one master and one layer at a time. Does not certify source-to-master
rectification or independently measure runtime resampling counts.
"""
import argparse, collections, hashlib, json, math, re, struct, sys, zipfile, zlib
from pathlib import Path

MAX_JSON = 16 * 1024 * 1024
MAX_PIXELS = 64_000_000
MAX_PNG = 300 * 1024 * 1024
SIGNATURE = b'\x89PNG\r\n\x1a\n'
ALPHA_OWNER = bytes([0] + [1]*255)

class InvalidArchive(ValueError): pass

def require(test, message):
    if not test: raise InvalidArchive(message)

def path_safe(name):
    if not isinstance(name,str) or not name or '\\' in name or name.startswith('/') or ':' in name: return False
    return all(p not in ('', '.', '..') and not p.endswith((' ','.')) and not re.match(r'(?i)^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)',p) and not any(ord(c)<32 or ord(c)==127 for c in p) for p in name.split('/'))

def unique_map(rows,key,label):
    require(isinstance(rows,list), f'{label} must be a list')
    result={}
    for row in rows:
        k=row[key]; require(isinstance(k,str) and bool(k) and k not in result,f'{label}: duplicate or empty {key}: {k}')
        result[k]=row
    return result

def read_json(z,name):
    require(z.getinfo(name).file_size<=MAX_JSON, f'{name}: exceeds verifier metadata limit')
    return json.loads(z.read(name))

def digest_entry(z,name):
    h=hashlib.sha256()
    with z.open(name) as f:
        for chunk in iter(lambda:f.read(1024*1024),b''): h.update(chunk)
    return h.hexdigest()

def valid_digest(s): return isinstance(s,str) and re.fullmatch(r'[0-9a-f]{64}',s) is not None

def rgba_png(z,name):
    require(z.getinfo(name).file_size<=MAX_PNG,f'{name}: exceeds verifier PNG limit')
    blob=z.read(name); require(blob[:8]==SIGNATURE,f'{name}: invalid PNG signature')
    at=8; size=None; decoder=None; raw=bytearray(); ended=False; saw_data=False
    while at<len(blob):
        require(at+12<=len(blob),f'{name}: truncated PNG chunk')
        n=struct.unpack_from('>I',blob,at)[0]; kind=blob[at+4:at+8]; end=at+12+n
        require(end<=len(blob),f'{name}: truncated PNG payload')
        data=memoryview(blob)[at+8:at+8+n]
        require(zlib.crc32(data,zlib.crc32(kind))==struct.unpack_from('>I',blob,at+8+n)[0],f'{name}: PNG CRC mismatch')
        if kind==b'IHDR':
            require(at==8 and n==13 and size is None,f'{name}: invalid IHDR')
            w,h,depth,typ,comp,filt,interlace=struct.unpack('>IIBBBBB',data)
            require(0<w<=8000 and 0<h<=8000 and w*h<=MAX_PIXELS and (depth,typ,comp,filt,interlace)==(8,6,0,0,0),f'{name}: unsupported PNG format or dimensions')
            size=(w,h); expected=h*(1+w*4); decoder=zlib.decompressobj()
        elif kind==b'IDAT':
            require(decoder is not None and not decoder.eof,f'{name}: misplaced IDAT')
            saw_data=True
            raw.extend(decoder.decompress(data,expected-len(raw)+1))
            require(len(raw)<=expected and not decoder.unconsumed_tail and not decoder.unused_data,f'{name}: excessive or trailing deflate data')
        elif kind==b'IEND':
            require(n==0 and saw_data and decoder.eof and len(raw)==expected and end==len(blob),f'{name}: incomplete or trailing PNG data')
            ended=True; break
        else:
            # The production straight-alpha writer emits only IHDR/IDAT/IEND.
            raise InvalidArchive(f'{name}: unexpected PNG chunk {kind!r}; re-audit codec contract')
        at=end
    require(ended and size is not None,f'{name}: no IEND')
    w,h=size; stride=w*4+1
    require(all(raw[y*stride]==0 for y in range(h)),f'{name}: expected filter 0')
    return w,h,raw

def row(image,y):
    w,h,raw=image; offset=y*(w*4+1)+1
    return bytes(raw[offset:offset+w*4])

def check_canonical(r,label):
    a=r[3::4]
    # Translate nonzero alpha to 0, zero to 255. Intersection with RGB via integer bit operations.
    zero=int.from_bytes(a.translate(bytes([255]+[0]*255)),'little')
    require(not any(zero & int.from_bytes(r[c::4],'little') for c in range(3)),f'{label}: noncanonical transparent RGB')

def spans(poly,y,w):
    require(isinstance(poly,list) and len(poly)>=3 and all(isinstance(p,dict) and all(isinstance(p.get(k),(int,float)) and math.isfinite(p[k]) for k in ('x','y')) for p in poly),'invalid frozen mask polygon')
    py=y+.5; cross=[]
    for i,p in enumerate(poly):
        q=poly[i-1]
        if (p['y']>py)!=(q['y']>py): cross.append((q['x']-p['x'])*(py-p['y'])/(q['y']-p['y'])+p['x'])
    cross.sort(); require(len(cross)%2==0,'invalid polygon crossing count')
    return [(max(0,min(w,math.ceil(a-.5))),max(0,min(w,math.ceil(b-.5)))) for a,b in zip(cross[::2],cross[1::2])]

def masked_row(master,y,layer):
    w=master[0]; src=row(master,y); out=bytearray(w*4)
    for a,b in spans(layer['polygon'],y,w): out[a*4:b*4]=src[a*4:b*4]
    if layer.get('subtract') is not None:
        for a,b in spans(layer['subtract'],y,w): out[a*4:b*4]=bytes((b-a)*4)
    return bytes(out)

def checked_image(z,out):
    name=out['filename']; image=rgba_png(z,name)
    require(image[:2]==(out['width'],out['height']),f'{name}: decoded dimensions differ from manifest')
    return image

def exact_layer(z,out,layer,master):
    image=checked_image(z,out); w,h=master[:2]; lw,lh=image[:2]
    x,y=out.get('originX',0),out.get('originY',0)
    require(type(x)==int and type(y)==int and x>=0 and y>=0 and x+lw<=w and y+lh<=h,f'{out["filename"]}: invalid registration')
    if not layer.get('tight'):
        require((x,y,lw,lh)==(0,0,w,h),f'{out["filename"]}: registered dimensions or origin mismatch')
    else: require(layer.get('mode')!='partition','tight complementary partition member')
    minx,miny,maxx,maxy=w,h,-1,-1
    for v in range(h):
        expected=masked_row(master,v,layer)
        alpha=expected[3::4]
        first=re.search(rb'[^\x00]',alpha)
        if first:
            last=w-1-re.search(rb'[^\x00]',alpha[::-1]).start()
            minx=min(minx,first.start());maxx=max(maxx,last);miny=min(miny,v);maxy=max(maxy,v)
        actual=(bytes(x*4)+row(image,v-y)+bytes((w-x-lw)*4)) if y<=v<y+lh else bytes(w*4)
        require(expected==actual,f'{out["filename"]}: pixel-copy or mask mismatch at master row {v}')
    if layer.get('tight'):
        expected_box=(0,0,1,1) if maxx<0 else (minx,miny,maxx-minx+1,maxy-miny+1)
        require((x,y,lw,lh)==expected_box,f'{out["filename"]}: tight bounds differ from nontransparent extent')

def verify(path,expect_sources=None,require_originals=False,require_partition=False,require_opfs=False,fixture_truth=None):
    with zipfile.ZipFile(path) as z:
        infos=z.infolist(); names=[i.filename for i in infos]
        require(len(names)<=65534 and all(path_safe(n) for n in names),'unsafe ZIP path or unsupported entry count')
        require(len(set(n.casefold() for n in names))==len(names),'duplicate/case-colliding ZIP paths')
        require(not any(i.is_dir() or i.flag_bits&1 or i.compress_type!=zipfile.ZIP_STORED for i in infos),'expected unencrypted store-only ZIP entries')
        meta={'manifest.json','quality-report.json','frozen-plan.json'}
        require(meta<=set(names),'missing release metadata')
        m=read_json(z,'manifest.json'); q=read_json(z,'quality-report.json'); p=read_json(z,'frozen-plan.json')
        require(m.get('schema')=='scriptorium-export/1' and m.get('application')==q.get('application')=='The Scriptorium','unexpected export schema')
        require(m['planId']==q['planId']==p['id'] and m['decision']==q['decision']==p['decision'] and p['decision'] in ('strict','best-effort'),'plan identity or decision mismatch')
        sources=unique_map(p['sources'],'sourceId','frozen sources'); require(bool(sources),'empty frozen plan')
        if expect_sources is not None: require(len(sources)==expect_sources,'unexpected number of included sources')
        require(m['resamples']==q['actualCompletedFinalResamples']==len(sources),'reported resample count mismatch')
        require(q['waivedGates']==p['waivedGates'] and q.get('authorizedOmissions',[])==p.get('authorizedOmissions',[]),'waiver/omission ledger mismatch')
        if p['decision']=='strict': require(not p['waivedGates'] and not p.get('authorizedOmissions'),'strict plan contains waivers or omissions')
        require(m['staging'] in ('opfs','bounded-memory'),'invalid staging designation')
        if require_opfs: require(m['staging']=='opfs','disk staging was required but not used')
        outputs=unique_map(m['outputs'],'filename','manifest outputs'); quality=unique_map(q['outputs'],'filename','quality outputs'); originals=unique_map(m['originals'],'filename','originals')
        require(set(outputs)==set(quality),'quality report output paths differ')
        require(not (set(outputs)&set(originals) or (set(outputs)|set(originals))&meta),'metadata/output path collision')
        require(set(names)==set(outputs)|set(originals)|meta,'undeclared ZIP entries or missing declared files')
        hashes=unique_map(q['sourceHashes'],'sourceId','source hashes');require(set(hashes)==set(sources),'quality source list differs from plan')
        profiles=unique_map(p['sourceProfiles'],'id','profile records')
        for sid,s in sources.items():
            require(valid_digest(s['sha256']) and hashes[sid]['sha256']==s['sha256'] and sid in profiles and profiles[sid]['sha256']==s['sha256'],f'{sid}: inconsistent source SHA-256')
            for field in ('profileId','profileRevisionId'):
                if s.get(field) is not None: require(s[field]==profiles[sid].get(field),f'{sid}: frozen profile identity mismatch')
        orig_ids=[]
        for name,o in originals.items():
            sid=o['sourceId']; require(sid in sources and o['sha256']==sources[sid]['sha256']==digest_entry(z,name),f'{name}: original checksum mismatch');orig_ids.append(sid)
        require(len(orig_ids)==len(set(orig_ids)),'duplicated original source')
        if require_originals or originals: require(set(orig_ids)==set(sources),'originals incomplete')
        for name,o in outputs.items():
            sid=o['sourceId']; require(sid in sources and o['planId']==p['id'] and o['status']=='verified' and valid_digest(o['sha256']),f'{name}: bad output metadata')
            require(all(quality[name].get(k)==v for k,v in o.items()),f'{name}: manifest differs from quality report')
            require(all(quality[name].get(k)==profiles[sid].get(k) for k in ('profileId','profileRevisionId','profileName')),f'{name}: profile report mismatch')
            require(digest_entry(z,name)==o['sha256'],f'{name}: output checksum mismatch')
            if p['decision']=='best-effort':require(o['uncertain'] is True,f'{name}: best-effort output mislabeled')
        require(m['fullyValidated']==(p['decision']=='strict' and all(not o['uncertain'] for o in outputs.values())),'validation claim inconsistent')
        errors=[]
        if fixture_truth is not None:
            truth=unique_map(fixture_truth,'sha256','fixture truth')
            require(set(truth)=={s['sha256'] for s in sources.values()},'source hashes do not match independent input fixtures')
            for sid,s in sources.items():
                expected=truth[s['sha256']]['corners']; actual=s['corners'];require(len(expected)==len(actual)==4,'expected four fixture corners')
                # Allow cyclic relabeling without concealing a wrong corner location.
                error=min(max(math.hypot(actual[i]['x']-expected[(i+k)%4]['x'],actual[i]['y']-expected[(i+k)%4]['y']) for i in range(4)) for k in range(4))
                require(math.isfinite(error) and error<=5.0,f'{sid}: fixture maximum corner error {error:.2f}px exceeds 5px')
                errors.append(error)
        partitions=0; pixels=0
        for sid,s in sources.items():
            group=[o for o in outputs.values() if o['sourceId']==sid]; byrole=unique_map(group,'role',f'{sid} output roles'); layers=unique_map(s.get('layers',[]),'role',f'{sid} frozen layers')
            require('corrected-master' not in layers and set(byrole)=={'corrected-master'}|set(layers),f'{sid}: output roles missing, duplicated or unplanned')
            master=checked_image(z,byrole['corrected-master']); w,h=master[:2]; pixels+=w*h
            require((w,h)==(s['canvas']['width'],s['canvas']['height']) and byrole['corrected-master'].get('originX',0)==byrole['corrected-master'].get('originY',0)==0,f'{sid}: master dimensions/origin differ from plan')
            for v in range(h): check_canonical(row(master,v),sid)
            for role,layer in layers.items(): exact_layer(z,byrole[role],layer,master)
            parts=[l for l in layers.values() if l.get('mode')=='partition']
            if parts:
                require(len(parts)<=255,'too many partition members for verifier'); partitions+=1
                for v in range(h):
                    owners=sum(int.from_bytes(masked_row(master,v,l)[3::4].translate(ALPHA_OWNER),'little') for l in parts)
                    expected=int.from_bytes(row(master,v)[3::4].translate(ALPHA_OWNER),'little')
                    require(owners==expected,f'{sid}: complementary partition has missing/overlapping ownership at row {v}')
        if require_partition:require(partitions==len(sources),'not every included source has a verified partition')
        return {'status':'pass','sources':len(sources),'outputs':len(outputs),'originals':len(originals),'verifiedPartitions':partitions,'masterPixels':pixels,'reportedResamples':m['resamples'],'fixtureMaxCornerErrorPx':max(errors) if errors else None,'decision':m['decision'],'staging':m['staging'],'scope':'Independent file, metadata, registration, mask-pixel and partition verification. Resampling count is a reported value; source-to-master geometry and browser resource use require separate acceptance.'}

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('archive',type=Path);parser.add_argument('--expect-sources',type=int);parser.add_argument('--require-originals',action='store_true');parser.add_argument('--require-partition',action='store_true');parser.add_argument('--require-opfs',action='store_true');parser.add_argument('--fixture-truth',type=Path);args=parser.parse_args()
    try: print(json.dumps(verify(args.archive,args.expect_sources,args.require_originals,args.require_partition,args.require_opfs,json.loads(args.fixture_truth.read_text()) if args.fixture_truth else None),indent=2))
    except (InvalidArchive,KeyError,TypeError,ValueError,IndexError,OverflowError,OSError,zipfile.BadZipFile,zlib.error,struct.error) as e:
        print(json.dumps({'status':'fail','reason':str(e)},indent=2));return 1
    return 0
if __name__=='__main__':sys.exit(main())
