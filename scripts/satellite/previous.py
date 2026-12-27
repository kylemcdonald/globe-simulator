"""Reproduce the previous renderer using today's GOES files and the same camera."""

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

from download import ROOT, sites
from evaluate import HARNESS
from pack import check_gps
from playwright.sync_api import sync_playwright

sys.path.append(str(Path(__file__).resolve().parents[1]))
from check import browser_options, launch

BASELINE = "7977e6cb8b1264a28b0a48dbf2a20806660ebc68"


def install(args):
    stage = ROOT / "staging" / "previous"
    stage.mkdir(exist_ok=True, parents=True)
    out = ROOT / "public" / "previous"
    out.mkdir(exist_ok=True)
    pending, copies = [], []
    for site in sites():
        key = site["key"]
        path = stage / (key + "-simulation.png")
        if args.keep and (out / path.name).exists():
            continue
        if args.saved and (args.saved / path.name).exists():
            shutil.copyfile(args.saved / path.name, path)
        else:
            pending.append((key, path))
        copies.append(path)
    if pending:
        with sync_playwright() as p:
            browser, page = launch(p, args)
            page.goto(args.url.rstrip("/") + "/renderer.js")
            # Intercept only the files that implemented the old visual model.
            # Both versions get identical input data and the same evaluation harness.
            for name, kind in [
                ("renderer.js", "text/javascript"),
                ("detail.js", "text/javascript"),
                ("detail.glsl", "text/plain"),
                ("clouds.frag", "text/plain"),
            ]:
                content = subprocess.check_output(
                    ["git", "show", BASELINE + ":app/cloud-lab/" + name]
                )
                page.route(
                    "**/" + name,
                    lambda route, *, body=content, mime=kind: route.fulfill(
                        body=body, content_type=mime
                    ),
                )
            page.evaluate(HARNESS)
            for key, path in pending:
                page.evaluate("k=>loadWeather(k)", key)
                page.evaluate("measure({detail:1})")
                with page.expect_download() as download:
                    page.evaluate("snapshot()")
                download.value.save_as(path)
                print("Baseline", key, flush=True)
            browser.close()
    check_gps(copies)
    for image in copies:
        image.replace(out / image.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    browser_options(parser)
    parser.add_argument(
        "--saved",
        type=Path,
        help="Reuse matching seed 1 PNGs from the original renderer",
    )
    parser.add_argument(
        "--keep", action="store_true", help="Skip baseline frames already installed"
    )
    install(parser.parse_args())
