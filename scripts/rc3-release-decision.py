#!/usr/bin/env python3
"""Assess evidence completeness; never publishes or verifies CI/authenticity remotely.
A release operator must independently verify links, measurements and actual deployed revision.
"""
import argparse,json,sys,re
from pathlib import Path
REQUIRED=['CI','BROWSER-DESKTOP','BROWSER-MOBILE','MULTI-PROFILE','BEST-EFFORT','RESET-RACES','STORAGE-FAILURE','CAMERA-BATCH','ARCHIVE-VERIFY','SCALABILITY','SECURITY','HOST-ACCESS','VISION-CONSENT','FUNCTIONAL-CLOSURE']
def assess(automated, manual):
    head=automated.get('head');fail=[]
    if not isinstance(head,str) or not re.fullmatch('[0-9a-f]{40}',head):fail.append('Invalid commit identifier')
    if automated.get('automatedGate')!='pass' or not automated.get('cleanBefore') or not automated.get('cleanAfter'):fail.append('Automated checks did not pass on clean commit')
    expected={'types','auth-invariant','all-existing-tests','geometry-and-new-suites','independent-archive-verifier','build','runtime-security'}
    steps=automated.get('results',[]);ids=[x.get('id') for x in steps]
    if not expected<=set(ids) or len(set(ids))!=len(ids) or any(x.get('status')!='pass' for x in steps):fail.append('Automated gate results incomplete or failed')
    if manual.get('head')!=head:fail.append('Manual evidence belongs to a different commit')
    entries=manual.get('gates',[]);by_id={x.get('id'):x for x in entries}
    if len(by_id)!=len(entries):fail.append('Duplicate evidence gate IDs')
    for key in REQUIRED:
        e=by_id.get(key,{})
        if e.get('status')!='pass' or not isinstance(e.get('evidence'),str) or not e['evidence'].strip():fail.append(f'{key}: evidence missing or not passed')
    return {'head':head,'status':'blocked' if fail else 'evidence-complete-awaiting-release-operator','blockers':fail,'deploymentPerformed':False,'note':'This checks recorded evidence structure only. Independently verify the referenced CI run, artifacts, host, security findings and authorized release before publishing.'}
def main():
    a=argparse.ArgumentParser(description=__doc__);a.add_argument('automated',type=Path);a.add_argument('manual',type=Path);args=a.parse_args()
    try:report=assess(json.loads(args.automated.read_text()),json.loads(args.manual.read_text()));print(json.dumps(report,indent=2));return int(bool(report['blockers']))
    except (OSError,ValueError,TypeError,AttributeError) as e:print(json.dumps({'status':'blocked','reason':str(e)},indent=2));return 1
if __name__=='__main__':sys.exit(main())
