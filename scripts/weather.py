"""Compile monochrome cloud controls and display copies. Never sample photo colors in the renderer."""

from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from terrain import fetch


def smooth(x, a, b):
    v = np.clip((x - a) / (b - a), 0, 1)
    return v * v * (3 - 2 * v)


def blur(a, s):
    return cv2.GaussianBlur(a, (0, 0), s)


def compile_image(file):
    frame = int(file.stem.split("e")[-1])
    photo = Image.open(file)
    photo.draft("RGB", (1920, 1000))
    photo.thumbnail((1920, 1280), Image.Resampling.LANCZOS)
    photo.save(f"app/photos/{frame}.jpg", quality=89)
    thumb = photo.copy()
    thumb.thumbnail((300, 200), Image.Resampling.LANCZOS)
    thumb.save(f"app/thumbs/{frame}.jpg", quality=86)
    if frame == 487315:
        return
    w, h = photo.size
    # Fallbacks for low-sun frames and sun glint where the automated mask fails.
    y, x = np.mgrid[0:h, 0:w].astype("float32")
    y /= h
    x /= w
    red, green, blue = np.moveaxis(np.float32(photo) / 255, -1, 0)
    if frame not in (742575, 838362):
        path = fetch(
            f"{frame}.png",
            f"https://eol.jsc.nasa.gov/DatabaseImages/CloudMasks/Binary/ISS072/ISS072-E-{frame}.png",
        )
        mask = cv2.resize(cv2.imread(str(path), 0), (w, h), interpolation=cv2.INTER_AREA) / 255.0
    else:
        mask = np.zeros_like(x)
    detail = red - blur(red, 14)
    cov = mask * (0.42 + 0.58 * smooth(detail, -0.20, 0.16))
    if frame in (421839, 394498, 862232, 1000000):
        cov = mask * (0.32 + 0.7 * smooth(red, 0.22, 0.90))
        if frame == 421839:
            cov *= 1 - smooth(x + y, 1.41, 1.5)
            cov *= 1 - smooth(0.09 - np.hypot(x - 0.25, y - 0.75), 0, 0.045)
            cov *= smooth(red, 0.44, 0.83)
        if frame == 394498:
            cov *= 0.48 + 0.52 * smooth(detail, -0.17, 0.1)
    if frame == 769023:
        cov = smooth(red, 0.15, 0.89) * 0.77 + mask * 0.14
    if frame == 617674:
        cov = smooth(red, 0.23, 0.82) * 0.60 + mask * 0.22 + smooth(detail, 0.06, 0.25) * 0.25
        cov *= smooth(x, 0.19, 0.23) * smooth(1 - y, 0, 0.08)
        # Exclude station hardware before extending neighboring weather statistics.
        edge = int(w * 0.25)
        patch = np.roll(cov[:, -edge:], int(0.07 * h), axis=0)
        cov[:, :edge] = patch * 0.66 * (1 - smooth(x[:, :edge], 0.19, 0.25)) + cov[
            :, :edge
        ] * smooth(x[:, :edge], 0.19, 0.25)
    if frame == 862085:
        # Isolate near-neutral cloud from desert and sea.
        cov = (
            smooth(green, 0.32, 0.82)
            * smooth(blue - red, -0.035, 0.04)
            * smooth(red - blue, -0.26, -0.05)
        )
        cov += 0.15 * smooth(detail, 0.02, 0.19)
    if frame == 145182:
        cov = (
            0.08 + 0.58 * smooth(0.53 - x, -0.32, 0.48) + 0.25 * smooth(abs(detail), 0, 0.22)
        ) * smooth(y, 0.68, 0.48)
        cov *= 0.44 + 0.56 * smooth(detail, -0.12, 0.15)
        cov *= smooth(0.6 - y + 0.14 * (0.5 - x), -0.085, 0.05)
    if frame == 394484:
        cov = (0.044 + smooth(x - 0.21 * y, 0.48, 0.67) * 0.31) * (1 - smooth(red, 0.58, 0.76))
        cov += smooth(detail, 0.035, 0.23) * 0.41
    if frame == 420661:
        cov = (0.105 + smooth(abs(x - 0.51), 0.1, 0.32) * 0.32 + 0.18 * mask) * (
            0.5 + 0.5 * smooth(detail, -0.14, 0.09)
        )
        cov += smooth(detail, 0.05, 0.3) * 0.46
    if frame == 742575:
        cov = smooth(detail, 0.018, 0.195) * 0.99 + smooth(red, 0.48, 0.98) * 0.27 + 0.018
        span = w - int(0.974 * w)
        cov[:, -span:] = cov[:, -2 * span : -span][:, ::-1]
    if frame == 838362:
        cov = smooth(detail, -0.06, 0.115) * 0.54 + 0.17
        # Reject sky and stray light around the optical axis.
        cov = np.where(
            (abs(x - 0.5) < 0.10) | (y < 0.4) | (y > 0.75), np.roll(cov, w // 4, axis=1), cov
        )
        cov[: int(h * 0.40)] = 0.35
        cov[int(h * 0.75) :] = 0.26
    # R local fractional coverage, G neighborhood, B cell development potential.
    cov = np.float32(np.clip(cov, 0, 1))
    neighborhood = blur(cov, 4.8)
    regional = cv2.resize(
        blur(cv2.resize(cov, (240, 160), interpolation=cv2.INTER_AREA), 4.2), (w, h)
    )
    cells = smooth(regional, 0.045, 0.51)
    if frame == 617674:
        cells = np.clip(cells + smooth(neighborhood, 0.28, 0.79) * 0.4, 0, 1)
    if frame == 742575:
        cores = blur(cv2.dilate(np.float32(smooth(detail, 0.08, 0.3)), np.ones((7, 7), "uint8")), 9)
        cells = np.clip(cores * 1.47 + regional * 0.34, 0, 1)
        neighborhood = np.maximum(neighborhood, cores * 0.76)
        cov = np.maximum(cov, cores * 0.68)
    field = np.stack([cov, neighborhood, cells], axis=-1)
    Image.fromarray(np.uint8(field * 255)).save(f"app/weather/{frame}.webp", quality=90)


def noise():
    # Periodic 3D fractal for erosion and smaller cloud lobes. One depth slice per row of tiles.
    from scipy.ndimage import zoom

    rng = np.random.default_rng(72)
    n = 128
    fbm = np.zeros((n, n, n), "float32")
    for size, weight in [(4, 1.0), (8, 0.56), (16, 0.36), (32, 0.24), (64, 0.17), (128, 0.095)]:
        grid = rng.standard_normal((size,) * 3, dtype="float32")
        fbm += weight * zoom(grid, n / size, mode="grid-wrap", grid_mode=True, order=3)
    fbm = np.uint8(np.clip(128 + fbm * (49 / fbm.std()), 0, 255))
    Image.fromarray(fbm.reshape((16, 8, n, n)).transpose(0, 2, 1, 3).reshape((16 * n, 8 * n))).save(
        "app/assets/noise.png"
    )


if __name__ == "__main__":
    for d in ["photos", "thumbs", "weather"]:
        Path("app/" + d).mkdir(exist_ok=True)
    for file in Path("references").glob("iss*.jpg"):
        compile_image(file)
    noise()
