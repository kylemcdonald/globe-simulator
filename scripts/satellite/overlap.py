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


def appearance(image):
    image = cv2.resize(image, (PIXELS, PIXELS), interpolation=cv2.INTER_AREA)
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
    return appearance(cv2.imread(str(path)).mean(-1, dtype=np.float32) / 255)


def run(args):
    cv2.setNumThreads(2)
    sites = {s["key"]: s for s in json.loads((PUBLIC / "index.json").read_text())}
    windows, truth = [], []
    for key, width, east, north in CROPS.values():
        windows.append(dict(sites[key], width=width, east=east, north=north))
        crop = brightness(PUBLIC / (key + ".webp"), width, east, -north)
        truth.append(appearance(crop))
    with sync_playwright() as p:

        def capture(old):
            return render(
                args, p, windows, old, measure=measure, seeds=(1,), pixels=PIXELS
            )[:, 0]

        before, after = capture(True), capture(False)
    result = {
        "pixels": PIXELS,
        "seed": 1,
        "metrics": [
            "above_38_pct",
            "above_90_pct",
            "fine_contrast_pct",
            "medium_contrast_pct",
        ],
        "crops": {},
    }
    for name, a, b, c in zip(CROPS, before, after, truth, strict=True):
        row = {
            "key_width_east_north": CROPS[name],
            "before": a.round(4).tolist(),
            "after": b.round(4).tolist(),
            "sentinel": c.round(4).tolist(),
        }
        result["crops"][name] = row
        print(name, row)
    (ROOT / "overlap.json").write_text(json.dumps(result, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    browser_options(parser)
    run(parser.parse_args())
