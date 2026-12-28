"""Time completed WebGL frames on all camera presets, city views and the descent."""

import argparse
import csv
from pathlib import Path

import numpy as np
from check import browser_options, harness, launch
from playwright.sync_api import sync_playwright

HARNESS = """
import { scenes, descent } from './scenes.js'
import { places } from './places.js'
import { layout } from './camera.js'
import { LENGTH } from './flight.js'
import { createRenderer } from './renderer.js'

const canvas = document.querySelector('canvas')
const engine = await createRenderer(canvas)
const gl = engine.gl
const debug = gl.getExtension('WEBGL_debug_renderer_info')
window.device = gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER)
const views = [...scenes, ...places, descent]
window.names = views.map(s => s.title)
const pixel = new Uint8Array(4)
// A read after each draw includes time in the GPU queue. No vsync or PNG encoding.
const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
// WebGL sync objects may only signal in a later task. Let the live exposure
// meter receive its result just as it would between animation frames.
const {port1, port2} = new MessageChannel()
const yieldFrame = () => new Promise(resolve => {
  port1.onmessage = resolve
  port2.postMessage(null)
})
window.bench = async ([index, w, h, count, rate]) => {
  const scene = views[index]
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  const region = engine.regionAt(scene, scene.camera)
  await engine.prepare(scene, region)
  const view = layout(scene, scene.camera, scene.camera[2], w / h)
  await engine.complete(() => (scene.flight ? engine.fly(0) : engine.render(scene, scene.camera, view, region)))
  finish()
  // Start with settled map detail and exposure. Include map changes during motion.
  if (region) await new Promise(resolve => setTimeout(resolve, 610))
  const times = []
  const origin = (index + 1) * 100000
  const n = scene.flight ? Math.ceil(LENGTH * rate) : count
  for (let i = -24; i < n; ++i) {
    await yieldFrame()
    const t = Math.max(0, i) / rate
    const now = origin + i * 1000 / rate
    const start = performance.now()
    if (scene.flight) engine.fly(t, {live: true, now})
    else {
      const camera = scene.camera.slice()
      camera[1] += .025 * Math.sin(2 * Math.PI * t)
      engine.render(scene, camera, {...view, live: true, now}, region)
    }
    finish()
    if (i >= 0) times.push(performance.now() - start)
  }
  if (gl.getError() || gl.isContextLost()) throw Error('Draw failed in ' + scene.title)
  return times
}
"""


def positive(s):
    value = int(s)
    if value <= 0:
        raise argparse.ArgumentTypeError("expected a positive integer")
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    browser_options(parser)
    parser.add_argument("--size", type=positive, nargs=2, default=[1920, 1080])
    parser.add_argument("--frames", type=positive, default=120, help="frames per orbital view")
    parser.add_argument("--rate", type=positive, default=30, help="samples per second of motion")
    parser.add_argument("--only", nargs="+", help="view titles to include")
    parser.add_argument("--out", type=Path, default=Path("data/benchmark.csv"))
    args = parser.parse_args()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw, args.out.open("w", newline="") as f:
        browser, page = launch(pw, args)
        harness(page, args.url, "!!window.bench", HARNESS)
        names, device = page.evaluate("[names, device]")
        if args.only and set(args.only) - set(names):
            parser.error("unknown view, choose from " + ", ".join(names))
        print(device, *args.size, browser.version)
        writer = csv.writer(f)
        writer.writerow(["view", "width", "height", "frames", "fps", "median_ms", "p95_ms", "device"])
        for i, name in enumerate(names):
            if args.only and name not in args.only:
                continue
            samples = page.evaluate("a => bench(a)", [i, *args.size, args.frames, args.rate])
            fps = 1000 / np.mean(samples)
            median, p95 = np.percentile(samples, [50, 95])
            print(f"{name:26} {fps:6.1f} fps   median {median:5.1f} ms   p95 {p95:5.1f} ms", flush=True)
            writer.writerow([name, *args.size, len(samples), round(fps, 2), round(median, 2), round(p95, 2), device])
            f.flush()
        browser.close()


if __name__ == "__main__":
    main()
