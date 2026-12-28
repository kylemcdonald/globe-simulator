"""Fetch co-located daytime ocean scenes. Run from the repository root."""

import argparse
import csv
import io
import json
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import datetime, timedelta
from pathlib import Path

import h5py
import numpy as np
import rasterio
import requests
from pyproj import Transformer

ROOT = Path("data/goes")
EARTH = "https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/"
BUCKET = "https://noaa-goes18.s3.amazonaws.com/"
# Full disk scan midpoint approximations (seconds into a 10-minute mode 6 timeline).
SWATH = [
    23,
    38,
    48,
    70,
    99,
    129,
    159,
    189,
    219,
    249,
    279,
    309,
    339,
    369,
    399,
    429,
    459,
    489,
    519,
    549,
    579,
    587,
]
BANDS = (2, 4, 5, 7, 13, 15, 6, 8, 9, 10, 16)
PRODUCTS = {
    "ACHA2KMF": "HT",
    "ACTPF": "Phase",
    "COD2KMF": "COD",
    "ACMF": "ACM",
    "ACHTF": "TEMP",
    "CPSF": "CPS",
}
SIDE = 3200
SESSION = requests.Session()


def sites():
    rows = []
    for name in ("sites.csv", "audit.csv"):
        with Path(__file__).with_name(name).open() as f:
            rows.extend(csv.DictReader(f))
    return rows


def prepare(site):
    base = ROOT / site["key"]
    base.mkdir(parents=True, exist_ok=True)
    path = base / "pass.json"
    if path.exists():
        return base, json.loads(path.read_text())
    res = SESSION.get(EARTH + site["scene"], timeout=35)
    res.raise_for_status()
    item = res.json()
    p = item["properties"]
    assert p["platform"] == "sentinel-2c"
    t = datetime.fromisoformat(p["datetime"])
    _, _, left, _, _, top = item["assets"]["red"]["proj:transform"]
    x, y = left + int(site["col"]) * 10, top - int(site["row"]) * 10
    epsg = p["proj:epsg"]
    lon, lat = Transformer.from_crs(epsg, 4326, always_xy=True).transform(x, y)
    gp = "+proj=geos +h=35786023 +lon_0=-137 +sweep=x +ellps=GRS80"
    _, north = Transformer.from_crs(4326, gp, always_xy=True).transform(lon, lat)
    swath = int(np.clip(np.floor(11 - north / 500000), 0, 21))
    # Match the local sweep rather than rounding the Sentinel time to file start.
    midnight = t.replace(hour=0, minute=0, second=0, microsecond=0)
    cycle = round(((t - midnight).total_seconds() - SWATH[swath]) / 600)
    start = midnight + timedelta(seconds=600 * cycle)
    # If the closest height scan is absent, use the other bracketing scan for
    # the entire multispectral stack instead of mixing different timestamps.
    if not any(start.strftime("_s%Y%j%H%M") in k for k, _ in keys("ACHA2KMF", start)):
        start += timedelta(
            minutes=10 if (t - start).total_seconds() > SWATH[swath] else -10
        )
    info = dict(
        **site,
        lat=lat,
        lon=lon,
        epsg=epsg,
        x=x,
        y=y,
        utc=t.isoformat(),
        view=p["view:azimuth"],
        zenith=p["view:incidence_angle"],
        sun=p["view:sun_azimuth"],
        elevation=p["view:sun_elevation"],
        goes=start.isoformat(),
        lag=(t - start).total_seconds() - SWATH[swath],
        rgb=[item["assets"][k]["href"] for k in ("red", "green", "blue")],
    )
    path.write_text(json.dumps(info, indent=2))
    return base, info


def sentinel(site):
    base, meta = prepare(site)
    target = base / "sentinel.npy"
    if target.exists():
        return
    win = rasterio.windows.Window(
        int(meta["col"]) - SIDE // 2, int(meta["row"]) - SIDE // 2, SIDE, SIDE
    )
    with rasterio.Env(
        GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
        CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif",
        GDAL_HTTP_MAX_RETRY="3",
        GDAL_HTTP_RETRY_DELAY="1",
        GDAL_HTTP_TIMEOUT="45",
    ):
        bands = []
        for url in meta["rgb"]:
            with rasterio.open(url) as dataset:
                bands.append(dataset.read(1, window=win))
    rgb = np.stack(bands, axis=-1)
    assert rgb.shape == (SIDE, SIDE, 3) and (rgb[..., 0] == 0).mean() < 0.01
    np.save(base / "tmp.npy", rgb)
    (base / "tmp.npy").replace(target)
    print(
        "RGB",
        meta["key"],
        meta["utc"],
        meta["goes"][11:16],
        round(meta["lag"]),
        np.percentile(rgb[::10, ::10], [2, 50, 98]),
        flush=True,
    )


