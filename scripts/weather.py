"""Compile monochrome cloud controls and display copies. Never sample photo colors in the renderer."""
import cv2
import numpy as np
from PIL import Image
from pathlib import Path
from terrain import fetch

def smooth(x,a,b):
    v=np.clip((x-a)/(b-a),0,1)
    return v*v*(3-2*v)

def blur(a,s):
    return cv2.GaussianBlur(a,(0,0),s)

def compile_image(file):
    frame=int(file.stem.split('e')[-1])
    photo=Image.open(file)
    photo.draft('RGB',(1920,1000))
    photo.thumbnail((1920,1280),Image.Resampling.LANCZOS)
    photo.save(f'app/photos/{frame}.jpg',quality=89)
    thumb=photo.copy()
    thumb.thumbnail((300,200),Image.Resampling.LANCZOS)
    thumb.save(f'app/thumbs/{frame}.jpg',quality=86)
    if frame==487315: return
    w,h=photo.size
    # Fallbacks for low-sun frames and sun glint where the automated mask fails.
    y,x=np.mgrid[0:h,0:w].astype('float32')
    y/=h
    x/=w
    red,green,blue=np.moveaxis(np.float32(photo)/255,-1,0)
    if frame not in (742575,838362):
        path=fetch(f'{frame}.png',f'https://eol.jsc.nasa.gov/DatabaseImages/CloudMasks/Binary/ISS072/ISS072-E-{frame}.png')
        mask=cv2.resize(cv2.imread(str(path),0),(w,h),interpolation=cv2.INTER_AREA)/255.
    else:
        mask=np.zeros_like(x)
    detail=red-blur(red,14)
    cov=mask*(.42+.58*smooth(detail,-.20,.16))
    if frame in (421839,394498,862232,1000000):
        cov=mask*(.32+.7*smooth(red,.22,.90))
        if frame==421839:
            cov*=1-smooth(x+y,1.41,1.5)
            cov*=1-smooth(.09-np.hypot(x-.25,y-.75),0,.045)
            cov*=smooth(red,.44,.83)
        if frame==394498:
            cov*=.48+.52*smooth(detail,-.17,.1)
    if frame==769023:
        cov=smooth(red,.15,.89)*.77+mask*.14
    if frame==617674:
        cov=smooth(red,.23,.82)*.60+mask*.22+smooth(detail,.06,.25)*.25
        cov*=smooth(x,.19,.23)*smooth(1-y,0,.08)
        # Exclude station hardware before extending neighboring weather statistics.
        edge=int(w*.25)
        patch=np.roll(cov[:,-edge:],int(.07*h),axis=0)
        cov[:,:edge]=patch*.66*(1-smooth(x[:,:edge],.19,.25))+cov[:,:edge]*smooth(x[:,:edge],.19,.25)
    if frame==862085:
        # Isolate near-neutral cloud from desert and sea.
        cov=smooth(green,.32,.82)*smooth(blue-red,-.035,.04)*smooth(red-blue,-.26,-.05)
        cov+=.15*smooth(detail,.02,.19)
    if frame==145182:
        cov=(.08+.58*smooth(.53-x,-.32,.48)+.25*smooth(abs(detail),0,.22))*smooth(y,.68,.48)
        cov*=.44+.56*smooth(detail,-.12,.15)
        cov*=smooth(.6-y+.14*(.5-x),-.085,.05)
    if frame==394484:
        cov=(.044+smooth(x-.21*y,.48,.67)*.31)*(1-smooth(red,.58,.76))
        cov+=smooth(detail,.035,.23)*.41
    if frame==420661:
        cov=(.105+smooth(abs(x-.51),.1,.32)*.32+.18*mask)*(.5+.5*smooth(detail,-.14,.09))
        cov+=smooth(detail,.05,.3)*.46
    if frame==742575:
        cov=smooth(detail,.018,.195)*.99+smooth(red,.48,.98)*.27+.018
        span=w-int(.974*w)
        cov[:,-span:]=cov[:,-2*span:-span][:,::-1]
    if frame==838362:
        cov=smooth(detail,-.06,.115)*.54+.17
        # Reject sky and stray light around the optical axis.
        cov=np.where((abs(x-.5)<.10)|(y<.4)|(y>.75),np.roll(cov,w//4,axis=1),cov)
        cov[:int(h*.40)]=.35
        cov[int(h*.75):]=.26
    # R local fractional coverage, G neighborhood, B cell development potential.
    cov=np.float32(np.clip(cov,0,1))
    neighborhood=blur(cov,4.8)
    regional=cv2.resize(blur(cv2.resize(cov,(240,160),interpolation=cv2.INTER_AREA),4.2),(w,h))
    cells=smooth(regional,.045,.51)
    if frame==617674:
        cells=np.clip(cells+smooth(neighborhood,.28,.79)*.4,0,1)
    if frame==742575:
        cores=blur(cv2.dilate(np.float32(smooth(detail,.08,.3)),np.ones((7,7),'uint8')),9)
        cells=np.clip(cores*1.47+regional*.34,0,1)
        neighborhood=np.maximum(neighborhood,cores*.76)
        cov=np.maximum(cov,cores*.68)
    field=np.stack([cov,neighborhood,cells],axis=-1)
    Image.fromarray(np.uint8(field*255)).save(f'app/weather/{frame}.webp',quality=90)

def noise():
    # Periodic 3D fractal for erosion and smaller cloud lobes. One depth slice per row of tiles.
    from scipy.ndimage import zoom
    rng=np.random.default_rng(72)
    n=128
    fbm=np.zeros((n,n,n),'float32')
    for size,weight in [(4,1.),(8,.56),(16,.36),(32,.24),(64,.17),(128,.095)]:
        grid=rng.standard_normal((size,)*3,dtype='float32')
        fbm+=weight*zoom(grid,n/size,mode='grid-wrap',grid_mode=True,order=3)
    fbm=np.uint8(np.clip(128+fbm*(49/fbm.std()),0,255))
    Image.fromarray(fbm.reshape((16,8,n,n)).transpose(0,2,1,3).reshape((16*n,8*n))).save(
        'app/assets/noise.png')

if __name__=='__main__':
    for d in ['photos','thumbs','weather']:
        Path('app/'+d).mkdir(exist_ok=True)
    for file in Path('references').glob('iss*.jpg'):
        compile_image(file)
    noise()
