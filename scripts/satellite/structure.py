"""Measure the size of simulated bright regions independent of pixel placement."""

import argparse
import json
import subprocess
import sys
from base64 import b64decode
from pathlib import Path
from tempfile import TemporaryDirectory

import cv2
import numpy as np
from playwright.sync_api import sync_playwright

sys.path.append(str(Path(__file__).resolve().parents[1]))
from check import browser_options, launch

BASELINE = "16e1e0c13da562c095402c4a36efd37825dc0ab5"
ROOT = Path("data/globe")
PUBLIC = ROOT / "public" / "passes"
PIXELS = 1600
LEVELS = (0.38, 0.5, 0.63, 0.75)
SEEDS = (1, 2, 3)
RENDER = """async pixels=>{
  const {engine}=await import('./engine.js')
  const c=document.createElement('canvas')
  c.width=c.height=pixels
  let camera,weather
  function paint(){window.statusNow=weather.draw(camera)}
  weather=await engine(c,()=>requestAnimationFrame(paint),()=>{})
  window.showPass=({lat,lon,width,lag,registration,east=0,north=0,isolate=0})=>{
    camera={lat,lon,span:width,mode:0,detail:1,seed:1,lag,registration,east,north,isolate}
    paint()
  }
  window.savePass=seed=>{
    camera.seed=seed
    paint()
    if (window.statusNow.missing || c.getContext('webgl2').getError()) throw Error('Incomplete globe render')
    return c.toDataURL('image/png').split(',')[1]
  }
}"""


def inspect(path):
    rgb = cv2.imread(str(path))
    if rgb.shape[0] != PIXELS:
        rgb = cv2.resize(rgb, (PIXELS, PIXELS), interpolation=cv2.INTER_AREA)
    # Ignore sensor grain, then measure connected objects and interior area
    # at four brightness cuts. One high cut alone can split a textured cloud.
    y = rgb.mean(-1, dtype=np.float32)
    blur = cv2.GaussianBlur(y, (0, 0), 1.7)
    rows = []
    for cutoff in LEVELS:
        mask = (blur > cutoff * 255).astype(np.uint8)
        _, _, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
        sizes = stats[1:, cv2.CC_STAT_AREA] * 0.03**2
        area = sizes.sum()
        radius = cv2.distanceTransform(mask, cv2.DIST_L2, 5) * 0.03
        rows.append(
            [
                100 * mask.mean(),
                100 * sizes[sizes < 0.5].sum() / max(area, 1e-6),
                100 * sizes[sizes > 4].sum() / max(area, 1e-6),
                100 * np.count_nonzero(radius > 0.24) / max(1, int(mask.sum())),
            ]
        )
    return np.array(rows)


def render(args, p, sites, old, *, measure=inspect, seeds=SEEDS, pixels=PIXELS):
    browser, page = launch(p, args)
    page.set_default_timeout(30000)
    page.goto(args.url.rstrip("/") + "/engine.js")
    if old:
        for file in ("weather/globe.frag", "cloud-lab/detail.glsl"):
            body = subprocess.check_output(["git", "show", BASELINE + ":app/" + file])
            page.route(
                "**/" + file,
                lambda route, *, src=body: route.fulfill(
                    body=src, content_type="text/plain"
                ),
            )
    page.evaluate(RENDER, pixels)
    rows = []
    for s in sites:
        page.evaluate("s=>showPass(s)", s)
        page.wait_for_function("!window.statusNow.busy")
        page.wait_for_timeout(350)
        samples = []
        # Reuse a single frame on disk. This avoids a batch of automatic
        # browser downloads, which Chromium can cancel partway through.
        with TemporaryDirectory() as staging:
            path = Path(staging) / "pass.png"
            for seed in seeds:
                encoded = page.evaluate("seed=>savePass(seed)", seed)
                path.write_bytes(b64decode(encoded, validate=True))
                samples.append(measure(path))
        rows.append(samples)
    browser.close()
    return np.stack(rows)


def run(args):
    sites = json.loads((PUBLIC / "index.json").read_text())
    assert all(s["width"] == 48 for s in sites)
    cv2.setNumThreads(2)
    with sync_playwright() as p:
        before = render(args, p, sites, True)
        after = render(args, p, sites, False)
    truth = np.stack([inspect(PUBLIC / (s["key"] + ".webp")) for s in sites])
    result = {
        "levels": LEVELS,
        "seeds": SEEDS,
        "metrics": ["bright_area", "small_share", "large_share", "interior_share"],
        "per_seed": {},
        "scenes": {},
    }
    for label, pred in (("before", before), ("after", after)):
        diff = abs(pred - truth[:, None])
        result[label] = diff.mean((0, 1, 2)).round(4).tolist()
        result["per_seed"][label] = diff.mean((0, 2)).round(4).tolist()
        print(label, result[label], result["per_seed"][label])
    for s, a, b, c in zip(sites, before, after, truth):
        result["scenes"][s["key"]] = {
            "before": a.round(4).tolist(),
            "after": b.round(4).tolist(),
            "sentinel": c.round(4).tolist(),
        }
    (ROOT / "structure.json").write_text(json.dumps(result, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    browser_options(parser)
    run(parser.parse_args())
