"""Optional regeneration of synthetic geometry tests; requires numpy, OpenCV, Pillow."""
from pathlib import Path
import json
import cv2
import numpy as np
from PIL import Image, ImageDraw
ROOT=Path(__file__).resolve().parent / 'fixtures'
ROOT.mkdir(exist_ok=True)
W,H=480,720
OW,OH=960,1100
bounds={'B1':[[0,0],[W-1,0],[W-1,H-1],[0,H-1]],'B2':[[37,73],[432,73],[432,637],[37,637]],'B3':[[66,105],[402,105],[402,603],[66,603]]}
scenarios=[
 ('01_clear',[(235,140),(744,183),(705,966),(184,900)],(28,38,45),(217,210,190),False,False,False,'Clear three-boundary planar object.'),
 ('02_rounded',[(209,119),(713,176),(772,957),(148,891)],(47,55,57),(225,213,190),True,False,False,'Rounded exterior: B1 virtual corners are outside the physical contour.'),
 ('03_low_contrast',[(244,152),(722,108),(790,942),(180,984)],(171,168,157),(175,172,162),True,False,False,'Outer border nearly matches background; inner references remain strong.'),
 ('04_lighting',[(180,176),(755,97),(717,969),(260,996)],(47,55,57),(225,213,190),True,True,False,'Different lighting with a spatial intensity gradient.'),
 ('05_clipped',[(205,-95),(810,55),(759,1010),(90,950)],(36,41,46),(216,208,190),True,False,False,'Part of B1 outside image; full exterior export must not invent pixels.'),
 ('06_missing_reference',[(210,160),(741,212),(700,980),(170,911)],(28,38,45),(217,210,190),False,False,True,'B3 intentionally not drawn; expected B3 should be unconfirmed.'),
 ('07_geometric_conflict',[(214,120),(743,164),(710,974),(171,928)],(35,40,45),(217,210,190),False,False,False,'B3 is deliberately nonrectangular; compare with reference model, route to review.')]
meta={'coordinate_convention':'x right, y down; source pixel centers; TL TR BR BL; original images EXIF-free','rectified_size':[W,H],'source_size':[OW,OH],'expected_reference_boundaries':bounds,'fixtures':[]}
for name,quad,bg,outer,rounding,lighting,missing,note in scenarios:
    obj=Image.new('RGBA',(W,H)); d=ImageDraw.Draw(obj)
    if rounding:d.rounded_rectangle((0,0,W-1,H-1),radius=34,fill=(*outer,255))
    else:d.rectangle((0,0,W-1,H-1),fill=(*outer,255))
    d.rectangle((37,73,432,637), fill=(34,55,65,255))
    b3=bounds['B3']
    if name=='07_geometric_conflict':b3=[[66,105],[402,105],[402,603],[150,540]]
    if not missing:d.polygon([tuple(p) for p in b3],fill=(119,156,146,255))
    for y in range(225,510,48):
        for x in range(155,345,48):
            d.ellipse((x-9,y-9,x+9,y+9),outline=(220,183,111,255),width=3)
    d.line((174,330,308,422),fill=(233,228,207,255),width=5)
    a=np.asarray(obj).astype(np.float32)/255
    # Premultiplied color warp avoids artificial dark edge on alpha composite.
    a[:,:,:3]*=a[:,:,3:4]
    M=cv2.getPerspectiveTransform(np.float32(bounds['B1']),np.float32(quad))
    warped=cv2.warpPerspective(a,M,(OW,OH),flags=cv2.INTER_LINEAR)
    base=np.broadcast_to(np.asarray(bg,dtype=np.float32)/255,(OH,OW,3)).copy()
    composite=warped[:,:,:3]+base*(1-warped[:,:,3:4])
    if lighting:
        ramp=np.linspace(.53,1.04,OW,dtype=np.float32)[None,:,None]
        composite*=ramp
    rgb=np.uint8(np.round(np.clip(composite,0,1)*255))
    Image.fromarray(rgb).save(ROOT/(name+'.png'),optimize=True)
    out={}
    for k,pts in bounds.items():
        p=b3 if k=='B3' else pts
        xy=cv2.perspectiveTransform(np.float32(p)[None,:,:],M)[0]
        out[k]={'projected_virtual_corners':np.round(xy,4).tolist(),'drawn':not(k=='B3' and missing),'all_vertices_inside_source':bool(np.all((xy[:,0]>=0)&(xy[:,0]<OW)&(xy[:,1]>=0)&(xy[:,1]<OH))),'matches_expected_rectified_geometry':not(k=='B3' and name=='07_geometric_conflict')}
    meta['fixtures'].append({'file':name+'.png','scenario':note,'rounded_radius_rectified_px':34 if rounding else 0,'boundaries':out})
(ROOT/'ground_truth.json').write_text(json.dumps(meta,indent=2)+'\n')
