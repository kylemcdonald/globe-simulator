"""Fetch the geostationary scans that saw the same clouds as each ISS photograph.

NOAA publishes GOES and Himawari without credentials. Each photograph uses the scan that
passed its area closest in time, and the next one to measure how the clouds were moving.
"""

import argparse
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

import requests

RAW = Path("data/sky/raw")
BANDS = (2, 4, 5, 6, 7, 8, 9, 10, 13, 15, 16)
PRODUCTS = {"ACHA2KMF": "HT", "ACTPF": "Phase", "COD2KMF": "COD", "ACMF": "ACM", "ACHTF": "TEMP", "CPSF": "CPS"}
# Photograph, satellite, longitude of its grid, start of the scan, start of its neighbor.
GOES = {
    "617674": ("noaa-goes18", -137, "2025-02-01T15:20", "2025-02-01T15:30"),
    "421839": ("noaa-goes18", -137, "2024-12-28T19:20", "2024-12-28T19:30"),
    "1000000": ("noaa-goes19", -75, "2025-04-11T20:50", "2025-04-11T20:40"),
    "420661": ("noaa-goes16", -75, "2025-01-01T13:00", "2025-01-01T13:10"),
    "394498": ("noaa-goes16", -75, "2024-12-18T18:10", "2024-12-18T18:00"),
    "394484": ("noaa-goes16", -75, "2024-12-18T14:50", "2024-12-18T14:40"),
}
HIMAWARI = {
    "742575": ("2025-03-10T19:50", "2025-03-10T20:00"),
    "145182": ("2024-11-05T09:40", "2024-11-05T09:50"),
    "769023": ("2025-03-10T07:50", "2025-03-10T08:00"),
}
GRIDSAT = {
    "862085": "2025-03-26T09",
    "862232": "2025-03-28T09",
    "838362": "2025-03-26T03",
    "487315": "2025-01-16T03",
}
session = requests.Session()


def listing(bucket, prefix):
    r = session.get(f"https://{bucket}.s3.amazonaws.com/?list-type=2&prefix={prefix}", timeout=60)
    r.raise_for_status()
    return re.findall(r"<Key>(.*?)</Key>", r.text)


def get(job):
    url, path = job
    if path.exists():
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix(".part")
    for attempt in range(4):
        try:
            with session.get(url, stream=True, timeout=90) as r:
                r.raise_for_status()
                with part.open("wb") as f:
                    for block in r.iter_content(1 << 21):
                        f.write(block)
            part.replace(path)
            print(path, path.stat().st_size >> 20, "MB", flush=True)
            return
        except (OSError, requests.RequestException):
            if attempt == 3:
                raise


def goes(bucket, folder, product, when, name, band=None):
    t = datetime.fromisoformat(when)
    keys = listing(bucket, f"ABI-L2-{product}/{t:%Y/%j/%H}/")
    tag = f"M6C{band:02}_" if band else ""
    # A scan is named for its start, some seconds after the nominal minute.
    key = next((k for k in keys if tag in k and f"_s{t:%Y%j%H%M}" in k), None)
    if key is None:
        print("missing", folder, product, when)
        return []
    return [(f"https://{bucket}.s3.amazonaws.com/{key}", folder / (name + ".nc"))]


def jobs(only):
    out = []
    for key, (bucket, _, scan, neighbor) in GOES.items():
        if only and key not in only:
            continue
        folder = RAW / key
        for b in BANDS:
            out += goes(bucket, folder, "CMIPF", scan, f"B{b:02}", b)
        out += goes(bucket, folder, "CMIPF", neighbor, "neighbor", 2)
        out += goes(bucket, folder, "CMIPF", neighbor, "B13next", 13)
        for product, name in PRODUCTS.items():
            out += goes(bucket, folder, product, scan, name)
    for key, times in HIMAWARI.items():
        if only and key not in only:
            continue
        for time, tag in zip(times, ("", "next")):
            t = datetime.fromisoformat(time)
            for k in listing("noaa-himawari9", f"AHI-L1b-FLDK/{t:%Y/%m/%d/%H%M}/HS_H09"):
                band = re.search(r"_(B\d\d)_.*_S(\d\d)10", k)
                wanted = ("B03", "B05", "B13", "B15") if not tag else ("B03", "B13")
                if band and band[1] in wanted:
                    out.append((f"https://noaa-himawari9.s3.amazonaws.com/{k}", RAW / key / f"{band[1]}{tag}-{band[2]}.bz2"))
    for key, when in GRIDSAT.items():
        if only and key not in only:
            continue
        t = datetime.fromisoformat(when + ":00")
        url = "https://www.ncei.noaa.gov/data/geostationary-ir-channel-brightness-temperature-gridsat-b1/access/"
        out.append((f"{url}{t:%Y}/GRIDSAT-B1.{t:%Y.%m.%d.%H}.v02r01.nc", RAW / key / "grid.nc"))
    return out


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--only", nargs="*", default=[])
    work = jobs(p.parse_args().only)
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(get, work))
    print(len(work), "files")
