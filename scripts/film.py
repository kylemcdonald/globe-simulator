"""Render the demo film: every shot in film.js, frame by frame, with motion blur.

The page averages several exposures per frame and sends 10-bit pixels back. Each shot
becomes a master file, and the last step joins them. The shader edits below exist
only in the copies served to this page.

The film needs the scans in app/sky, the photographs in references/ and the Sentinel-2
window from passes.py in data/globe/public.
"""

import argparse
import multiprocessing
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from contextlib import contextmanager
from functools import partial
from pathlib import Path
from urllib.parse import quote

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from serve import Handler, Server

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data/film"
# Chromium and FFmpeg write large temporary files. Keep them off a small /tmp.
(OUT / "tmp").mkdir(parents=True, exist_ok=True)
os.environ["TMPDIR"] = str(OUT / "tmp")

PAGE = """<!doctype html><meta charset="utf-8"><title>Film</title>
<script type="importmap">{"imports":{"three":"./vendor/three.core.min.js"}}</script>
<body><script type="module" src="film.js"></script>"""
# Read the same satellite grid and tile addresses as the cloud builder. At close
# range the film can afford one more sampler to bypass both the interpolation of
# the scan and the subsequent resampling of the intermediate cloud maps.
observed = (ROOT / "app/observed.glsl").read_text()
GRID = observed[observed.index("vec3 gridAt("):observed.index("struct Seen")]
SCAN = """
uniform sampler2DArray skyNear;
uniform vec4 sky;
uniform vec3 nearCells[64];
float ramp(float lo,float hi,float x){return smoothstep(lo,hi,x);}
""" + GRID + """
float scanPixel(vec3 point,float footprint,float overview){
  // Finish the transition while a native 500 m sample still fits in a pixel.
  if(footprint>=.9)return overview;
  vec3 g=gridAt(world*zenith(point));
  ivec2 cell=ivec2(g.xy*32.);
  int slot=8*(cell.y&7)+(cell.x&7);
  vec2 uv;
  if(g.z<=0.||!loaded(g.xy,nearCells[slot],32.,uv))return overview;
  float sampleValue=texelFetch(skyNear,ivec3(ivec2(uv*FULL),slot),0).g;
  return mix(overview,sampleValue,g.z*(1.-smoothstep(.5,.9,footprint)));
}
"""

# Subpixel offsets for antialiasing, and a different ray jitter in every exposure.
EDITS = {
    "/earth.frag": [
        ("uniform bool meter;", SCAN + "uniform vec2 nudge,grain;uniform bool meter;"),
        (
            "sampleLevels(veilMap,ground(eye+rd*end),end*pixel).y",
            "scanPixel(eye+rd*end,end*pixel,sampleLevels(veilMap,ground(eye+rd*end),end*pixel).y)",
        ),
        ("gl_FragCoord.xy/resolution*2.-1.", "(gl_FragCoord.xy+(meter?vec2(0.):nudge))/resolution*2.-1."),
        ("dot(floor(gl_FragCoord.xy),", "dot(floor(gl_FragCoord.xy)+(meter?vec2(0.):grain),"),
    ],
    "/renderer.js": [
        (
            "gl.uniform2f(l.resolution, w, h)",
            (
                "if (state.picture) sky.uniforms(l, state.finer);"
                "gl.uniform2f(l.resolution, w, h);gl.uniform2fv(l.nudge, opts.nudge || [0, 0]);"
                "gl.uniform2fv(l.grain, opts.grain || [0, 0])"
            ),
        ),
    ],
}
COLOR = ["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"]


class Studio(Handler):
    sink = None
    # Answer at once. Small replies otherwise wait 40 ms for an acknowledgment.
    disable_nagle_algorithm = True
    wbufsize = -1

    def log_message(self, *args):
        pass

    def reply(self, body, kind="text/plain", status=200):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.partition("?")[0]
        if path == "/film.html":
            self.reply(PAGE.encode(), "text/html")
        elif path == "/film.js":
            self.reply((ROOT / "scripts/film.js").read_bytes(), "text/javascript")
        elif path.startswith("/references/") and path.endswith(".jpg"):
            self.reply((ROOT / "references" / Path(path).name).read_bytes(), "image/jpeg")
        elif path in EDITS:
            text = (ROOT / "app" / path[1:]).read_text()
            for old, new in EDITS[path]:
                assert text.count(old) == 1, (path, old)
                text = text.replace(old, new)
            self.reply(text.encode(), self.guess_type(path))
        else:
            super().do_GET()

    def do_POST(self):
        if self.client_address[0] != "127.0.0.1" or self.path != "/frame":
            self.send_error(403)
            return
        frame = memoryview(bytearray(int(self.headers["Content-Length"])))
        at = 0
        while at < len(frame):
            got = self.rfile.readinto1(frame[at:])
            if not got:
                return self.reply(b"The frame was cut short", status=400)
            at += got
        try:
            Studio.sink.write(frame)
            self.reply(b"ok")
        except (BrokenPipeError, AttributeError, ValueError):
            self.reply(b"The encoder stopped", status=500)