class Ranges(io.BufferedIOBase):
    """Seekable HTTP file for h5py. Read just the metadata and a few compressed chunks."""

    def __init__(self, url, size):
        self.url, self.size, self.pos = url, size, 0
        self.blocks = {}

    def tell(self):
        return self.pos

    def seek(self, off, whence=0):
        self.pos = (0, self.pos, self.size)[whence] + off
        return self.pos

    def readinto(self, buffer):
        done = 0
        while done < len(buffer) and self.pos < self.size:
            block = self.pos // 131072 * 131072
            if block not in self.blocks:
                end = min(self.size, block + 131072) - 1
                res = SESSION.get(
                    self.url, headers={"Range": f"bytes={block}-{end}"}, timeout=25
                )
                if res.status_code != 206 or len(res.content) != end - block + 1:
                    raise OSError(f"Bad range in {self.url} status {res.status_code}")
                self.blocks[block] = res.content
            start = self.pos - block
            part = self.blocks[block][start : start + len(buffer) - done]
            buffer[done : done + len(part)] = part
            done += len(part)
            self.pos += len(part)
        return done


def keys(product, stamp):
    prefix = stamp.strftime(f"ABI-L2-{product}/%Y/%j/%H/")
    res = SESSION.get(BUCKET, params={"list-type": 2, "prefix": prefix}, timeout=30)
    res.raise_for_status()
    return [
        (c.findtext("{*}Key"), int(c.findtext("{*}Size")))
        for c in ET.fromstring(res.content).findall("{*}Contents")
    ]


def window(h, field, meta):
    proj = h["goes_imager_projection"].attrs
    height = float(proj["perspective_point_height"].item())
    origin = float(proj["longitude_of_projection_origin"].item())
    crs = f"+proj=geos +lon_0={origin} +h={height} +ellps=GRS80 +sweep=x"
    u, v = Transformer.from_crs(4326, crs, always_xy=True).transform(
        meta["lon"], meta["lat"]
    )

    def axis(key, center):
        a = h[key]
        step = a.attrs["scale_factor"].item() * height
        first = a.attrs["add_offset"].item() * height
        index = round((center - first) / step)
        radius = int(np.ceil(60000 / abs(step)))
        span = slice(index - radius, index + radius)
        return span, (first + span.start * step, step)

    col, x = axis("x", u)
    row, y = axis("y", v)
    d = h[field]
    a = d[row, col]
    missing = a == d.attrs["_FillValue"]
    data = a.astype("float32") * d.attrs.get("scale_factor", 1) + d.attrs.get(
        "add_offset", 0
    )
    data[missing] = np.nan
    return {
        "values": data,
        "dqf": h["DQF"][row, col],
        "x": x,
        "y": y,
        "crs": crs,
        "field": field,
        "units": d.attrs.get("units", b"1").decode(),
    }


def goes(site):
    base, meta = prepare(site)
    center = datetime.fromisoformat(meta["goes"])
    second = center + timedelta(minutes=10 if meta["lag"] >= 0 else -10)
    todo = [(f"B{i:02}", "CMIPF", center) for i in BANDS]
    todo += [("neighbor", "CMIPF", second), ("ice_neighbor", "CMIPF", second)]
    todo += [(field, prod, center) for prod, field in PRODUCTS.items()]
    catalogs = {}
    for name, product, stamp in todo:
        out = base / (name + ".npz")
        if out.exists():
            continue
        sig = (product, stamp.hour)
        if sig not in catalogs:
            catalogs[sig] = keys(product, stamp)
        scan = stamp.strftime("_s%Y%j%H%M")
        channel = ""
        if product == "CMIPF":
            channel = {"neighbor": "C02", "ice_neighbor": "C04"}.get(
                name, "C" + name[1:]
            )
        match = [(k, n) for k, n in catalogs[sig] if channel + "_G18" + scan in k]
        if not match:
            raise ValueError(f"No {name} {stamp}")
        key, size = match[-1]
        stream = Ranges(BUCKET + key, size)
        with h5py.File(stream, "r") as h:
            info = window(h, "CMI" if channel else name, meta)
        np.savez_compressed(base / "part.npz", **info, url=stream.url)
        (base / "part.npz").replace(out)
    print("ABI", meta["key"], len(todo), "windows", flush=True)


def run(site, mode):
    for i in range(3):
        try:
            if mode != "goes":
                sentinel(site)
            if mode != "sentinel":
                goes(site)
            return
        except Exception:
            if i == 2:
                raise
            time.sleep(i + 1)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--only", nargs="+")
    p.add_argument("--mode", choices=("both", "sentinel", "goes"), default="both")
    p.add_argument("--jobs", type=int, default=6)
    args = p.parse_args()
    tasks = [s for s in sites() if not args.only or s["key"] in args.only]
    failed = []
    with ProcessPoolExecutor(args.jobs) as pool:
        jobs = {pool.submit(run, s, args.mode): s["key"] for s in tasks}
        for f in as_completed(jobs):
            if f.exception():
                failed.append(jobs[f])
                print("FAIL", jobs[f], f.exception(), flush=True)
    if failed:
        raise SystemExit("Retry with --only " + " ".join(failed))


if __name__ == "__main__":
    main()
