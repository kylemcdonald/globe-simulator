"""Smoke-test the viewer and compare WebGL output with Expedition 72 images."""

import argparse
import base64
import csv
import json
import math
from pathlib import Path

import cv2
import numpy as np
from playwright.sync_api import sync_playwright

OUT = Path("data/checks")
OUT.mkdir(parents=True, exist_ok=True)


def copy_view(page, button=False):
    """Exercise both entry points without accessing the system clipboard."""
    page.evaluate("""() => {
        window.copiedView = null
        Object.defineProperty(navigator, 'clipboard', {configurable: true,
            value: {writeText: async text => { window.copiedView = text }}})
    }""")
    try:
        if button:
            page.click("#copy-view")
        else:
            page.keyboard.press("j")
        page.wait_for_selector("#copy-status:not(:empty)")
        return json.loads(page.evaluate("window.copiedView"))
    finally:
        page.evaluate("delete navigator.clipboard")


def interactions(page):
    page.wait_for_selector("body:not(.loading)", timeout=60000)
    assert page.locator("#strip button").count() == 15
    page.keyboard.press("0")
    page.wait_for_timeout(220)
    before = page.locator("canvas").screenshot()
    size = "() => {const c=document.querySelector('canvas');return [c.width,c.height]}"
    initial = page.evaluate(size)
    page.mouse.move(470, 300)
    page.mouse.down()
    page.mouse.move(690, 310, steps=5)
    page.evaluate("()=>new Promise(resolve=>requestAnimationFrame(()=>resolve()))")
    assert page.evaluate(size) == initial
    page.mouse.up()
    page.wait_for_timeout(280)
    assert page.evaluate(size) == initial
    assert before != page.locator("canvas").screenshot()
    # A drag clears the screen. The edge brings the controls back.
    page.mouse.move(600, 790)
    page.click("#in")
    page.wait_for_timeout(250)
    assert "18,900" not in page.locator("#height").inner_text()
    page.click("#forward")
    page.wait_for_selector("#strip button:nth-child(2)[aria-current]")
    page.click("#compare")
    page.click("#difference")
    assert page.locator("#viewer.diff").is_visible()
    page.keyboard.press("c")
    page.click("#adjust")
    page.locator("#clouds").fill("0")
    page.locator("#clouds").dispatch_event("input")
    view = copy_view(page, button=True)
    assert view["id"] == 617674 and view["options"]["clouds"] == 0
    assert view["size"] == initial and view["camera"]["altitudeKm"] == 420.4
    page.click("#restore")
    assert page.locator("#clouds").input_value() == "1"
    page.keyboard.press("Escape")
    travel(page)
    quiet(page)
    page.click("#play")
    assert page.locator("#play").get_attribute("aria-label") == "Pause demo"
    descent(page)


# The text of the footer can be read while the footer is hidden.
KM = "parseFloat(document.querySelector('#height').textContent.replace(',', ''))"


def travel(page):
    """A view is reached by flight, without a cut, and a drag on the way stops the flight."""
    page.click("#strip button:nth-child(2)")
    page.wait_for_function(f"Math.abs({KM} - 420) < 2", timeout=20000)
    page.evaluate(
        "()=>{window.path=[];const f=()=>{path.push(document.querySelector('#position').textContent"
        ".match(/[\\d.]+° [NSEW]/g).map(s=>parseFloat(s)*(/[SW]/.test(s)?-1:1)));requestAnimationFrame(f)};f()}"
    )
    page.click("#strip button:nth-child(3)")
    page.wait_for_function(f"{KM} > 1000", timeout=20000)
    page.wait_for_function(f"Math.abs({KM} - 421) < 2", timeout=20000)
    path = np.radians(np.array(page.evaluate("path")))
    lat, lon = path.T
    n = np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)], 1)
    steps = np.degrees(np.arccos(np.clip((n[1:] * n[:-1]).sum(1), -1, 1)))
    whole = np.degrees(np.arccos(n[0] @ n[-1]))
    assert (steps > 0.01).sum() > 10 and steps.sum() < whole * 1.05, (whole, steps.sum())
    page.click("#strip button:nth-child(4)")
    page.wait_for_function(f"{KM} > 1500", timeout=20000)
    page.mouse.move(600, 400)
    page.mouse.down()
    page.mouse.move(640, 410, steps=4)
    page.mouse.up()
    page.wait_for_timeout(1500)
    here = page.evaluate(KM)
    page.wait_for_timeout(600)
    assert page.evaluate(KM) == here > 1000


def quiet(page):
    """Dragging hides the controls. They return at the edge of the screen."""
    shown = "() => +getComputedStyle(document.querySelector('footer')).opacity"
    page.mouse.move(600, 300)
    page.wait_for_timeout(600)
    assert page.evaluate(shown) == 0
    page.mouse.move(600, 790)
    page.wait_for_timeout(600)
    assert page.evaluate(shown) == 1

