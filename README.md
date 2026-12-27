# Orbital

An interactive WebGL 2 Earth with thirteen ISS Expedition 72 camera studies. The first view shows the whole planet. The automatic tour cuts to each fitted view and then loops. The last view, **Descent**, is a 26-second flight from 487 km to 8 m above the central Pacific. One renderer draws the same Earth, air and procedural clouds in every view.

## Run

Use Python 3.9 or newer.

```sh
python3 serve.py --port 4178
```

Open port 4178 on the server in a browser with WebGL 2 and graphics acceleration. Only `app/` is served. No build step, API key or package manager is needed. All tour assets are bundled. A static server can also serve this directory.

The server listens on all IPv4 interfaces and has no authentication. Keep it on a trusted network. The browser makes optional requests for extra geographic tiles during close free exploration. If they fail, the bundled maps remain active. The demo runs entirely from the bundled assets.

Use `?demo=0` for a paused overview or `?frame=742575` to open a particular ISS frame. The demo observes reduced motion preferences. Append `?demo=1` to explicitly start playback.

Use `?view=descent` to open the flight, or `?view=descent&t=13` to pause it 13 seconds in.

Open **Adjust → Explore a city** for fourteen independent 420 km views. Direct links use the city key, such as `?city=rome`, `?city=new-york`, `?city=tokyo` or `?city=cape-town`. The complete list is in `app/places.js`. The camera centers each city with illustrative daylight and cloud cover. The initial maps are bundled, so the city menu also works offline. Starting the demo from a city returns to the whole Earth.

## Controls

| Input | Action |
|---|---|
| Drag | Orbit the cloud or ground under the pointer |
| Shift-drag, secondary drag or two fingers | Pan. The grabbed point stays under the pointer |
| Wheel, pinch, + or − | Zoom toward the pointer, from 40,000 km down to 8 m |
| Space, left or right arrow | Toggle playback or switch views |
| 0 or R | Return to the globe or restore the current camera |
| C | Reset to the fitted viewpoint and compare with the astronaut photo |
| D | Toggle the absolute RGB difference. Darker areas match more closely |
| S | Adjust the Sun, clouds, haze, ocean glint, exposure, tilt and roll |
| Descent: drag, wheel or pinch | Leave the path and explore. Play or the flight time slider returns to it |
| H or F | Hide the interface or toggle full screen |
| Adjust → Save render | Export the simulation as a PNG without interface elements or reference imagery |

