"""Zoom from the whole globe to the clouds and confirm that detail dissolves in."""

import argparse
import base64
from pathlib import Path

import cv2
import numpy as np
from check import browser_options, harness, launch
from playwright.sync_api import sync_playwright

OUT = Path("data/zoom")
STEPS = 170
HARNESS = """
import { scenes } from './scenes.js'
import { createRenderer } from './renderer.js'
import { lookAt } from './camera.js'
const canvas=document.querySelector('canvas')
const engine=await createRenderer(canvas)
await engine.prepare(scenes[0])
canvas.width=768
canvas.height=512
// A fixed exposure leaves only the clouds to change.
window.view=async(lat,lon,tilt,u,now)=>{
  const height=12000*(6/12000)**u
  const s={...scenes[0],sun:[.6*lat,lon-45]}
  let busy=engine.render(s,lookAt(lat,lon,height,tilt*u,40,35),{sensor:36/35,now,live:true,stops:-2})
  if(engine.gl.getError())throw Error('GL draw failed')
  const shot=canvas.toDataURL('image/png').split(',')[1]
  // Parts of the satellite scan arrive after this frame, so the next one has to dissolve them in.
  if(engine.sky.busy())busy=true
  await engine.sky.settled()
  return [shot,height,busy]
}
"""

# Latitude, longitude and final tilt. GOES-18 covers the Pacific, and the forecast draws the rest.
PLACES = {"atlantic": (12, -40, 0), "indian": (-35, 80, 55), "pacific": (-9.4, -151.6, 50)}


def run(page, name, lat, lon, tilt, clock):
    def view(u, now):
        data, height, busy = page.evaluate("a=>view(...a)", [lat, lon, tilt, u, now])
        image = cv2.imdecode(np.frombuffer(base64.b64decode(data), np.uint8), 1)
        return image.astype(np.float32), height, busy

    swaps, frames, moves = [], [], []
    for i in range(STEPS):
        u = i / (STEPS - 1)
        first, height, _ = view(u, clock)
        # One frame later, then after every dissolve has finished.
        second, _, _ = view(u, clock + 16)
        for _ in range(8):
            clock += 600
            last, _, busy = view(u, clock)
            if not busy:
                break
        assert not busy, f"still changing at {height:.0f} km"
        if i:
            moves.append(np.abs(first - frames[-1]).mean())
            swaps.append((np.abs(last - first).mean(), np.abs(second - first).mean(), height))
        frames.append(last)
    for whole, step, height in sorted(swaps, reverse=True)[:4]:
        print(f"{name} {height:6.0f} km: new detail changes the image by {whole:.2f}, {step:.2f} in its first frame")
    worst = max(swaps, key=lambda s: s[1])
    assert worst[1] < 0.1, (name, worst)
    # The camera moves at a steady rate, so no step may stand out from those around it.
    ratios = [moves[i] / np.median(moves[max(0, i - 3) : i + 4]) for i in range(len(moves))]
    i = int(np.argmax(ratios))
    print(f"{name}: largest step is {ratios[i]:.2f} times its neighbors, at {swaps[i][2]:.0f} km")
    # Passing through cirrus is quick, but it divides into smaller steps. A jump does not.
    for i in np.flatnonzero(np.array(ratios) >= 1.3):
        # Arrive from above, as in the flight. That view itself is not compared.
        fine = []
        for u in np.array([i - 1, *np.linspace(i, i + 1, 9)]) / (STEPS - 1):
            for _ in range(8):
                clock += 600
                image, height, busy = view(u, clock)
                if not busy:
                    break
            fine.append(image)
        parts = [np.abs(b - a).mean() for a, b in zip(fine[1:], fine[2:])]
        print(f"{name} {height:.0f} km in eight steps:", *np.round(parts, 2))
        assert max(parts) < 0.25 * sum(parts), (name, height)
    sheet = [cv2.resize(f, (600, 400)) for f in frames[8::13]][:12]
    rows = [np.hstack(sheet[i : i + 4]) for i in (0, 4, 8)]
    cv2.imwrite(str(OUT / (name + ".jpg")), np.vstack(rows).astype(np.uint8))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    browser_options(parser)
    parser.add_argument("--place", choices=PLACES, help="Check only one place")
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser, page = launch(pw, args)
        page.on("pageerror", lambda error: print(error, flush=True))
        harness(page, args.url, "!!window.view", HARNESS)
        for i, name in enumerate(PLACES):
            if args.place in (None, name):
                run(page, name, *PLACES[name], 1e6 + 1e8 * i)
        browser.close()
    print("Passed. Wrote contact sheets to", OUT)


if __name__ == "__main__":
    main()