def descent(page):
    """Fly, scrub, leave the path and return to it, then confirm that the photo views still draw."""
    page.click("#strip button:last-child")
    page.wait_for_selector("#strip button:last-child[aria-current]", timeout=60000)
    height = page.locator("#height")
    page.wait_for_function("document.querySelector('#play').ariaLabel === 'Pause descent'", timeout=20000)
    page.wait_for_function("parseFloat(document.querySelector('#height').innerText) < 480")
    km = "parseFloat(document.querySelector('#height').innerText)"
    page.mouse.move(600, 500)
    page.mouse.wheel(0, -600)
    page.wait_for_function("document.querySelector('#play').ariaLabel === 'Play descent'")
    here = page.evaluate(km)
    page.mouse.wheel(0, -600)
    page.wait_for_function(f"{km} < {here}")
    assert copy_view(page)["flight"] == "free"
    page.click("#adjust")
    page.locator("#moment").evaluate("e => {e.value = e.max; e.dispatchEvent(new Event('input'))}")
    page.keyboard.press("Escape")
    page.wait_for_function("document.querySelector('#height').innerText.trim() === '8 m'")
    view = copy_view(page)
    assert view["flight"] == "path" and view["time"] == 25.98
    assert abs(view["camera"]["altitudeKm"] - 0.008) < 1e-6
    before = page.locator("canvas").screenshot()
    page.mouse.down()
    page.mouse.move(420, 280, steps=4)
    page.mouse.up()
    page.wait_for_timeout(250)
    assert before != page.locator("canvas").screenshot()
    assert page.locator("#compare").is_hidden(), height.inner_text()
    page.keyboard.press("ArrowRight")
    page.wait_for_selector("#strip button:first-child[aria-current]")
    page.wait_for_timeout(250)
    assert np.std(cv2.imdecode(np.frombuffer(page.locator("canvas").screenshot(), np.uint8), 1)) > 5


def rgb(path):
    a = cv2.imread(str(path))
    assert a is not None and np.std(a) > 5, path
    return cv2.resize(a, (480, 300), interpolation=cv2.INTER_AREA)[:, :, ::-1].astype(float)


def exposed(i, path):
    """The camera meters every view by itself. Only the Sun and its glare may burn out."""
    a = cv2.imread(str(path)).min(axis=2)
    burnt = (a > 250).mean()
    print(i, f"burnt out {100 * burnt:.2f}%", flush=True)
    assert burnt < 0.02, (i, burnt)


def compare(i, path):
    ref = rgb(f"app/photos/{i}.jpg")
    sim = rgb(path)
    mean = np.abs(ref.mean(axis=(0, 1)) - sim.mean(axis=(0, 1)))
    a, b = [cv2.resize(x, (32, 20), interpolation=cv2.INTER_AREA) for x in [ref, sim]]
    # This deliberately weights scene composition over individual cloud filaments.
    rms = math.sqrt(np.square(a - b).mean())
    return [i, *np.round(mean, 2), round(rms, 2)]


def measure(page):
    # Keep the production WebGL context and use the real render code at the sensor aspect.
    page.route(
        "**/main.js",
        lambda route: route.fulfill(
            content_type="text/javascript",
            body="""
      import {scenes} from './scenes.js'
      import {createRenderer} from './renderer.js'
      const canvas=document.querySelector('canvas')
      const engine=await createRenderer(canvas)
      window.captureFrame=async index=>{
        const s=scenes[index]
        await engine.prepare(s)
        canvas.width=1200
        canvas.height=Math.round(canvas.width/s.aspect)
        await engine.complete(()=>engine.render(s,s.camera))
        if(engine.gl.getError())throw Error('GL draw failed')
        return [s.id,canvas.toDataURL('image/png').split(',')[1]]
      }
    """,
        ),
    )
    page.reload()
    page.wait_for_function("typeof window.captureFrame==='function'", timeout=60000)
    with open(OUT / "comparison.csv", "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(
            ["frame", "abs_mean_red", "abs_mean_green", "abs_mean_blue", "coarse_rgb_rmse"]
        )
        for n in range(14):
            i, data = page.evaluate("(n)=>window.captureFrame(n)", n)
            path = OUT / f"{i}.png"
            path.write_bytes(base64.b64decode(data))
            exposed(i, path)
            if i:
                row = compare(i, path)
                print(*row, flush=True)
                writer.writerow(row)
            else:
                rgb(path)


def browser_options(p):
    p.add_argument("url", help="URL of the running simulator")
    p.add_argument("--browser", help="Optional path to the Chromium executable")
    p.add_argument("--vulkan", action="store_true")


def launch(pw, args):
    flags = ["--enable-unsafe-swiftshader"]
    if args.vulkan:
        flags += [
            "--enable-gpu",
            "--use-angle=vulkan",
            "--enable-features=Vulkan",
            "--disable-vulkan-surface",
            "--disable-features=UseSkiaRenderer",
        ]
    browser = pw.chromium.launch(executable_path=args.browser, args=flags)
    page = browser.new_page(viewport={"width": 1200, "height": 800})
    page.set_default_timeout(12000)
    if args.vulkan:
        # Chromium's GPU process restarts when it first switches backends, and any open context
        # is lost. Let that happen on a blank page.
        page.wait_for_timeout(500)
        page.evaluate(
            """() => new Promise(done => {
              const canvas = document.createElement('canvas')
              canvas.addEventListener('webglcontextlost', () => setTimeout(done, 300))
              const gl = canvas.getContext('webgl2')
              gl?.clear(gl.COLOR_BUFFER_BIT)
              setTimeout(done, 1500)
            })"""
        )
    return browser, page


def harness(page, url, ready, body):
    """Open the app with another main module. Return once the expression `ready` holds."""
    lost = []
    page.on("pageerror", lambda e: lost.append(str(e)))
    page.route("**/main.js", lambda r: r.fulfill(content_type="text/javascript", body=body))
    page.goto(url)
    for _ in range(200):
        if any("context lost" in e for e in lost):
            # Headless Chromium sometimes restarts its GPU process while opening.
            lost.clear()
            page.reload()
        assert not lost, lost
        if page.evaluate(ready):
            return
        page.wait_for_timeout(100)
    raise TimeoutError(ready)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    browser_options(p)
    args = p.parse_args()
    with sync_playwright() as pw:
        browser, page = launch(pw, args)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(args.url)
        interactions(page)
        measure(page)
        assert not errors, errors
        browser.close()
    print("Passed. Wrote frames and comparison.csv to", OUT)


if __name__ == "__main__":
    main()
