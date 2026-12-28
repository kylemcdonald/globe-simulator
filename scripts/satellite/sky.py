"""Turn a geostationary scan into two cloud layers that the globe can grow in 3D.

A satellite sees one brightness per pixel, displaced sideways by the height of the cloud and
taken some minutes away from the moment of interest. This step separates low cloud from the
ice above it, puts each layer over the ground that it covers, and moves it along its own
wind to the time of the photograph. app/observed.glsl grows clouds from the result.

Planes at 2 and 4 km  0 low cloud brightness  1 contrast  2 skewness      3 top of low cloud
                      4 ice opacity           5 ice top   6, 7 strand axis, as a double angle
Tiles at 500 m        low cloud brightness
Also at 500 m         the red band as the satellite saw it, only moved onto the ground
"""

import argparse
import bz2
import json
import shutil
import struct
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import cv2
import disk
import numpy as np
import torch
from disk import SIDE, TILE, layer_heights, scan, smooth, visible_orientation
from download import SWATH
from fields import blur, fill
from learn import load_model
from PIL import Image
from pyproj import Transformer
from scans import BANDS, GOES, HIMAWARI, PRODUCTS, RAW

sys.path.append(str(Path(__file__).resolve().parents[1]))
from analysis import fetch

PUBLIC = Path("data/sky/public")
LINK = Path("app/sky")
R = 6371
KM1, HALF, FULL = 10848, 5424, 2712  # Samples across the disk at 1, 2 and 4 km.
BORDER = 4
PITCH = 0.303744  # Width of the fixed grid in radians.
FINE, COARSE = 32, 8  # Tiles across the disk at 500 m and 2 km.
MAIN = "20250310"
WORKERS = 10


# ------------------------------------------------------------------ geometry
def project(n, lon0):
    """Fixed grid position, 0 to 1, of points in Earth radii with z to the north."""
    a = np.radians(lon0)
    x0, y0 = np.cos(a), np.sin(a)
    r = np.linalg.norm(n, axis=-1)
    g, e, z = n[..., 0] * x0 + n[..., 1] * y0, n[..., 1] * x0 - n[..., 0] * y0, n[..., 2]
    k = 1 / np.sqrt(1 - 0.00669438 * (z / r) ** 2)
    x, y, z = 6.61073288 - g * k, e * k, 0.99330562 * z * k
    return 0.5 + np.arctan2(y, np.hypot(x, z)) / PITCH, 0.5 - np.arctan2(z, x) / PITCH


def unit(lat, lon):
    a, b = np.radians(lat), np.radians(lon)
    return np.stack([np.cos(a) * np.cos(b), np.cos(a) * np.sin(b), np.sin(a)], -1)


class Grid:
    """What a displacement on Earth means on the fixed grid of one satellite."""

    def __init__(self, lon0):
        self.lon0 = lon0
        axis = (np.arange(FULL) - (FULL - 1) / 2) * PITCH / FULL * 35786023
        crs = f"+proj=geos +lon_0={lon0} +h=35786023 +ellps=GRS80 +sweep=x"
        lon, lat = Transformer.from_crs(crs, 4326, always_xy=True).transform(*np.meshgrid(axis, -axis))
        self.valid = np.isfinite(lon)
        self.lon, self.lat = np.where(self.valid, lon, lon0), np.where(self.valid, lat, 0)
        a = np.radians(self.lon)
        self.up = unit(self.lat, self.lon)
        self.east = np.stack([-np.sin(a), np.cos(a), 0 * a], -1)
        self.north = np.cross(self.up, self.east)
        self.at = np.stack(project(self.up, lon0), -1)
        # Parallax grows a little faster than linearly with height.
        one, ten = [(np.stack(project(self.up * (1 + h / R), lon0), -1) - self.at) / h for h in (1, 10)]
        self.bend = self.clean((ten - one) / 9)
        self.lean = self.clean(one) - self.bend

    def clean(self, a):
        return np.float32(np.where(self.valid[..., None], a, 0))

    def carry(self, east, north):
        """Grid displacement of a wind in m/s over ten minutes."""
        d = (self.east * east[..., None] + self.north * north[..., None]) * 0.6 / R
        return self.clean(np.stack(project(self.up + d, self.lon0), -1) - self.at)

    def sample(self, a):
        """A field of the global forecast, on this grid."""
        x, y = (self.lon + 180) * 8 - 0.5, (90 - self.lat) * 8 - 0.5
        return cv2.remap(np.float32(a), np.float32(x), np.float32(y), cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)


