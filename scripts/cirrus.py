"""Draw an atlas of cirrus elements from simulated trails of falling ice.

Stretched noise reads as wood grain because its bands are parallel and endless.
Real cirrus is a set of separate trails. Each one starts at a small generating
cell, falls into slower air, curves, widens and evaporates. The renderer places
these elements on the globe according to the ice channel of the control maps.
"""

from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates

N = 512
rng = np.random.default_rng(72)


def field(scale, size=N):
    """Smooth random field with unit variance and features about `scale` pixels wide."""
    a = gaussian_filter(rng.standard_normal((size, size)), scale, mode="wrap")
    return a / a.std()


def fractal(scale, octaves=5, gain=0.55):
    return sum(gain**i * field(scale / 2**i) for i in range(octaves)) / 1.2


def at(a, x, y):
    return map_coordinates(a, [y % N, x % N], order=1, mode="grid-wrap")


def smooth(x, a, b):
    v = np.clip((x - a) / (b - a), 0, 1)
    return v * v * (3 - 2 * v)


def splat(x, y, w):
    ok = (x > 1) & (x < N - 2) & (y > 1) & (y < N - 2)
    return np.histogram2d(y[ok], x[ok], bins=N, range=[[0, N], [0, N]], weights=w[ok])[0]


def trails(x, y, length, strength, curl, flow, wander, steps=520, strands=12, spread=5.0):
    """Follow bundles of ice. Fall speed varies, so one cell feeds several strands."""
    n = len(x)
    out = np.zeros((N, N))
    s = np.linspace(0, 1, steps)[None] ** 1.15
    for _ in range(strands):
        fall = rng.uniform(0.55, 1.1, n)[:, None]
        reach = length[:, None] * fall
        # The trail leaves its head at an angle, then lies down along the shear.
        px = x[:, None] + reach * s
        py = y[:, None] + curl[:, None] * (1 - np.exp(-3.2 * s)) * fall
        py = py + rng.normal(0, spread, n)[:, None] * s**0.7
        # Neighbors share the same slow eddies, so they bend together.
        q = wander * s**0.8
        px, py = px + q * 0.35 * at(flow[0], px, py), py + q * at(flow[1], px, py)
        # Ice thins as it falls. Gaps appear where the generating cell paused.
        pulse = np.clip(0.75 + 0.55 * at(flow[2], px * 1.0 + 97 * fall, py * 3.1), 0, 1.6)
        w = strength[:, None] * np.exp(-2.6 * s) * smooth(s, 0, 0.02) * (1 - s) ** 0.6 * pulse
        w = w * (reach / steps)
        jitter = rng.normal(0, 1, px.shape) * (0.3 + 2.6 * s)
        out += splat(px + rng.normal(0, 0.8, px.shape), py + jitter, w)
    return out


def finish(a, level, soft=0.9, halo=1.0):
    # Fine crystals too small to form trails of their own surround each bundle.
    a = gaussian_filter(a, soft)
    a = a / np.percentile(a[a > a.max() * 0.02], 90)
    drift = np.clip(1 + 0.45 * fractal(22, 4), 0.1, 2.2)
    glow = [gaussian_filter(a, s, mode="constant") for s in ((2, 4), (6, 13), (13, 26))]
    a = 0.5 * a**0.75 + halo * drift * (0.62 * glow[0] + 0.62 * glow[1] + 0.5 * glow[2])
    y, x = (np.mgrid[0:N, 0:N] + 0.5) / N * 2 - 1
    r = np.hypot(x, y) + 0.10 * fractal(60)
    a = a * (1 - smooth(r, 0.62, 0.93)) * smooth(np.minimum(1 - abs(x), 1 - abs(y)), 0.01, 0.12)
    return np.clip(a / np.percentile(a[a > a.max() * 0.02], 97) * level, 0, 1)


