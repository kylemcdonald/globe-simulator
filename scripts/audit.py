"""Render repeatable random views of the main globe and index the results for inspection."""

import argparse
import base64
import csv
import math
import random
from pathlib import Path

import cv2
import numpy as np
from check import browser_options, harness, launch
from playwright.sync_api import sync_playwright

ROOT = Path("data/audit")
HARNESS = """
import { scenes } from './scenes.js'
import { lookAt } from './camera.js'
import { createRenderer } from './renderer.js'
const canvas=document.querySelector('canvas')
const engine=await createRenderer(canvas)
const gl=engine.gl, ext=gl.getExtension('WEBGL_debug_renderer_info')
window.device=ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
canvas.width=960
canvas.height=600
window.capture=async ({lat,lon,km,tilt,azimuth,roll,mm,hour})=>{
  const camera=lookAt(lat,lon,km,tilt,azimuth,mm)
  camera[5]=roll
  const scene={...scenes[0],camera,sun:[scenes[0].sun[0],lon+15*(12-hour)]}
  const region=engine.regionAt(scene,camera)
  await engine.prepare(scene,region)
  await engine.complete(()=>engine.render(scene,camera,{sensor:36/mm},region))
  if(gl.isContextLost()||gl.getError()||engine.sky.busy())throw Error('Incomplete WebGL frame')
  return [canvas.toDataURL().split(',')[1],engine.stops,engine.sky.current?.key ?? '',region ?? '']
}
"""


def views(seed, count):
    rng = random.Random(seed)
    # Draw equal areas on a sphere. Stratify solar time and distance to keep both
    # the ground and the night side in the sample. Keep the center ray on Earth.
    hours = [(i + rng.random()) * 24 / count for i in range(count)]
    rng.shuffle(hours)
    for i, hour in enumerate(hours):
        lat = math.degrees(math.asin(rng.uniform(-1, 1)))
        lon = rng.uniform(-180, 180)
        lo, hi = rng.choices(
            [(0.008, 1), (1, 20), (20, 300), (300, 2500), (2500, 40000)],
            weights=[12, 20, 23, 25, 20],
        )[0]
        km = math.exp(rng.uniform(math.log(lo), math.log(hi)))
        limb = math.degrees(math.asin(6371 / (6371 + km)))
        tilt = limb * (1 - rng.random() ** 2)
        mm = math.exp(
            rng.uniform(math.log(24), math.log(145 if 150 < km < 3000 else 58))
        )
        phi, dec, ha = map(math.radians, [lat, -4.27, 15 * (hour - 12)])
        mu = math.sin(phi) * math.sin(dec) + math.cos(phi) * math.cos(dec) * math.cos(
            ha
        )
        yield {
            "id": f"{i:04}",
            "lat": lat,
            "lon": lon,
            "km": km,
            "tilt": tilt,
            "azimuth": rng.uniform(-180, 180),
            "roll": rng.uniform(-22, 22),
            "mm": mm,
            "hour": hour,
            "elevation": math.degrees(math.asin(mu)),
        }


def measure(path):
    y = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    assert y.shape == (600, 960)
    # High-pass before measuring off-center autocorrelation. Ignore the
    # correlation of adjacent pixels. A straight horizon can also score highly.
    small = cv2.resize(y, (480, 300), interpolation=cv2.INTER_AREA).astype("f")
    detail = small - cv2.GaussianBlur(small, (0, 0), 2)
    transform = cv2.dft(detail, flags=cv2.DFT_COMPLEX_OUTPUT)
    power = cv2.mulSpectrums(transform, transform, 0, conjB=True)
    corr = cv2.idft(power, flags=cv2.DFT_REAL_OUTPUT)
    corr = np.fft.fftshift(corr / max(1, corr[0, 0]))[50:250, 80:400]
    corr[93:108, 153:168] = 0
    _, peak, _, (x, z) = cv2.minMaxLoc(corr)
    return {
        "mean": y.mean(),
        "p99": np.percentile(y, 99),
        "black": np.mean(y < 5),
        "clipped": np.mean(y >= 250),
        "texture": detail.std(),
        "repeat": peak,
        "dx": 2 * (x - 160),
        "dy": 2 * (z - 100),
    }


def sheets(folder, rows):
    for offset in range(0, len(rows), 50):
        sheet = np.zeros((10 * 136, 5 * 194, 3), np.uint8)
        for j, row in enumerate(rows[offset : offset + 50]):
            x, y = j % 5 * 194, j // 5 * 136
            im = cv2.imread(str(folder / (row["id"] + ".png")))
            sheet[y : y + 120, x : x + 192] = cv2.resize(
                im, (192, 120), interpolation=cv2.INTER_AREA
            )
            km = row["km"]
            alt = f"{km * 1000:.0f}m" if km < 1 else f"{km:.0f}km"
            label = "{id}  {alt}  {hour:04.1f}h  {elevation:+.0f}deg".format(
                alt=alt, **row
            )
            cv2.putText(
                sheet,
                label,
                (x, y + 132),
                cv2.FONT_HERSHEY_PLAIN,
                0.78,
                (200,) * 3,
                1,
                cv2.LINE_AA,
            )
        cv2.imwrite(str(folder / f"sheet-{offset:04}.jpg"), sheet)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    browser_options(parser)
    parser.add_argument("--run", default="baseline")
    parser.add_argument("--seed", type=int, default=7218)
    parser.add_argument("--count", type=int, default=1000)
    parser.add_argument("--ids", nargs="+", type=int)
    args = parser.parse_args()
    folder = ROOT / args.run
    folder.mkdir(parents=True, exist_ok=True)
    rows = []
    with sync_playwright() as pw, (folder / "views.csv").open("w", newline="") as f:
        browser, page = launch(pw, args)
        page.on("pageerror", lambda e: print(e, flush=True))
        page.on(
            "response", lambda r: print(r.status, r.url) if r.status >= 400 else None
        )
        harness(page, args.url, "!!window.capture", HARNESS)
        print(page.evaluate("device"), flush=True)
        for i, row in enumerate(views(args.seed, args.count)):
            if args.ids and i not in args.ids:
                continue
            encoded, stops, scan, region = page.evaluate("opts=>capture(opts)", row)
            path = folder / (row["id"] + ".png")
            path.write_bytes(base64.b64decode(encoded))
            row.update(stops=stops, scan=scan, region=region, **measure(path))
            if not rows:
                writer = csv.DictWriter(f, fieldnames=list(row))
                writer.writeheader()
            writer.writerow(row)
            rows.append(row)
            if len(rows) % 25 == 0 or len(rows) <= 3:
                f.flush()
                print(len(rows), row["id"], scan, flush=True)
        browser.close()
    sheets(folder, rows)
    print(f"{len(rows)} views in {folder}")


if __name__ == "__main__":
    main()