def sun_at(when):
    """Direction to the Sun, from the NOAA approximation."""
    hour = when.hour + when.minute / 60 + when.second / 3600
    g = 2 * np.pi / 365 * (when.timetuple().tm_yday - 1 + (hour - 12) / 24)
    c, s = np.cos(np.arange(4) * g), np.sin(np.arange(4) * g)
    dec = np.dot([0.006918, -0.399912, -0.006758, -0.002697], c) + np.dot([0, 0.070257, 0.000907, 0.00148], s)
    late = 229.18 * (np.dot([0.000075, 0.001868, -0.014615, 0], c) - np.dot([0, 0.032077, 0.040849, 0], s))
    return unit(np.degrees(dec), -(60 * hour - 720 + late) / 4)


def pick(a, uv, cubic=False):
    """Sample a square raster that covers the disk at positions from 0 to 1."""
    k, pad = a.shape[0], 6
    u, v = uv[..., 0] * k - 0.5, uv[..., 1] * k - 0.5
    c0, c1 = (np.clip([u.min() - pad, u.max() + pad + 2], 0, k)).astype(int)
    r0, r1 = (np.clip([v.min() - pad, v.max() + pad + 2], 0, k)).astype(int)
    if c1 <= c0 or r1 <= r0:
        return np.zeros((*u.shape, *a.shape[2:]), "f")
    part = np.asarray(a[r0:r1, c0:c1]).astype("f")
    mode = cv2.INTER_CUBIC if cubic else cv2.INTER_LINEAR
    return cv2.remap(part, np.float32(u - c0), np.float32(v - r0), mode, borderMode=cv2.BORDER_REPLICATE)


def mesh(count, i, j, border=BORDER, split=1):
    """Positions of the pixels of one tile and its gutter, or `split` positions per pixel side."""
    a = (np.arange((TILE + 2 * border) * split) + 0.5) / split - border
    return np.float32(np.stack(np.meshgrid((a + i * TILE) / (TILE * count), (a + j * TILE) / (TILE * count)), -1))


