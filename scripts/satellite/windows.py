"""Look at the nine Sentinel-2 windows from the satellite's own position and compare.

The clouds of the globe grow from GOES-18 alone. This check renders each window with the app,
as reflectance and without air, and measures how well places, brightness and structure agree.
"""

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from sky import R, sun_at, unit
from stills import stage

PASSES = Path("data/globe/public/passes")
ORBIT = 786.0
OUT = Path("data/checks/windows")


def camera(site, width):
    """The pose of Sentinel-2, with a lens that covers `width` km at the window."""
    east, north = site["registration"][:2]
    lat, lon = site["lat"], site["lon"]
    up = unit(lat, lon)
    a = np.radians(lon)
    e = np.array([-np.sin(a), np.cos(a), 0])
    n = np.cross(up, e)
    d = east * e + north * n + up
    d /= np.linalg.norm(d)
    b = d @ up * R
    far = -b + np.sqrt(b * b + ORBIT * (2 * R + ORBIT))
    eye = up * R + d * far
    z = eye / np.linalg.norm(eye)
    lat, lon = np.degrees(np.arcsin(z[2])), np.degrees(np.arctan2(z[1], z[0]))
    a = np.radians(lon)
    e = np.array([-np.sin(a), np.cos(a), 0])
    n = np.cross(z, e)
    tilt, bearing = np.degrees(np.arccos(np.clip(d @ z, -1, 1))), np.degrees(np.arctan2(-d @ e, -d @ n))
    # Roll by the bearing puts north at the top.
    return [lat, lon, ORBIT, tilt, bearing, bearing, 36 * far / width]


def sun_over(site):
    s = sun_at(datetime.fromisoformat(site["utc"]))
    return [float(np.degrees(np.arcsin(s[2]))), float(np.degrees(np.arctan2(s[1], s[0])))]


def view(site, width=48.0, side=1200, **options):
    return dict(camera=[float(v) for v in camera(site, width)], utc="2025-03-10T20:28:00Z", sun=sun_over(site), size=[side, side], options={"survey": True, "stops": 0, **options})


def reference(site, width=48.0, side=1200):
    a = cv2.imread(str(PASSES / (site["key"] + ".webp")))
    n = round(a.shape[0] * width / site["width"])
    c = (a.shape[0] - n) // 2
    return cv2.resize(a[c : c + n, c : c + n], (side, side), interpolation=cv2.INTER_AREA)


def bands(y, pixel):
    """RMS contrast in octaves of scale. `pixel` in km."""
    out, last = [], y
    for km in (0.12, 0.25, 0.5, 1, 2, 4):
        low = cv2.GaussianBlur(y, (0, 0), 0.42 * km / pixel)
        out.append(float((last - low).std()))
        last = low
    return np.array(out)


def measure(y, ref, pixel):
    k = max(1, round(1 / pixel))
    a, b = [cv2.resize(cv2.GaussianBlur(v, (0, 0), k / 2), None, fx=2 / k, fy=2 / k, interpolation=cv2.INTER_AREA) for v in (y, ref)]
    q = [5, 25, 50, 75, 95, 99]
    return dict(place=np.corrcoef(a.ravel(), b.ravel())[0, 1], mean=(y.mean(), ref.mean()), levels=np.percentile(y, q) - np.percentile(ref, q), contrast=bands(y, pixel) / bands(ref, pixel))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--only", nargs="*")
    p.add_argument("--width", type=float, default=48)
    p.add_argument("--side", type=int, default=1200)
    p.add_argument("--options", default="{}", help="JSON options for the renderer")
    p.add_argument("--browser")
    args = p.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    sites = [s for s in json.loads((PASSES / "index.json").read_text()) if not args.only or s["key"] in args.only]
    rows, pairs = [], []
    with stage(args.browser) as shot:
        for site in sites:
            got, ref = shot(**view(site, args.width, args.side, **json.loads(args.options))), reference(site, args.width, args.side)
            y, r = [np.float32(v).mean(-1) / 255 for v in (got, ref)]
            m = measure(y, r, args.width / args.side)
            rows.append(m)
            print(f"{site['key']:8} place {m['place']:.3f}  mean {m['mean'][0]:.3f} / {m['mean'][1]:.3f}  levels", *(f"{v:+.2f}" for v in m["levels"]), " contrast", *(f"{v:.2f}" for v in m["contrast"]), flush=True)
            cv2.imwrite(str(OUT / f"{site['key']}.png"), got)
            pairs.append(np.hstack([ref, got]))
    print("average  place", f"{np.mean([m['place'] for m in rows]):.3f}", " |mean error|", f"{np.mean([abs(m['mean'][0] - m['mean'][1]) for m in rows]):.3f}", " |levels|", *(f"{v:.2f}" for v in np.mean([np.abs(m["levels"]) for m in rows], 0)), " contrast", *(f"{v:.2f}" for v in np.exp(np.mean([np.log(m["contrast"]) for m in rows], 0))))
    small = [cv2.resize(a, (1000, 500), interpolation=cv2.INTER_AREA) for a in pairs]
    while len(small) % 2:
        small.append(np.zeros_like(small[0]))
    cv2.imwrite(str(OUT / "sheet.jpg"), np.vstack([np.hstack(small[i : i + 2]) for i in range(0, len(small), 2)]), [1, 90])
