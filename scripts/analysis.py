"""Fetch one instant of a global weather analysis: what makes clouds, everywhere at once.

NOAA publishes the Global Forecast System without credentials. Single fields are read by
byte range and resampled to one equirectangular grid. scripts/controls.py turns them into
the cloud control maps.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import eccodes
import numpy as np
import requests

HOST = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
CACHE = Path("data/gfs")
WIDTH, HEIGHT = 2880, 1440
# Fine grid, about 13 km: the clouds themselves and the ground.
FINE = {
    "low": "LCDC:low cloud layer",
    "middle": "MCDC:middle cloud layer",
    "high": "HCDC:high cloud layer",
    "boundary": "TCDC:boundary layer cloud layer",
    "low_top": "PRES:low cloud top level",
    "low_base": "PRES:low cloud bottom level",
    "middle_top": "PRES:middle cloud top level",
    "middle_base": "PRES:middle cloud bottom level",
    "high_top": "PRES:high cloud top level",
    "high_base": "PRES:high cloud bottom level",
    "deep": "TCDC:convective cloud layer",
    "deep_top": "PRES:convective cloud top level",
    "deep_base": "PRES:convective cloud bottom level",
    "rain": "PRATE:surface",
    "showers": "CPRAT:surface",
    "pressure": "PRES:surface",
    "ground": "HGT:surface",
    "skin": "TMP:surface",
    "warm": "TMP:2 m above ground",
    "moist": "SPFH:2 m above ground",
    "heat": "SHTFL:surface",
    "mixed": "HPBL:surface",
    "land": "LAND:surface",
    "ice": "ICEC:surface",
}
# Coarse grid, a quarter of a degree: the air around the clouds.
COARSE = {
    "cape": "CAPE:surface",
    "cin": "CIN:surface",
    "t700": "TMP:700 mb",
    "t850": "TMP:850 mb",
    "t500": "TMP:500 mb",
    "rh850": "RH:850 mb",
    "rh700": "RH:700 mb",
    "rh500": "RH:500 mb",
    "rh300": "RH:300 mb",
    "rise700": "VVEL:700 mb",
    "rise500": "VVEL:500 mb",
    "u925": "UGRD:925 mb",
    "v925": "VGRD:925 mb",
    "u500": "UGRD:500 mb",
    "v500": "VGRD:500 mb",
    "u250": "UGRD:250 mb",
    "v250": "VGRD:250 mb",
    "tropopause": "HGT:tropopause",
    "freezing": "HGT:highest tropospheric freezing level",
}


def read(raw):
    """Decode one field and resample it to cell centers from 180° W and 90° N."""
    g = eccodes.codes_new_from_message(raw)
    ni, nj = eccodes.codes_get(g, "Ni"), eccodes.codes_get(g, "Nj")
    eccodes.codes_set(g, "missingValue", 1e20)
    a = np.float32(eccodes.codes_get_values(g).reshape(nj, ni))
    lats = eccodes.codes_get_array(g, "distinctLatitudes")
    eccodes.codes_release(g)
    a[a > 1e19] = np.nan
    lats = np.sort(lats)[::-1]
    lon = (np.arange(WIDTH) + 0.5) / WIDTH * 360 - 180
    lat = 90 - (np.arange(HEIGHT) + 0.5) / HEIGHT * 180
    x = np.float32((lon % 360) / 360 * ni + 1)
    y = np.float32(np.interp(-lat, -lats, np.arange(nj)))
    a = np.hstack([a[:, -1:], a, a[:, :2]])
    # Heights and pressures exist only where there is cloud. Keep the gaps out of the average.
    seen = np.isfinite(a)
    mx, my = np.meshgrid(x, y)
    sample = lambda b: cv2.remap(np.float32(b), mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    weight = sample(seen)
    out = sample(np.where(seen, a, 0)) / np.maximum(weight, 1e-6)
    out[weight < 0.05] = np.nan
    return out


def fetch(when="20250310", cycle="18", hour=2):
    path = CACHE / f"{when}{cycle}-{hour:03}.npz"
    if path.exists():
        return {k: np.float32(v) for k, v in np.load(path).items()}
    CACHE.mkdir(parents=True, exist_ok=True)
    folder = f"{HOST}/gfs.{when}/{cycle}/atmos/gfs.t{cycle}z."
    session = requests.Session()
    jobs = []
    for file, wanted in [(f"sfluxgrbf{hour:03}.grib2", FINE), (f"pgrb2.0p25.f{hour:03}", COARSE)]:
        index = session.get(folder + file + ".idx", timeout=60)
        index.raise_for_status()
        rows = [r.split(":") for r in index.text.splitlines()]
        for name, what in wanted.items():
            i = next(i for i, r in enumerate(rows) if ":".join(r[3:5]) == what)
            jobs.append((name, folder + file, int(rows[i][1]), int(rows[i + 1][1]) - 1))

    def load(job):
        name, url, start, stop = job
        r = session.get(url, headers={"Range": f"bytes={start}-{stop}"}, timeout=120)
        r.raise_for_status()
        return name, read(r.content)

    with ThreadPoolExecutor(8) as pool:
        out = dict(pool.map(load, jobs))
    packed = {k: np.float16(v) if 1 < np.nanmax(v) < 1e4 else v for k, v in out.items()}
    np.savez_compressed(path, **packed)
    # Use the same precision on a fresh download as on subsequent builds.
    return {k: np.float32(v) for k, v in packed.items()}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--date", default="20250310")
    p.add_argument("--cycle", default="18")
    p.add_argument("--hour", type=int, default=2)
    a = p.parse_args()
    for name, field in fetch(a.date, a.cycle, a.hour).items():
        q = np.nanpercentile(field, [0, 5, 50, 95, 100])
        print(f"{name:12} {np.isnan(field).mean():6.1%} empty ", *(f"{v:10.4g}" for v in q))
