"""Prepare same-scan Sentinel-2C comparison windows in the globe's projection."""

import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
import rasterio
from download import prepare
from pack import check_gps
from PIL import Image
from pyproj import Transformer

# Pixel centers in the Copernicus granule. All acquisitions overlap the same
# GOES full disk. Reference imagery never enters the WebGL cloud renderer.
PASSES = [
    ("descent", "Trade cumulus", "5LPK", 5372, 3942),
    ("canopy", "Storm canopy", "5KNB", 6350, 2820),
    ("plume", "High plume", "5KMB", 3300, 6140),
    ("arc", "Cloud arc", "5KMR", 6720, 7270),
    ("bank", "Cloud bank", "5KMR", 2790, 2850),
    ("lanes", "Cloud streets", "5LPH", 6380, 4470),
    ("line", "Narrow band", "5LQJ", 4530, 3230),
    ("breaks", "Scattered towers", "5KLR", 3400, 3600),
    ("flecks", "Sparse cumulus", "5LQH", 6330, 4780),
]
SIDE = 4800
SPACING = 10
FOLDER = Path("data/globe")
STAGE = FOLDER / "staging"
PUBLIC = FOLDER / "public" / "passes"


def register(passes):
    """Geometry and forecast displacement in the local east/north plane.

    The observations are still sampled at their original coordinates. Only
    the simulation uses these offsets. Average the 925 hPa wind over a small
    neighborhood because one camera covers several forecast cells.
    """
    with np.load("data/gfs/2025031018-002.npz") as gfs:
        wind = np.stack([gfs["u925"], gfs["v925"]]).astype("f")
    for site in passes:
        az, zenith = np.radians([site.pop("view"), site.pop("zenith")])
        slope = np.tan(zenith) * np.array([np.sin(az), np.cos(az)])
        y, x = int((90 - site["lat"]) * 8), int((site["lon"] + 180) * 8)
        # km of displacement between full disks (ten minutes).
        drift = 0.6 * wind[:, y - 1 : y + 2, x - 1 : x + 2].mean(axis=(1, 2))
        site["registration"] = np.r_[slope, drift].round(6).tolist()


def window(args):
    key, label, tile, col, row = args
    folder, meta = prepare(
        {
            "key": "globe-" + key,
            "scene": "S2C_" + tile + "_20250310_0_L2A",
            "col": col,
            "row": row,
            "area": "South Pacific",
            "split": "globe",
        }
    )
    assert meta["goes"].startswith("2025-03-10T20:20:00"), meta["goes"]
    # Each pane uses an orthographic camera with a 6371 km spherical Earth.
    # Invert that camera to sample native UTM bands. No cloud registration,
    # warping to predicted features or per-scene tone adjustments.
    proj = f"+proj=ortho +R=6371000 +lon_0={meta['lon']} +lat_0={meta['lat']}"
    transform = Transformer.from_crs(proj, meta["epsg"], always_xy=True)
    out = STAGE / (key + ".webp")
    preview = STAGE / (key + "-small.webp")
    if not (PUBLIC / out.name).exists():
        span = SIDE // 2 + 128
        win = rasterio.windows.Window(col - span, row - span, 2 * span, 2 * span)
        a = np.linspace(-SIDE / 2, SIDE / 2, 121) * SPACING
        xx, yy = transform.transform(*np.meshgrid(a, -a))
        # A 400 m mesh interpolates the smooth geographic projection to
        # much less than a pixel. Keep pixel centers aligned at both ends.
        t = (np.arange(SIDE) + 0.5) * 120 / SIDE
        lo = t.astype("i")
        f = (t - lo).astype("f")

        def interpolate(grid):
            grid = grid.astype("f")
            rows = grid[:, lo] * (1 - f) + grid[:, lo + 1] * f
            return rows[lo, :] * (1 - f[:, None]) + rows[lo + 1, :] * f[:, None]

        cx = interpolate((xx - meta["x"]) / SPACING + span - 0.5)
        cy = interpolate((meta["y"] - yy) / SPACING + span - 0.5)
        assert min(cx.min(), cy.min()) > 1 and max(cx.max(), cy.max()) < 2 * span - 2
        rgb = np.empty((SIDE, SIDE, 3), np.uint8)
        with rasterio.Env(
            GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
            CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif",
            GDAL_HTTP_MAX_RETRY="3",
            GDAL_HTTP_TIMEOUT="50",
        ):
            for k, url in enumerate(meta["rgb"]):
                path = folder / (f"band{k}.npy")
                if not path.exists():
                    with rasterio.open(url) as src:
                        assert src.crs.to_epsg() == meta["epsg"]
                        assert src.transform * (col, row) == (meta["x"], meta["y"])
                        data = src.read(1, window=win)
                    np.save(folder / "temp.npy", data)
                    (folder / "temp.npy").replace(path)
                arr = np.load(path, mmap_mode="r")
                aligned = cv2.remap(arr, cx, cy, cv2.INTER_LINEAR)
                rgb[:, :, k] = np.rint(
                    255 * np.sqrt(np.clip(aligned.astype("f") / 10500, 0, 1))
                )
        assert (rgb.max(-1) == 0).mean() < 0.001, key
        Image.fromarray(rgb).save(out, quality=95, method=4)
        Image.fromarray(cv2.resize(rgb, (320, 320), interpolation=cv2.INTER_AREA)).save(
            preview, quality=91
        )
        check_gps([out, preview])
        preview.replace(PUBLIC / preview.name)
        out.replace(PUBLIC / out.name)
    print(key, meta["lat"], meta["lon"], meta["lag"], flush=True)
    return dict(
        key=key,
        label=label,
        width=SIDE * SPACING / 1000,
        **{
            k: meta[k]
            for k in ("scene", "lat", "lon", "utc", "goes", "lag", "view", "zenith")
        },
    )


if __name__ == "__main__":
    cv2.setNumThreads(1)
    STAGE.mkdir(exist_ok=True, parents=True)
    PUBLIC.mkdir(exist_ok=True, parents=True)
    with ThreadPoolExecutor(4) as pool:
        result = list(pool.map(window, PASSES))
    register(result)
    check_gps(list(PUBLIC.glob("*.webp")))
    out = STAGE / "index.json"
    out.write_text(json.dumps(result, indent=2))
    out.replace(PUBLIC / out.name)
