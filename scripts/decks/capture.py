"""Export the globe's actual low cloud extinction and matched ray samples for CUDA."""

import argparse
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from stills import stage

OUT = Path("data/decks")
# Fixed centers of the local tangent frames. All distances are km.
PLACES = {
    "north": (33, -152),
    "east": (31, -151.5),
    "date": (36.4, -179.2),
    "broken": (36.8, -179.9),
    "trades": (31.36, -126.18),
    "southeast": (27, -152),
    "banks": (28, -145),
    "west": (31, -147.5),
    "angola": (-20, 5),
    "benguela": (-20.3, 5.6),
    "cape": (-19.6, 4.8),
    "seam": (32.6, -151.85),
}
ATLANTIC = {"angola", "benguela", "cape"}
HELD_OUT = ("north", "angola", "date")
# Azimuth of sunlight east of north, solar elevation, tilt, camera height, sensor width.
LIGHTS = [
    (-83, 34, 0, 16, 1.0),
    (74, 16, 21, 10, 1.0),
    (144, 53, 10, 14, 0.92),
    (-37, 67, 31, 8, 0.93),
    (-121, 24, 6, 11, 1.05),
    (91, 43, 0, 32, 0.48),
    (-62, 32, 0, 1200, 0.012),
    (138, 57, 0, 1450, 0.010),
]

# Pack three successive horizontal slices in RGB. Match the focal region
# of the globe renderer, with both sea-level curvature and the local map.
VOLUME = """
  if(survey && seaTime == -1.){
    ivec2 i=ivec2(gl_FragCoord.xy);
    vec2 xz=(vec2(i%512)-255.5)*.048;
    vec3 sigma=vec3(0.);
    for(int k=0;k<3;k++){
      float y=(float(((i.y/512)*8+i.x/512)*3+k)+.5)*.032;
      vec3 p=vec3(xz.x,y,xz.y);
      vec2 m=ground(p);
      float foot=.02,h=altitude(p);
      vec4 v=sampleLevels(veilMap,m,foot);
      base=v.w;
      float size,d=cloud(m,h,foot,4,size);
      float e=opacity(d,size,foot)*(slab?.86:1.);
      sigma[k]=e>.02?veiled(v.y,size,foot,e)/20.8:0.;
    }
    frag=vec4(sigma,1.);return;
  }
"""
# Radiance of the liquid cloud alone in units of incident solar irradiance.
# Gamma encoding preserves the small values of the shadowed regions.
FEATURES = """
    if(survey && seaTime <= -3.){
      vec4 a,b,d;
      deckInputs(c,eye+rd*c.depth,rd,c.depth*pixel,a,b,d);
      vec3 channels=seaTime == -3.?a.xyz:seaTime == -4.?vec3(a.w,b.xy):
                    seaTime == -5.?vec3(b.zw,d.x):d.yzw;
      frag=vec4(clamp(channels,0.,1.),1.);return;
    }
"""
RADIANCE = """
    if(survey && seaTime == -2.){
      float h=max(0.,altitude(eye+rd*c.depth)),mu=dot(zenith(eye+rd*c.depth),sun);
      float light=c.light.g/max(.01,solar(h,mu).g);
      frag=vec4(sqrt(max(0.,light)),1.-c.trans,h/6.,1.);return;
    }
"""


def instrument(shader, network=False, features=True):
    def insert(text, marker, code):
        if text.count(marker) != 1:
            raise ValueError(f"Expected one shader insertion point at {marker}")
        return text.replace(marker, code + marker)

    shader = insert(shader, "  if(picture){", VOLUME)
    # Collect the analytical light and its inputs before inference, or
    # the shipped result after inference. Both precede the high ice layer.
    marker = "    lightDeck(c,eye,rd);"
    if network or marker not in shader:
        marker = "    ice(c,eye,rd,end);"
    return insert(shader, marker, (FEATURES if features else "") + RADIANCE)


def sun_at(place, heading, up):
    lat, lon = map(math.radians, place)
    a, b = math.radians(heading), math.radians(90 - up)
    y = math.asin(
        math.sin(lat) * math.cos(b) + math.cos(lat) * math.sin(b) * math.cos(a)
    )
    x = math.atan2(
        math.sin(a) * math.sin(b) * math.cos(lat),
        math.cos(b) - math.sin(lat) * math.sin(y),
    )
    return list(map(math.degrees, [y, lon + x]))


def view(name, idx, side):
    where = PLACES[name]
    az, up, tilt, height, sensor = LIGHTS[idx]
    return {
        "id": 0,
        "camera": [*where, height, tilt, 0, 0, 35],
        "size": [side, side],
        "sun": sun_at(where, az, up),
        "utc": "2025-03-26T09:00:00Z" if name in ATLANTIC else "2025-03-10T20:28:00Z",
        "options": {"mapOrigin": where, "sensor": sensor, "stops": -2.55},
    }


def capture(shot, dest, place, keys, side, volume, features):
    if volume:
        data = view(place, 0, side)
        data.update(size=[4096, 3072], time=-1)
        data["options"]["survey"] = True
        pixels = shot(**data)[::-1, :, ::-1]
        grid = (
            pixels.reshape(6, 512, 8, 512, 3)
            .transpose(0, 2, 4, 1, 3)
            .reshape(144, 512, 512)
        )
        grid.tofile(dest / f"{place}.u8")
        tau = grid.sum(0) * 0.032 * 20.8 / 255
        print(
            place,
            "coverage, tau, top",
            np.round([(tau > 1).mean(), tau.mean(), (grid[-1] > 0).mean()], 3),
            flush=True,
        )
    for idx in keys:
        data = view(place, idx, side if idx < 6 else 40)
        data["options"]["survey"] = True
        key = f"{place}-{idx}"
        radiance = shot(**data, time=-2)[:, :, ::-1].astype("f") / 255.0
        radiance[:, :, 0] **= 2
        np.save(dest / f"{key}.npy", radiance)
        if not features:
            continue
        features = [shot(**data, time=t)[:, :, ::-1] for t in (-3, -4, -5, -6)]
        np.save(dest / f"{key}-features.npy", np.dstack(features))
        print(
            key,
            "radiance, opacity, height",
            np.round(radiance.mean((0, 1)) * [1, 1, 6], 3),
            flush=True,
        )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--out", type=Path)
    p.add_argument("--places", nargs="+", default=list(PLACES))
    p.add_argument("--lights", type=int, nargs="+", default=list(range(len(LIGHTS))))
    p.add_argument("--size", type=int, default=256)
    p.add_argument(
        "--network",
        action="store_true",
        help="Measure shader output with learned lighting enabled",
    )
    p.add_argument("--skip-volume", action="store_true")
    p.add_argument("--bind", default="127.0.0.1")
    args = p.parse_args()
    if args.out is None:
        args.out = OUT / ("shader" if args.network else "raw")
    args.out.mkdir(parents=True, exist_ok=True)
    with stage(
        edits=[("earth.frag", lambda s: instrument(s, args.network, not args.network))],
        bind=args.bind,
    ) as shot:
        for place in args.places:
            capture(
                shot,
                args.out,
                place,
                args.lights,
                args.size,
                not (args.skip_volume or args.network),
                not args.network,
            )
