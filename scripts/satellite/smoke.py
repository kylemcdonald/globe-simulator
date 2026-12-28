"""Exercise the comparison UI, animated volume and static fallback in Chromium."""

import argparse
import sys
from pathlib import Path

import numpy as np
from playwright.sync_api import sync_playwright

sys.path.append(str(Path(__file__).resolve().parents[1]))
from check import browser_options, launch


def loaded(page):
    page.wait_for_selector("#lab:not([aria-busy])")
    page.wait_for_selector("#scores")
    page.wait_for_timeout(150)


def check_drift(page):
    """Change each velocity independently while keeping the observation fixed."""
    result = page.evaluate("""async () => {
        const {renderer} = await import('./renderer.js')
        const canvas = document.createElement('canvas')
        const engine = await renderer(canvas)
        const sites = await (await fetch('./samples/index.json')).json()
        const scene = sites.find(s => s.key === 'wisps')
        const bytes = await (await fetch('./samples/wisps.bin')).arrayBuffer()
        const {lowMps, iceMps} = scene.profile
        if (!lowMps || !iceMps) throw Error('Missing independent drift estimates')
        function render(overrides) {
            engine.set({...scene, profile: {...scene.profile, ...overrides}}, bytes)
            return [0,60].map(seconds => {
                engine.draw({mode:3, seconds, pixels:384, width:16, tilt:.32})
                if (engine.gl.getError()) throw Error('WebGL volume error')
                return canvas.toDataURL()
            })
        }
        const full = render({})
        const low = render({iceMps:[0,0]})
        const high = render({lowMps:[0,0]})
        return {
            sameAtCapture: new Set([full[0],low[0],high[0]]).size === 1,
            separateMotion: new Set([full[0],full[1],low[1],high[1]]).size === 4
        }
    }""")
    assert result["sameAtCapture"] and result["separateMotion"], result
    print("Both velocity estimates affect the animation independently.")


def run(page, url):
    page.goto(url + "?scene=descent&view=compare")
    loaded(page)
    assert page.locator("#choices button").count() == 51
    assert page.locator("#fallback").is_hidden()

    def shot(canvas):
        return page.locator(canvas).screenshot()

    initial = shot("#simulation")
    abi = shot("#abi")
    if page.is_visible("#versions"):
        page.click("#versions")
        page.wait_for_function("document.querySelector('#earlier').naturalWidth===3200")
        assert "before=1" in page.url and page.is_hidden("#abi")
        assert shot("#simulation") == initial
        page.click("#widths [value='4']")
        page.wait_for_function("""() => ['reference','earlier'].every(
            id=>document.getElementById(id).style.getPropertyValue('--size')==='800%')""")
        page.click("#versions")
        page.click("#reset")
        assert "before=1" not in page.url and shot("#abi") == abi
    page.click("#seed")
    assert shot("#simulation") != initial
    assert shot("#abi") == abi
    page.click("#reset")
    assert shot("#simulation") == initial
    page.select_option("#channel", "11")
    assert page.is_visible("#formKey") and "forms=1" in page.url
    assert page.locator("#formKey span").all_inner_texts() == [
        "Cumulus",
        "Cellular",
        "Thin ice",
        "Scattered",
    ]
    assert shot("#abi") != abi and shot("#simulation") == initial
    page.reload()
    loaded(page)
    assert page.is_visible("#formKey") and page.input_value("#channel") == "11"
    page.click("#next")
    loaded(page)
    assert page.is_visible("#formKey") and "scene=descent" not in page.url
    page.click("#prev")
    loaded(page)
    assert page.is_visible("#formKey") and "scene=descent" in page.url
    page.select_option("#channel", "5")
    assert page.is_hidden("#formKey") and "forms=1" not in page.url
    assert shot("#abi") != abi
    assert shot("#simulation") == initial
    page.click(".generated .picture")
    assert page.locator('#widths [aria-pressed="true"]').get_attribute("value") == "12"
    page.mouse.down()
    page.mouse.move(520, 380, steps=4)
    page.mouse.up()

    def offset():
        return float(
            page.locator("#reference").evaluate(
                "el=>parseFloat(el.style.getPropertyValue('--x'))"
            )
        )

    before = offset()
    assert before != 50 and "x=" in page.url
    page.reload()
    loaded(page)
    assert abs(offset() - before) < 0.01
    page.click("#views [value=swipe]")
    page.locator("#wipe").fill("70")
    assert (
        page.locator("#stage").evaluate("el=>el.style.getPropertyValue('--cut')")
        == "70%"
    )
    page.click("#browse")
    page.click("#filter [value=audit]")
    assert page.locator("#choices button:visible").count() == 9
    page.click("#choices [value=gulf1]")
    page.wait_for_function("location.search.includes('scene=gulf1')")
    loaded(page)
    assert "nine new passes" in page.inner_text("#finding")
    page.click("#browse")
    page.click("#filter [value=test]")
    assert page.locator("#choices button:visible").count() == 11
    page.click("#choices [value=open]")
    page.wait_for_function("location.search.includes('scene=open')")
    loaded(page)
    assert "Held out" in page.locator("#split").inner_text()
    page.click("#subset [value=current]")
    assert "held-out" in page.inner_text("#finding")
    page.click("#views [value=volume]")
    before = shot("#simulation")
    page.click("#play")
    page.wait_for_timeout(200)
    frames = page.evaluate("""async()=>{
      const stamps=[]
      for(let i=0;i<121;i++) stamps.push(await new Promise(requestAnimationFrame))
      return stamps
    }""")
    dt = np.diff(frames)
    print(
        "Animated 3D",
        page.locator("#simulation").evaluate("el=>el.width"),
        "px, RAF fps",
        round(1000 / dt.mean(), 1),
        "p95 ms",
        round(np.percentile(dt, 95), 2),
        flush=True,
    )
    page.click("#play")
    assert before != shot("#simulation")
    page.set_viewport_size({"width": 390, "height": 844})
    for view in ["compare", "swipe", "volume"]:
        page.click(f"#views [value={view}]")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    check_drift(page)
    page.add_init_script("""const original=HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext=function(type,...args){
        return type==='webgl2'?null:original.call(this,type,...args)
      }
    """)
    page.goto(url + "?scene=breaks")
    loaded(page)
    assert page.locator("#fallback").is_visible()
    assert page.locator("#views [value=volume]").is_disabled()
    assert page.locator("#simulation").evaluate(
        "el=>el.getContext('2d').getImageData(70,70,1,1).data[0]>0"
    )
    page.click("#views [value=compare]")
    assert page.locator("#abi").is_visible()
    print(
        "Comparison, controls, held-out filter, animation, mobile layout and stills passed."
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    browser_options(parser)
    parser.add_argument("--scale", type=float, default=1.0, help="Device pixel ratio")
    args = parser.parse_args()
    with sync_playwright() as p:
        browser, page = launch(p, args)
        if args.scale != 1:
            page.close()
            page = browser.new_page(
                viewport={"width": 1200, "height": 800}, device_scale_factor=args.scale
            )
        errors = []
        page.on("pageerror", lambda error: errors.append(error))
        run(page, args.url.rstrip("/") + "/")
        assert not errors, errors
        browser.close()