def hooks():
    """Uncinus: scattered heads with long curved tails."""
    flow = [field(70), field(46), field(20)]
    x, y, length, strength, curl = [], [], [], [], []
    side = rng.choice([-1, 1])
    for _ in range(rng.integers(5, 9)):
        # Heads line up across the wind in small ranks.
        cx, cy = rng.uniform(70, 270), rng.uniform(90, 420)
        n = rng.integers(8, 26)
        t = rng.normal(0, 1, n)
        x += list(cx + t * 13 + rng.normal(0, 5, n))
        y += list(cy + t * 30 * rng.uniform(0.6, 1.3))
        length += list(rng.gamma(5, 30, n) + 60)
        strength += list(rng.gamma(1.4, 1, n))
        curl += list(side * rng.uniform(12, 60, n))
    a = trails(*map(np.array, [x, y, length, strength, curl]), flow, 11)
    return finish(a, 0.9)


def plume():
    """Spissatus: a dense, uneven source that frays into fibers downwind."""
    flow = [field(80), field(38), field(14)]
    n = 520
    u = rng.normal(0, 1, (2, n))
    x, y = 150 + 42 * u[0], 256 + 62 * u[1] + 16 * u[0]
    keep = at(field(26), x, y) > -0.7
    x, y = x[keep], y[keep]
    n = len(x)
    fan = (y - 256) * rng.uniform(0.2, 0.65, n)
    a = trails(x, y, rng.gamma(4, 36, n) + 25, rng.gamma(1.2, 1, n), fan, flow, 13, strands=8)
    core = np.zeros((N, N))
    core += gaussian_filter(splat(x, y, np.ones(n)), 9)
    core *= np.clip(0.8 + 0.5 * fractal(16), 0, 2)
    return finish(a / np.percentile(a, 99) + 0.55 * core / core.max(), 1.0, 0.7)


def veil():
    """Cirrostratus: a thin torn sheet with only faint fibers."""
    flow = [field(90), field(60), field(24)]
    sheet = smooth(fractal(75, 6, 0.6), -0.5, 1.5)
    n = 420
    x, y = rng.uniform(20, 380, n), rng.uniform(40, 470, n)
    a = trails(x, y, rng.gamma(4, 40, n) + 40, rng.gamma(1, 1, n), rng.normal(14, 9, n), flow, 9, strands=8)
    a = gaussian_filter(a, 1.2)
    mottled = np.clip(1 + 0.25 * fractal(9, 3), 0, 2)
    return finish(sheet * mottled + 0.32 * sheet * a / np.percentile(a, 98), 0.8, 1.0, 0.25)


def tangle():
    """Intortus: short fine filaments at scattered angles, in loose clumps."""
    out = np.zeros((N, N))
    for angle in rng.normal(0, 13, 7):
        flow = [field(50), field(26), field(15)]
        n = 34
        c = rng.uniform(150, 360, 2)
        x, y = c[0] + rng.normal(-40, 50, n), c[1] + rng.normal(0, 44, n)
        a = trails(x, y, rng.gamma(4, 20, n) + 30, rng.gamma(1.2, 1, n), rng.normal(0, 30, n), flow, 15, strands=8, spread=7)
        r = np.deg2rad(angle)
        g = np.mgrid[0:N, 0:N] - N / 2
        yy, xx = np.cos(r) * g[0] - np.sin(r) * g[1], np.sin(r) * g[0] + np.cos(r) * g[1]
        out += map_coordinates(a, [yy + N / 2, xx + N / 2], order=1)
    return finish(out, 0.8, 1.3, 1.5)


if __name__ == "__main__":
    rows = [np.hstack([make() for _ in range(4)]) for make in (hooks, plume, veil, tangle)]
    atlas = np.vstack(rows)
    path = Path("app/controls/cirrus.webp")
    path.parent.mkdir(exist_ok=True)
    Image.fromarray(np.uint8(255 * atlas)).convert("L").save(path, quality=88)
    print(path, path.stat().st_size)
