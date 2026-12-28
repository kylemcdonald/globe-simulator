"""Render stills of any view with the app's own renderer, for the checks and for a quick look.

Accepts a single view copied from the simulator with J, or a list of views.
"""

import argparse
import base64
import json
import threading
from contextlib import contextmanager
from functools import partial
from pathlib import Path

import cv2
import numpy as np
from playwright.sync_api import sync_playwright

import sys

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from serve import Handler, Server  # noqa: E402

BODY = """
const { scenes, descent } = await import('./scenes.js')
const { places } = await import('./places.js')
const { createRenderer } = await import('./renderer.js')
const canvas = document.createElement('canvas')
const engine = await createRenderer(canvas)
window.scenes = [...scenes, descent]
window.shot = async ({ camera, id, city, flight, utc, sun, size = [1200, 1200], options = {}, time = 0 }) => {
  const own = places.find((p) => p.city === city) || window.scenes.find((s) => s.id === id) || {}
  if (camera && !Array.isArray(camera)) {
    const { latitudeDeg, longitudeDeg, altitudeKm, offNadirDeg, bearingDeg, rollDeg, lensMm } = camera
    camera = [latitudeDeg, longitudeDeg, altitudeKm, offNadirDeg, bearingDeg, rollDeg, lensMm]
  }
  if (sun && !Array.isArray(sun)) sun = [sun.latitudeDeg, sun.longitudeDeg]
  const s = { aspect: size[0] / size[1], ...own, utc: utc || own.utc, sun: sun || own.sun }
  const cam = camera || own.camera
  ;[canvas.width, canvas.height] = size
  const region = flight ? undefined : engine.regionAt(s, cam)
  await engine.prepare(flight ? descent : s, region)
  const opts = { now: 1e6, time, ...options }
  const start = performance.now()
  await engine.complete(() => flight
    ? engine.fly(time, { ...opts, camera: flight === 'free' && cam })
    : engine.render(s, cam, opts, region))
  const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'))
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let text = ''
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768))
  return { png: btoa(text), stops: engine.stops, ms: performance.now() - start }
}
window.ready = true
"""


class Quiet(Handler):
    def log_message(self, *args):
        pass


def serve(body, kind, route):
    route.fulfill(content_type=kind, body=body)


@contextmanager
def stage(browser=None, edits=(), bind="127.0.0.1"):
    """A function that renders one view and returns BGR pixels."""
    server = Server((bind, 0), partial(Quiet, directory=str(ROOT / "app")))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with sync_playwright() as pw:
        if not browser:
            found = sorted(Path.home().glob(".cache/ms-playwright/chromium-*/chrome-linux64/chrome"))
            browser = str(found[-1]) if found else None
        chrome = pw.chromium.launch(
            executable_path=browser,
            args=["--enable-gpu", "--use-angle=vulkan", "--enable-features=Vulkan", "--disable-vulkan-surface"]
            + ["--disable-features=UseSkiaRenderer"],
        )
        page = chrome.new_page(viewport={"width": 800, "height": 600})
        page.set_default_timeout(120000)
        lost = []
        page.on("pageerror", lambda e: lost.append(str(e)))
        page.on("console", lambda m: m.type in ("error", "warning") and print("page:", m.text[:600]))
        page.route("**/main.js", lambda r: r.fulfill(content_type="text/javascript", body=BODY))
        for name, change in edits:
            text = change((ROOT / "app" / name).read_text())
            page.route(f"**/{name}", partial(serve, text, "text/javascript" if name.endswith(".js") else "text/plain"))
        page.wait_for_timeout(700)
        page.goto(f"http://127.0.0.1:{server.server_address[1]}/")
        for _ in range(600):
            if any("context lost" in e.lower() for e in lost):
                # Headless Chromium sometimes restarts its GPU process while opening.
                lost.clear()
                page.reload()
            assert not lost, lost
            if page.evaluate("!!window.ready"):
                break
            page.wait_for_timeout(100)

        def shot(**view):
            view.pop("name", None)
            out = page.evaluate("shot", view)
            assert not lost, lost
            shot.stops, shot.ms = out["stops"], out["ms"]
            return cv2.imdecode(np.frombuffer(base64.b64decode(out["png"]), "uint8"), 1)

        yield shot
        chrome.close()
    server.shutdown()


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("views", help="JSON view, list of views, or path to a JSON file")
    p.add_argument("--out", type=Path, default=Path("data/checks/stills"))
    p.add_argument("--browser")
    p.add_argument("--bind", choices=("127.0.0.1", "0.0.0.0"), default="127.0.0.1")
    args = p.parse_args()
    text = args.views if args.views.lstrip().startswith(("[", "{")) else Path(args.views).read_text()
    views = json.loads(text)
    if isinstance(views, dict):
        views = [views]
    args.out.mkdir(parents=True, exist_ok=True)
    with stage(args.browser, bind=args.bind) as shot:
        for view in views:
            image = shot(**view)
            name = Path(view["name"]).name
            cv2.imwrite(str(args.out / (name + ".png")), image)
            print(name, f"{shot.ms:.0f} ms, {shot.stops:.2f} stops")
