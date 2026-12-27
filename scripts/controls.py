"""Build the cloud control maps from a global weather analysis.

Every number has a physical cause and every place on Earth gets the same formulas. There
are no local corrections. The maps say what kind of cloud the air supports, never where a
single cloud is. The shaders in app/passes.js grow the clouds.

  cover.webp  middle cloud, low cloud, ice cloud (fractions), convective vigor
  low.webp    top and base of low cloud, sheet or heaps, closed or open cells
  deep.webp   base and depth of middle cloud, top of deep convection, cloud streets
  wind.webp   wind near the ground and wind near the tropopause, eastward and northward
"""

import argparse
import re
from datetime import datetime, timedelta
from pathlib import Path

import cv2
import numpy as np
from analysis import HEIGHT, WIDTH, fetch
from PIL import Image

OUT = Path("app/controls")
KM = 111.2 * 180 / HEIGHT  # Height of a cell.


def smooth(x, a, b):
    v = np.clip((x - a) / (b - a), 0, 1)
    return v * v * (3 - 2 * v)


def spread(a, km):
    """Blur by a distance on the sphere. Rows near the poles need a wider kernel."""
    a = np.float32(a)
    # A wide blur leaves nothing for a fine grid to hold.
    shrink = 2 ** max(0, int(np.log2(km / KM / 2.5)))
    if shrink > 1:
        small = cv2.resize(a, (WIDTH // shrink, HEIGHT // shrink), interpolation=cv2.INTER_AREA)
        pad = np.hstack([small[:, -2:], blur(small, km), small[:, :2]])
        pad[:, :2], pad[:, -2:] = pad[:, -4:-2], pad[:, 2:4]
        x = np.float32((np.arange(WIDTH) + 0.5) / shrink + 1.5)
        y = np.float32((np.arange(HEIGHT) + 0.5) / shrink - 0.5)
        return cv2.remap(pad, *np.meshgrid(x, y), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    return blur(a, km)


def blur(a, km):
    HEIGHT, WIDTH = a.shape
    KM = 111.2 * 180 / HEIGHT
    s = km / KM
    pad = min(WIDTH // 2, int(12 * s) + 2)
    b = np.hstack([a[:, -pad:], a, a[:, :pad]])
    lat = np.abs(90 - (np.arange(HEIGHT) + 0.5) / HEIGHT * 180)
    out = np.empty_like(a)
    # Bands of latitude share one kernel, and neighboring bands blend.
    edges = np.array([0, 40, 58, 68, 75, 80, 84, 87, 90.0])
    layers = [cv2.GaussianBlur(b, (0, 0), sigmaX=min(pad / 3, s / np.cos(np.radians(min(e, 88.5)))), sigmaY=s)[:, pad:-pad] for e in edges]
    at = np.interp(lat, edges, np.arange(len(edges)))
    for i in range(len(edges) - 1):
        k = np.clip(1 - np.abs(at - i), 0, 1)[:, None], np.clip(1 - np.abs(at - i - 1), 0, 1)[:, None]
        rows = (at >= i) & (at <= i + 1)
        out[rows] = (layers[i] * k[0] + layers[i + 1] * k[1])[rows]
    return out


def fill(a, weight, km=60):
    """Average a quantity over the places where it exists, and extend it to where it does not."""
    a = np.nan_to_num(np.float32(a))
    top, low = a * weight, np.float32(weight)
    value, total = spread(top, km / 4), spread(low, km / 4)
    for wide in (km, km * 4, km * 16):
        value, total = value + 0.02 * spread(top, wide), total + 0.02 * spread(low, wide)
    return value / np.maximum(total, 1e-7)


def height(pressure):
    """Altitude in km of a pressure in Pa, in a standard atmosphere."""
    return 44.33 * (1 - (np.clip(pressure, 5000, 105000) / 101325) ** 0.1903)


def hours():
    """All UTC instants used by the simulator, rounded to the nearest forecast hour."""
    dates = re.findall(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", Path("app/scenes.js").read_text())
    rounded = (datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ") + timedelta(minutes=30) for s in dates)
    return sorted({t.replace(minute=0, second=0) for t in rounded})


def build(when):
    # Fluxes and time-averaged fields need a nonzero lead, including at cycle boundaries.
    lead = (when.hour - 1) % 6 + 1
    cycle = when - timedelta(hours=lead)
    a = fetch(cycle.strftime("%Y%m%d"), cycle.strftime("%H"), lead)
    folder = OUT / when.strftime("%Y%m%d%H")
    part = {k: np.clip(a[k] / 100, 0, 1) for k in ("low", "middle", "high", "boundary", "deep")}
    ground = np.maximum(0, a["ground"]) / 1000
    # The rendered Earth is a smooth sphere, so altitudes count from the local ground.
    above = lambda name: np.maximum(0, height(a[name]) - height(a["pressure"]))
    sea = 1 - a["land"]
    celsius = a["warm"] - 273.15

    # --- Causes ---------------------------------------------------------------
    # Air lifted from the ground condenses at a height set by its dryness.
    vapor = a["moist"] * a["pressure"] / (0.622 + 0.378 * a["moist"]) / 611.2
    log = np.log(np.maximum(vapor, 1e-6))
    dew = 243.5 * log / (17.67 - log)
    condense = np.clip(0.125 * (celsius - dew), 0.12, 4)
    # A strong inversion caps the layer below it and keeps its moisture in a flat sheet.
    potential = lambda t, p: t * (100000 / p) ** 0.2857
    surface = potential(a["warm"], a["pressure"])
    lid = potential(a["t700"], 70000) - surface
    moist_lapse = 5.6 - 1.2 * smooth(a["t850"], 260, 292)
    inversion = lid - moist_lapse * np.maximum(0, 3.0 - condense)
    # Air much colder than the water below it overturns, in streets and then in open cells.
    outbreak = sea * smooth(potential(a["skin"], a["pressure"]) - potential(a["t850"], 85000), -3, 6)
    # Turbulence from a heated surface or from trade winds reaches the condensation level.
    windy = np.hypot(a["u925"], a["v925"])
    fluxes = a["land"] * smooth(a["heat"], 10, 180) * smooth(a["mixed"] / 1000 + 0.35, condense * 0.6, condense * 1.25)
    trades = sea * smooth(windy, 1, 7) * smooth(a["skin"], 283, 297)
    damp = smooth(a["rh850"], 25, 85)

    # --- Low cloud ------------------------------------------------------------
    layered = part["low"]
    heaps = np.maximum(fluxes, trades) * (0.03 + 0.17 * damp) + 0.30 * outbreak * damp
    heaps = np.maximum(heaps, 0.55 * part["deep"])
    # Coarse analyses fill a cell or leave it empty. Real decks have gaps, and more of
    # them where the inversion is weak.
    tight = smooth(inversion, -2, 7)
    raining = smooth(a["rain"] * 3600, 0.08, 0.9)
    has = np.isfinite(a["low_top"]) * part["low"]
    deck_top, deck_base = fill(above("low_top"), has), fill(above("low_base"), has)
    solid = np.maximum(raining, (0.45 + 0.55 * tight) * smooth(deck_top - deck_base, -0.1, 0.9))
    layered = layered * (0.42 + 0.54 * solid)
    low = 1 - (1 - layered) * (1 - heaps)
    sheet = layered / np.maximum(layered + heaps, 0.02)
    sheet *= 0.30 + 0.70 * np.maximum(tight, raining)
    # Closed cells fill the deck under an inversion. Open cells follow in the outbreak.
    marine = sea * (1 - a["ice"]) * (1 - raining)
    closed = marine * smooth(inversion, 1, 7) * smooth(layered, 0.25, 0.7)
    opened = marine * outbreak * (1 - smooth(inversion, 0, 5)) * smooth(windy, 4, 11)
    cells = np.clip(closed - 1.1 * opened * (1 - closed), -1, 1)
    streets = smooth(windy, 6, 15) * np.maximum(0.65 * trades, np.maximum(fluxes, outbreak)) * (1 - 0.8 * np.abs(cells))

    # Cumulus grow with moisture in the air they rise through and stop at an inversion.
    growth = (0.45 + 1.5 * smooth(a["rh700"], 10, 70) * (1 - tight)) * (0.6 + 0.4 * smooth(a["cape"], 0, 900))
    base = condense * (1 - sheet) + np.clip(deck_base, 0.12, 2.5) * sheet
    base = np.clip(base, 0.2, 3.2)
    top = (condense + growth) * (1 - sheet) + np.maximum(deck_top, base + 0.25) * sheet
    # Steady rain falls from one deep layer that joins the low and the middle cloud.
    has = np.isfinite(a["middle_top"]) * part["middle"]
    middle_top, middle_base = fill(above("middle_top"), has), fill(above("middle_base"), has)
    joined = raining * smooth(part["low"], 0.4, 0.9) * smooth(part["middle"], 0.4, 0.9)
    top = np.clip(top + (np.maximum(top, middle_top) - top) * joined, base + 0.2, 8)

    # --- Middle cloud ---------------------------------------------------------
    # Lifted sheets, and the thin patches left by old storms and waves over mountains.
    slope_y, slope_x = np.gradient(spread(ground, 14))
    squeeze = np.maximum(0.05, np.cos(np.radians(90 - (np.arange(HEIGHT) + 0.5) / HEIGHT * 180)))[:, None]
    climb = np.abs(a["u500"] * slope_x / squeeze - a["v500"] * slope_y) / KM
    waves = spread(smooth(climb, 0.02, 0.35), 25)
    humid = smooth(a["rh500"], 45, 95)
    middle = part["middle"] * (0.38 + 0.56 * np.maximum(raining, smooth(middle_top - middle_base, 0.3, 2.2))) * (1 - joined)
    middle = 1 - (1 - middle) * (1 - 0.30 * humid) * (1 - 0.35 * waves * smooth(a["rh500"], 20, 70))
    middle_base = np.clip(np.where(np.isfinite(middle_base), middle_base, 3.5), 2.2, 7)
    lifted = smooth(-a["rise500"], 0.05, 0.6)
    depth = 0.22 + (0.25 + 1.6 * lifted) * smooth(part["middle"], 0.55, 1)

    # --- Deep convection ------------------------------------------------------
    summit = np.nan_to_num(above("deep_top"))
    # Vigor needs energy, and showers that release it.
    shower = smooth(a["showers"] * 3600, 0.02, 1.6)
    active = part["deep"] * smooth(summit, 3, 9)
    vigor = np.maximum(shower * smooth(summit, 2.5, 8), smooth(active, 0.02, 0.45))
    vigor = np.maximum(vigor, 0.34 * smooth(a["cape"], 250, 2200) * smooth(a["rh700"], 25, 75) * smooth(-a["cin"], 160, 10))
    vigor = spread(vigor, 14)
    limit = np.minimum(a["tropopause"] / 1000 - ground, 16)
    has = smooth(summit, 3, 6) * part["deep"]
    crest = fill(summit, has + 1e-5 * (summit > 0))
    crest = np.clip(np.maximum(crest, limit * (0.45 + 0.5 * smooth(a["cape"], 300, 2200))), 3, limit)

    # --- Ice ------------------------------------------------------------------
    has = np.isfinite(a["high_top"]) * part["high"]
    thick = np.maximum(0, fill(above("high_top"), has) - fill(above("high_base"), has))
    # The analysis counts any ice as full cover. Depth says how much light it stops.
    ice = part["high"] * (0.16 + 0.75 * smooth(thick, 0.6, 6.5)) * (0.65 + 0.35 * smooth(a["rh300"], 40, 100))

    pack = lambda *layers: np.dstack([spread(np.nan_to_num(v), 9) for v in layers])
    folder.mkdir(exist_ok=True, parents=True)
    save(folder, "cover", pack(middle, low, ice, vigor), 1)
    save(folder, "low", pack(top / 8, base / 4, sheet, 0.5 + 0.5 * cells), 2)
    save(folder, "deep", pack(middle_base / 8, depth / 4, crest / 16, streets), 2)
    vector = lambda name, most: 0.5 + 0.5 * np.clip(a[name] / most, -1, 1)
    save(folder, "wind", pack(vector("u925", 40), vector("v925", 40), vector("u250", 80), vector("v250", 80)), 4)


def save(folder, name, layers, shrink):
    layers = cv2.resize(np.float32(layers), (WIDTH // shrink, HEIGHT // shrink), interpolation=cv2.INTER_AREA)
    path = folder / f"{name}.webp"
    Image.fromarray(np.uint8(np.clip(layers, 0, 1) * 255 + 0.5), "RGBA").save(path, quality=94, method=6, exact=True, alpha_quality=90)
    back = np.float32(Image.open(path)) / 255
    lat = np.cos(np.radians(90 - (np.arange(len(layers)) + 0.5) / len(layers) * 180))[:, None, None]
    print(path, path.stat().st_size, "mean", np.round((layers * lat).sum((0, 1)) / (lat.sum() * layers.shape[1]), 3), "loss", np.round(np.abs(back - np.clip(layers, 0, 1)).mean((0, 1)), 4))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hour", help="build only this UTC hour (YYYYMMDDHH)")
    args = parser.parse_args()
    for when in [datetime.strptime(args.hour, "%Y%m%d%H")] if args.hour else hours():
        build(when)
