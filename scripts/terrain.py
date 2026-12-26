"""Bake small, georeferenced material maps. Keep raw downloads in the data symlink."""

import json
import math
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
import rasterio
import requests
from PIL import Image
from rasterio.windows import from_bounds

cache = Path("data/cache")
cache.mkdir(parents=True, exist_ok=True)
assets = Path("app/assets")
assets.mkdir(parents=True, exist_ok=True)
# west, south, east, north, EOX WGS84 tile zoom. Bounds include a feather margin.
regions = {
    "river": (19.8, -29.4, 21.9, -27.95, 10),
    "hawaii": (-156.55, 18.55, -154.40, 20.58, 9),
    "falcon": (-71.3, 10.35, -68.85, 12.8, 9),
    "cuba": (-84.5, 20.45, -78.0, 24.8, 8),
    "australia": (111.0, -29, 116.9, -22.8, 7),
    "england": (-72.7, 40.2, -66.3, 45.6, 7),
    "angola": (8.0, -20, 16, -10.2, 7),
    "caribbean": (-86.0, 18.5, -74, 25.8, 7),
}


def fetch(name, url):
    path = cache / name
    if not path.exists():
        for i in range(4):
            try:
                r = requests.get(url, timeout=80)
                r.raise_for_status()
                path.write_bytes(r.content)
                break
            except requests.RequestException:
                if i == 3:
                    raise
                time.sleep(2**i)
    return path


def s2tile(args):
    z, x, y = args
    path = fetch(
        f"s2-{z}-{x}-{y}.jpg",
        f"https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless/default/WGS84/{z}/{y}/{x}.jpg",
    )
    return x, y, np.asarray(Image.open(path).convert("RGB"))


def region(name):
    l, b, r, t, z = regions[name]
    print("Processing", name, flush=True)
    step = 180 / (2**z)
    x0, y0 = math.floor((l + 180) / step), math.floor((90 - t) / step)
    x1, y1 = math.ceil((r + 180) / step), math.ceil((90 - b) / step)
    rgb = np.zeros(((y1 - y0) * 256, (x1 - x0) * 256, 3), np.uint8)
    with ThreadPoolExecutor(5) as workers:
        for x, y, tile in workers.map(
            s2tile, [(z, i, j) for i in range(x0, x1) for j in range(y0, y1)]
        ):
            a, c = (x - x0) * 256, (y - y0) * 256
            rgb[c : c + 256, a : a + 256] = tile

    def ix(x):
        return round(((x + 180) / step - x0) * 256)

    def iy(y):
        return round(((90 - y) / step - y0) * 256)

    rgb = rgb[iy(t) : iy(b), ix(l) : ix(r)]
    h, w = rgb.shape[:2]
    # Sample JRC occurrence at subpixels to preserve narrow estuaries and rivers.
    scale = 2 if z >= 9 else 3
    water = np.zeros((h * scale, w * scale), np.uint8)
    for i in range(math.floor(l / 10) * 10, math.ceil(r / 10) * 10, 10):
        for j in range(math.ceil(t / 10) * 10, math.floor(b / 10) * 10, -10):
            key = f"{abs(i)}{'E' if i >= 0 else 'W'}_{abs(j)}{'N' if j >= 0 else 'S'}"
            path = fetch(
                f"{key}.tif",
                "https://storage.googleapis.com/global-surface-water/"
                f"downloads2021/occurrence/occurrence_{key}v1_4_2021.tif",
            )
            west, south, east, north = max(l, i), max(b, j - 10), min(r, i + 10), min(t, j)
            x, y = round((west - l) / (r - l) * w * scale), round((t - north) / (t - b) * h * scale)
            tile = water[
                y : round((t - south) / (t - b) * h * scale),
                x : round((east - l) / (r - l) * w * scale),
            ]
            with rasterio.open(path) as ds:
                tile[:] = ds.read(
                    1,
                    window=from_bounds(west, south, east, north, ds.transform),
                    out_shape=tile.shape,
                )
    # No-data pixels in the open sea are 255.
    water = np.clip((water.astype("float32") - (5 if name == "river" else 18)) / 45, 0, 1)
    if name != "river":
        # Fill the one-cell no-observation seam at the offshore limit of each survey.
        water = cv2.morphologyEx(water, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        if name == "hawaii":
            water = cv2.morphologyEx(water, cv2.MORPH_OPEN, np.ones((4, 4), np.uint8))
    if name == "river":
        water = cv2.dilate(water, np.ones((2, 2), np.uint8))
    water = cv2.resize(water, (w, h), interpolation=cv2.INTER_AREA)
    result = Image.fromarray(rgb)
    result.putalpha(Image.fromarray(np.round(255 - 240 * water).astype("uint8")))
    result.save(assets / f"{name}.webp", quality=91, method=5)
    print(name, w, h, round(float(water.mean()), 4), flush=True)


def global_maps():
    def solar(kind, filename=None, ext="jpg"):
        return Image.open(
            fetch(
                filename or f"8k_earth_{kind}.{ext}",
                f"https://www.solarsystemscope.com/textures/download/8k_earth_{kind}.{ext}",
            )
        )

    solar("daymap").save(assets / "earth.jpg", quality=92, subsampling=0)
    solar("clouds").convert("L").save(assets / "clouds.jpg", quality=87)
    solar("specular_map", "spec.tif", "tif").convert("L").save(assets / "water.png", optimize=True)
    night = solar("nightmap").convert("L").resize((4096, 2048), Image.Resampling.LANCZOS)
    normal = solar("normal_map", "normal.tif", "tif").resize(night.size, Image.Resampling.LANCZOS)
    Image.merge("RGB", (normal.getchannel(0), normal.getchannel(1), night)).save(
        assets / "relief.jpg", quality=93, subsampling=0
    )


if __name__ == "__main__":
    for target in sys.argv[1:] or ["world", *regions]:
        if target == "world":
            global_maps()
        else:
            region(target)
    (assets / "regions.json").write_text(
        json.dumps({k: v[:4] for k, v in regions.items()}, indent=2) + "\n"
    )
