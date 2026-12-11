import copy, hashlib, importlib.util, json, pathlib, struct, tempfile, unittest, zipfile, zlib
P=pathlib.Path(__file__).resolve().parents[1]/'scripts/rc3_verify_archive.py'
spec=importlib.util.spec_from_file_location('verifier',P); v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
def png(w,h,rows):
    def chunk(k,d):return struct.pack('>I',len(d))+k+d+struct.pack('>I',zlib.crc32(k+d))
    return v.SIGNATURE+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(b''.join(b'\0'+r for r in rows)))+chunk(b'IEND',b'')
def fixture():
    w,h=4,3; R=bytes([255,40,90,127]);B=bytes([20,80,200,255]);T=bytes(4)
    master=[R+B+B+R,R+B+B+T,R+B+B+R];frame=[R+T+T+R,R+T+T+T,R+T+T+R];inner=[T+B+B+T]*3
    rect=lambda x,y,w,h:[{'x':x,'y':y},{'x':x+w,'y':y},{'x':x+w,'y':y+h},{'x':x,'y':y+h}]
    layers=[{'role':'frame','polygon':rect(0,0,4,3),'subtract':rect(1,0,2,3),'mode':'partition','tight':False},{'role':'inside','polygon':rect(1,0,2,3),'subtract':None,'mode':'partition','tight':False}]
    files={'m.png':png(w,h,master),'frame/m.png':png(w,h,frame),'inside/m.png':png(w,h,inner),'originals/a.png':png(w,h,master)}
    sha=lambda b:hashlib.sha256(b).hexdigest(); original_sha=sha(files['originals/a.png']);profile={'id':'s','sha256':original_sha,'profileId':'p','profileRevisionId':'r','profileName':'Default'}
    outs=[{'sourceId':'s','role':role,'filename':name,'planId':'plan','status':'verified','width':w,'height':h,'originX':0,'originY':0,'sha256':sha(files[name]),'uncertain':False,'warnings':[]} for role,name in [('corrected-master','m.png'),('frame','frame/m.png'),('inside','inside/m.png')]]
    m={'application':'The Scriptorium','schema':'scriptorium-export/1','planId':'plan','decision':'strict','fullyValidated':True,'resamples':1,'staging':'opfs','outputs':outs,'originals':[{'sourceId':'s','filename':'originals/a.png','sha256':original_sha}]}
    q={'application':'The Scriptorium','planId':'plan','decision':'strict','waivedGates':[],'authorizedOmissions':[],'actualCompletedFinalResamples':1,'sourceHashes':[{'sourceId':'s','sha256':original_sha}],'outputs':[dict(o,**{k:profile[k] for k in ('profileId','profileRevisionId','profileName')}) for o in outs]}
    p={'id':'plan','decision':'strict','waivedGates':[],'authorizedOmissions':[],'sourceProfiles':[profile],'sources':[{'sourceId':'s','sha256':original_sha,'profileId':'p','profileRevisionId':'r','canvas':{'width':w,'height':h},'layers':layers}]}
    return files,m,q,p
class TestArchive(unittest.TestCase):
    def run_fixture(self,modify=lambda f,m,q,p:None,ok=True,**kw):
        f,m,q,p=fixture();modify(f,m,q,p)
        with tempfile.TemporaryDirectory() as d:
            path=pathlib.Path(d)/'out.zip'
            with zipfile.ZipFile(path,'w') as z:
                for name,data in f.items():z.writestr(name,data)
                for name,data in [('manifest.json',m),('quality-report.json',q),('frozen-plan.json',p)]:z.writestr(name,json.dumps(data))
            if ok:return v.verify(path,**kw)
            with self.assertRaises((v.InvalidArchive,KeyError)):v.verify(path,**kw)
    def test_valid(self):self.assertEqual(self.run_fixture(expect_sources=1,require_partition=True,require_originals=True,require_opfs=True)['verifiedPartitions'],1)
    def test_missing_file(self):self.run_fixture(lambda f,*_:f.pop('inside/m.png'),False)
    def test_unlisted_file(self):self.run_fixture(lambda f,*_:f.update({'extra.png':b'x'}),False)
    def test_traversal(self):self.run_fixture(lambda f,*_:f.update({'../x':b'x'}),False)
    def test_case_collision(self):self.run_fixture(lambda f,*_:f.update({'M.PNG':b'x'}),False)
    def test_bad_hash(self):self.run_fixture(lambda f,*_:f.update({'m.png':b'x'}),False)
    def test_report_disagreement(self):self.run_fixture(lambda f,m,q,p:q.update(actualCompletedFinalResamples=2),False)
    def test_wrong_profile(self):self.run_fixture(lambda f,m,q,p:q['outputs'][0].update(profileId='other'),False)
    def test_strict_waiver(self):self.run_fixture(lambda f,m,q,p:(q.update(waivedGates=['x']),p.update(waivedGates=['x'])),False)
    def test_pixel_mismatch_even_with_matching_hash(self):
        def bad(f,m,q,p):
            f['inside/m.png']=png(4,3,[bytes(16)]*3);h=hashlib.sha256(f['inside/m.png']).hexdigest();m['outputs'][2]['sha256']=q['outputs'][2]['sha256']=h
        self.run_fixture(bad,False)
    def test_partition_gap_even_when_masks_match(self):
        def gap(f,m,q,p):
            f.pop('inside/m.png');m['outputs'].pop();q['outputs'].pop();p['sources'][0]['layers'].pop()
        self.run_fixture(gap,False)
    def test_tight_independent_crop(self):
        def tight(f,m,q,p):
            l=p['sources'][0]['layers'];l[0]['mode']='independent';l[1].update(tight=True,mode='independent');f['inside/m.png']=png(2,3,[bytes([20,80,200,255])*2]*3);h=hashlib.sha256(f['inside/m.png']).hexdigest()
            for out in (m['outputs'][2],q['outputs'][2]):out.update(width=2,originX=1,sha256=h)
        self.assertEqual(self.run_fixture(tight)['verifiedPartitions'],0)
    def test_best_effort_disclosure(self):
        def best(f,m,q,p):
            for x in (m,q,p):x['decision']='best-effort'
            m['fullyValidated']=False
            for x in (m,q):
                for o in x['outputs']:o['uncertain']=True
            q['waivedGates']=p['waivedGates']=['support'];q['authorizedOmissions']=p['authorizedOmissions']=[{'sourceId':'s','layerId':'x','detail':'missing independent mask'}]
        self.assertEqual(self.run_fixture(best)['decision'],'best-effort')
    def test_noncanonical_master(self):
        def bad(f,m,q,p):
            f['m.png']=png(4,3,[bytes([1,2,3,0])*4]*3);h=hashlib.sha256(f['m.png']).hexdigest();m['outputs'][0]['sha256']=q['outputs'][0]['sha256']=h
        self.run_fixture(bad,False)
if __name__=='__main__':unittest.main()