The camera is [three-grab-camera](https://github.com/kylemcdonald/three-grab-camera), bundled in `app/vendor/` with the core of Three.js. `app/grab.js` adapts it to a globe: up is the local vertical near the ground and the Earth's axis from afar, pans follow the curve of the ground, and the camera stays above the surface. The lens widens as the camera leaves a photograph.

The settings panel shows the camera subpoint. The center of an oblique photograph can be hundreds of kilometers away. Turn off **Use frame cloud coverage** to see the global weather field at the same camera position. **Cloud shadows** affects the ground and atmospheric light shafts. Internal cloud shading remains visible.

## Rendering

Every view, from the whole globe to the water line, uses the same passes, the same cloud generator and the same control maps. A view adds only a camera, a Sun position, and film settings.

### Cloud control maps

No cloud is stored as a picture or a list. The maps in `app/controls/` say what kind of cloud belongs in a place, and shaders grow the clouds there.

| Channel | Meaning |
|---|---|
| Cover | Fraction of the area under low and rising cloud |
| Height | Cloud-top altitude the air supports, 0 to 16 km. High values grow towers and anvils |
| Ice | Amount of cirrus and anvil ice |
| Sheet | 0 for separate cumulus, 1 for a continuous layer |

- `cover.jpg` and `kind.webp` cover the globe. The cover is blurred to about 25 km, so it says only how much cloud belongs in a region. No satellite cloud is ever drawn.
- Seen from afar, clouds are the average of the ones that appear up close. The same moisture and noise define both, and each level replaces the noise it cannot resolve with its expected cover and height.
- `scripts/controls.py` separates one satellite composite into the four channels by brightness, texture and latitude. The types are estimates, not observations.
- Fifteen patches refine it around twelve photographs, the limb of the Namibian sunrise, and the descent. They are part of the world in every view and fade into it at ragged edges. `scripts/weather.py` estimates cloud amounts from NASA masks and local brightness. The sunrise patch and the towers of the descent are painted by hand.
- `cirrus.webp` is an atlas of sixteen simulated trails of falling ice: hooks, plumes, veils and tangles. `scripts/cirrus.py` makes it by dropping crystals through sheared, turbulent wind. The renderer scatters single trails at three sizes, turned along the wind, so no repeating stripes form.

The reference RGB images appear only in the comparison interface and filmstrip. Cloud controls and film are fitted to the same photographs used to judge them.

### Passes

- `app/passes.js` prepares six nested maps, 24 to 24,576 km wide, around the area in view. Noise at several scales competes for the painted moisture, with a threshold calibrated so that the area of cloud equals the cover. Up close, separate rising heads replace the continuous surface. Positions are hashed from cells in space, so a cloud keeps its place at every zoom. Further passes build shadow heights, scattering tables and waves. They run again only when the view leaves a map or the Sun moves. A map that moves is built in a spare layer, at most one per frame, and dissolves in over half a second.
- `app/earth.frag` traces the height maps as volumes, with billows that refine as a pixel's footprint shrinks. Light scatters through each cloud in four orders, so shaded sides stay soft. Clouds too small to draw become one translucent layer with the same mean cover, which is far cheaper. The two blend across a range of scales. It integrates Rayleigh and aerosol scattering, ozone absorption, cloud shadows in the air, and water with resolved waves near the viewer and statistical roughness beyond.
- `app/earth.glsl` holds the shared geometry in a local frame, accurate from millimeters to thousands of kilometers. `app/renderer.js` runs the passes.
- `app/looks.json` stores exposure, haze, wave roughness, glint and a linear color response for each photograph, fitted by `scripts/looks.py`. The globe and cities share one neutral look. It and the nearly black sunrise frame are set by hand.
- `app/camera.js`, `app/grab.js` and `app/scenes.js` hold lens projection, interaction and calibrated presets, in km on a sphere of radius 6,371 km. The land is textured with relief shading and has no displaced terrain. Lens stars and window reflections are not modeled.
- `scripts/terrain.py` assembles eight regional mosaics with water occurrence in the alpha channel. `scripts/cities.py` prepares the fourteen urban footprints. `app/tiles.js` can fetch finer cloudless imagery and water tiles in Web Mercator. A new mosaic fades in over the last one. At zoom level 14 the mask comes from the level 13 parent tile. It sends tile coordinates to EOX and Google Cloud Storage without credentials or referrer. Coverage and dates vary by region.

The renderer needs WebGL 2 with floating-point render targets.

## Descent

- `app/flight.js` holds the path, Sun and film, triangulated from tracked features in a reference video. The flight lands near Caroline Island in the central Pacific. The sandbar is invented.
- Its weather is two patches of the shared control maps. `scripts/descent-cover.png` is a coverage estimate with 6 km cells reprojected from the reference. Towers near the landing are listed in `scripts/controls.py`. The cloud of a pixel or two in the first frame is the one that fills the left side at 13 seconds.
- Below 17 km the shadows of distant banks are shortened, to 44 km at 8 km altitude, to imitate haze filling them. Cloud shapes are procedural and do not copy the reference cloud for cloud.

`python scripts/descent.py "$SIMULATOR_URL" --reference video.mp4` renders each second beside the reference in `data/descent/` and fails if any step changes at least twice as much as its neighbors. Add `--timing` to measure frame times instead.

## Camera fitting

The original files in `references/` supplied UTC timestamps, focal lengths and sensor aspect ratios. `scripts/orbit.json` records the historical orbital elements and solar coordinates used as starting points. The renderer uses the final plate fits stored in `app/scenes.js`. Matching nominal and effective lens values exactly was less useful than matching sensor coverage, coastline and horizon placement.

| ISS072-E frame | View | Main constraints |
|---|---|---|
| 617674 | South Pacific | Horizon arc, storm coverage and inferred lighting direction |
| 1000000 | Western Cuba | Coastal feature matches and shoals |
| 862232 | Orange River | River bends, desert landmarks and sunglint |
| 862085 | Angola | Desert shoreline and horizon |
| 742575 | Bismarck Sea | Horizon, cloud cores and long shadow direction |
| 838362 | Indian Ocean | Terminator, horizon and solar azimuth |
| 769023 | Southern Indian Ocean | Wide-angle horizon curvature and cloud bands |
| 487315 | Namibia | Telephoto solar disk position and tangent height |
| 421839 | Hawaiʻi | Island outline and volcanic landmarks |
| 420661 | Cuba at dawn | Glint and coasts, fitted to the tilted horizon |
| 394498 | Falcón | Peninsula and isthmus |
| 394484 | New England | Cape Cod hook, glint boundary and rolled horizon |
| 145182 | Western Australia | Shark Bay islands, horizon and glint |

The location for [ISS072-E-617674](https://eol.jsc.nasa.gov/SearchPhotos/photo.pl?mission=ISS072&roll=E&frame=617674) follows the NASA nadir record near 31° S, 134° W. This differs from the caption placing it northwest of New Zealand. A horizon alone cannot determine heading. Some viewpoints use visual estimates. Several landmark fits favor time offsets of roughly 20–30 seconds along the trajectory. These are fitting parameters. Actual camera clock errors remain unknown.

## Reproduce the checks

The optional Python tools run from the repository root. Their cache and test images go in the ignored `data/` directory. Allow about a gigabyte for intermediate files if rebuilding assets.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r scripts/requirements.txt
python -m playwright install chromium
python scripts/calibrate.py
python scripts/check.py "$SIMULATOR_URL"
python scripts/survey.py "$SIMULATOR_URL"
python scripts/zoom.py "$SIMULATOR_URL"
```

Set `SIMULATOR_URL` to the root URL of the running server. Use `--browser` with an existing Chromium executable and `--vulkan` for a compatible hardware-accelerated Linux setup.

Calibration uses contrast-normalized RootSIFT matches, robust homography inlier selection, then a spherical camera fit along an SGP4 trajectory. Four landmark-rich frames support this check. Eight horizon fits use a robust loss against an elevated blue limb. These diagnostics do not overwrite the tuned cameras.

The browser check exercises controls and renders each frame at its original aspect ratio. It writes PNGs and `data/checks/comparison.csv` with the absolute difference of mean channel values and the RGB root-mean-square error after area averaging to 32 × 20 pixels. The latter emphasizes large-scale composition. All columns use 8-bit units. The images include features outside the scope of the model such as station hardware and optical effects. Use the comparison slider to inspect spatial mismatches.

The zoom check flies from 12,000 km to 6 km in two places. It fails if new detail appears at once instead of dissolving, or if one step changes more than those around it.

The survey verifies that a grabbed point stays under the pointer, solar occlusion at three heights and continuity across 1,350 km over Italy, Cuba and Angola. It renders all thirteen wider views, all cities and 24 locations sampled uniformly over the sphere. Images and camera coordinates go to `data/survey/`. Use `--seed` and `--samples` for another set and `--tiles` to test live terrain requests at the random locations.

To regenerate the maps, run `scripts/terrain.py`, `scripts/weather.py`, `scripts/cirrus.py` and `scripts/controls.py` in that order. With the simulator running, `python scripts/looks.py "$SIMULATOR_URL"` then refits the film. The raw source files remain in `data/cache/`. Use `python scripts/cities.py "$SIMULATOR_URL"` to regenerate city maps from the same tile path as the viewer. Add `--only rome tokyo` to rebuild individual cities. The world thumbnail is a crop of the overview render.

## Sources and credits

- Astronaut photographs and cloud masks courtesy of the [Earth Science and Remote Sensing Unit, NASA Johnson Space Center](https://eol.jsc.nasa.gov/). Frame links are available in the viewer.
- Historical ISS elements, subpoints and Sun coordinates from [Where the ISS at?](https://www.wheretheiss.at/w/developer).
- Global color, clouds, normal, night and specular maps adapted and repacked from [Solar System Scope](https://www.solarsystemscope.com/textures/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Sentinel-2 cloudless](https://s2maps.eu/) by EOX IT Services GmbH. Contains modified Copernicus Sentinel data 2016 and 2017. The original [s2cloudless layer](https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml) is used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Regional mosaics are cropped, reprojected for rendering and combined with separate water masks.
- Water occurrence masks adapted from [EC JRC Global Surface Water v1.4](https://global-surface-water.appspot.com/download). Jean-François Pekel et al., [High-resolution mapping of global surface water and its long-term changes](https://doi.org/10.1038/nature20584), Nature 540, 418–422 (2016).
- [Three.js](https://threejs.org/) and [three-grab-camera](https://github.com/kylemcdonald/three-grab-camera) are bundled under the [MIT License](app/vendor/LICENSES.txt).
- [Inter](https://rsms.me/inter/) is bundled under the [SIL Open Font License](app/assets/inter-license.txt).
