"""Fit exposure, haze, wave roughness, glint and a linear color response to each photograph.

The renderer is the same for every view. Only these camera and air parameters differ, as
they do between real exposures. Cloud controls and geometry are not touched here.
"""

import argparse
import base64
import json
from pathlib import Path

import cv2
import numpy as np
from check import browser_options, launch
from playwright.sync_api import sync_playwright

PATH = Path("app/looks.json")
GRID = (36, 24)
# The globe has no photograph, and the sunrise is almost entirely black. Both are set by hand.
# Haze is hard to tell from cloud light when the Sun is on the horizon.
LOW_SUN = 0.9
# Channel mixing shared with the flight. Each photograph may move a little away from it.
PRIOR = np.array([[0.97, 0.08, 0.10], [0, 0.94, 0.05], [0.02, -0.03, 0.74]]) * 1.31
SETUP = """
import {scenes} from './scenes.js'
import {createRenderer} from './renderer.js'
const canvas=document.querySelector('canvas')
const engine=await createRenderer(canvas)
window.shoot=async(id,film)=>{
  const s=scenes.find(s=>s.id===id)
  await engine.prepare(s)
  canvas.width=600;canvas.height=Math.round(600/s.aspect)
  engine.render({...s,film,response:[1,0,0,0,1,0,0,0,1]},s.camera)
  return canvas.toDataURL('image/jpeg',.95).split(',')[1]
}
"""


def blocks(image):
    small = cv2.resize(image, GRID, interpolation=cv2.INTER_AREA)[..., ::-1]
    return (small.reshape(-1, 3) / 255.0) ** 2.2


def bright(image):
    # Mean color of the brightest twentieth, which are sunlit clouds and glint.
    a = cv2.resize(image, (300, 200), interpolation=cv2.INTER_AREA)[..., ::-1].reshape(-1, 3) / 255.0
    order = np.argsort(a.mean(1))[-3000:]
    return np.array([(a[k] ** 2.2).mean(0) for k in np.array_split(order, 3)])


def match(sim, ref, use_bright=True):
    """Solve ref = sim @ M robustly, preferring the shared response."""
    weight = 1 / (0.05 + ref.mean(1)) ** 0.35
    trim = np.ones(len(ref))
    weight[-3:] *= 40 if use_bright else 0
    m = PRIOR
    for _ in range(12):
        gain = np.sum(trim * weight * (sim @ PRIOR * ref).sum(1)) / max(1e-9, np.sum(trim * weight * np.square(sim @ PRIOR).sum(1)))
        gain = np.clip(gain, 0.85, 1.45)
        w = (trim * weight)[:, None]
        ridge = 0.02 * np.sum(w * np.square(sim)) / 3 * np.eye(3)
        m = np.linalg.solve(sim.T @ (w * sim) + ridge, sim.T @ (w * ref) + ridge @ (PRIOR * gain))
        error = np.abs(np.clip(sim @ m, 0, 1) ** (1 / 2.2) - ref ** (1 / 2.2)).mean(1)
        # Station hardware and lens flares are outside the model.
        extra = error[-3:].mean() if use_bright else 0
        trim = 1 / (1 + (error / max(0.02, np.percentile(error, 60))) ** 4)
        trim[-3:] = 1
    return m, float(np.mean(np.minimum(error, 0.25)) + 0.25 * extra)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    browser_options(p)
    p.add_argument("--only", type=int, nargs="+")
    p.add_argument("--rounds", type=int, default=3)
    args = p.parse_args()
    looks = json.loads(PATH.read_text())
    with sync_playwright() as pw:
        browser, page = launch(pw, args)
        page.on("pageerror", lambda e: print(e, flush=True))
        page.route("**/main.js", lambda r: r.fulfill(content_type="text/javascript", body=SETUP))
        page.goto(args.url)
        page.wait_for_function("!!window.shoot", timeout=60000)
        for key in looks:
            if key in ("0", "487315") or (args.only and int(key) not in args.only):
                continue
            photo = cv2.imread(f"app/photos/{key}.jpg")
            ref = np.vstack([blocks(photo), bright(photo)])
            best = (9, None, None)

            def attempt(film):
                nonlocal best
                raw = base64.b64decode(page.evaluate("([i,f])=>shoot(i,f)", [int(key), film]))
                image = cv2.imdecode(np.frombuffer(raw, np.uint8), 1)
                m, error = match(np.vstack([blocks(image), bright(image)]), ref, key != "421839")
                if error < best[0] - 1e-5:
                    best = (error, film, m)

            film = looks[key][:4]
            film[1] = min(film[1], LOW_SUN) if key in ("742575", "838362") else film[1]
            attempt(film)
            for step in [1, 0.6, 0.35, 0.2][: args.rounds + 1]:
                for i, change, low, high in [(0, 0.9, -8, 1), (1, 0.6, 0.3, 1.8), (2, 0.9, 0.3, 5), (3, 1.0, 0.08, 8)]:
                    for sign in (-1, 1):
                        f = list(best[1])
                        f[i] = f[i] + sign * change * step if i == 0 else f[i] * float(np.exp(sign * change * step))
                        high = LOW_SUN if i == 1 and key in ("742575", "838362") else high
                        f[i] = round(float(np.clip(f[i], low, high)), 3)
                        if f != best[1]:
                            attempt(f)
            print(key, "error", round(best[0], 4), "film", best[1], flush=True)
            looks[key] = [*best[1], *np.round(best[2], 4).flatten().tolist()]
        browser.close()
    PATH.write_text("{\n" + ",\n".join(f' "{k}": {json.dumps(v)}' for k, v in looks.items()) + "\n}\n")


if __name__ == "__main__":
    main()
