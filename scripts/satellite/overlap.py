"""Compare the appearance of overlapping decks and bright tops on the globe."""

import argparse
import json

import cv2
import numpy as np
from forms import brightness
from playwright.sync_api import sync_playwright
from structure import PUBLIC, ROOT, browser_options, render

# Globe offsets in km, positive east and north. Fixed display resolution
# emulates zooming into a smaller region on the same screen.
CROPS = {
    "plume": ("plume", 16, 0, 0),
    "canopy": ("canopy", 16, 12, -12),
    "wisps": ("bank", 16, 5, -15),
    "bank": ("bank", 8, 0, 0),
    "flecks": ("flecks", 8, 12, 7),
}
PIXELS = 720
SEEDS = (1, 2, 3, 4, 5)


def appearance(image):
    smooth = cv2.GaussianBlur(image, (0, 0), 1)
    broad = cv2.GaussianBlur(image, (0, 0), 3)
    return 100 * np.array(
        [
            np.mean(image > 0.38),
            np.mean(image > 0.90),
            np.std(image - smooth),
            np.std(smooth - broad),
        ]
    )


def measure(path):
    return cv2.imread(str(path)).mean(-1, dtype=np.float32) / 255


def local_metrics(key, image):
    """Additional proxies in fixed subregions of two 16 km scenes."""
    if key == "canopy":
        # Southern half, where the reference exposes scattered lower cloud.
        south = image[PIXELS // 2 :]
        return {"south_above_38_pct": float(100 * (south > 0.38).mean())}
    if key == "wisps":
        # 7 x 4 km strip 2–9 km east and 19–23 km south of the bank
        # center. Suppress broad opacity changes and very fine ocean texture.
        km = PIXELS // 16
        band = cv2.GaussianBlur(image, (0, 0), 0.11 * km) - cv2.GaussianBlur(
            image, (0, 0), 0.78 * km
        )
        dy, dx = np.gradient(band[12 * km :, 5 * km : 12 * km])
        a, b = np.mean(dy * dy - dx * dx), -2 * np.mean(dx * dy)
        return {
            "strand_axis_deg": float(np.degrees(0.5 * np.arctan2(b, a))),
            "coherence": float(np.hypot(a, b) / max(np.mean(dx * dx + dy * dy), 1e-10)),
        }
    return {}


def run(args):
    cv2.setNumThreads(2)
    sites = {s["key"]: s for s in json.loads((PUBLIC / "index.json").read_text())}
    windows, truth = [], []
    for key, width, east, north in CROPS.values():
        windows.append(dict(sites[key], width=width, east=east, north=north))
        crop = brightness(PUBLIC / (key + ".webp"), width, east, -north)
        truth.append(cv2.resize(crop, (PIXELS, PIXELS), interpolation=cv2.INTER_AREA))
    with sync_playwright() as p:
        before, after = [
            render(args, p, windows, old, measure=measure, seeds=SEEDS, pixels=PIXELS)
            for old in (True, False)
        ]
    result = {
        "pixels": PIXELS,
        "seed": SEEDS[0],
        "metrics": [
            "above_38_pct",
            "above_90_pct",
            "fine_contrast_pct",
            "medium_contrast_pct",
        ],
        "local_seeds": SEEDS,
        "crops": {},
    }
    for name, a, b, c in zip(CROPS, before, after, truth, strict=True):
        row = {
            "key_width_east_north": CROPS[name],
            "before": appearance(a[0]).round(4).tolist(),
            "after": appearance(b[0]).round(4).tolist(),
            "sentinel": appearance(c).round(4).tolist(),
        }
        for metric, observed in local_metrics(name, c).items():
            row[metric] = {
                label: [round(local_metrics(name, im)[metric], 4) for im in captures]
                for label, captures in (("before", a), ("after", b))
            }
            row[metric]["sentinel"] = round(observed, 4)
        result["crops"][name] = row
        print(name, row)
    (ROOT / "overlap.json").write_text(json.dumps(result, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    browser_options(parser)
    run(parser.parse_args())
