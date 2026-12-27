"""Bake the initial city footprints with the viewer's own tile and water paths."""

import argparse
import base64
import json
from pathlib import Path

import cv2
import numpy as np
from check import browser_options, launch
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path("app/assets")
BOUNDS = ROOT / "cities.json"

FETCH = """
import { places } from './places.js'
import { mosaic, coverage } from './tiles.js'
window.bake=async key=>{
  const place=places.find(p=>p.city===key)
  const area=coverage(place.camera,36/place.lens,8,1.5)
  const pixels=await mosaic(area,new AbortController().signal)
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=pixels.width
  canvas.getContext('2d').putImageData(pixels,0,0)
  return [area,canvas.toDataURL().split(',')[1]]
}
window.keys=places.map(p=>p.city)
"""


def bake(page, city):
    area, data = page.evaluate("k=>bake(k)", city)
    src = cv2.imdecode(np.frombuffer(base64.b64decode(data), np.uint8), cv2.IMREAD_UNCHANGED)
    x, y, n, side = (area[k] for k in ("x", "y", "tiles", "size"))
    west, east = np.array([x, x + side]) * 360 / n - 180
    north, south = np.arctan(np.sinh(np.pi * (1 - 2 * np.array([y, y + side]) / n)))
    # Resample only the vertical axis, from Web Mercator to plate carree.
    h, w = src.shape[:2]
    lat = north + (south - north) * (np.arange(h) + 0.5) / h
    rows = (0.5 - np.arcsinh(np.tan(lat)) / (2 * np.pi)) * n - y
    xx, yy = np.meshgrid(np.arange(w), rows * 256 - 0.5)
    out = cv2.remap(
        src, xx.astype("f"), yy.astype("f"), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE
    )
    dest = ROOT / (city + ".webp")
    Image.fromarray(cv2.cvtColor(out, cv2.COLOR_BGRA2RGBA)).save(dest, quality=90, method=4)
    print(city, area["zoom"], w, dest.stat().st_size, flush=True)
    return [west, float(np.degrees(south)), east, float(np.degrees(north))]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    browser_options(p)
    p.add_argument("--only", nargs="+")
    args = p.parse_args()
    bounds = json.loads(BOUNDS.read_text()) if args.only and BOUNDS.exists() else {}
    with sync_playwright() as pw:
        browser, page = launch(pw, args)
        page.route("**/main.js", lambda r: r.fulfill(content_type="text/javascript", body=FETCH))
        page.goto(args.url)
        page.wait_for_function("!!window.keys")
        for name in args.only or page.evaluate("keys"):
            bounds[name] = bake(page, name)
            BOUNDS.write_text(json.dumps(bounds, indent=2, sort_keys=True) + "\n")
        browser.close()


if __name__ == "__main__":
    main()
