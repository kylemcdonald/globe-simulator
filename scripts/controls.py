"""Build the cloud control maps shared by every view.

Each map stores four numbers per place, never a picture of a cloud:
  R cover   fraction of the area under low and rising cloud
  G height  cloud-top altitude the air can support, 0-16 km
  B ice     amount of cirrus and anvil ice
  A sheet   0 for separate cumulus cells, 1 for a continuous layer (stored in 64-255)
The world map covers the globe. Patches refine it around the photographed scenes and
along the descent, and fade back into it at their edges, so there is one Earth.
"""

import argparse
import json
import math
from concurrent.futures import ProcessPoolExecutor
from multiprocessing import get_context
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

R = 6371.0
SIZE = 1024
OUT = Path("app/controls")
WEATHER = Path("data/weather")
rad = math.pi / 180


def smooth(x, a, b):
    v = np.clip((x - a) / (b - a), 0, 1)
    return v * v * (3 - 2 * v)


def blur(a, s):
    return cv2.GaussianBlur(np.float32(a), (0, 0), s)


def wrapped(a, s):
    """Blur an equirectangular map across the date line."""
    p = int(3 * s) + 1
    return blur(np.hstack([a[:, -p:], a, a[:, :p]]), s)[:, p:-p]


def unit(lat, lon):
    lat, lon = np.multiply(lat, rad), np.multiply(lon, rad)
    return np.stack([np.cos(lat) * np.sin(lon), np.sin(lat), np.cos(lat) * np.cos(lon)], -1)


def basis(lat, lon, heading=0):
    """Rows: right, up and ahead at a place, matching frame() in app/earth.js."""
    up, east, north = unit(lat, lon), unit(0, lon + 90), unit(lat + 90, lon)
    c, s = math.cos(heading * rad), math.sin(heading * rad)
    return np.stack([east * c - north * s, up, north * c + east * s])


def grid(lat, lon, size, heading=0):
    """Unit normals of a stereographic patch. Rows run from ahead to behind."""
    a = ((np.arange(SIZE) + 0.5) / SIZE - 0.5) * size
    x, z = np.meshgrid(a, -a)
    k = (x * x + z * z) / (4 * R * R)
    local = np.stack([x / R, 1 - k, z / R], -1) / (1 + k)[..., None]
    return local @ basis(lat, lon, heading)


def lookup(world, n):
    h, w = world.shape[:2]
    u = (np.arctan2(n[..., 0], n[..., 2]) / (2 * math.pi) + 0.5) * w - 0.5
    v = (0.5 - np.arcsin(np.clip(n[..., 1], -1, 1)) / math.pi) * h - 0.5
    return cv2.remap(world, np.float32(u), np.float32(v), cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)


def save(name, layers, quality=92):
    a = np.clip(np.float32(layers), 0, 1)
    a[..., 3] = 0.25 + 0.75 * a[..., 3]
    path = OUT / f"{name}.webp"
    Image.fromarray(np.uint8(a * 255 + 0.5), "RGBA").save(path, quality=quality, method=4, exact=True)
    print(path, path.stat().st_size, "mean", np.round(a.mean((0, 1)), 3))


