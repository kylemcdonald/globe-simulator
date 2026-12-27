# Orbital

An interactive WebGL 2 Earth with thirteen ISS Expedition 72 camera studies. The first view shows the whole planet. The automatic tour cuts to each fitted view and then loops. The planet, atmosphere, glint and cloud shadows are drawn by the same fragment shader throughout.

## Run

Use Python 3.9 or newer.

```sh
python3 serve.py --port 4178
```

Open port 4178 on the server in a browser with WebGL 2 and graphics acceleration. Only `app/` is served. No build step, API key or package manager is needed. All tour assets are bundled. A static server can also serve this directory.

The server listens on all IPv4 interfaces and has no authentication. Keep it on a trusted network. The browser makes optional requests for extra geographic tiles during close free exploration. If they fail, the bundled maps remain active. The demo runs entirely from the bundled assets.

Use `?demo=0` for a paused overview or `?frame=742575` to open a particular ISS frame. The demo observes reduced motion preferences. Append `?demo=1` to explicitly start playback.

## Controls

| Input | Action |
|---|---|
| Drag | Rotate Earth under the pointer |
| Wheel, pinch, + or − | Zoom between the distant globe and a telephoto view |
| Shift-drag or secondary drag | Orbit and tilt around the point at screen center |
| Space, left or right arrow | Toggle playback or switch views |
| 0 or R | Return to the globe or restore the current camera |
| C | Reset to the fitted viewpoint and compare with the astronaut photo |
| D | Toggle the absolute RGB difference. Darker areas match more closely |
| S | Adjust the Sun, clouds, haze, ocean glint, exposure, tilt and roll |
| H or F | Hide the interface or toggle full screen |
| Adjust → Save render | Export the simulation as a PNG without interface elements or reference imagery |

The settings panel shows the camera subpoint. The center of an oblique photograph can be hundreds of kilometers away. Turn off **Use frame cloud coverage** to see the global weather field at the same camera position. **Cloud shadows** affects the ground and atmospheric light shafts. Internal cloud shading remains visible.

## Rendering

- `app/camera.js` and `app/scenes.js` implement orbital orientation, lens projection, zoom and calibrated presets. Distances are in km on a sphere of radius 6,371 km. The world view uses an illustrative Sun direction.
- `app/planet.frag` intersects a camera ray with the surface and atmospheric shells. It integrates wavelength-dependent extinction, Rayleigh and aerosol scattering and an approximate ozone band. Near sunrise a forward-scattering term near the tangent point reproduces the warm horizon. The solar halo is approximate. There are no modeled window reflections, lens stars or flares.
- The water material uses a homogeneous statistical distribution of slopes, Fresnel reflection, masking and an absorption color. Reflective areas include inland water. There is no wave mesh. The land surface is textured with relief shading and has no displaced terrain.
- In low orbit the shader samples three-dimensional density and integrates light transmittance toward the Sun, both at the surface and through the atmosphere. A periodic noise volume erodes cloud boundaries. Regional controls vary cloud base, depth, convective development, high ice and anvil spread. The distant globe uses a cheaper cloud shell. Moving the camera temporarily lowers rendering resolution.
- `scripts/weather.py` derives scalar weather controls from ten NASA binary masks, local brightness structure and neighborhood statistics. Two more low-light views use contrast estimates. Namibia uses the global field. The control maps project from fixed camera coordinates onto the spherical layer, so camera movement leaves the weather in place. The reference RGB images are only displayed in the comparison interface and filmstrip. The cloud fit is partly constrained by the same images used to judge it.
- `scripts/terrain.py` assembles eight regional mosaics with water occurrence in the alpha channel. `app/tiles.js` can fetch additional cloudless imagery and water tiles in Web Mercator after the camera settles elsewhere. It sends tile coordinates to EOX and Google Cloud Storage without credentials or referrer. Coverage, detail and imagery dates vary by region. The solar and orbital geometry is historical, while the terrain composites and weather are approximations.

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
```

Set `SIMULATOR_URL` to the root URL of the running server. Use `--browser` with an existing Chromium executable and `--vulkan` for a compatible hardware-accelerated Linux setup.

Calibration uses contrast-normalized RootSIFT matches, robust homography inlier selection, then a spherical camera fit along an SGP4 trajectory. Four landmark-rich frames support this check. Eight horizon fits use a robust loss against an elevated blue limb. These diagnostics do not overwrite the tuned cameras.

The browser check exercises controls and renders each frame at its original aspect ratio. It writes PNGs and `data/checks/comparison.csv` with the absolute difference of mean channel values and the RGB root-mean-square error after area averaging to 32 × 20 pixels. The latter emphasizes large-scale composition. All columns use 8-bit units. The images include features outside the scope of the model such as station hardware and optical effects. Use the comparison slider to inspect spatial mismatches.

To regenerate the maps, run `python scripts/terrain.py` followed by `python scripts/weather.py`. The raw source files remain in `data/cache/`. The world thumbnail is a crop of the overview render.

## Sources and credits

- Astronaut photographs and cloud masks courtesy of the [Earth Science and Remote Sensing Unit, NASA Johnson Space Center](https://eol.jsc.nasa.gov/). Frame links are available in the viewer.
- Historical ISS elements, subpoints and Sun coordinates from [Where the ISS at?](https://www.wheretheiss.at/w/developer).
- Global color, clouds, normal, night and specular maps adapted and repacked from [Solar System Scope](https://www.solarsystemscope.com/textures/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Sentinel-2 cloudless](https://s2maps.eu/) by EOX IT Services GmbH. Contains modified Copernicus Sentinel data 2016 and 2017. The original [s2cloudless layer](https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml) is used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Regional mosaics are cropped, reprojected for rendering and combined with separate water masks.
- Water occurrence masks adapted from [EC JRC Global Surface Water v1.4](https://global-surface-water.appspot.com/download). Jean-François Pekel et al., [High-resolution mapping of global surface water and its long-term changes](https://doi.org/10.1038/nature20584), Nature 540, 418–422 (2016).
- [Inter](https://rsms.me/inter/) is bundled under the [SIL Open Font License](app/assets/inter-license.txt).
