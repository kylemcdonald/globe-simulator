"""Measure three Line Islands views at 10 m per pixel using displayed RGB."""

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from playwright.sync_api import sync_playwright
from structure import PUBLIC, ROOT, browser_options, render

LAB = Path("data/goes/public")


def brightness(path, width, east=0, south=0):
    rgb = cv2.imread(str(path))
    # At 10 m per pixel, the lab and globe offsets are in units of 100 pixels.
    middle = len(rgb) // 2
    x, y = middle + 100 * east, middle + 100 * south
    r = width * 50
    crop = rgb[y - r : y + r, x - r : x + r]
    assert crop.shape == (2 * r, 2 * r, 3)
    return crop.mean(-1, dtype=np.float32) / 255


def blur(image, meters):
    return cv2.GaussianBlur(image, (0, 0), meters / 10)


def dark_fraction(image):
    # Includes some edges and shadows as well as holes within bright clouds.
    local = blur(image, 600)
    return 100 * np.mean((image - local)[local > 0.55] < -0.15)


def coherence(image, meters, central=False):
    # Structure tensor anisotropy. A preferred direction scores closer to one.
    dy, dx = np.gradient(blur(image, meters))
    if central:
        # Keep the band running from lower left to upper right. Outside the
        # band the 50 m gradients are largely ocean texture in the reference.
        y, x = np.ogrid[-1:1:1200j, -1:1:1200j]
        roi = abs(x + y) < 0.45
        dx, dy = dx[roi], dy[roi]
    return np.hypot(np.sum(dx**2 - dy**2), 2 * np.sum(dx * dy)) / np.sum(dx**2 + dy**2)


def cell_contrast(image):
    return 100 * np.std(blur(image, 80) - blur(image, 250))


def run(args):
    cv2.setNumThreads(2)
    sites = json.loads((PUBLIC / "index.json").read_text())
    line = next(s for s in sites if s["key"] == "line")
    line["width"] = 12
    stats = {}
    with sync_playwright() as p:
        for label, old in (("before", True), ("after", False), ("sentinel", None)):
            if old is None:
                loss = dark_fraction(brightness(PUBLIC / "line.webp", 12))
            else:
                loss = render(
                    args,
                    p,
                    [line],
                    old,
                    pixels=1200,
                    seeds=(1,),
                    measure=lambda path: dark_fraction(brightness(path, 12)),
                )[0, 0]

            folder = LAB / "previous" if old else LAB
            suffix = ".webp" if old is None else "-simulation.png"
            streamer = brightness(folder / ("streamer" + suffix), 12, 4, 7)
            tower = brightness(folder / ("tower" + suffix), 4)
            stats[label] = {
                "line_dark_fraction_pct": round(float(loss), 3),
                "streamer_coherence_50m": round(float(coherence(streamer, 50)), 3),
                "streamer_coherence_100m": round(float(coherence(streamer, 100)), 3),
                "streamer_center_50m": round(
                    float(coherence(streamer, 50, central=True)), 3
                ),
                "tower_cell_contrast_pct": round(float(cell_contrast(tower)), 3),
            }
    print(json.dumps(stats, indent=2))
    (ROOT / "forms.json").write_text(json.dumps(stats, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    browser_options(parser)
    run(parser.parse_args())
