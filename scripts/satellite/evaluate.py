"""Measure the actual WebGL renderer against native Sentinel crops at several scales."""

import argparse
import json
from base64 import b64decode
from pathlib import Path

import cv2
import numpy as np
from download import ROOT, sites
from fields import blur
from learn import target
from pack import check_gps
from playwright.sync_api import sync_playwright

CONFIGS = {
    "red": {"mode": 1},
    "aligned": {"mode": 1, "channel": 1},
    "smooth": {"detail": 0},
    "simulated": {"detail": 1},
}

# Keep the ~40 MB RGBA frames local to the browser. Compare uncompressed
# Sentinel in Python. No Sentinel files are read by the browser in this test.
HARNESS = """
async () => {
  const {renderer}=await import('./renderer.js')
  const engine=await renderer(document.createElement('canvas'))
  const index=await (await fetch('./samples/index.json')).json()
  const gl=engine.gl
  const pixels=new Uint8Array(3200*3200*4)
  window.loadWeather=async key=>{
    const meta=index.find(s=>s.key===key)
    const src=await fetch('./samples/'+key+'.bin')
    engine.set(meta,await src.arrayBuffer())
  }
  window.snapshotData=()=>gl.canvas.toDataURL('image/png').split(',')[1]
  window.snapshot=()=>gl.canvas.toBlob(blob=>{
    const link=document.createElement('a')
    link.href=URL.createObjectURL(blob)
    link.download='simulation.png'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),5000)
  })
  window.measure=opts=>{
    engine.draw({...opts,pixels:3200})
    gl.readPixels(0,0,3200,3200,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
    if(gl.getError()) throw Error('WebGL read failed')
    const sums=new Float64Array(128*128), power=new Float64Array(128*128)
    const coarse=new Float64Array(128*128), strip=new Float64Array(640)
    for(let y=0;y<3200;y++) {
      let k=(3199-y)*3200*4
      let block=Math.floor(y/25)*128
      for(let i=0;i<128;i++) {
        let a=0,b=0
        for(let u=0;u<5;u++){
          const m=5*i+u
          for(let j=0;j<5;j++,k+=4){
            const f=(pixels[k]+pixels[k+1]+pixels[k+2])/765
            a+=f; b+=f*f; strip[m]+=f
          }
          if(y%5===4) {
            coarse[block+i]+=strip[m]**2/15625
            strip[m]=0
          }
        }
        sums[block+i]+=a/625
        power[block+i]+=b/625
      }
    }
    return [Array.from(sums),Array.from(power),Array.from(coarse)]
  }
  window.timing=mode=>{
    const out=[]
    for(let i=0;i<110;i++){
      const start=performance.now()
      engine.draw({mode,pixels:1024,width:16,x:2*Math.sin(.04*i),yaw:i*.017})
      gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      if(i>=10)out.push(performance.now()-start)
    }
    return out
  }
  const ext=gl.getExtension('WEBGL_debug_renderer_info')
  return {gpu:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):'unknown',volume:engine.volume}
}
"""


def ssim(a, b):
    # Standard SSIM, 11x11 Gaussian window, range 0..1.
    def g(x):
        return cv2.GaussianBlur(x, (11, 11), 1.5)

    ma, mb = g(a), g(b)
    va, vb = g(a * a) - ma * ma, g(b * b) - mb * mb
    cov = g(a * b) - ma * mb
    score = ((2 * ma * mb + 0.0001) * (2 * cov + 0.0009)) / (
        (ma * ma + mb * mb + 0.0001) * (va + vb + 0.0009)
    )
    return score[5:-5, 5:-5].mean()