def reduce(a, k):
    return cv2.resize(a, (a.shape[1] // k, a.shape[0] // k), interpolation=cv2.INTER_AREA)


# ------------------------------------------------------------------ motion
def motion(first, second, minutes, guess, tiles, texture):
    """Optical flow in grid units per ten minutes. Smooth areas follow the forecast wind."""
    k = len(first) // COARSE
    out = cv2.resize(guess, (HALF, HALF), interpolation=cv2.INTER_LINEAR)
    wind = out.copy()
    half, pad = HALF // COARSE, 96

    def one(ij):
        i, j = ij
        r = slice(max(0, j * k - pad), min(len(first), (j + 1) * k + pad))
        c = slice(max(0, i * k - pad), min(len(first), (i + 1) * k + pad))
        a, b = np.ascontiguousarray(first[r, c]), np.ascontiguousarray(second[r, c])
        f = cv2.calcOpticalFlowFarneback(a, b, None, 0.5, 4, 19, 5, 7, 1.5, 0) * (10 / minutes / len(first))
        a = np.float32(a)
        dx, dy = [cv2.Sobel(a, cv2.CV_32F, *d, scale=0.125) for d in ((1, 0), (0, 1))]
        scale = len(first) // HALF
        f, power = reduce(f, scale), reduce(dx * dx + dy * dy, scale)
        rows, cols = slice(r.start // scale, r.stop // scale), slice(c.start // scale, c.stop // scale)
        g = wind[rows, cols]
        # Two scans of a growing cloud disagree. Doubt flow far from any plausible wind. A
        # sample here is 2 km, so one sample in ten minutes is 3.3 m/s.
        odd = np.hypot(*np.moveaxis((f - g) * HALF, -1, 0))
        weight = blur(power * np.exp(-((odd / 3.2) ** 2)), 3.5)
        share = (weight / (weight + texture))[..., None]
        f = blur(share * blur(f, 1.2) + (1 - share) * g, 1.6)
        top, left = j * half - rows.start, i * half - cols.start
        return i, j, f[top : top + half, left : left + half]

    with ThreadPoolExecutor(6) as pool:
        for i, j, f in pool.map(one, tiles):
            out[j * half : (j + 1) * half, i * half : (i + 1) * half] = f
    return out


# ------------------------------------------------------------------ layers
def loss(c):
    """Share of the light from below that ice of this 1.37 µm signal hides."""
    return smooth(0.04, 0.121, c) * np.clip(c * (0.694 + 0.567 * c), 0, 1)


def under(mean, spread, skew, red, c, s):
    """Brightness of the water cloud beneath thin ice. See lowerLayer in weather/globe.frag."""
    a, b = loss(c), smooth(0.042, 0.125, c)
    water = np.maximum(0.145, (mean - 0.825 * a) / np.maximum(0.17, 1 - a))
    water += 0.065 * smooth(0.055, 0.235, red - c - 0.15) * smooth(0.055, 0.22, spread)
    support = smooth(0.027, 0.173, s - 0.54 * c)
    beneath = 0.149 + (water - 0.149) * (0.14 + 0.86 * support)
    scattered = smooth(0.04, 0.112, c) * (1 - smooth(0.29, 0.52, c)) * smooth(0.041, 0.128, spread) * smooth(0.026, 0.117, s - 0.5 * c)
    beneath += 0.029 * scattered
    skew = skew + (0.593 - skew) * scattered * b
    spread = np.maximum(spread, 0.277 * scattered * b)
    beneath += (0.16 - beneath) * smooth(0.27, 0.56, c)
    return mean + (beneath - mean) * b, spread * (1 - b * (1 - support) * 0.69), skew


class Sky:
    """The layers of one scan, ready to sample at any place on the ground."""

    def __init__(self, grid, native, low, high, cirrus, short, axis, flows, ahead, cold=None):
        self.grid, self.native, self.low, self.high = grid, native, low, high
        self.cirrus, self.short, self.axis = cirrus, short, axis
        self.flows, self.ahead, self.cold = flows, ahead, cold
        # The 2 km planes average a 1 km copy.
        self.broad = cv2.resize(native, (KM1, KM1), interpolation=cv2.INTER_AREA)

    def source(self, uv, height, flow):
        """Where the satellite saw the cloud that stands over each point."""
        lean, bend, ahead = pick(self.grid.lean, uv), pick(self.grid.bend, uv), pick(self.ahead, uv)[..., None]
        at = uv
        for _ in range(5):
            h = pick(height, at)[..., None]
            at = uv + h * (lean + h * bend) - ahead * pick(flow, at)
        return np.float32(at)

    def layers(self, uv, native):
        below, above = self.source(uv, self.low, self.flows[0]), self.source(uv, self.high, self.flows[1])
        red, mean, spread, skew = np.moveaxis(pick(native, below, True) / 255, -1, 0)
        mean, spread, skew = under(mean, spread, skew, red, pick(self.cirrus, below), pick(self.short, below))
        shown = pick(native, above, True) / 255
        lid = pick(self.cirrus, above)
        alpha = loss(lid)
        alpha += 0.45 * (np.maximum(0, shown[..., 0] - 0.18) / 0.82 - alpha) * smooth(0.36, 0.74, lid)
        if self.cold is not None:
            alpha = np.maximum(alpha, pick(self.cold, above))
        # Nothing is known below an opaque anvil. Its own brightness belongs to the top there.
        top = smooth(0.62, 0.86, alpha)
        mean, spread, skew = [a + (shown[..., k] - a) * top for k, a in ((1, mean), (2, spread), (3, skew))]
        axis = pick(self.axis, above)
        # The picture as it was taken, only moved onto the ground.
        seen = red + (shown[..., 0] - red) * smooth(0.25, 0.6, alpha)
        planes = mean, spread, skew, pick(self.low, below) / 5, alpha, pick(self.high, above) / 18, axis[..., 0] * 0.5 + 0.5, axis[..., 1] * 0.5 + 0.5, seen
        return np.stack([np.clip(p, 0, 1) for p in planes], -1)


# ------------------------------------------------------------------ files
def save(path, image, quality):
    Image.fromarray(np.uint8(np.clip(image, 0, 1) * 255 + 0.5)).save(path, "WEBP", quality=quality, method=5)


def export(sky, name, info, coarse, fine):
    out = PUBLIC / name
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    whole = np.zeros((HALF, HALF, 9), "f")
    started = time.monotonic()

    def broad(ij):
        i, j = ij
        a = reduce_planes(sky.layers(mesh(COARSE, i, j, split=2), sky.broad), 2)
        whole[j * TILE : (j + 1) * TILE, i * TILE : (i + 1) * TILE] = a[BORDER:-BORDER, BORDER:-BORDER]
        if ij in coarse:
            # Eight gray planes share one file. Color compression would mix them.
            save(out / f"planes-{i}-{j}.webp", np.vstack([np.hstack([a[..., 4 * r + c] for c in range(4)]) for r in range(2)]), 90)

    def close(ij):
        i, j = ij
        a = sky.layers(mesh(FINE, i, j), sky.native)
        save(out / f"tile-{i}-{j}.webp", a[..., 0], 88)
        save(out / f"seen-{i}-{j}.webp", a[..., 8], 86)

    with ThreadPoolExecutor(WORKERS) as pool:
        list(pool.map(broad, [(i, j) for j in range(COARSE) for i in range(COARSE)]))
        list(pool.map(close, sorted(fine)))
    small = 2 if name == MAIN else 4
    for k in range(9):
        save(out / f"disk-{k}.webp", reduce(whole[..., k], small), 90)
    keys = lambda tiles: [f"{i}-{j}" for i, j in sorted(tiles)]
    info = dict(info, lon=sky.grid.lon0, size=HALF // small, tile=TILE, gutter=BORDER, coarse=COARSE, fine=FINE, planes=keys(coarse), tiles=keys(fine))
    (out / "info.json").write_text(json.dumps(info))
    size = sum(f.stat().st_size for f in out.iterdir()) / 1e6
    print(name, len(coarse), "coarse", len(fine), "fine", f"{size:.1f} MB {time.monotonic() - started:.0f} s", flush=True)


def reduce_planes(a, k):
    return np.dstack([reduce(a[..., c : c + 4], k) for c in range(0, a.shape[-1], 4)])


# ------------------------------------------------------------------ scans
def on_disk(count):
    """Tiles that hold some of the Earth."""
    edge = count / 2
    far = lambda i: max(abs(i + 0.5 - edge) - 0.5, 0)
    return {(i, j) for i in range(count) for j in range(count) if np.hypot(far(i), far(j)) < edge * 0.995}


def in_view(camera, lon0, aspect, margin):
    """Fine tiles that a photograph shows, with some room around it."""
    lat, lon, height, tilt, bearing, roll, lens = camera
    up = unit(lat, lon)
    a, b, t = np.radians([bearing, roll, tilt])
    east = np.array([-np.sin(np.radians(lon)), np.cos(np.radians(lon)), 0])
    north = np.cross(up, east)
    ahead, right = north * np.cos(a) + east * np.sin(a), east * np.cos(a) - north * np.sin(a)
    top = ahead * np.cos(t) + up * np.sin(t)
    axis = ahead * np.sin(t) - up * np.cos(t)
    right, top = right * np.cos(b) + top * np.sin(b), top * np.cos(b) - right * np.sin(b)
    x, y = np.meshgrid(np.linspace(-1, 1, 61), np.linspace(-1, 1, 61))
    half = 18 / lens * margin
    d = axis + right * (x * half)[..., None] + top * (y * half / aspect)[..., None]
    d /= np.linalg.norm(d, axis=-1, keepdims=True)
    eye = up * (1 + height / R)
    b = d @ eye
    q = b * b - (eye @ eye - 1)
    hit = eye + d * (-b - np.sqrt(np.maximum(q, 0)))[..., None]
    hit = hit[(q > 0) & (b < 0)]
    seen = hit @ unit(0, lon0) > 0.2
    u, v = project(hit[seen], lon0)
    cells = {(int(i), int(j)) for i, j in zip(u * FINE, v * FINE)}
    return {(i + x, j + y) for i, j in cells for x in (-1, 0, 1) for y in (-1, 0, 1)} & on_disk(FINE)


def rows_at():
    """Seconds after the start of a full disk scan at which each row is read."""
    north = (0.5 - (np.arange(FULL) + 0.5) / FULL) * PITCH * 35786023 / 500000
    return np.interp(10.5 - north, np.arange(len(SWATH)), SWATH)


def cirrus(name, mu=None):
    a = np.nan_to_num(scan(name))
    if mu is not None:
        # The reference scan has a high Sun and was used as measured.
        a = a * 0.85 / np.maximum(0.12, cv2.resize(mu, a.shape[::-1]))
    return np.sqrt(np.clip((a - 0.001) / 0.6, 0, 1))


def strands(native):
    """Direction of narrow features, as a double angle, at 2 km."""
    out = np.zeros((HALF, HALF, 2), "f")
    for start in range(0, HALF, TILE):
        a, b = max(0, start - 10), min(HALF, start + TILE + 10)
        axis = np.dstack(visible_orientation(np.float32(native[4 * a : 4 * b, :, 0])))
        out[start : start + TILE] = axis[start - a : start - a + TILE]
    return out


def light(a):
    return np.uint8(255 * np.sqrt(np.clip(np.nan_to_num(a), 0, 1)))


def heights(ice):
    return layer_heights(scan("HT") * 0.001, ice, np.nan_to_num(scan("Phase")))


def reference():
    """The GOES-18 disk of 10 March 2025, moved to the moment Sentinel-2C passed below."""
    disk.RAW = Path("data/globe/raw")
    grid = Grid(-137)
    gfs = fetch("20250310", "18", 2)
    native = np.load("data/globe/native.npy", mmap_mode="r")
    ice = cirrus("B04")
    low, high = heights(ice)
    everything = on_disk(COARSE)
    visible = [light(cv2.resize(np.nan_to_num(scan(k)), (KM1, KM1), interpolation=cv2.INTER_AREA)) for k in ("B02", "neighbor")]
    upper = [np.uint8(255 * cirrus(k)) for k in ("B04", "B04next")]
    below, above = winds(grid, gfs, "925", "250")
    flows = (
        motion(*visible, 10, below, everything, 14.0),
        motion(*upper, 10, above, everything, 3.0),
    )
    start = datetime(2025, 3, 10, 20, 20, tzinfo=timezone.utc)
    index = json.loads(Path("data/globe/public/passes/index.json").read_text())
    lats = [s["lat"] for s in index]
    seconds = [(datetime.fromisoformat(s["utc"]) - start).total_seconds() for s in index]
    # One orbit saw every window, so its time depends on latitude alone.
    when = np.clip(np.polyval(np.polyfit(lats, seconds, 1), grid.lat), 240, 750)
    ahead = np.float32((when - rows_at()[:, None]) / 600)
    short = np.sqrt(np.clip(cv2.resize(np.nan_to_num(scan("B05")), (HALF, HALF), interpolation=cv2.INTER_AREA), 0, 1))
    sky = Sky(grid, native, low, high, np.float32(ice), short, strands(native), flows, ahead)
    export(sky, MAIN, {"utc": "2025-03-10T20:28:00Z", "satellite": "GOES-18"}, everything, on_disk(FINE))


def photographs():
    """Camera and time of every photograph, from the scenes of the app."""
    import subprocess

    code = "import('./app/scenes.js').then(m=>console.log(JSON.stringify(m.scenes)))"
    text = subprocess.run(["node", "--input-type=module", "-e", code], capture_output=True, text=True, check=True).stdout
    return {str(s["id"]): s for s in json.loads(text) if s["id"]}


def moment(scene):
    """Time of a photograph, and the forecast for the nearest hour."""
    taken = datetime.fromisoformat(scene["utc"].replace("Z", "+00:00"))
    hour = (taken + timedelta(minutes=30)).replace(minute=0, second=0)
    lead = (hour.hour - 1) % 6 + 1
    cycle = hour - timedelta(hours=lead)
    return taken, fetch(cycle.strftime("%Y%m%d"), cycle.strftime("%H"), lead)


def cover_at_night(kelvin, skin, mask):
    return mask * (0.26 + 0.67 * np.clip((skin - kelvin - 2) / 65, 0, 1) ** 0.64)


def outline(red, mu, night):
    """The red band for the whole disk. Outside of the view it needs no finer statistics."""
    red = np.sqrt(np.clip(red / np.maximum(0.08, mu), 0, 1))
    thin = smooth(0.02, 0.09, mu)
    red = thin * red + (1 - thin) * (0.13 + night * 0.87)
    plain = np.dstack([red, red, np.full_like(red, 0.125), np.full_like(red, 0.5)])
    return cv2.resize(np.uint8(plain * 255), (SIDE, SIDE), interpolation=cv2.INTER_LINEAR)


def glint(up, lon0, sun):
    """Where a mirror-like sea can outshine cloud."""
    away = unit(0, lon0) * 6.61 - up
    away /= np.linalg.norm(away, axis=-1, keepdims=True)
    half = away + sun
    return np.float32(smooth(0.92, 0.985, np.sum(half * up, -1) / np.linalg.norm(half, axis=-1)) * (up @ sun > 0))


def at(a, side):
    return cv2.resize(a, (side, side), interpolation=cv2.INTER_AREA if side < len(a) else cv2.INTER_LINEAR)


def warmth(a):
    return np.uint8(np.clip((300 - np.nan_to_num(a, nan=300)) * 2.4, 0, 255))


def winds(grid, gfs, *levels):
    return [grid.carry(grid.sample(gfs["u" + p]), grid.sample(gfs["v" + p])) for p in levels]


def photograph(key, scene):
    bucket, lon0, first, second = GOES[key]
    disk.RAW = RAW / key
    grid = Grid(lon0)
    taken, gfs = moment(scene)
    start, later = [datetime.fromisoformat(t + "+00:00") for t in (first, second)]
    fine = in_view(scene["camera"], lon0, scene["aspect"], 1.35)
    coarse = {(i // 4, j // 4) for i, j in fine}
    ahead = np.float32(np.broadcast_to((((taken - start).total_seconds() - rows_at()) / 600)[:, None], (FULL, FULL)))

    maps = {name: scan(name) for name in [*[f"B{b:02}" for b in BANDS], *PRODUCTS.values(), "neighbor"]}
    maps["quality"] = np.isfinite(maps["HT"]).astype("f")
    maps["HT"], maps["TEMP"] = fill(maps["HT"], 1200) / 1000, fill(maps["TEMP"], 280)
    for a in maps.values():
        np.nan_to_num(a, copy=False)
    sun = sun_at(start + timedelta(seconds=300))
    maps["sun"] = mu = np.where(grid.valid, grid.up @ sun, 0).astype("f")
    # Trust the cloud mask in the glint of the Sun, as over land.
    maps["land"] = np.maximum(grid.sample(gfs["land"]), glint(grid.up, lon0, sun))
    skin = grid.sample(gfs["skin"])
    maps["night"] = cover_at_night(at(maps["B13"], FULL), skin, at(np.clip(maps["ACM"] / 3, 0, 1), FULL))
    native = outline(at(maps["B02"], HALF), at(mu, HALF), at(maps["night"], HALF))
    device = "cuda" if torch.cuda.is_available() else "cpu"
    net = load_model().to(device, memory_format=torch.channels_last)
    for i, j in fine:
        native[j * TILE : (j + 1) * TILE, i * TILE : (i + 1) * TILE] = disk.block(maps, net, i, j, device, dusk=(0.03, 0.1), floor=0.07)

    ice = cirrus("B04", mu)
    low, high = heights(ice)
    # Close to sunrise and sunset, cold tops show high cloud better than reflected light.
    emitted = (at(skin, HALF) - maps["B13"]) / np.maximum(12, 6.4 * high)
    cold = 0.9 * smooth(0.05, 0.95, emitted) * smooth(5.5, 8.5, maps["HT"]) * smooth(0.35, 0.12, at(mu, HALF))
    visible = [light(at(maps[k], KM1) / np.maximum(0.15, at(mu, KM1))) for k in ("B02", "neighbor")]
    minutes = (later - start).total_seconds() / 60
    below, above = winds(grid, gfs, "925", "250")
    flows = (
        motion(*visible, minutes, below, coarse, 14.0),
        motion(*[warmth(scan(k)) for k in ("B13", "B13next")], minutes, above, coarse, 3.0),
    )
    short = np.sqrt(np.clip(at(maps["B05"], HALF) / np.maximum(0.15, at(mu, HALF)), 0, 1))
    sky = Sky(grid, native, low, high, np.float32(ice), short, strands(native), flows, ahead, np.float32(cold))
    names = {"noaa-goes18": "GOES-18", "noaa-goes16": "GOES-16", "noaa-goes19": "GOES-19"}
    export(sky, key, {"utc": scene["utc"], "satellite": names[bucket]}, coarse, fine)


# ------------------------------------------------------------------ Himawari
def segment(path):
    """One of ten strips of a Himawari Standard Data file: values, first line, grid."""
    raw = bz2.decompress(path.read_bytes())
    blocks, p = {}, 0
    while len(blocks) < 11:
        number, length = struct.unpack_from("<BH", raw, p)
        blocks[number] = p + 3
        p += length
    cols, lines = struct.unpack_from("<HH", raw, blocks[2] + 2)
    lon, cfac, lfac, coff, loff = struct.unpack_from("<dIIff", raw, blocks[3])
    band, _, _, bad, outside, gain, offset = struct.unpack_from("<HdHHHdd", raw, blocks[5])
    more = struct.unpack_from("<6d", raw, blocks[5] + 32)
    first = struct.unpack_from("<BBH", raw, blocks[7])[2]
    count = np.frombuffer(raw, "<u2", cols * lines, len(raw) - 2 * cols * lines).reshape(lines, cols)
    value = np.float32(count * gain + offset)
    if band < 7:
        value *= more[0]
    else:
        wave = struct.unpack_from("<d", raw, blocks[5] + 2)[0] * 1e-6
        h, k, c = 6.62607015e-34, 1.380649e-23, 299792458.0
        t = h * c / (k * wave) / np.log1p(2 * h * c * c / (wave**5 * np.maximum(value, 1e-3) * 1e6))
        value = np.float32(more[0] + more[1] * t + more[2] * t * t)
    value[(count == bad) | (count == outside)] = np.nan
    return value, first, (lon, cfac, lfac, coff, loff)


def himawari(folder, name, side):
    """One band, moved onto the same kind of fixed grid that GOES uses."""
    with ThreadPoolExecutor(5) as pool:
        parts = sorted(pool.map(segment, sorted(folder.glob(name + "-*.bz2"))), key=lambda p: p[1])
    a = np.vstack([p[0] for p in parts])
    lon, cfac, lfac, coff, loff = parts[0][2]
    out = np.empty((side, side), "f")
    axis = ((np.arange(side) + 0.5) / side - 0.5) * PITCH
    for top in range(0, side, 1356):
        # The two instruments sweep about different axes.
        x, y = np.meshgrid(axis, -axis[top : top + 1356])
        ray = np.stack([np.cos(y) * np.cos(x), np.sin(x), np.sin(y) * np.cos(x)])
        u = np.degrees(np.arctan2(ray[1], ray[0])) * cfac / 65536 + coff - 1
        v = -np.degrees(np.arcsin(ray[2])) * lfac / 65536 + loff - 1
        out[top : top + 1356] = cv2.remap(a, np.float32(u), np.float32(v), cv2.INTER_LINEAR, borderValue=np.nan)
    return out, lon


def spread_of(red):
    """Contrast within a pixel from its surroundings, for a satellite without the learned bands."""
    around = np.sqrt(np.maximum(0, blur(red * red, 1.6) - blur(red, 1.6) ** 2))
    return np.clip(0.012 + 0.62 * around + 0.045 * smooth(0.17, 0.32, red) * smooth(0.75, 0.45, red), 0, 0.2)


def airlight(red, mu, mask, grid, lon0):
    """Reflectance that the air adds over clear sea. It grows toward the edge of day and the limb."""
    size = 2712
    small = [cv2.resize(np.float32(a), (size, size), interpolation=cv2.INTER_AREA) for a in (red, mu, mask)]
    up = np.stack([cv2.resize(np.float32(grid.up[..., k]), (size, size), interpolation=cv2.INTER_AREA) for k in range(3)], -1)
    station = 6.61 * np.float32([np.cos(np.radians(lon0)), np.sin(np.radians(lon0)), 0])
    ray = station - up
    view = np.maximum(0.15, (up * ray).sum(-1) / np.linalg.norm(ray, axis=-1))
    seen = blur(small[0], 0.8) / np.maximum(0.05, small[1])
    seen[(small[2] > 0.5) | (small[1] < 0.03) | ~np.isfinite(seen)] = 1
    dark = cv2.erode(seen, np.ones((45, 45), np.uint8))
    bound = 0.05 / (np.maximum(0.05, small[1]) * view)
    return np.maximum(0, blur(np.minimum(dark, bound), 14) - 0.022)


def far_east(key, scene):
    first, second = [datetime.fromisoformat(t + "+00:00") for t in HIMAWARI[key]]
    folder = RAW / key
    taken, gfs = moment(scene)
    red, lon0 = himawari(folder, "B03", SIDE)
    kelvin, later = himawari(folder, "B13", HALF)[0], himawari(folder, "B13next", HALF)[0]
    split = kelvin - himawari(folder, "B15", HALF)[0]
    short = himawari(folder, "B05", HALF)[0]
    grid = Grid(lon0)
    sun = sun_at(first + timedelta(seconds=300))
    mu = np.where(grid.valid, grid.up @ sun, 0).astype("f")
    skin = at(grid.sample(gfs["skin"]), HALF)
    for a, v in ((red, 0), (kelvin, 285), (later, 285), (split, 0), (short, 0)):
        np.nan_to_num(a, copy=False, nan=v)
    fine = in_view(scene["camera"], lon0, scene["aspect"], 1.35)
    coarse = {(i // 4, j // 4) for i, j in fine}
    ahead = np.full((FULL, FULL), 0, "f") + np.float32(((taken - first).total_seconds() / 600 - np.arange(FULL) / FULL)[:, None])
    # Without the height product, the temperature of the top gives its height.
    deficit = np.maximum(0, skin - kelvin)
    top = np.clip(deficit / 6.4, 0, 17)
    alpha = np.clip(np.maximum(smooth(18, 55, deficit), smooth(1.6, 4.5, split) * smooth(5, 22, deficit)), 0, 0.97)
    icy = smooth(4.5, 7.5, top) + smooth(2.2, 4.5, split) * (deficit > 8)
    high = np.where(icy > 0.3, np.maximum(top, 8.5), np.nan)
    ones = np.isfinite(high).astype("f")
    high = (blur(np.nan_to_num(high) * ones, 5) + 0.05 * 10) / (blur(ones, 5) + 0.05)
    flat = (deficit < 16).astype("f")
    low = np.clip((blur(np.clip(deficit / 7, 0.5, 3) * flat, 3) + 0.07 * 1.4) / (blur(flat, 3) + 0.07), 0.6, 3)
    mask = smooth(2.5, 9, deficit)
    night = cover_at_night(at(kelvin, FULL), at(skin, FULL), at(mask, FULL))
    veil = airlight(red, mu, mask, grid, lon0)
    native = outline(at(red, HALF), at(mu, HALF), at(night, HALF))
    land = np.maximum(grid.sample(gfs["land"]), glint(grid.up, lon0, sun))
    for i, j in fine:
        r, c = slice(max(0, j * TILE - 12), min(SIDE, (j + 1) * TILE + 12)), slice(max(0, i * TILE - 12), min(SIDE, (i + 1) * TILE + 12))
        uv = np.float32(np.stack(np.meshgrid((np.arange(c.start, c.stop) + 0.5) / SIDE, (np.arange(r.start, r.stop) + 0.5) / SIDE), -1))
        lit, ground, covered = pick(mu, uv), pick(land, uv), pick(mask, uv)
        y = np.sqrt(np.clip(red[r, c] / np.maximum(0.05, lit) - pick(veil, uv), 0.015, 1))
        y += ground * (0.13 + np.maximum(y - 0.22, 0) * (0.14 + 0.95 * covered) - y)
        day = smooth(0.015, 0.07, lit)
        y = day * y + (1 - day) * (0.13 + 0.87 * pick(night, uv))
        s = day * spread_of(y) + (1 - day) * 0.038
        a, b = j * TILE - r.start, i * TILE - c.start
        native[j * TILE : (j + 1) * TILE, i * TILE : (i + 1) * TILE] = disk.pack(y, y, s * 5, np.full_like(y, 0.53))[a : a + TILE, b : b + TILE]
    below, above = winds(grid, gfs, "925", "250")
    pair = warmth(kelvin), warmth(later)
    flows = motion(*pair, 10, below, coarse, 40.0), motion(*pair, 10, above, coarse, 3.0)
    none = np.zeros((HALF, HALF), "f")
    sky = Sky(grid, native, np.float32(low), np.float32(high), none, np.sqrt(np.clip(short, 0, 1)), strands(native), flows, ahead, np.float32(alpha))
    export(sky, key, {"utc": scene["utc"], "satellite": "Himawari-9"}, coarse, fine)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--only", nargs="*", default=[MAIN, *GOES, *HIMAWARI], help="the reference disk, or photograph numbers")
    names = p.parse_args().only
    cv2.setNumThreads(2)
    torch.set_num_threads(4)
    PUBLIC.mkdir(parents=True, exist_ok=True)
    try:
        LINK.symlink_to(Path("..") / PUBLIC, target_is_directory=True)
    except FileExistsError:
        pass
    # The learned texture of synthesis.py, without loss.
    texture = np.fromfile("app/cloud-lab/samples/detail.bin", "uint8").reshape(1024, 1024, 4)
    Image.fromarray(texture, "RGBA").save(PUBLIC / "detail.png", optimize=True)
    scenes = photographs()
    for name in names:
        reference() if name == MAIN else (photograph if name in GOES else far_east)(name, scenes[name])