def world():
    """Separate one satellite composite into low cloud, deep cloud and ice."""
    source = cv2.imread("data/cache/8k_earth_clouds.jpg", 0)
    full = np.float32(source) / 255
    h, w = full.shape
    lat = (0.5 - (np.arange(h) + 0.5) / h) * 180
    # The composite converges to a star at each pole. Even it out along longitude.
    for i in np.where(abs(lat) > 78)[0]:
        s = min(w / 3, 5 / max(0.004, math.cos(lat[i] * rad)))
        full[i] = wrapped(full[i : i + 1], s)[0]
    for pole in (slice(0, h // 14), slice(-h // 14, None)):
        near = smooth(abs(lat[pole]), 80, 88)[:, None]
        full[pole] = full[pole] * (1 - near) + near * (0.62 * full[pole].mean() + 0.38 * wrapped(full[pole], 9))
    half = cv2.resize(full, (w // 2, h // 2), interpolation=cv2.INTER_AREA)
    y = np.broadcast_to(lat[::2, None], half.shape)
    # Texture tells broken convection from smooth ice and stratus.
    local, broad = wrapped(half, 2.2), wrapped(half, 14)
    rough = np.sqrt(np.maximum(0, wrapped(np.square(half - local), 7))) / (0.05 + broad)
    calm = 1 - smooth(rough, 0.05, 0.19)
    tropics = np.exp(-np.square(y / 21))
    storm = smooth(np.abs(y), 26, 48)
    thick = smooth(wrapped(half, 5), 0.42, 0.86)
    ice = smooth(local, 0.06, 0.62) * (0.25 + 0.75 * calm) * (0.35 + 0.5 * storm + 0.5 * tropics * thick)
    height = 1.7 + 2.6 * thick * storm + 8.5 * tropics * thick * smooth(broad, 0.2, 0.55)
    height += 1.1 * smooth(rough, 0.12, 0.3)
    sheet = calm * smooth(local, 0.12, 0.6) * (1 - 0.7 * tropics) + 0.35 * storm
    wide = cv2.resize(ice, (w, h), interpolation=cv2.INTER_LINEAR)
    cover = np.clip(full, 0, 1) ** 0.85 * (1 - 0.5 * wide)
    OUT.mkdir(exist_ok=True)
    # Keep only amounts over tens of kilometers. The clouds themselves, and every shape
    # smaller than that, come from the generator, from orbit as well as up close.
    cover = cv2.resize(wrapped(cover, 2.4), (w // 2, h // 2), interpolation=cv2.INTER_AREA)
    path = OUT / "cover.jpg"
    Image.fromarray(np.uint8(np.clip(cover, 0, 1) * 255 + 0.5)).save(path, quality=90)
    kind = np.uint8(np.clip(np.dstack([ice, height / 16, sheet]), 0, 1) * 255 + 0.5)
    Image.fromarray(kind).save(OUT / "kind.webp", quality=88, method=6)
    print(path, path.stat().st_size, (OUT / "kind.webp").stat().st_size)
    return np.dstack([cover, height / 16, ice, sheet])


# Patch center, width in km, share of ice in the cloud the photograph shows, sheet share.
PHOTOS = {
    617674: (1900, 0.30, 0.10),
    1000000: (1150, 0.45, 0.05),
    862232: (330, 0.10, 0.00),
    862085: (2100, 0.8, 0.45),
    742575: (2000, 0.18, 0.05),
    838362: (2200, 0.40, 0.45),
    769023: (2400, 0.4, 0.1),
    421839: (420, 0.05, 0.00),
    420661: (1700, 0.80, 0.35),
    394498: (520, 0.45, 0.00),
    394484: (1700, 0.85, 0.6),
    145182: (2000, 0.75, 0.6),
}


def pose(camera):
    lat, lon, height, tilt, az, roll, _ = camera

    def turn(a, b, t):
        return a * math.cos(t * rad) + b * math.sin(t * rad)

    n, e, north = unit(lat, lon), unit(0, lon + 90), unit(lat + 90, lon)
    heading, right = turn(north, e, az), turn(e, north, -az)
    top = turn(heading, n, tilt)
    axes = np.stack([turn(right, top, roll), turn(top, right, -roll), turn(n, heading, 180 - tilt)])
    return n * (R + height), axes


def photo(scene, base):
    """Project the scalar estimates of one photograph onto the globe."""
    frame = scene["id"]
    size, icy, sheeted = PHOTOS[frame]
    field = np.float32(Image.open(WEATHER / f"{frame}.png")) / 255
    h, w = field.shape[:2]
    eye, axes = pose(scene["camera"])
    below, depth, tower, _ = scene["weather"]
    shell = R + 1.6

    def ray(x, y):
        lens = scene["camera"][6]
        d = np.array([x * 36 / lens, y * 36 / lens / scene["aspect"], 1]) @ axes
        d /= np.linalg.norm(d)
        b = d @ eye
        q = b * b - eye @ eye + shell * shell
        return None if q < 0 else (eye + d * (-b - math.sqrt(q))) / shell

    # Center the patch on the part of the frame closest to the camera.
    spots = [p for y in np.linspace(-0.5, 0.5, 11) for x in np.linspace(-0.5, 0.5, 11) if (p := ray(x, y)) is not None]
    near = eye / np.linalg.norm(eye)
    spots.sort(key=lambda p: -p @ near)
    spots = [p for p in spots if np.arccos(np.clip(p @ spots[0], -1, 1)) * R < size * 0.92]
    c = np.mean(spots, 0)
    c /= np.linalg.norm(c)
    lat, lon = math.asin(c[1]) / rad, math.atan2(c[0], c[2]) / rad
    n = grid(lat, lon, size)
    path = n * shell - eye
    v = path @ axes.T
    lens = scene["camera"][6]
    u = 0.5 + v[..., 0] / np.maximum(v[..., 2], 1) * lens / 36
    t = 0.5 - v[..., 1] / np.maximum(v[..., 2], 1) * lens / 36 * scene["aspect"]
    # Ice is the smooth part of the observed cloud, cumulus the part with sharp structure.
    cover, _, cells = np.moveaxis(field, -1, 0)
    soft = blur(cover, 5)
    rough = np.sqrt(np.maximum(0, blur(np.square(cover - blur(cover, 2.5)), 6))) / (0.06 + soft)
    calm = 1 - smooth(rough, 0.10, 0.34)
    ice = np.clip(blur(cover, 1.5) * (0.6 + 0.5 * calm) * icy * 1.9, 0, 0.95)
    low = cover**0.62 * (1 - icy * (0.1 + 0.75 * calm))
    height = 0.75 + 0.55 * depth + (0.35 + 0.65 * smooth(cells, 0.35, 0.95)) * (0.25 * depth + 0.72 * tower) * smooth(cells, 0.1, 0.9)
    sheet = np.clip(sheeted * (0.6 + 0.5 * calm), 0, 1)
    if frame == 394498:
        # Veils of cirrus stream over the islands, outside of the cloud mask.
        ice = np.maximum(ice, 0.9 * field[..., 1])
    if frame == 617674:
        ice = np.maximum(ice, 0.85 * smooth(cells, 0.62, 0.98) * smooth(soft, 0.3, 0.6))
    layers = np.dstack([low, height / 16, ice, sheet])
    # Prefilter for the resolution of the patch, which is coarser than the near field.
    layers = np.dstack([blur(layers[..., i], 0.9) for i in range(4)])
    seen = cv2.remap(layers, np.float32(u * w - 0.5), np.float32(t * h - 0.5), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT_101)
    facing = -np.sum(n * path, -1) / np.linalg.norm(path, axis=-1)
    # A ragged, gradual edge hides the outline of the frame in the weather.
    rng = np.random.default_rng(frame)
    ragged = sum(blur(rng.standard_normal((SIZE, SIZE)), s) * s for s in (8, 20, 45))
    margin = np.minimum(np.minimum(u, 1 - u), np.minimum(t, 1 - t)) + 0.075 * ragged / ragged.std()
    weight = smooth(margin, -0.22, 0.07) * smooth(facing, 0.015, 0.10) * (v[..., 2] > 1)
    outer = lookup(base, n)
    # Around the frame, ease the global weather toward the observed amounts.
    mean = (seen * weight[..., None]).sum((0, 1)) / weight.sum()
    ring = blur(np.float32(weight), 60)[..., None] * 1.3
    level = outer.mean((0, 1))
    outer = outer * (1 + np.clip(ring, 0, 1) * (np.clip(mean / np.maximum(level, 0.02), 0.3, 1.6) - 1))
    save(frame, outer + (seen - outer) * weight[..., None])
    return dict(name=str(frame), lat=round(lat, 4), lon=round(lon, 4), size=size, heading=0, towers=1)


def sunrise(base):
    """Banks of cloud at the limb of the Namibian sunrise, too dark in the photograph to measure."""
    lat, lon, size = -29.2, 36.6, 2600
    n = grid(lat, lon, size)
    rng = np.random.default_rng(487315)
    bank = sum(blur(rng.standard_normal((SIZE, SIZE)), s) * s for s in (5, 13, 30))
    bank = smooth(bank / bank.std(), -0.5, 1.3)
    fine = sum(blur(rng.standard_normal((SIZE, SIZE)), s) * s for s in (3, 9))
    fine = smooth(fine / fine.std(), -0.8, 1.2)
    layers = np.dstack([0.75 * bank * fine, (1.5 + 5.5 * bank) / 16, 0.9 * bank, 0.5 * bank])
    x = np.abs((np.arange(SIZE) + 0.5) / SIZE - 0.5)
    weight = 1 - smooth(np.hypot(*np.meshgrid(x, x)), 0.32, 0.49)
    outer = lookup(base, n)
    save("487315", outer + (layers - outer) * weight[..., None])
    return dict(name="487315", lat=lat, lon=lon, size=size, heading=0, towers=1)


# The flight ends at a sandbar placed near Caroline Island in the central Pacific.
DESCENT = dict(lat=-9.4, lon=-151.6, heading=251)

# Along and across the track in km: x, z, radius, top, anvil radius. Triangulated from the
# reference flight between 8 and 17 seconds.
TOWERS = [
    [-6.3, -30.4, 2.9, 11, 0], [-3.8, -29.4, 1.8, 9.2, 0], [-4.6, -29.4, 1.8, 6.6, 0], [-2.2, -29.4, 1.2, 4.3, 0], [-0.9, -29.2, 0.9, 2.9, 0],
    [9.6, -33, 4, 10.3, 0], [7.6, -35, 2.2, 8.2, 0], [5.4, -36.6, 1.7, 5.6, 0], [12.8, -35.5, 2.6, 6.2, 0], [17.5, -32, 3.4, 9.6, 0],
    [41, -24, 6.4, 11.8, 12], [33, -20, 5, 9.4, 0], [30, -28, 3.4, 6.4, 0],
    [3.1, -13, 1.35, 6.4, 0], [7.9, -13, 1.9, 6.8, 0], [4.9, -13.5, 0.95, 4.5, 0], [11.2, -13, 2, 6.5, 0], [6.1, -12.8, 1.3, 4.9, 0], [3.7, -14.5, 0.8, 2.9, 0],
    [-46, -64, 3.2, 10.4, 6.5], [-42, -61, 3, 7.5, 0], [-42, -167, 4.2, 10.4, 7.5], [-33, -174, 3.6, 8.2, 0], [-28, -180, 2.6, 6.2, 0],
    [50, -234, 3, 5.6, 0], [44, -228, 2.6, 5, 0], [57, -230, 2.8, 5.2, 0], [40, -215, 2.4, 4.6, 0], [34, -205, 2.2, 4.2, 0], [28, -196, 2, 4, 0], [62, -222, 2.4, 4.6, 0], [-13, -200, 2.5, 6, 0], [-7, -205, 2.2, 5.4, 0], [-18, -206, 2, 5, 0],
    [6, -217, 2.8, 4.4, 0], [14, -222, 3, 5, 0], [-28, -215, 3, 4.6, 0], [-2, -219, 2.6, 3.8, 0], [22, -214, 2.6, 4, 0], [-38, -224, 3.4, 5.2, 0], [-50, -222, 3, 4.6, 0], [70, -226, 3, 4.6, 0],
    [-10.5, -176, 2.5, 7.4, 0], [-8, -171, 1.6, 5.6, 0], [-20, -157, 1.1, 4.1, 0], [-14.6, -157, 1, 4, 0],
    [20, -40, 3.6, 7.4, 0], [26, -47, 3.2, 6.6, 0], [15, -36, 2.6, 6.6, 0], [55, -85, 5, 7.5, 0], [70, -95, 4.6, 7, 0], [88, -100, 5.4, 7.2, 0], [-59, 30, 3.6, 7, 0], [-52, 88, 6, 9.4, 11], [-42, 92, 4, 7.6, 0], [-135, 95, 8, 9.4, 12], [62, 110, 7, 9.2, 13],
    [-25.5, 35, 2.6, 5.4, 0], [-21, 33, 2.4, 5.9, 0], [-10.2, 36, 2.1, 8.4, 0], [-12.6, 35, 1.8, 6.8, 0], [-7.3, 35, 2, 6.6, 0],
    [7.9, 34.5, 1.9, 9.3, 0], [9.6, 34, 1.7, 6.6, 0], [12, 34, 1.9, 4.2, 0], [22.4, 29, 2.2, 6.6, 0], [26, 30, 2.6, 5.6, 0], [20, 28, 1.6, 6, 0],
]
# Shallow cumulus: x, z, half width, half length, cover, top.
FIELDS = [
    [4, -45, 17, 10, 0.62, 2.5], [-13, -41, 9, 6, 0.55, 2.3], [3, -118, 22, 22, 0.42, 1.9], [44, -135, 28, 12, 0.45, 1.9], [22, -70, 14, 14, 0.35, 1.8], [-4, -66, 9, 12, 0.42, 1.6],
    [4.5, -15, 4.5, 2.2, 0.7, 1.7], [-2.2, -15.6, 3.4, 1.3, 0.8, 2.2], [9, -22, 7, 3, 0.4, 1.7], [0, 38, 34, 5, 0.5, 2.6], [-12, -238, 26, 13, 0.85, 4.8], [20, -235, 30, 15, 0.85, 4.2], [-60, -250, 26, 20, 0.8, 4.8], [-20, 190, 200, 110, 0.3, 3.4], [0, 95, 110, 45, 0.25, 2.6],
]


def descent(base):
    lat, lon, heading = DESCENT.values()
    n = grid(lat, lon, 2800, heading)
    local = n @ basis(lat, lon, heading).T
    # The coverage estimate from the reference uses arc lengths along and across the track.
    x, z = R * np.arcsin(local[..., 0]), R * np.arctan2(local[..., 2], local[..., 1])
    seen = np.float32(cv2.imread("scripts/descent-cover.png", 0)) / 255
    h, w = seen.shape
    u, v = (x + 900) / 1800, (537 - z) / 2300
    at = lambda a: cv2.remap(a, np.float32(u * w - 0.5), np.float32(v * h - 0.5), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    cover, wide = at(seen), at(blur(seen, 2.2))
    # Grazing rows of the reference stretch into streaks. Keep only their amounts.
    graze = smooth(z, -330, -60)
    broken = np.clip(at(blur(seen, 7)), 0, 1)
    cover, wide = cover + (broken - cover) * graze, wide + (broken - wide) * graze
    weight = smooth(np.minimum(np.minimum(u, 1 - u), np.minimum(v, 1 - v)), 0.0, 0.10)
    deep = smooth(wide, 0.2, 0.62)
    far = np.dstack([np.clip(cover * 1.02, 0, 1), (1.7 + 7.2 * deep) / 16, 0.62 * smooth(wide, 0.16, 0.75), 0 * wide])
    outer = lookup(base, n)
    # The approach is described by the finer patch below. Keep the water around it open.
    rng = np.random.default_rng(31)
    ragged = sum(blur(rng.standard_normal((SIZE, SIZE)), s) * s for s in (5, 12, 26))
    clear = 0.25 + 0.75 * smooth(np.hypot(x / 1.15, z + 60) + 45 * ragged / ragged.std(), 40, 340)
    far[..., 0] *= clear
    far[..., 2] *= 0.25 + 0.75 * clear
    far = outer + (far - outer) * weight[..., None]
    save("descent", far)

    size = 580
    b = ((np.arange(SIZE) + 0.5) / SIZE - 0.5) * size
    x, z = np.meshgrid(b, -b)
    z = z - 60
    # Chart offsets are small here, so the patch is centered 60 km behind the end.
    rng = np.random.default_rng(72)
    ragged = sum(blur(rng.standard_normal((SIZE, SIZE)), s) * s * w_ for s, w_ in [(1.5, 0.5), (3.5, 0.8), (9, 1)])
    ragged /= ragged.std()
    cover, height, ice = np.zeros_like(x), np.full_like(x, 1.5), np.zeros_like(x)
    for cx, cz, rx, rz, amount, top in FIELDS:
        d = np.hypot((x - cx) / rx, (z - cz) / rz) + 0.13 * ragged
        inside = 1 - smooth(d, 0.72, 1.08)
        cover = np.maximum(cover, amount * inside * (0.72 + 0.28 * ragged))
        height = np.maximum(height, 1.5 + (top - 1.5) * inside)
    for cx, cz, r, top, anvil in TOWERS:
        d = np.hypot(x - cx, z - cz) / r
        q = d + 0.10 * ragged
        body = 1 - smooth(q, 0.95, 1.55)
        cover = np.maximum(cover, body)
        height = np.maximum(height, 0.75 + (top - 0.75) * np.clip(1 - np.square(d / 1.62), 0, 1) ** 0.8)
        if anvil:
            e = np.hypot((x - cx - 0.3 * anvil) / 1.25, (z - cz) / 0.8) / anvil + 0.12 * ragged
            ice = np.maximum(ice, 0.95 * (1 - smooth(e, 0.45, 1.15)))
    m = basis(lat, lon, heading)
    c = np.array([0, math.cos(-60 / R), math.sin(-60 / R)]) @ m
    clat, clon = math.asin(c[1]) / rad, math.atan2(c[0], c[2]) / rad
    # Heading of the track at the new center.
    ahead = np.array([0, -math.sin(-60 / R), math.cos(-60 / R)]) @ m
    turn = math.atan2(ahead @ unit(0, clon + 90), ahead @ unit(clat + 90, clon)) / rad
    patch = grid(clat, clon, size, turn)
    p = patch @ basis(lat, lon, heading).T
    around = grid_sample(far, p, 2800)
    away = np.hypot(x / 1.1, z + 60) + 12 * ragged
    weight = 1 - smooth(away, 205, 268)
    near = np.dstack([np.clip(cover, 0, 1), height / 16, ice, 0 * ice])
    # Let the regional weather in gradually, so no edge shows from orbit.
    share = smooth(away, 60, 230)[..., None]
    near = np.maximum(near, around * share * [0.9, 1, 0.8, 1])
    save("approach", around + (near - around) * weight[..., None], 96)
    return [
        dict(name="descent", lat=lat, lon=lon, size=2800, heading=heading, towers=1),
        dict(name="approach", lat=round(clat, 6), lon=round(clon, 6), size=size, heading=round(turn, 5), towers=0),
    ]


def grid_sample(a, local, size):
    m = 2 * R * local[..., [0, 2]] / (1 + local[..., 1:2])
    u, v = m[..., 0] / size + 0.5, 0.5 - m[..., 1] / size
    return cv2.remap(np.float32(a), np.float32(u * SIZE - 0.5), np.float32(v * SIZE - 0.5), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def scenes():
    """Read the calibrated cameras from the application."""
    import subprocess

    code = "import('./app/scenes.js').then(m=>console.log(JSON.stringify(m.scenes)))"
    return json.loads(subprocess.check_output(["node", "--input-type=module", "-e", code]))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--only", nargs="+", help="Rebuild these patches and keep the world map")
    args = p.parse_args()
    cache = WEATHER / "world.npy"
    if not args.only or not cache.exists():
        np.save(cache, np.float32(world()))
    todo = [s for s in scenes() if s["id"] in PHOTOS and (not args.only or str(s["id"]) in args.only)]
    with ProcessPoolExecutor(5, get_context("spawn"), initializer=load, initargs=(cache,)) as pool:
        jobs = [pool.submit(photo_job, s) for s in todo]
        if not args.only or "487315" in args.only:
            jobs.append(pool.submit(sunrise_job))
        if not args.only or "descent" in args.only:
            jobs.append(pool.submit(descent_job))
        fresh = [p for job in jobs for p in job.result()]
    path = OUT / "patches.json"
    old = json.loads(path.read_text()) if args.only else []
    names = [str(i) for i in PHOTOS] + ["487315", "descent", "approach"]
    found = {p["name"]: p for p in old + fresh}
    path.write_text(json.dumps([found[n] for n in names if n in found], indent=1) + "\n")


def load(cache):
    global BASE
    BASE = np.load(cache, mmap_mode="r")
    cv2.setNumThreads(4)


def photo_job(scene):
    return [photo(scene, np.asarray(BASE))]


def sunrise_job():
    return [sunrise(np.asarray(BASE))]


def descent_job():
    return descent(np.asarray(BASE))


if __name__ == "__main__":
    main()
