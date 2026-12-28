"""Make a global infrared control for every hour used by the simulator.

GridSat-B1, NOAA Climate Data Record, doi:10.7289/V59P2ZKR.
The control is a proxy for cloud amount and depth, not visible reflectance.
Run from the repository root after preparing the GFS fields with controls.py.
"""

import argparse
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

import cv2
import h5py
import numpy as np
import requests
from PIL import Image

sys.path.append(str(Path(__file__).resolve().parents[1]))
from analysis import fetch

CACHE = Path("data/globe/raw")
BASE = "https://www.ncei.noaa.gov/data/geostationary-ir-channel-brightness-temperature-gridsat-b1/access"
WIDTH, HEIGHT = 4096, 2048


def read(path):
    with h5py.File(path) as f:
        x, y = f["lon"][:], f["lat"][:]
        band = f["irwin_cdr"]
        raw = band[0]
        valid = raw != band.attrs["_FillValue"]
        temp = raw.astype("f") * band.attrs["scale_factor"] + band.attrs["add_offset"]
    assert raw.shape == (len(y), len(x)) and valid.mean() > 0.75
    valid &= (temp > 150) & (temp < 350)
    # The grid begins at 180 W, 70 S. Sample at the centers of our global
    # texels. Normalize around missing data before taking a temperature.
    lon = (np.arange(WIDTH) + 0.5) * 360 / WIDTH - 180
    lat = 90 - (np.arange(HEIGHT) + 0.5) * 180 / HEIGHT
    u = (lon - x[0]) * (len(x) - 1) / (x[-1] - x[0])
    v = (lat - y[0]) * (len(y) - 1) / (y[-1] - y[0])
    coords = np.meshgrid(u.astype("f"), v.astype("f"))

    def sample(a):
        return cv2.remap(
            a.astype("f"), *coords, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP
        )

    weight = sample(valid)
    ir = sample(np.where(valid, temp, 0)) / np.maximum(0.001, weight)
    weight[(v < 0) | (v > len(y) - 1)] = 0
    return ir, weight


def grid(when):
    stamp = when + timedelta(hours=(1 - (when.hour + 1) % 3))
    name = stamp.strftime("GRIDSAT-B1.%Y.%m.%d.%H.v02r01.nc")
    path = CACHE / name
    if stamp == datetime(2025, 3, 10, 21) and (CACHE / "grid.nc").exists():
        path = CACHE / "grid.nc"  # Also used by disk.py.
    if path.exists():
        return read(path)
    CACHE.mkdir(exist_ok=True, parents=True)
    part = path.with_suffix(".part")
    for attempt in range(4):
        try:
            with requests.get(
                f"{BASE}/{stamp.year}/{name}", stream=True, timeout=90
            ) as r:
                r.raise_for_status()
                with part.open("wb") as f:
                    for block in r.iter_content(2**20):
                        f.write(block)
            data = read(part)
            part.replace(path)
            return data
        except (OSError, requests.RequestException):
            if attempt == 3:
                raise
            time.sleep(2**attempt)


def build(folder):
    when = datetime.strptime(folder.name, "%Y%m%d%H")
    ir, weight = grid(when)
    lead = (when.hour - 1) % 6 + 1
    cycle = when - timedelta(hours=lead)
    gfs = fetch(cycle.strftime("%Y%m%d"), cycle.strftime("%H"), lead)

    def field(name):
        return cv2.resize(gfs[name].astype("f"), (WIDTH, HEIGHT))

    skin = field("skin")
    # Warm land can be much hotter than clear air. Discount this part of
    # the signal and the typical few kelvins lost through moist air.
    bias = 2 + 3 * np.clip((skin - 277) / 24, 0, 1)
    bias += 0.65 * field("land") * np.maximum(0, skin - field("warm"))
    deficit = np.clip((skin - bias - ir) / 95, 0, 1)
    # Reserve black for gaps and use a square root to retain shallow clouds.
    encoded = np.where(weight > 0.8, 0.18 + 0.82 * np.sqrt(deficit), 0)
    path = folder / "thermal.webp"
    Image.fromarray(np.rint(255 * encoded).astype("uint8")).save(
        path, quality=92, method=6
    )
    values = np.asarray(Image.open(path).convert("L")) / 255
    assert values.shape == (HEIGHT, WIDTH)
    assert np.mean(np.abs(values - encoded)) < 0.012
    print(path, path.stat().st_size, "bytes", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hour", help="build only this UTC hour (YYYYMMDDHH)")
    args = parser.parse_args()
    for folder in sorted(Path("app/controls").glob(args.hour or "20*")):
        build(folder)