def compare(stats, ref):
    mean, power, coarse = np.array(stats).reshape(3, 128, 128)
    fine = np.sqrt(blur((power - coarse).clip(0), 1.6) + 1e-6)
    sigma = np.sqrt(blur((power - mean**2).clip(0), 1.6) + 1e-6)
    true, sd = ref[:2].astype("d")
    a, b = [x.reshape(32, 4, 32, 4).mean((1, 3)) for x in (mean, true)]
    return {
        "mae250": 255 * np.abs(mean - true).mean(),
        "mae1k": 255 * np.abs(a - b).mean(),
        "r1k": np.corrcoef(a.ravel(), b.ravel())[0, 1],
        "ssim250": ssim(mean, true),
        "fine": 255 * fine.mean(),
        "fine_target": 255 * (ref[2] * sd).mean(),
        "fine_error": 255 * np.abs(fine - ref[2] * sd).mean(),
        "contrast": 255 * sigma.mean(),
        "target": 255 * sd.mean(),
        "contrast_error": 255 * np.abs(sigma - sd).mean(),
    }


def summary(results):
    fields = next(iter(results.values()))["red"]
    return {
        mode: {
            key: round(
                float(np.mean([scene[mode][key] for scene in results.values()])), 4
            )
            for key in fields
        }
        for mode in CONFIGS
    }


def save_frame(page, path):
    with page.expect_download() as download:
        page.evaluate("snapshot()")
    # Chromium sometimes cancels a download late in a large batch. Retrieve
    # the same framebuffer directly in that case, without drawing again.
    if download.value.failure() == "canceled":
        encoded = page.evaluate("snapshotData()")
        path.write_bytes(b64decode(encoded, validate=True))
    else:
        download.value.save_as(path)


def evaluate(args):
    flags = ["--enable-unsafe-swiftshader"]
    if args.vulkan:
        flags += [
            "--use-angle=vulkan",
            "--enable-features=Vulkan",
            "--disable-vulkan-surface",
            "--disable-features=UseSkiaRenderer",
            "--enable-gpu",
        ]
    results = {}
    staging = ROOT / "staging"
    staging.mkdir(exist_ok=True)
    images = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=args.browser, args=flags)
        page = browser.new_page()
        page.wait_for_timeout(650)
        page.goto(args.url.rstrip("/") + "/renderer.js")
        info = page.evaluate(HARNESS)
        print(info, flush=True)
        for site in sites():
            key = site["key"]
            if args.scenes and key not in args.scenes:
                continue
            page.evaluate("key=>loadWeather(key)", key)
            if not results:
                for mode in [0, 3] if info["volume"] else [0]:
                    frames = page.evaluate("mode=>timing(mode)", mode)
                    info[str(mode)] = np.round(
                        np.percentile(frames, [50, 95]), 2
                    ).tolist()
                    print("ms median and p95", mode, info[str(mode)], flush=True)
            ref = target(ROOT / key)
            results[key] = {
                name: compare(page.evaluate("opts=>measure(opts)", options), ref)
                for name, options in CONFIGS.items()
            }
            if args.images:
                # 'simulated' is last. Export exactly the evaluated RGBA buffer.
                assert list(CONFIGS)[-1] == "simulated"
                path = staging / (key + "-simulation.png")
                save_frame(page, path)
                images.append(path)
            print(
                key, np.round(list(results[key]["simulated"].values()), 3), flush=True
            )
        browser.close()
    if images:
        check_gps(images)
        for path in images:
            path.replace(ROOT / "public" / path.name)
    report = {"benchmark": info, "scenes": results, "images": args.images}
    for split in ["train", "dev", "test", "audit"]:
        sub = {
            s["key"]: results[s["key"]]
            for s in sites()
            if s["key"] in results and s["split"] == split
        }
        if sub:
            report[split] = summary(sub)
            print(split, json.dumps(report[split]), flush=True)
    if not args.scenes:
        (ROOT / "public" / "metrics.json").write_text(
            json.dumps(report, indent=2, allow_nan=False)
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", help="URL of the served cloud-lab directory")
    parser.add_argument("--browser", type=Path)
    parser.add_argument(
        "--images",
        action="store_true",
        help="Save lossless 3200 px simulation frames after metadata checks",
    )
    parser.add_argument("--vulkan", action="store_true")
    parser.add_argument(
        "--scenes", nargs="+", help="Run selected keys without updating public metrics"
    )
    evaluate(parser.parse_args())
