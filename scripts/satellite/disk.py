"""Build a globally navigable weather snapshot for the 10 March Descent pass."""

import argparse
import gzip
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import h5py
import numpy as np
import requests
import torch
from download import BANDS, BUCKET, PRODUCTS, ROOT
from fields import blur, fill
from learn import features, load_model
from pyproj import Transformer

OUT = Path("data/globe")
RAW = OUT / "raw"
PUBLIC = OUT / "public"
LINK = Path("app/weather/maps")
GRID = "https://www.ncei.noaa.gov/data/geostationary-ir-channel-brightness-temperature-gridsat-b1/access/2025/GRIDSAT-B1.2025.03.10.21.v02r01.nc"
SIDE = 21696
TILE = 678
BORDER = 4
# NOAA solar-position approximation at 20:25 UTC.
GAMMA = 2 * np.pi / 365 * (68 + (20 + 25 / 60 - 12) / 24)
DECL = (
    0.006918
    - 0.399912 * np.cos(GAMMA)
    + 0.070257 * np.sin(GAMMA)
    - 0.006758 * np.cos(2 * GAMMA)
    + 0.000907 * np.sin(2 * GAMMA)
    - 0.002697 * np.cos(3 * GAMMA)
    + 0.00148 * np.sin(3 * GAMMA)
)
EQUATION = 229.18 * (
    0.000075
    + 0.001868 * np.cos(GAMMA)
    - 0.032077 * np.sin(GAMMA)
    - 0.014615 * np.cos(2 * GAMMA)
    - 0.040849 * np.sin(2 * GAMMA)
)
NOON = np.radians(-(505 + EQUATION) / 4)


def get(item):
    key, url = item
    path = RAW / (key + ".nc")
    if path.exists():
        return
    for attempt in range(4):
        try:
            with requests.get(url, stream=True, timeout=90) as response:
                response.raise_for_status()
                with path.with_suffix(".part").open("wb") as out:
                    for block in response.iter_content(2**20):
                        out.write(block)
            with h5py.File(path.with_suffix(".part")) as h:
                assert ("irwin_cdr" if key == "grid" else "DQF") in h
            path.with_suffix(".part").replace(path)
            return
        except (OSError, requests.RequestException):
            if attempt == 3:
                raise
            time.sleep(2**attempt)


def download_cirrus():
    # Consecutive scan at 20:30 UTC, 10 minutes after the reference scan.
    get(
        (
            "B04next",
            BUCKET + "ABI-L2-CMIPF/2025/069/20/"
            "OR_ABI-L2-CMIPF-M6C04_G18_s20250692030216_e20250692039524_c20250692039595.nc",
        )
    )


def download():
    files = {"grid": GRID}
    for key in [*[f"B{x:02}" for x in BANDS], "neighbor", *PRODUCTS.values()]:
        with np.load(ROOT / "descent" / (key + ".npz")) as d:
            files[key] = str(d["url"])
    RAW.mkdir(exist_ok=True, parents=True)
    (OUT / "urls.json").write_text(json.dumps(files, indent=2))
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(get, files.items()))


def smooth(a, b, x):
    f = np.clip((x - a) / (b - a), 0, 1)
    return f * f * (3 - 2 * f)


def pack(*layers):
    return np.rint(255 * np.clip(np.stack(layers, -1), 0, 1)).astype("uint8")


def write(name, data):
    # Horizontal differences compress the slowly varying channels independently.
    out = PUBLIC / (name + ".bin.gz")
    delta = data.copy()
    delta[:, 1:] -= data[:, :-1]
    out.with_suffix(".part").write_bytes(
        gzip.compress(delta.tobytes(), compresslevel=3, mtime=0)
    )
    out.with_suffix(".part").replace(out)


def weather():
    path = Path("data/gfs/2025031018-002.npz")
    if not path.exists():
        sys.path.append(str(Path(__file__).resolve().parents[1]))
        from analysis import fetch

        fetch("20250310", "18", 2)
    with np.load(path) as d:
        return {k: d[k].astype("f") for k in ["skin", "low", "middle", "high", "land"]}


