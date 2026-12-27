"""Exercise the globe, streaming levels, coordinate pinning and source selection."""

import argparse
import math
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import numpy as np
from playwright.sync_api import sync_playwright

sys.path.append(str(Path(__file__).resolve().parents[1]))
from check import browser_options, launch


def run(page, url):
    page.set_default_timeout(35000)
    page.emulate_media(reduced_motion="reduce")
    tiles = set()

    def record(response):
        name = urlsplit(response.url).path.split("/")[-1]
        if name.startswith(("32-", "8-")) and response.status == 200:
            tiles.add(name.split("-")[0])

    page.on("response", record)

    def idle():
        page.wait_for_selector("#controls")
        page.wait_for_timeout(75)
        page.wait_for_function(
            "!document.querySelector('#activity').classList.contains('loading')"
        )
        page.wait_for_timeout(680)
        assert "overview only" not in page.inner_text("#kind")
        assert (
            page.evaluate(
                "document.querySelector('canvas').getContext('webgl2').getError()"
            )
            == 0
        )
        return {k: float(v[0]) for k, v in parse_qs(urlsplit(page.url).query).items()}

    def shot():
        return page.evaluate("document.querySelector('canvas').toDataURL('image/png')")

    def place(i):
        page.click("#places")
        page.locator("#destinations button").nth(i).click()
        return idle()

    page.goto(url)
    initial = idle()
    assert page.inner_text("#sensor") == "GOES-18"
    assert page.inner_text("#kind") == "Visible composite"

    # Mouse at 60 pixels east of center, same latitude in screen coordinates.
    def anchor(cam):
        a = 60 * cam["km"] / 800 / 6371
        phi = math.radians(cam["lat"])
        c = math.sqrt(1 - a * a)
        return np.array(
            [
                math.radians(cam["lon"]) + math.atan2(a, c * math.cos(phi)),
                math.asin(c * math.sin(phi)),
            ]
        )

    page.mouse.move(660, 400)
    page.mouse.wheel(0, -120)
    zoom = idle()
    assert zoom["km"] < initial["km"]
    assert np.linalg.norm(anchor(initial) - anchor(zoom)) * 6371 < 0.002
    page.click("#home")
    idle()
    page.click("#dive")
    location = idle()
    assert location["km"] == 24 and {"8", "32"} <= tiles, (location, tiles)
    assert page.inner_text("#kind") == "Procedural detail"
    assert "scene=descent" in page.get_attribute("#labLink", "href")
    first = shot()
    page.keyboard.down("Space")
    idle()
    assert shot() != first
    page.keyboard.up("Space")
    idle()
    assert shot() == first
    page.click("#shuffle")
    assert idle()["seed"] == 2 and shot() != first
    page.click("#generate")
    assert idle()["detail"] == 0
    page.click("#generate")
    here = idle()
    deep = shot()
    page.reload()
    assert idle() == here and shot() == deep
    page.click("#layers [value='1']")
    idle()
    visible = shot()
    page.click("#layers [value='2']")
    idle()
    assert visible != shot() and visible != deep
    page.click("#layers [value='0']")
    idle()
    frames = page.evaluate("""async()=>{
        const slider=document.querySelector('#range')
        const stamps=[]
        for(let i=0;i<121;i++){
           slider.value=720+65*Math.sin(i/20)
           slider.dispatchEvent(new Event('input'))
           stamps.push(await new Promise(requestAnimationFrame))
        }
        return stamps
    }""")
    dt = np.diff(frames)
    print(
        "Globe zoom at 1200 × 800, RAF fps",
        round(1000 / dt.mean(), 1),
        "p95 ms",
        round(np.percentile(dt, 95), 2),
        flush=True,
    )
    assert place(5)["lon"] > 175
    page.mouse.move(600, 400)
    page.mouse.down()
    page.mouse.move(474, 400, steps=9)
    page.mouse.up()
    assert idle()["lon"] < -170
    place(6)
    assert "GridSat" in page.inner_text("#sensor")
    place(7)
    assert "GFS" in page.inner_text("#sensor")
    page.keyboard.press("h")
    assert page.is_visible("#restore")
    page.click("#restore")
    page.set_viewport_size({"width": 390, "height": 844})
    place(1)
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    page.click("#about")
    assert page.is_visible("#help")
    print(
        "GOES controls, both streaming levels, saved state, cursor anchor, antimeridian, global fallback and mobile controls passed."
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    browser_options(parser)
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser, page = launch(pw, args)
        errors = []
        page.on("pageerror", lambda error: errors.append(error))
        run(page, args.url.rstrip("/") + "/")
        assert not errors, errors
        browser.close()
