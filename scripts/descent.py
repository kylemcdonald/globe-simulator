"""Render the descent once per second, check its continuity, and compare it with a reference video."""

import argparse
import base64
from pathlib import Path

import cv2
import numpy as np
from playwright.sync_api import sync_playwright

from check import browser_options, launch

OUT = Path("data/descent")
WIDTH, HEIGHT = 1280, 720
SETUP = """
import {createRenderer} from './renderer.js'
const canvas=document.querySelector('canvas')
canvas.width=WIDTH;canvas.height=HEIGHT
const engine=await createRenderer(canvas), gl=engine.gl
const pixel=new Uint8Array(4),sync=()=>gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
// A fixed exposure for the check of continuity. Playback eases it.
window.capture=async(t,quality)=>{
  await engine.complete(()=>engine.fly(t,quality?{stops:-.7}:{}))
  if(gl.getError())throw Error('GL draw failed at '+t)
  return canvas.toDataURL(quality?'image/jpeg':'image/png',quality).split(',')[1]
}
window.time=t=>{
  // Move by one frame each time, as in playback. Report the median.
  const all=[]
  for(let i=-2;i<9;i++){
    const start=performance.now();engine.fly(t+i/60);sync()
    if(i>=0)all.push(performance.now()-start)
  }
  return all.sort((a,b)=>a-b)[4]
}
"""


def decode(data):
    return cv2.imdecode(np.frombuffer(base64.b64decode(data), np.uint8), cv2.IMREAD_COLOR)


def continuity(page, times):
    """Compare each step with its neighbors. A pop is larger than the motion around it."""
    changes, last = [], None
    for t in times:
        a = decode(page.evaluate("t=>capture(t,.95)", float(t)))
        a = cv2.resize(a, (320, 180), interpolation=cv2.INTER_AREA).astype(float)
        if last is not None:
            changes.append(np.abs(a - last).mean())
        last = a
    changes = np.array(changes)
    around = np.array([np.median(changes[max(0, i - 4) : i + 5]) for i in range(len(changes))])
    return changes, changes / np.maximum(around, 0.15)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    browser_options(p)
    p.add_argument("--reference", help="Video to show beside the simulated frames")
    p.add_argument("--fps", type=float, default=15, help="Sampling rate of the continuity check")
    p.add_argument("--span", type=float, nargs=2, default=[0, 25.9], help="Seconds to check")
    p.add_argument("--size", type=int, nargs=2, default=[WIDTH, HEIGHT])
    p.add_argument("--timing", action="store_true", help="Only measure frame times")
    args = p.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    body = SETUP.replace("WIDTH", str(args.size[0])).replace("HEIGHT", str(args.size[1]))
    with sync_playwright() as pw:
        browser, page = launch(pw, args)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.route("**/main.js", lambda r: r.fulfill(content_type="text/javascript", body=body))
        page.goto(args.url)
        for _ in range(300):
            if any("context lost" in e for e in errors):
                # Headless Chromium sometimes restarts its GPU process while opening.
                errors.clear()
                page.reload()
            assert not errors, errors
            if page.evaluate("!!window.time"):
                break
            page.wait_for_timeout(200)
        if args.timing:
            ms = [page.evaluate("t=>time(t)", t) for t in range(26)]
            print("ms per frame:", *np.round(ms, 1))
            return browser.close()
        video = cv2.VideoCapture(args.reference) if args.reference else None
        rows = []
        for t in range(26):
            a = decode(page.evaluate("t=>capture(t)", t))
            cv2.imwrite(str(OUT / f"{t:02d}.png"), a)
            tile = [cv2.resize(a, (640, 360), interpolation=cv2.INTER_AREA)]
            if video:
                video.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
                ok, b = video.read()
                assert ok, f"No reference frame at {t} s"
                tile.insert(0, cv2.resize(b, (640, 360), interpolation=cv2.INTER_AREA))
            rows.append(np.hstack(tile))
        for i in range(0, 26, 6):
            cv2.imwrite(str(OUT / f"sheet{i // 6}.jpg"), np.vstack(rows[i : i + 6]))
        times = np.arange(args.span[0], args.span[1], 1 / args.fps)
        changes, ratio = continuity(page, times)
        worst = np.argsort(-ratio)[:6]
        for i in worst:
            print(f"{times[i]:.2f}s change {changes[i]:.2f}, {ratio[i]:.2f} times its surroundings")
        assert not errors, errors
        # Flying through a cloud changes the view quickly. Motion divides into smaller steps,
        # and a jump does not.
        for i in np.flatnonzero(ratio > 2):
            changes, _ = continuity(page, np.linspace(times[i], times[i + 1], 13))
            print(f"{times[i]:.2f}s in twelve steps: at most {changes.max():.2f} each")
            assert changes.max() < 0.4 * changes.sum(), "The flight jumps"
        browser.close()
    print("Passed. Wrote frames and comparison sheets to", OUT)


if __name__ == "__main__":
    main()
