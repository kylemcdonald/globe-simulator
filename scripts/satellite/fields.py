"""Geometric and temporal reconstruction. Reads GOES, clock and view geometry only."""

import json

import cv2
import numpy as np
from download import BANDS, PRODUCTS, ROOT, sites
from pyproj import Transformer
from scipy.ndimage import distance_transform_edt

SIZE, PITCH = 160, 250
CROP = np.s_[16:-16, 16:-16]


def blur(x, radius):
    return cv2.GaussianBlur(x, (0, 0), radius)


def remap(x, u, v, cubic=False):
    mode = cv2.INTER_CUBIC if cubic else cv2.INTER_LINEAR
    return cv2.remap(
        x, u.astype("f"), v.astype("f"), mode, borderMode=cv2.BORDER_REPLICATE
    )


def fill(z, default):
    ok = np.isfinite(z)
    if not ok.any():
        return np.full_like(z, default)
    if not ok.all():
        z = z[
            tuple(
                distance_transform_edt(~ok, return_indices=True, return_distances=False)
            )
        ]
    return z


def sight(meta):
    """Horizontal displacement per vertical meter in east, south coordinates."""
    lon, lat = np.radians([meta["lon"], meta["lat"]])
    d = np.radians(-137.0) - lon
    east = np.sin(d)
    south = np.sin(lat) * np.cos(d)
    up = np.cos(lat) * np.cos(d) - 6371 / 42164
    g = np.array([east, south]) / up
    a = np.radians(meta["view"])
    s = np.tan(np.radians(meta["zenith"])) * np.array([np.sin(a), -np.cos(a)])
    return g - s


def fields(folder):
    meta = json.loads((folder / "pass.json").read_text())
    names = [f"B{band:02d}" for band in BANDS] + ["neighbor", *PRODUCTS.values()]
    val, axes = {}, {}
    for name in names:
        with np.load(folder / (name + ".npz")) as d:
            a = d["values"]
            axes[name] = (*d["x"], *d["y"])
            if name == "B02":
                crs = str(d["crs"])
            quality = d["dqf"]
            if name.startswith("B") or name == "neighbor":
                # Neighbor replacement for off-earth / invalid pixels, not for saturated cores.
                a[quality > 1] = np.nan
                a = fill(a, 0)
            if name in ["HT", "TEMP"]:
                a[(quality > 1) & (quality != 4)] = np.nan
            if name in ["COD", "CPS"]:
                a[
                    (quality == 6)
                    | (quality == 8)
                    | (quality == 12)
                    | (quality == 14) & (a <= 0)
                ] = np.nan
            val[name] = a

    r = np.arange(SIZE) - (SIZE - 1) * 0.5
    xx, yy = np.meshgrid(r * PITCH, -r * PITCH)
    project = Transformer.from_crs(meta["epsg"], crs, always_xy=True)
    gx, gy = project.transform(meta["x"] + xx, meta["y"] + yy)
    x0, dx, y0, dy = axes["B02"]
    u, v = (gx - x0) / dx, (gy - y0) / dy

    def sample(name, x, y, cubic=False):
        a, b, c, d = axes[name]
        return remap(val[name], (x * dx + (x0 - a)) / b, (y * dy + (y0 - c)) / d, cubic)

    # Height is missing over clear sky. Extend nearby retrievals, limiting folds
    # in the inverse map and reducing parallax for thin ice over low cloud.
    h = val["HT"] / 1000
    ok = np.isfinite(h)
    val["quality"] = ok.astype("f")
    axes["quality"] = axes["HT"]
    val["HT"] = np.clip(fill(h, 1.2), 0.15, 18)
    val["TEMP"] = fill(val["TEMP"], 280)
    for k in ["ACM", "Phase", "COD", "CPS"]:
        val[k] = np.nan_to_num(val[k])
    t13 = val["B13"]
    thin = np.clip((t13 - 250) / 35, 0, 1) * np.clip((val["HT"] - 4) / 5, 0, 1)
    structural = val["HT"] * (1 - 0.85 * thin)
    val["height"] = blur(structural, 1.8)
    axes["height"] = axes["HT"]
    # Project the two camera look directions into the ABI fixed grid.
    east, south = sight(meta)
    lonlat = Transformer.from_crs(4326, crs, always_xy=True)
    lat, lon = meta["lat"], meta["lon"]
    px, py = lonlat.transform(lon, lat)
    qx, qy = lonlat.transform(
        lon + east / (111.32 * np.cos(np.radians(lat))), lat - south / 110.8
    )
    du, dv = (qx - px) / dx, (qy - py) / dy
    h0 = sample("height", u, v)
    avg = np.median(h0)
    height = 0.65 * h0 + 0.35 * avg
    for _ in range(3):
        height = 0.5 * height + 0.5 * (
            0.6 * sample("height", u - du * height, v - dv * height) + 0.4 * avg
        )
    a = u - du * height
    b = v - dv * height

    def light(k):
        return np.uint8(np.clip(255 * np.sqrt(np.maximum(val[k], 0)), 0, 255))

    def flow(src, dst):
        f = cv2.calcOpticalFlowFarneback(
            light(src), light(dst), None, 0.5, 4, 19, 5, 7, 1.5, 0
        )
        return blur(f, 2.0)

    # Bidirectional advection to the Sentinel timestamp. Both inputs are GOES.
    f, g = flow("B02", "neighbor"), flow("neighbor", "B02")
    tau = abs(meta["lag"]) / 600

    def advect(w, scale):
        i, j = a, b
        for _ in range(3):
            d = remap(w, i, j) * scale
            i, j = a - d[..., 0], b - d[..., 1]
        return i, j

    i, j = advect(f, tau)
    m, n = advect(g, 1 - tau)
    assert (
        min(i.min(), j.min()) > 1
        and i.max() < val["B02"].shape[1] - 2
        and j.max() < val["B02"].shape[0] - 2
    )
    out = {name: sample(name, i, j) for name in names if name != "neighbor"}
    out["raw"] = sample("B02", u, v, True)
    out["parallax"] = sample("B02", a, b, True)
    first, second = sample("B02", i, j, True), sample("neighbor", m, n, True)
    out["B02"] = first * (1 - tau) + second * tau
    out["change"] = np.abs(first - second)
    out["quality"] = sample("quality", i, j)
    out["motion"] = remap(f, i, j) * (1 if meta["lag"] >= 0 else -1)
    out["height"] = height
    out["mu"] = np.float32(np.sin(np.radians(meta["elevation"])))
    assert all(np.isfinite(v).all() for v in out.values())
    return out


if __name__ == "__main__":
    cv2.setNumThreads(1)
    for row in sites():
        folder = ROOT / row["key"]
        if (folder / "CPS.npz").exists():
            d = fields(folder)
            np.savez_compressed(folder / "fields.npz", **d)
            print(
                row["key"],
                np.round(np.percentile(d["B02"][CROP], [2, 50, 95]), 3),
                np.round(np.median(d["HT"][CROP]), 2),
                np.round(np.median(d["motion"][CROP], axis=(0, 1)), 1),
            )
