"""Check the orbital fit against independent Sentinel-2 geography and the planet limb.
Run from the project root. Output is diagnostic, it does not overwrite artistic edits.
"""

import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from scipy.optimize import least_squares
from skyfield.api import EarthSatellite, load, wgs84
from terrain import regions

R = 6371.0
ORBITS = json.load(open(Path(__file__).with_name("orbit.json")))
TS = load.timescale()
# Regional texture, approximate offset from EXIF, tilt, bearing, roll.
LANDMARKS = {
    862232: ("river", -22, 46, 62, -143),
    421839: ("hawaii", 1, 11, -59, -152),
    394498: ("falcon", -25, 17, 177, -90),
    1000000: ("cuba", -23, 37, 202, -149),
}
LIMB = [145182, 394484, 420661, 617674, 742575, 769023, 838362, 862085]


def track(frame):
    o = ORBITS[str(frame)]
    sat = EarthSatellite(o["line1"], o["line2"], ts=TS)
    utc = TS.from_datetime(datetime.fromtimestamp(o["requested_timestamp"], timezone.utc))
    sec = np.arange(-60, 61)
    pos = wgs84.geographic_position_of(sat.at(utc + sec / 86400.0))

    def at(offset):
        return [
            np.interp(offset, sec, c)
            for c in (pos.latitude.degrees, pos.longitude.degrees, pos.elevation.km)
        ]

    return at


def unit(lat, lon):
    a, b = np.radians([lat, lon])
    return np.stack([np.cos(a) * np.sin(b), np.sin(a), np.cos(a) * np.cos(b)], axis=-1)


def basis(lat, lon, tilt, az, roll):
    up = unit(lat, lon)
    east = unit(0, lon + 90)
    north = np.cross(up, east)
    t, a, r = np.radians([tilt, az, roll])
    horizontal = east * np.sin(a) + north * np.cos(a)
    right = east * np.cos(a) - north * np.sin(a)
    top = horizontal * np.cos(t) + up * np.sin(t)
    look = horizontal * np.sin(t) - up * np.cos(t)
    return np.array(
        [right * np.cos(r) + top * np.sin(r), top * np.cos(r) - right * np.sin(r), look]
    )


def project(xyz, lat, lon, alt, tilt, az, roll, focal, h):
    rel = xyz - unit(lat, lon) * (R + alt)
    p = rel @ basis(lat, lon, tilt, az, roll).T
    return np.array([300, h / 2]) + p[:, :2] / p[:, 2:] * focal * 600 / 36 * np.array([1, -1])


def local_contrast(b):
    b = cv2.cvtColor(b, cv2.COLOR_BGR2GRAY)
    b = cv2.createCLAHE(5.0, (24, 24)).apply(b).astype("float32")
    high = b - cv2.GaussianBlur(b, (0, 0), 8)
    return np.clip(
        high / (cv2.GaussianBlur(high**2, (0, 0), 10) ** 0.5 + 3) * 45 + 127, 0, 255
    ).astype("uint8")


def match(name, b):
    # RootSIFT on contrast-normalized intensity. Reject clouds and bad matches
    # with a robust planar approximation before fitting curved geometry.
    cv2.setRNGSeed(0)
    a = cv2.imread(f"app/assets/{name}.webp")
    ah, aw = a.shape[:2]
    bh, bw = b.shape[:2]
    sift = cv2.SIFT_create(18000, contrastThreshold=0.015)
    k1, d1 = sift.detectAndCompute(local_contrast(a), None)
    k2, d2 = sift.detectAndCompute(local_contrast(b), None)

    def norm(x):
        return np.sqrt(x / (x.sum(axis=1, keepdims=True) + 0.01))

    matches = cv2.FlannBasedMatcher(dict(algorithm=1, trees=6), dict(checks=80)).knnMatch(
        norm(d1), norm(d2), k=2
    )
    good = [m for m, n in matches if m.distance < 0.8 * n.distance]
    src = np.float32([k1[m.queryIdx].pt for m in good])
    dst = np.float32([k2[m.trainIdx].pt for m in good])
    _, mask = cv2.findHomography(src, dst, cv2.USAC_MAGSAC, 6, maxIters=40000)
    if mask is None or mask.sum() < 9:
        raise ValueError(f"Insufficient inliers for {name}")
    x, y = src[mask.ravel() == 1].T
    l, bot, r, t = regions[name][:4]
    xyz = R * unit(t - y / ah * (t - bot), l + x / aw * (r - l))
    return xyz, dst[mask.ravel() == 1] * 600 / bw


def landmarks(frame, im, f, at):
    name, *seed = LANDMARKS[frame]
    xyz, pixels = match(name, im)
    h = 600 * im.shape[0] / im.shape[1]

    def residual(p):
        error = project(xyz, *at(p[0]), *p[1:], h) - pixels
        # Weak priors on clock and lens, both of which can shift from EXIF.
        return np.r_[error.flatten(), 0.035 * p[0], 0.35 * (p[-1] - f)]

    res = least_squares(residual, [*seed, f], loss="soft_l1", max_nfev=250)
    errs = np.linalg.norm(res.fun[:-2].reshape((-1, 2)), axis=1)
    print("  inliers", len(xyz), "median reprojection error at 600px", round(np.median(errs), 2))
    print(
        "  time offset (s)",
        round(res.x[0], 2),
        "fitted camera",
        np.round([*at(res.x[0]), *res.x[1:]], 4),
    )


def horizon(frame, im, f, alt):
    h, w = im.shape[:2]
    blue = im[:, :, 0]
    if frame == 394484:
        y = np.arange(h)
        x = np.argmax(blue > 88, axis=1)
    else:
        x = np.arange(w)
        y = np.argmax(blue > (35 if frame == 145182 else 70), axis=0)
    d = np.stack([(x - w / 2) / w * 36 / f, -(y - h / 2) / w * 36 / f, np.ones(len(x))], axis=-1)
    d /= np.linalg.norm(d, axis=-1)[:, None]
    # The apparent blue edge is elevated above sea level.
    tangent = math.sqrt(1 - ((R + 14) / (R + alt)) ** 2)

    def residual(p):
        return (basis(0, 0, p[0], 0, p[1])[:, 2] @ d.T + tangent) * (600 * f / 36)

    res = least_squares(residual, [66, -75 if frame == 394484 else 0], loss="cauchy")
    print(
        "  limb tilt and roll",
        res.x.round(3),
        "median residual at 600px",
        round(np.median(abs(res.fun)), 2),
    )


if __name__ == "__main__":
    for frame in map(int, sys.argv[1:] or ORBITS):
        path = f"references/iss072e{frame}.jpg"
        with Image.open(path) as photo:
            exif = photo.getexif().get_ifd(0x8769)
            f = float(exif[0x920A])
        at = track(frame)
        print(frame, "EXIF", f, "mm, subpoint and altitude", np.round(at(0), 3))
        if frame in LANDMARKS or frame in LIMB:
            img = cv2.imread(path, cv2.IMREAD_REDUCED_COLOR_4)
            if frame in LANDMARKS:
                landmarks(frame, img, f, at)
            if frame in LIMB:
                horizon(frame, img, f, at(0)[2])