def encoder(path, size):
    """A visually lossless 10-bit master of one shot."""
    return subprocess.Popen(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "x2bgr10le"]
        + ["-s", f"{size}x{size}", "-r", "60", "-i", "-"]
        + ["-vf", "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv444p10le"]
        + ["-c:v", "libx264", "-preset", "veryfast", "-crf", "7", *COLOR, str(path)],
        stdin=subprocess.PIPE,
    )


def publish(master, out, crf):
    """H.264 for players everywhere, dithered to 8 bits so that skies stay smooth."""
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", str(master)]
        + ["-vf", "zscale=dither=error_diffusion,format=yuv420p", "-c:v", "libx264", "-preset", "slow"]
        + ["-crf", str(crf), "-g", "600", "-profile:v", "high", "-level", "5.2", "-video_track_timescale", "60000", *COLOR, str(out)],
        check=True,
    )


def join(paths, out):
    """Every shot starts on a key frame, so the encoded streams join without another pass."""
    listing = out.parent / "tmp/shots.txt"
    listing.parent.mkdir(exist_ok=True)
    listing.write_text("".join(f"file '{p.resolve()}'\n" for p in paths))
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(listing)]
        + ["-c", "copy", "-movflags", "+faststart", str(out)],
        check=True,
    )


@contextmanager
def studio(args):
    """A page that is ready to render frames."""
    server = Server((args.bind, 0), partial(Studio, directory=str(ROOT / "app")))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_address[1]}/film.html?size={args.size}&samples={args.samples}"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=args.browser,
            ignore_default_args=["--disable-dev-shm-usage"],
            args=["--enable-gpu", "--use-angle=vulkan", "--enable-features=Vulkan", "--disable-vulkan-surface"]
            + ["--disable-features=UseSkiaRenderer", "--js-flags=--expose-gc"],
        )
        page = browser.new_page(viewport={"width": 1200, "height": 800})
        page.set_default_timeout(120000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.wait_for_timeout(500)
        page.goto(url)
        for _ in range(600):
            if any("context lost" in e.lower() for e in errors):
                # Headless Chromium sometimes restarts its GPU process while opening.
                errors.clear()
                page.reload()
            assert not errors, errors
            if page.evaluate("!!window.frame"):
                break
            page.wait_for_timeout(100)
        yield page
        assert not errors, errors
        browser.close()


def render(args, i, shot, path):
    part = path.with_suffix(".part.mkv")
    with studio(args) as page:
        start = time.time()
        ffmpeg = encoder(part, args.size)
        Studio.sink = ffmpeg.stdin
        for n in range(shot["frames"]):
            page.evaluate("([i,n])=>frame(i,n,n===0)", [i, n])
        page.evaluate("settled()")
        Studio.sink = None
        ffmpeg.stdin.close()
        assert ffmpeg.wait() == 0, path
        # A shot that failed halfway never replaces a finished one.
        part.replace(path)
    took = time.time() - start
    publish(path, path.with_suffix(".mp4"), args.crf)
    return f"{shot['name']:14} {shot['frames']:4} frames  {1000 * took / shot['frames']:.0f} ms each"


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--size", type=int, default=2160)
    p.add_argument("--samples", type=int, default=8, help="exposures averaged per frame")
    p.add_argument("--only", nargs="+", help="names of the shots to render again. The film uses the rest as they are")
    p.add_argument("--jobs", type=int, default=4, help="shots to render at the same time")
    p.add_argument("--crf", type=float, default=16)
    p.add_argument("--browser", help="path to the Chromium executable")
    p.add_argument("--out", type=Path, default=OUT, help="directory for the shots and finished film")
    p.add_argument("--bind", choices=("127.0.0.1", "0.0.0.0"), default="127.0.0.1", help="studio listen address")
    args = p.parse_args()
    folder = args.out / f"shots-{args.size}-{args.samples}"
    folder.mkdir(parents=True, exist_ok=True)
    with studio(args) as page:
        shots = page.evaluate("shots")
    names = [s["name"] for s in shots]
    assert not args.only or set(args.only) <= set(names), names
    paths = [folder / f"{i}-{s['name']}.mkv" for i, s in enumerate(shots)]
    work = [(i, s) for i, s in enumerate(shots) if not args.only or s["name"] in args.only]
    # The longest shots first, so that they do not finish alone.
    work.sort(key=lambda w: -w[1]["frames"])
    with ProcessPoolExecutor(args.jobs, mp_context=multiprocessing.get_context("spawn")) as pool:
        jobs = [pool.submit(render, args, i, s, paths[i]) for i, s in work]
        for job in as_completed(jobs):
            print(job.result(), flush=True)
    frames = sum(s["frames"] for s in shots)
    out = args.out / f"globe-{args.size}.mp4"
    join([p.with_suffix(".mp4") for p in paths], out)
    print(f"{frames} frames, {frames / 60:.2f} s: {out}")
    if os.environ.get("AGENT_FILES_URL"):
        print(os.environ["AGENT_FILES_URL"] + "/#" + quote(str(out)))


if __name__ == "__main__":
    main()
