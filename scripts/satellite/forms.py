"""Measure Line Islands and Kodiak close-ups at 10 m using displayed RGB."""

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


def line_statistics(image):
    # The upper third is mostly ocean and scattered puffs. The entire frame
    # also includes the large bright band that dominates its area statistics.
    upper = image[: len(image) // 3]
    return np.array([dark_fraction(image), 100 * np.mean(upper > 0.38)])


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


def cell_statistics(image):
    # Compare both overall cell contrast and how unevenly the texture is
    # distributed. A uniform field can reproduce the first number alone.
    band = 100 * (blur(image, 80) - blur(image, 250))
    squares = band.reshape(len(image) // 100, 100, -1, 100)
    local = np.std(squares, axis=(1, 3))
    return np.std(band), np.std(local)


def run(args):
    cv2.setNumThreads(2)
    sites = json.loads((PUBLIC / "index.json").read_text())
    line = next(s for s in sites if s["key"] == "line")
    line["width"] = 12
    stats = {}
    target = line_statistics(brightness(PUBLIC / "line.webp", 12))
    seeds = (1, 2, 3, 4, 5)
    checks = {"seeds": seeds}
    with sync_playwright() as p:
        for label, old in (("before", True), ("after", False), ("sentinel", None)):
            if old is None:
                loss, upper = target
            else:
                measured = render(
                    args,
                    p,
                    [line],
                    old,
                    pixels=1200,
                    seeds=seeds,
                    measure=lambda path: line_statistics(brightness(path, 12)),
                )[0]
                loss, upper = measured[0]
                error = abs(measured - target).mean(axis=0)
                checks[label] = {
                    "dark_fraction_mae_pp": round(float(error[0]), 3),
                    "upper_bright_mae_pp": round(float(error[1]), 3),
                }

            folder = LAB / "previous" if old else LAB
            suffix = ".webp" if old is None else "-simulation.png"
            streamer = brightness(folder / ("streamer" + suffix), 12, 4, 7)
            tower = brightness(folder / ("tower" + suffix), 4)
            ice = brightness(folder / ("ice" + suffix), 12)
            contrast, variation = cell_statistics(tower)
            stats[label] = {
                "line_dark_fraction_pct": round(float(loss), 3),
                "line_upper_bright_pct": round(float(upper), 3),
                "streamer_coherence_50m": round(float(coherence(streamer, 50)), 3),
                "streamer_coherence_100m": round(float(coherence(streamer, 100)), 3),
                "streamer_center_50m": round(
                    float(coherence(streamer, 50, central=True)), 3
                ),
                "tower_cell_contrast_pct": round(float(contrast), 3),
                "tower_cell_variation_pp": round(float(variation), 3),
                "ice_coherence_50m": round(float(coherence(ice, 50)), 3),
            }
    stats["line_multiple_seeds"] = checks
    print(json.dumps(stats, indent=2))
    (ROOT / "forms.json").write_text(json.dumps(stats, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    browser_options(parser)
    run(parser.parse_args())