def background(gfs):
    # GridSat starts at 70 S and 180 W. GFS rows run north to south.
    h, w = 2048, 4096

    def up(x):
        return cv2.resize(x, (w, h), interpolation=cv2.INTER_LINEAR)

    low, mid, high = [
        np.clip(up(gfs[k]) / 100, 0, 1) for k in ["low", "middle", "high"]
    ]
    model = 1 - (1 - low * 0.48) * (1 - mid * 0.64) * (1 - high * 0.56)
    with h5py.File(RAW / "grid.nc") as f:
        temp = f["irwin_cdr"][0].astype("f") * 0.01 + 200
    lat = 90 - (np.arange(h, dtype="f") + 0.5) * 180 / h
    x, y = np.meshgrid(
        (np.arange(w, dtype="f") + 0.5) * 360 / w / 0.07, (lat + 70) / 0.07
    )
    ok = temp > 150
    ir = cv2.remap(
        fill(np.where(ok, temp, np.nan), 285),
        x,
        y,
        cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_WRAP,
    )
    mask = cv2.remap(ok.astype("f"), x, y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
    weight = smooth(0, 1, blur(mask, 2)) * smooth(69.8, 66, abs(lat[:, None]))
    deficit = up(gfs["skin"]) - ir
    cold = np.clip((deficit - 3) / 64, 0, 1)
    geo = np.clip(0.84 * cold**0.58 + 0.28 * model, 0, 1)
    alpha = model + (geo - model) * weight
    freeze = high * (1 - weight) + weight * smooth(268, 231, ir)
    write(
        "world",
        pack(
            alpha,
            freeze,
            np.clip((304 - ir) / 105, 0, 1) * weight + model * (1 - weight),
            weight,
        ),
    )


def scan(name):
    with h5py.File(RAW / (name + ".nc")) as f:
        var = f["CMI" if name.startswith("B") or name == "neighbor" else name]
        a = var[:]
        data = a.astype("f") * var.attrs.get("scale_factor", 1) + var.attrs.get(
            "add_offset", 0
        )
        data[a == var.attrs["_FillValue"]] = np.nan
        quality = f["DQF"][:]
        # In sunlit storm cores B02 can exceed unity. The instrument flags
        # these as out of range (2), even when the reflectance is stored.
        # Preserve the bright signal instead of punching holes in the cloud.
        if name in {"B02", "neighbor"}:
            data[(quality > 1) & ~((quality == 2) & (data > 0.80))] = np.nan
        elif name.startswith("B"):
            data[quality > 1] = np.nan
        if name in ["HT", "TEMP"]:
            data[(quality > 1) & (quality != 4)] = np.nan
        if name in ["COD", "CPS"]:
            data[np.isin(quality, [6, 8, 12])] = np.nan
        return data.astype("f", copy=False)


def geometry(gfs):
    axis = (np.arange(2712, dtype="f") - 1355.5) * (0.000112 * 35786023)
    project = Transformer.from_crs(
        "+proj=geos +lon_0=-137 +h=35786023 +ellps=GRS80 +sweep=x", 4326, always_xy=True
    )
    lon, lat = project.transform(*np.meshgrid(axis, -axis))
    valid = np.isfinite(lon)
    lon = np.where(valid, lon, 0).astype("f")
    lat = np.where(valid, lat, 0).astype("f")

    def sample(a):
        return cv2.remap(
            a,
            (lon + 180) * 8 - 0.5,
            (90 - lat) * 8 - 0.5,
            cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_WRAP,
        )

    skin = sample(gfs["skin"])
    land = sample(gfs["land"])
    phi = np.radians(lat)
    mu = np.where(
        valid,
        np.sin(phi) * np.sin(DECL)
        + np.cos(phi) * np.cos(DECL) * np.cos(np.radians(lon) - NOON),
        0,
    )
    return mu.astype("f"), skin, land


def fields(gfs):
    # A common 500 m fixed grid, keeping native arrays at their own resolution.
    maps = {}
    for k in [*[f"B{x:02}" for x in BANDS], *PRODUCTS.values(), "neighbor"]:
        a = scan(k)
        if k == "HT":
            maps["quality"] = np.isfinite(a).astype("f")
            a = fill(a, 1200) / 1000
        if k == "TEMP":
            a = fill(a, 280)
        np.nan_to_num(a, copy=False, nan=0)
        maps[k] = a
        print("read", k, a.shape, flush=True)
    mu, skin, land = geometry(gfs)
    maps["sun"] = mu

    def half(x):
        return cv2.resize(x, (2712, 2712), interpolation=cv2.INTER_AREA)

    mask = half(np.clip(maps["ACM"] / 3, 0, 1))
    kelvin = half(maps["B13"])
    ice = half(np.clip((maps["Phase"] - 1.5) / 2.5, 0, 1))
    topo = half(np.clip(maps["HT"] / 18, 0, 1))
    cold = np.clip((skin - kelvin - 2) / 65, 0, 1)
    thermal = np.clip((304 - kelvin) / 105, 0, 1)
    night = mask * (0.26 + 0.67 * cold**0.64)
    write("thermal", pack(thermal, mask, topo, ice))
    maps["night"] = night
    maps["land"] = land
    return maps


def block(maps, net, col, row, device, dusk=(0.12, 0.36), floor=0.19):
    # Evaluate at the predictor's 250 m spacing and reduce back to native red.
    pad = 49
    n = TILE + 2 * pad
    u, v = np.meshgrid(
        np.arange(n, dtype="f") + col * TILE - pad,
        np.arange(n, dtype="f") + row * TILE - pad,
    )

    def get(k):
        a = maps[k]
        scale = SIDE // a.shape[0]
        return cv2.remap(
            a,
            (u + 0.5) / scale - 0.5,
            (v + 0.5) / scale - 0.5,
            cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_REPLICATE,
        )

    def up(a):
        return cv2.resize(a, (2 * n, 2 * n), interpolation=cv2.INTER_LINEAR)

    def down(a):
        return cv2.resize(a, (n, n), interpolation=cv2.INTER_AREA)

    sun = get("sun")
    vis = get("B02")
    normal = np.maximum(floor, sun)
    red = np.sqrt(np.maximum(0, vis / normal))
    night = get("night")
    blend = smooth(*dusk, sun)
    mean = red
    std = np.zeros_like(red) + 0.025
    skew = np.zeros_like(red) + 0.5
    if blend.max() > 0 and vis.max() > 0.001:
        neighbor = get("neighbor")

        def luma(a):
            return np.uint8(np.minimum(255, 255 * np.sqrt(np.maximum(a, 0))))

        flow = cv2.calcOpticalFlowFarneback(
            luma(vis), luma(neighbor), None, 0.5, 4, 19, 5, 7, 1.5, 0
        )
        flow = blur(flow, 2.0)
        coords = np.arange(n, dtype="f")
        future = cv2.remap(
            neighbor,
            coords[None, :] + flow[..., 0],
            coords[:, None] + flow[..., 1],
            cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_REPLICATE,
        )
        d = {
            key: up(get(key))
            for key in maps
            if key not in ["neighbor", "sun", "night", "land", "B02"]
        }
        d.update(
            B02=up(vis),
            raw=up(vis),
            mu=up(normal),
            change=up(np.abs(vis - future)),
            motion=up(flow),
        )
        inputs = features(d)
        with torch.inference_mode():
            tensor = torch.from_numpy(inputs[None]).to(
                device, memory_format=torch.channels_last
            )
            pred = net(tensor)[0].cpu().numpy()
        mean = down(pred[0])
        mean += 0.26 * (mean - blur(mean, 1.15))
        std = down(pred[1])
        skew = down(pred[3]) * 0.25 + 0.5
    land = get("land")
    # The network was fitted over water. Over land rely on the ABI cloud mask.
    gate = np.clip(land + 0.52 * (1 - smooth(1.25 * dusk[0], 1.67 * dusk[1], sun)), 0, 1)
    mask = blur(np.clip(get("ACM") / 3, 0, 1), 1.2)
    mean = (1 - gate) * mean + gate * (
        0.13 + np.maximum(red - 0.22, 0) * (0.14 + 0.95 * mask)
    )
    # Variation of the ground is not broken cloud.
    std = std * (1 - 0.9 * gate * (1 - mask))
    mean = np.clip(mean, red - 0.21, red + 0.17)
    mean = blend * mean + (1 - blend) * (0.13 + night * 0.87)
    std = std * blend + 0.038 * (1 - blend)
    result = pack(red, mean, np.minimum(std, 0.2) * 5, skew)
    return result[pad:-pad, pad:-pad]


def build(gfs):
    net = load_model()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    net.to(device, memory_format=torch.channels_last)
    torch.backends.cudnn.allow_tf32 = True
    maps = fields(gfs)
    dest = np.lib.format.open_memmap(
        OUT / "native.npy", mode="w+", shape=(SIDE, SIDE, 4), dtype="uint8"
    )
    start = time.monotonic()
    for j in range(32):
        for i in range(32):
            if (
                np.hypot(max(abs(j - 15.5) - 0.5, 0), max(abs(i - 15.5) - 0.5, 0))
                > 16.1
            ):
                continue
            dest[j * TILE : (j + 1) * TILE, i * TILE : (i + 1) * TILE] = block(
                maps, net, i, j, device
            )
        print(j + 1, "of 32", round(time.monotonic() - start, 2), flush=True)
    dest.flush()


def layer_tiles():
    """Track high cloud separately from the visible field used by the low clouds."""

    # The timing and projection match the neighboring B02 scan. B04 measures
    # reflected light above most water vapor. Its motion can differ markedly
    # from the movement of the visible texture below.
    def cirrus(key):
        a = scan(key)
        np.nan_to_num(a, copy=False)
        return np.uint8(255 * np.sqrt(np.clip((a - 0.001) / 0.60, 0, 1)))

    first, second = cirrus("B04"), cirrus("B04next")
    motion = cv2.calcOpticalFlowFarneback(
        first, second, None, 0.5, 4, 13, 5, 5, 1.25, 0
    )
    # Pixels per ten minutes in the 2 km fixed grid. A smooth field keeps
    # the drifting upper layer continuous as the observer pans.
    motion = blur(motion, 1.75)
    motion = np.uint8(np.clip(np.rint(motion * 8) + 128, 0, 255))
    short = scan("B05")
    np.nan_to_num(short, copy=False)
    short = cv2.resize(short, first.shape, interpolation=cv2.INTER_AREA)
    short = np.uint8(255 * np.sqrt(np.clip(short, 0, 1)))
    image = np.dstack((first, short, motion))
    with ThreadPoolExecutor(4) as pool:
        list(
            pool.map(
                lambda xy: write_tile(image, "layers", *xy),
                [(x, y) for y in range(8) for x in range(8)],
            )
        )


def visible_orientation(red):
    """Undirected axis of narrow features in the native visible image.

    Remove the broad brightness ramp across the cloud edge before measuring
    the structure tensor. Averaging double angles avoids a discontinuity at
    180 degrees. Magnitude represents confidence in one shared direction.
    """
    ribs = blur(red, 0.76) - blur(red, 2.4)
    dx = cv2.Sobel(ribs, cv2.CV_32F, 1, 0, scale=0.125)
    dy = cv2.Sobel(ribs, cv2.CV_32F, 0, 1, scale=0.125)

    def pool(a):
        small = cv2.resize(a, None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA)
        return blur(small, 0.88)

    # A strand runs perpendicular to its brightness gradient. With red
    # in byte units this floor suppresses arbitrary directions over water.
    power = pool(dx * dx + dy * dy) + 0.38
    return pool(dy * dy - dx * dx) / power, pool(-2 * dx * dy) / power


def layer_heights(height, cirrus, phase):
    """Estimate separate cloud tops in km with soft spatial support."""
    # HT is one top per pixel. The visible surface under a thin veil
    # may be missing or contaminated by the other layer. Use neighboring
    # compatible heights, reverting to a prior where both are hidden.
    valid = np.isfinite(height) & (height > 0.15)
    h = np.where(valid, height, 0)
    low = valid * smooth(5.0, 3.2, h) * smooth(0.11, 0.025, cirrus)
    high = (
        valid
        * smooth(5.4, 8.8, h)
        * np.maximum(smooth(0.018, 0.14, cirrus), smooth(1.5, 3.0, phase))
    )

    def estimate(w, default):
        weights = w.astype("f")

        def local(a):
            return blur(a, 1.25) + 0.68 * blur(a, 5)

        return (local(weights * h) + 0.074 * default) / (local(weights) + 0.074)

    return estimate(low, 1.42), estimate(high, 10.5)


def profile_tiles():
    """Add cloud heights and strand orientation at the 2 km tile level."""
    src = np.load(OUT / "native.npy", mmap_mode="r")
    ice = np.nan_to_num(scan("B04"))
    ice = np.sqrt(np.maximum(ice - 0.001, 0) / 0.60)
    low, high = layer_heights(scan("HT") * 0.001, ice, np.nan_to_num(scan("Phase")))
    profiles = np.empty((*low.shape, 4), dtype=np.uint8)
    profiles[:, :, :2] = pack(low / 5, high / 18)
    # Process horizontal strips with enough real neighbors for both
    # Gaussian filters. Generate tile gutters only after assembling the maps.
    for start in range(0, len(low), TILE):
        a, b = max(0, start - 10), min(len(low), start + TILE + 10)
        red = src[4 * a : 4 * b, :, 0].astype("f")
        x, y = visible_orientation(red)
        profiles[start : start + TILE, :, 2:] = pack(0.5 + 0.5 * x, 0.5 + 0.5 * y)[
            start - a : start - a + TILE
        ]
    with ThreadPoolExecutor(4) as pool:
        list(
            pool.map(
                lambda xy: write_tile(profiles, "profile", *xy),
                [(x, y) for y in range(8) for x in range(8)],
            )
        )


def write_tile(img, level, i, j):
    span = np.arange(-BORDER, TILE + BORDER)
    r = (span + j * TILE).clip(0, len(img) - 1)
    c = (span + i * TILE).clip(0, len(img) - 1)
    write(f"{level}-{i}-{j}", img[r[:, None], c[None, :]])


def pyramid():
    src = np.load(OUT / "native.npy", mmap_mode="r")
    write("disk", cv2.resize(src, (2712, 2712), interpolation=cv2.INTER_AREA))
    for count in [8, 32]:
        img = (
            src
            if count == 32
            else cv2.resize(src, (TILE * count,) * 2, interpolation=cv2.INTER_AREA)
        )

        def one(ij, img=img, count=count):
            write_tile(img, count, *ij)

        with ThreadPoolExecutor(5) as pool:
            list(pool.map(one, [(x, y) for x in range(count) for y in range(count)]))
    settings = {
        "sun": [float(NOON), float(DECL)],
        "native": SIDE,
        "tile": TILE,
        "gutter": BORDER,
        "levels": [8, 32],
        "time": "2025-03-10T20:20:00Z",
    }
    (PUBLIC / "info.json").write_text(json.dumps(settings, indent=2))
    if not LINK.is_symlink():
        LINK.symlink_to(os.path.relpath(PUBLIC, LINK.parent), target_is_directory=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--pyramid-only", action="store_true")
    p.add_argument(
        "--layers-only",
        action="store_true",
        help="Regenerate the layer and profile tiles from the scans and native.npy",
    )
    args = p.parse_args()
    cv2.setNumThreads(3)
    torch.set_num_threads(4)
    PUBLIC.mkdir(exist_ok=True, parents=True)
    if args.layers_only:
        download_cirrus()
        layer_tiles()
        profile_tiles()
        sys.exit(0)
    if not args.pyramid_only:
        download()
        gfs = weather()
        background(gfs)
        build(gfs)
    download_cirrus()
    layer_tiles()
    profile_tiles()
    pyramid()
