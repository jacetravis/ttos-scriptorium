import importlib.util,pathlib,unittest
p=pathlib.Path(__file__).resolve().parents[1]/'scripts/rc3-release-decision.py'
s=importlib.util.spec_from_file_location('decision',p);v=importlib.util.module_from_spec(s);s.loader.exec_module(v)
class Release(unittest.TestCase):
    def data(self):
        a={'head':'a'*40,'cleanBefore':True,'cleanAfter':True,'automatedGate':'pass','results':[{'id':i,'status':'pass'} for i in ('types','auth-invariant','all-existing-tests','geometry-and-new-suites','independent-archive-verifier','build','runtime-security')]}
        b={'head':a['head'],'gates':[{'id':i,'status':'pass','evidence':'synthetic unit-test placeholder'} for i in v.REQUIRED]};return a,b
    def test_complete_is_not_deployed(self):
        a,b=self.data();r=v.assess(a,b);self.assertEqual(r['blockers'],[]);self.assertFalse(r['deploymentPerformed'])
    def test_dirty(self):
        a,b=self.data();a['cleanAfter']=False;self.assertTrue(v.assess(a,b)['blockers'])
    def test_unrun(self):
        a,b=self.data();b['gates'][0]['status']='not-run';self.assertTrue(v.assess(a,b)['blockers'])
    def test_stale_commit(self):
        a,b=self.data();b['head']='b'*40;self.assertTrue(v.assess(a,b)['blockers'])
    def test_missing_step(self):
        a,b=self.data();a['results'].pop();self.assertTrue(v.assess(a,b)['blockers'])
    def test_duplicate_gate(self):
        a,b=self.data();b['gates'].append(b['gates'][0]);self.assertTrue(v.assess(a,b)['blockers'])
    def test_empty_evidence(self):
        a,b=self.data();b['gates'][0]['evidence']='';self.assertTrue(v.assess(a,b)['blockers'])
if __name__=='__main__':unittest.main()
