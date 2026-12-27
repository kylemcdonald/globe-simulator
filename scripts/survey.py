"""Revisit cameras, measure the limb and zoom transition, and sample the entire sphere."""

import argparse
import base64
import csv
import math
import random
from pathlib import Path

import cv2
import numpy as np
from check import browser_options, launch
from playwright.sync_api import sync_playwright

OUT = Path("data/survey")
HARNESS = """
import { scenes, R } from './scenes.js'
import { layout, lookAt } from './camera.js'
import { GrabCamera } from './grab.js'
import { places } from './places.js'
import { createRenderer } from './renderer.js'
import { coverage } from './tiles.js'
const canvas=document.querySelector('canvas')
await new Promise(done=>window.setTimeout(done,400))
const engine=await createRenderer(canvas)
canvas.width=960
canvas.height=600
window.orbitTest=()=>{
  let drift=0
  const cam=new GrabCamera({canvas:document.createElement('canvas')}), c=cam.controls
  Object.defineProperty(c.domElement,'getBoundingClientRect',{value:()=>({left:0,top:0,width:innerWidth,height:innerHeight,right:innerWidth,bottom:innerHeight})})
  for(const scene of [...scenes,...places])for(const [x,y] of [[.5,.6],[.3,.8],[.7,.7]]){
    cam.open(scene)
    const at=[x*innerWidth,y*innerHeight]
    c.grabAt(...at)
    // The grabbed point has to stay under the pointer through turns and zooms.
    const check=()=>{const p=c.grabPoint.clone().project(cam.eye);drift=Math.max(drift,Math.hypot((p.x+1)/2*innerWidth-at[0],(1-p.y)/2*innerHeight-at[1]))}
    for(let i=0;i<16;++i){c.orbit(16,-3);check()}
    for(let i=0;i<12;++i){c.zoomByScale(.7,c.grabPoint.clone());check()}
    if(!cam.moved||Math.abs(cam.at[2]/scene.camera[2]-1)<.1)throw Error('camera did not move')
    if(cam.at.some(v=>!Number.isFinite(v))||cam.altitude()<.0079)throw Error('camera lost '+cam.at)
  }
  return drift
}
window.cities=places.map(s=>s.city)
window.sample=async ({city,lat,lon,height,lens,tilt,bearing,frame,zoom,limb,tiles})=>{
  let s=scenes[frame||0]
  if(city)s=places.find(s=>s.city===city)
  else if(limb!==undefined){
    const angle=Math.asin(R/(R+height))*180/Math.PI+limb
    s={...scenes[8],camera:[0,0,height,angle,90,0,420],sun:[0,180-angle]}
  }else if(lat!==undefined){
    const dec=Math.max(-23,Math.min(23,.69*lat))
    s={...s,camera:lookAt(lat,lon,height,tilt,bearing,lens),sun:[dec,lon-47]}
  }
  const cam=s.camera.slice()
  if(zoom)cam[2]*=Math.exp(-zoom)
  const region=engine.regionAt(s,cam)
  await engine.prepare(s,region)
  const view=lat!==undefined || limb!==undefined ? {sensor:36/cam[6]} : layout(s,s.camera,cam[2],1.6)
  let loaded=false
  if(tiles && coverage(cam,view.sensor)){
    loaded=await Promise.race([
      new Promise(done=>engine.stream(cam,view.sensor,()=>done(true))),
      new Promise(done=>setTimeout(()=>done(false),15000))
    ])
    if(loaded)await new Promise(done=>setTimeout(done,540))
    engine.stream(null)
  }
  engine.render(s,cam,{...view,clouds:s.clouds,explore:loaded},region)
  if(engine.gl.getError())throw Error('GL draw failed')
  return [canvas.toDataURL().split(',')[1],loaded,cam]
}
"""


def sample(page, name, **params):
    data, loaded, camera = page.evaluate("opts=>sample(opts)", params)
    path = OUT / (name + ".png")
    path.write_bytes(base64.b64decode(data))
    image = cv2.imread(str(path))
    assert image is not None and np.max(image) > 3, name
    print(name, "tiles" if loaded else "bundled", flush=True)
    return image, [name, *camera, loaded]


def regressions(page):
    drift = page.evaluate("orbitTest()")
    assert drift < 0.05, drift
    print(f"The grabbed point moved at most {drift:.1e} pixels")
    for h in (420, 1000, 5400):
        for angle in (-0.4, 0, 0.55):
            image, _ = sample(page, f"sun-{h}-{angle}", height=h, limb=angle)
            core = image[294:306, 474:486]
            if angle < 0:
                assert np.max(core) < 85
            if angle > 0:
                assert np.mean(core) > 215
    for name, lat, lon in [("italy", 42.7, 12.45), ("cuba", 23, -81), ("angola", -17, 12)]:
        frames = []
        for height in (1349, 1351):
            image, _ = sample(
                page,
                f"{name}-{height}",
                lat=lat,
                lon=lon,
                height=height,
                lens=37.5,
                tilt=0,
                bearing=0,
            )
            frames.append(cv2.resize(image, (80, 50), interpolation=cv2.INTER_AREA))
        change = cv2.absdiff(*frames).mean()
        assert change < 2.5, (name, change)
        print(f"{name} mean absolute change {change:.3f} after 12 by 12 area averaging")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    browser_options(parser)
    parser.add_argument("--seed", type=int, default=72)
    parser.add_argument("--samples", type=int, default=24)
    parser.add_argument(
        "--tiles",
        action="store_true",
        help="Request online imagery for random samples",
    )
    args = parser.parse_args()
    rng = random.Random(args.seed)
    OUT.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser, page = launch(pw, args)
        page.on("pageerror", lambda error: print(error, flush=True))
        page.route("**/main.js", lambda r: r.fulfill(content_type="text/javascript", body=HARNESS))
        page.goto(args.url)
        page.wait_for_function("!!window.sample", timeout=60000)
        regressions(page)
        cases = [(f"wide-{i:02}", {"frame": i, "zoom": -0.8}) for i in range(1, 14)]
        cases.extend((city, {"city": city}) for city in page.evaluate("cities"))
        for i in range(args.samples):
            # Uniform solid angle. Uniform latitude would oversample the poles.
            lat = math.degrees(math.asin(rng.uniform(-1, 1)))
            lon = rng.uniform(-180, 180)
            h = rng.choice([420, 420, 740, 1100, 1680, 2800])
            tilt = rng.uniform(0, 0.85 * math.degrees(math.asin(6371 / (6371 + h))))
            lens = rng.choice([42, 85, 180, 320]) if h == 420 else 42
            cases.append(
                (
                    f"random-{args.seed}-{i:02}",
                    {
                        "lat": lat,
                        "lon": lon,
                        "height": h,
                        "lens": lens,
                        "tilt": tilt,
                        "bearing": rng.uniform(-180, 180),
                        "tiles": args.tiles,
                    },
                )
            )
        with (OUT / "views.csv").open("w", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(
                [
                    "name",
                    "eye_lat",
                    "eye_lon",
                    "km",
                    "tilt",
                    "bearing",
                    "roll",
                    "mm",
                    "tiles",
                    "target_lat",
                    "target_lon",
                ]
            )
            for name, opts in cases:
                _, row = sample(page, name, **opts)
                writer.writerow([*row, opts.get("lat"), opts.get("lon")])
        browser.close()
    print("Wrote survey images and views.csv to", OUT)


if __name__ == "__main__":
    main()
